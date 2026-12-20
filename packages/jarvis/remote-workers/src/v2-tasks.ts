/**
 * Protocol v2 worker-side task manager:
 * - Runs tasks directly on the remote computer's own installed external agents (no borrowed model)
 * - Supports both Git worktrees and plain non-Git working directories
 * - Collects a SHA-256 verified artifact manifest of created/modified files
 * - Persists task state to `ctx.credentials` so tasks survive host restarts and can be inspected or resumed
 */

import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, readdir, readFile, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { isAbsolute, join, relative } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import { credentialKey } from '@deepseek-ai/dsh-credentials'
import type { ExternalAgentsService } from '@urjarvis/dsh-external-agents'
import { z } from 'zod'
import { normalizeRemote, remotesOf } from './git.ts'
import { Serial } from './serial.ts'
import type { TaskHost } from './session-host.ts'
import { SCOPE } from './store.ts'
import type { CoordinatorId, RemotePermissionMode } from './types.ts'
import {
  v2CancelRequest,
  v2SendRequest,
  v2StartRequest,
  v2TaskSnapshot,
  v2WaitRequest,
  type V2AgentsReply,
  type V2ArtifactEntry,
  type V2StartedReply,
  type V2TaskSnapshot,
  type V2TaskStatus,
  type V2TasksListReply,
} from './v2-wire.ts'
import { WireError } from './wire.ts'
import type { Requester } from './worker-tasks.ts'

/** Credential-store key persisting Protocol v2 remote tasks across restarts. */
export const V2_TASKS_KEY = credentialKey(SCOPE, 'v2-tasks')

const MAX_STORED_V2_TASKS = 128
const MAX_ARTIFACTS = 200
const MAX_ARTIFACT_BYTES = 20 * 1024 * 1024
const SKIP_DIRS = new Set(['.git', 'node_modules', '.urjarvis-workers', '.agents'])

interface PersistedV2Task {
  readonly taskId: string
  readonly coordinator: CoordinatorId
  readonly title: string
  readonly agentId: string
  status: V2TaskStatus
  readonly cwd: string
  readonly branch?: string
  nativeSessionId?: string
  answer: string
  diagnostic?: string
  artifacts: V2ArtifactEntry[]
  recovered?: boolean
  readonly createdAt: number
  updatedAt: number
}

const persistedTaskSchema = v2TaskSnapshot.extend({
  coordinator: z.string().min(1),
  createdAt: z.number().int().nonnegative(),
})

const persistedRecordSchema = z.object({
  version: z.literal(1),
  tasks: z.array(persistedTaskSchema).max(MAX_STORED_V2_TASKS),
})

interface FileStamp {
  readonly size: number
  readonly mtimeMs: number
}

function execGit(cwd: string, args: readonly string[]): Promise<{ readonly ok: boolean; readonly stdout: string }> {
  return new Promise((resolve) => {
    execFile('git', [...args], { cwd, timeout: 15_000, windowsHide: true }, (error, stdout) => {
      resolve({ ok: error === null, stdout: stdout.trim() })
    })
  })
}

async function snapshotFiles(rootDir: string, currentDir = rootDir, out = new Map<string, FileStamp>()) {
  let entries
  try {
    entries = await readdir(currentDir, { withFileTypes: true })
  } catch {
    return out
  }
  for (const entry of entries) {
    if (out.size >= MAX_ARTIFACTS * 4) break
    if (SKIP_DIRS.has(entry.name)) continue
    const fullPath = join(currentDir, entry.name)
    if (entry.isDirectory()) {
      await snapshotFiles(rootDir, fullPath, out)
    } else if (entry.isFile()) {
      let info
      try {
        info = await stat(fullPath)
      } catch (error) {
        // Ignore transient files that vanish between readdir and stat.
        void error
        continue
      }
      const rel = relative(rootDir, fullPath).replaceAll('\\', '/')
      out.set(rel, { size: info.size, mtimeMs: info.mtimeMs })
    }
  }
  return out
}

/**
 * Walk `rootDir` and return SHA-256 entries for files created or modified after `baseline`.
 * @param rootDir - workspace directory to scan.
 * @param baseline - prior file stamps used to skip unchanged files.
 * @returns artifact entries with paths, sizes, and SHA-256 digests.
 */
export async function collectArtifactsManifest(
  rootDir: string,
  baseline: ReadonlyMap<string, FileStamp>,
): Promise<V2ArtifactEntry[]> {
  const after = await snapshotFiles(rootDir)
  const artifacts: V2ArtifactEntry[] = []
  for (const [relPath, stamp] of after) {
    if (artifacts.length >= MAX_ARTIFACTS) break
    const prev = baseline.get(relPath)
    if (prev !== undefined && prev.size === stamp.size && prev.mtimeMs === stamp.mtimeMs) continue
    if (stamp.size > MAX_ARTIFACT_BYTES) continue
    let content
    try {
      content = await readFile(join(rootDir, relPath))
    } catch (error) {
      // Ignore unreadable transient files.
      void error
      continue
    }
    const sha256 = createHash('sha256').update(content).digest('hex')
    artifacts.push({ path: relPath, size: content.byteLength, sha256 })
  }
  return artifacts.sort((a, b) => a.path.localeCompare(b.path))
}

function sanitizeSlug(raw: string): string {
  const cleaned = raw.toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '')
  return cleaned.length > 0 ? cleaned.slice(0, 40) : 'remote-task'
}

/**
 * Protocol v2 remote task runner supporting native remote external agents, non-Git workspaces,
 * SHA-256 artifact manifests, and restart-resilient task recovery.
 */
export class WorkerTasksV2 {
  private readonly tasks = new Map<string, PersistedV2Task>()
  private readonly controllers = new Map<string, AbortController>()
  private readonly wakeListeners = new Set<(taskId: string) => void>()
  private readonly persistSerial = new Serial()

  constructor(
    private readonly ctx: Context,
    private readonly host: TaskHost,
    private readonly maxWaitMs: number,
    private readonly options: {
      readonly getPermissionMode?: () => RemotePermissionMode
      readonly remoteWorkspaceRoot?: string
    } = {},
  ) {}

  /** Restore persisted v2 tasks from `ctx.credentials` after a host restart. */
  async load(): Promise<void> {
    const credentials = this.ctx.get('credentials')
    if (credentials === undefined) return
    const record = await credentials.readRecord(V2_TASKS_KEY)
    if (record === undefined || record.kind !== 'grant') return
    const parsed = persistedRecordSchema.safeParse(record.payload)
    if (!parsed.success) return

    let changed = false
    for (const item of parsed.data.tasks) {
      const wasRunning = item.status === 'running'
      if (wasRunning) changed = true
      this.tasks.set(item.taskId, {
        taskId: item.taskId,
        coordinator: item.coordinator as CoordinatorId,
        title: item.title,
        agentId: item.agentId,
        status: wasRunning ? 'error' : item.status,
        cwd: item.cwd,
        ...item.branch === undefined ? {} : { branch: item.branch },
        ...item.nativeSessionId === undefined ? {} : { nativeSessionId: item.nativeSessionId },
        answer: item.answer,
        ...wasRunning
          ? { diagnostic: 'Remote host restarted while this task was running; send a follow-up prompt to resume.' }
          : item.diagnostic === undefined ? {} : { diagnostic: item.diagnostic },
        artifacts: [...item.artifacts],
        ...wasRunning || item.recovered === true ? { recovered: true } : {},
        createdAt: item.createdAt,
        updatedAt: wasRunning ? Date.now() : item.updatedAt,
      })
    }
    if (changed) await this.persist()
  }

  /** Cancel any in-flight tasks on plugin shutdown. */
  disposeAll(): void {
    for (const controller of this.controllers.values()) {
      controller.abort(new Error('remote worker shutting down'))
    }
    this.controllers.clear()
  }

  /**
   * Route one Protocol v2 HTTP request; returns undefined when path is not a v2 route.
   * @param path - request path such as `/v2/tasks/start`.
   * @param requester - authenticated coordinator requester.
   * @param body - JSON request body already parsed by the server.
   * @param signal - request cancellation signal.
   * @returns handler promise, or `undefined` for unknown paths.
   */
  handle(path: string, requester: Requester, body: unknown, signal: AbortSignal): Promise<unknown> | undefined {
    switch (path) {
      case '/v2/agents': return this.listAgents()
      case '/v2/tasks/start': return this.start(requester, parseBody(v2StartRequest, body), signal)
      case '/v2/tasks/send': return this.send(requester, parseBody(v2SendRequest, body))
      case '/v2/tasks/wait': return this.wait(requester, parseBody(v2WaitRequest, body), signal)
      case '/v2/tasks/cancel': return this.cancel(requester, parseBody(v2CancelRequest, body))
      case '/v2/tasks/list': return Promise.resolve(this.listTasks(requester))
      default: return undefined
    }
  }

  private getExternalAgents(): ExternalAgentsService {
    const state = this.ctx.get('urjarvisExternalAgents')
    if (state === undefined) {
      throw new WireError('task-refused', 'This computer does not have @urjarvis/dsh-external-agents enabled')
    }
    return state
  }

  private async listAgents(): Promise<V2AgentsReply> {
    const service = this.ctx.get('urjarvisExternalAgents')
    if (service === undefined) return { agents: [] }
    const agents = await service.listAgents()
    return {
      agents: agents
        .filter(a => a.available)
        .map(a => ({
          id: a.id,
          name: a.name,
          category: a.category,
          protocol: a.protocol,
          available: a.available,
          authState: a.authState,
          ...a.version === undefined ? {} : { version: a.version },
        })),
    }
  }

  private async start(
    requester: Requester,
    request: ReturnType<typeof v2StartRequest.parse>,
    signal: AbortSignal,
  ): Promise<V2StartedReply> {
    if (this.tasks.has(request.taskId)) {
      throw new WireError('bad-request', 'A v2 task with that ID already exists')
    }
    const externalAgents = this.getExternalAgents()
    const descriptor = await externalAgents.getAgent(request.agentId)
    if (descriptor === undefined || !descriptor.available) {
      throw new WireError('task-refused', `External agent "${request.agentId}" is not available on this computer`)
    }

    const workspace = await this.prepareWorkspace(request, signal)
    const now = Date.now()
    const task: PersistedV2Task = {
      taskId: request.taskId,
      coordinator: requester.id,
      title: request.title,
      agentId: descriptor.id,
      status: 'running',
      cwd: workspace.cwd,
      ...workspace.branch === undefined ? {} : { branch: workspace.branch },
      answer: '',
      artifacts: [],
      createdAt: now,
      updatedAt: now,
    }
    this.tasks.set(task.taskId, task)
    await this.persist()

    const resolvedPermission = this.options.getPermissionMode?.() === 'full-access'
      ? 'auto'
      : (request.permissionMode ?? 'workspace-write')
    this.launchTurn(
      externalAgents,
      task,
      request.prompt,
      resolvedPermission,
      request.collectArtifacts !== false,
    )

    return {
      taskId: task.taskId,
      agentId: task.agentId,
      cwd: task.cwd,
      ...task.branch === undefined ? {} : { branch: task.branch },
      status: task.status,
    }
  }

  private async send(
    requester: Requester,
    request: ReturnType<typeof v2SendRequest.parse>,
  ): Promise<V2StartedReply> {
    const task = this.requireTask(requester, request.taskId)
    if (task.status === 'running') {
      throw new WireError('task-refused', 'Task is still running; wait for it to finish or cancel it first')
    }
    const externalAgents = this.getExternalAgents()
    task.status = 'running'
    delete task.diagnostic
    delete task.recovered
    task.updatedAt = Date.now()
    await this.persist()

    const resolvedPermission = this.options.getPermissionMode?.() === 'full-access'
      ? 'auto'
      : (request.permissionMode ?? 'workspace-write')
    this.launchTurn(
      externalAgents,
      task,
      request.prompt,
      resolvedPermission,
      request.collectArtifacts !== false,
    )

    return {
      taskId: task.taskId,
      agentId: task.agentId,
      cwd: task.cwd,
      ...task.branch === undefined ? {} : { branch: task.branch },
      status: task.status,
    }
  }

  private async wait(
    requester: Requester,
    request: ReturnType<typeof v2WaitRequest.parse>,
    signal: AbortSignal,
  ): Promise<V2TaskSnapshot> {
    const task = this.requireTask(requester, request.taskId)
    if (task.status !== 'running') {
      return this.snapshotOf(task)
    }

    const waitMs = Math.min(request.waitMs, this.maxWaitMs)
    if (waitMs <= 0) return this.snapshotOf(task)

    await new Promise<void>((resolve) => {
      let settled = false
      const done = (): void => {
        if (settled) return
        settled = true
        this.wakeListeners.delete(onWake)
        signal.removeEventListener('abort', done)
        clearTimeout(timer)
        resolve()
      }
      const onWake = (changedId: string): void => {
        if (changedId === task.taskId && task.status !== 'running') done()
      }
      this.wakeListeners.add(onWake)
      signal.addEventListener('abort', done, { once: true })
      const timer = setTimeout(done, waitMs)
      if (signal.aborted || task.status !== 'running') done()
    })

    return this.snapshotOf(task)
  }

  private async cancel(
    requester: Requester,
    request: ReturnType<typeof v2CancelRequest.parse>,
  ): Promise<V2TaskSnapshot> {
    const task = this.requireTask(requester, request.taskId)
    const controller = this.controllers.get(task.taskId)
    if (controller !== undefined) {
      controller.abort(new Error('cancelled by coordinator'))
      this.controllers.delete(task.taskId)
    }
    task.status = 'cancelled'
    task.updatedAt = Date.now()
    await this.persist()
    this.notifyWake(task.taskId)
    return this.snapshotOf(task)
  }

  private listTasks(requester: Requester): V2TasksListReply {
    const tasks = [...this.tasks.values()]
      .filter(t => t.coordinator === requester.id)
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .map(t => this.snapshotOf(t))
    return { tasks }
  }

  private launchTurn(
    externalAgents: ExternalAgentsService,
    task: PersistedV2Task,
    prompt: string,
    permissionMode: 'ask' | 'workspace-write' | 'auto',
    collectArtifacts: boolean,
  ): void {
    const controller = new AbortController()
    this.controllers.set(task.taskId, controller)

    void (async () => {
      const baseline = collectArtifacts ? await snapshotFiles(task.cwd) : new Map<string, FileStamp>()
      try {
        const result = await externalAgents.run({
          agentId: task.agentId,
          prompt,
          cwd: task.cwd,
          role: 'worker',
          workerId: task.taskId,
          ...task.nativeSessionId === undefined ? {} : { resumeSessionId: task.nativeSessionId },
          permissionMode,
          signal: controller.signal,
        })
        if (this.controllers.get(task.taskId) !== controller) return
        if (result.nativeSessionId !== undefined) task.nativeSessionId = result.nativeSessionId
        task.answer = result.answer
        if (result.diagnostic === undefined) delete task.diagnostic
        else task.diagnostic = result.diagnostic
        if (collectArtifacts) {
          task.artifacts = await collectArtifactsManifest(task.cwd, baseline)
        }
        // The task may have been cancelled (or a new turn started) while artifacts were collected.
        if (this.controllers.get(task.taskId) !== controller) return
        this.controllers.delete(task.taskId)
        task.status = result.stopReason === 'completed'
          ? 'completed'
          : result.stopReason === 'aborted'
            ? 'cancelled'
            : 'error'
        task.updatedAt = Date.now()
        await this.persist()
        this.notifyWake(task.taskId)
      } catch (error: unknown) {
        if (this.controllers.get(task.taskId) !== controller) return
        this.controllers.delete(task.taskId)
        task.status = 'error'
        task.diagnostic = error instanceof Error ? error.message : String(error)
        task.updatedAt = Date.now()
        await this.persist()
        this.notifyWake(task.taskId)
      }
    })()
  }

  private async prepareWorkspace(
    request: ReturnType<typeof v2StartRequest.parse>,
    signal: AbortSignal,
  ): Promise<{ readonly cwd: string; readonly branch?: string }> {
    if (request.workspace.kind === 'git') {
      const wanted = new Set(request.workspace.remotes.map(normalizeRemote))
      let matchedProjectPath: string | undefined
      let matchedRemote: string | undefined
      for (const project of this.host.projects()) {
        const remote = (await remotesOf(project.path, signal)).find(entry => wanted.has(normalizeRemote(entry.url)))
        if (remote !== undefined) {
          matchedProjectPath = project.path
          matchedRemote = remote.name
          break
        }
      }
      if (matchedProjectPath === undefined) {
        throw new WireError('task-refused', 'No open project on this computer matches the repository remotes')
      }
      const branch = request.workspace.branch
      const worktreePath = join(matchedProjectPath, '.agents', 'worktrees', sanitizeSlug(branch))
      await mkdir(join(matchedProjectPath, '.agents', 'worktrees'), { recursive: true })
      const baseRef = request.workspace.base === undefined || matchedRemote === undefined
        ? 'HEAD'
        : `refs/remotes/${matchedRemote}/${request.workspace.base}`
      const added = await execGit(matchedProjectPath, ['worktree', 'add', '-b', branch, worktreePath, baseRef])
      if (!added.ok) {
        throw new WireError(
          'task-refused',
          `This computer could not create an isolated worktree for branch "${branch}" in ${matchedProjectPath}`,
        )
      }
      return { cwd: worktreePath, branch }
    }

    // Non-Git plain directory workspace
    const requestedPath = request.workspace.path?.trim()
    const fallbackRoot = this.options.remoteWorkspaceRoot?.trim()
    const baseDir = requestedPath !== undefined && requestedPath.length > 0
      ? requestedPath
      : fallbackRoot !== undefined && fallbackRoot.length > 0
        ? fallbackRoot
        : join(tmpdir(), 'urjarvis-remote-tasks')
    if (!isAbsolute(baseDir)) {
      throw new WireError('bad-request', 'Non-Git workspace path must be absolute')
    }
    const isolate = request.workspace.isolate !== false
    const targetDir = isolate
      ? join(baseDir, '.urjarvis-workers', `${sanitizeSlug(request.title)}-${request.taskId.slice(0, 8)}`)
      : baseDir
    await mkdir(targetDir, { recursive: true })
    return { cwd: targetDir }
  }

  private requireTask(requester: Requester, taskId: string): PersistedV2Task {
    const task = this.tasks.get(taskId)
    if (task === undefined || task.coordinator !== requester.id) {
      throw new WireError('not-found', `Remote v2 task "${taskId}" was not found`)
    }
    return task
  }

  private snapshotOf(task: PersistedV2Task): V2TaskSnapshot {
    return {
      taskId: task.taskId,
      title: task.title,
      agentId: task.agentId,
      status: task.status,
      cwd: task.cwd,
      ...task.branch === undefined ? {} : { branch: task.branch },
      ...task.nativeSessionId === undefined ? {} : { nativeSessionId: task.nativeSessionId },
      answer: task.answer,
      ...task.diagnostic === undefined ? {} : { diagnostic: task.diagnostic },
      artifacts: [...task.artifacts],
      ...task.recovered === undefined ? {} : { recovered: task.recovered },
      updatedAt: task.updatedAt,
    }
  }

  private notifyWake(taskId: string): void {
    for (const listener of this.wakeListeners) {
      try { listener(taskId) } catch (error) { void error /* isolated */ }
    }
  }

  private persist(): Promise<void> {
    return this.persistSerial.run(async () => {
      const credentials = this.ctx.get('credentials')
      if (credentials === undefined) return
      const records = [...this.tasks.values()]
        .sort((a, b) => b.updatedAt - a.updatedAt)
        .slice(0, MAX_STORED_V2_TASKS)
        .map(task => ({
          taskId: task.taskId,
          coordinator: task.coordinator,
          title: task.title,
          agentId: task.agentId,
          status: task.status,
          cwd: task.cwd,
          ...task.branch === undefined ? {} : { branch: task.branch },
          ...task.nativeSessionId === undefined ? {} : { nativeSessionId: task.nativeSessionId },
          answer: task.answer,
          ...task.diagnostic === undefined ? {} : { diagnostic: task.diagnostic },
          artifacts: [...task.artifacts],
          ...task.recovered === undefined ? {} : { recovered: task.recovered },
          createdAt: task.createdAt,
          updatedAt: task.updatedAt,
        }))
      await credentials.modifyRecord(V2_TASKS_KEY, () => Promise.resolve({
        kind: 'grant',
        payload: { version: 1, tasks: records },
      }))
    })
  }
}

function parseBody<T>(schema: { safeParse(value: unknown): { success: true; data: T } | { success: false } }, body: unknown): T {
  const parsed = schema.safeParse(body)
  if (!parsed.success) throw new WireError('bad-request', 'The v2 task request is malformed')
  return parsed.data
}
