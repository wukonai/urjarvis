/**
 * The tasks a worker runs for its paired computers. A task names the repository by the remote URLs of the sender's
 * checkout; the worker runs it in the first open project with one of those remotes, in a new Session and worktree.
 * The task's Session borrows the sender's model, which the sender names with each start and follow-up. The worker keeps
 * its tasks in memory, so a restart ends the sender's view of them; their Sessions stay.
 */

import { basename, isAbsolute, join } from 'node:path'
import type { SessionId } from '@deepseek-ai/dsh-session'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { ReasoningEffortId } from '@deepseek-ai/dsh-llm'
import type { WorkerApprovalRelay } from './approval-relay.ts'
import { normalizeRemote, remotesOf, summarizeBranch } from './git.ts'
import type { BorrowedModels } from './model-borrow.ts'
import type { LentModel } from './model-wire.ts'
import type { Project, TaskHost } from './session-host.ts'
import { cancelRequest, sendRequest, startRequest, waitRequest } from './task-wire.ts'
import type { StartedReply, WaitReply } from './task-wire.ts'
import type { CoordinatorId, RemotePermissionMode } from './types.ts'
import type { WorkerTasksV2 } from './v2-tasks.ts'
import { WireError } from './wire.ts'

/** A running or ended task. */
interface Task {
  readonly mode: 'git' | 'direct'
  readonly coordinator: CoordinatorId
  readonly sessionId: SessionId
  readonly project: string
  readonly path: string
  readonly branch: string
  readonly baseCommit: string
  readonly remote: string
  /** Task display title for approval prompts. */
  readonly title: string
  /** Last event sequence before the latest message; the answer comes after it. */
  afterSeq: number
}

/** Optional task-execution callbacks for permissions, peer workspaces, and approval relay. */
export interface WorkerTasksOptions {
  readonly getPermissionMode?: () => RemotePermissionMode
  readonly remoteWorkspaceRoot?: string
  readonly approvalRelay?: WorkerApprovalRelay
}

/** The computer a request comes from. */
export interface Requester {
  readonly id: CoordinatorId
  readonly name: string
}

/**
 * The first message of a task in the worker's Session.
 * @param sender - name of the computer that sent the task.
 * @param branch - the task's branch.
 * @param remote - the remote to push the branch to.
 * @param task - the task as the sender wrote it.
 * @returns the message.
 */
export function remoteTaskPrompt(sender: string, branch: string, remote: string, task: string): string {
  return [
    `This task comes from ${sender}, another computer of the same user. You work in your own Git worktree on branch ${branch}.`,
    `Commit your changes on ${branch}, then push it with \`git push -u ${remote} ${branch}\`; do not merge or switch branches.`,
    'End with a short summary of what you changed.',
    '',
    task,
  ].join('\n')
}

/**
 * The first message of a direct non-Git task in the worker's Session.
 * @param sender - name of the computer that sent the task.
 * @param workspacePath - open workspace directory on this computer.
 * @param task - the task as the sender wrote it.
 * @param requestedDirectory - optional target directory requested by the sender.
 * @returns the message.
 */
export function remoteDirectTaskPrompt(
  sender: string, workspacePath: string, task: string, requestedDirectory?: string,
): string {
  const scopeNote = requestedDirectory !== undefined && requestedDirectory.trim() !== '' && requestedDirectory.trim() !== workspacePath
    ? `Target directory requested by sender: ${requestedDirectory.trim()} (your session starts in workspace ${workspacePath}).`
    : `You work directly in workspace ${workspacePath} on this computer (no Git worktree or git push is needed).`
  return [
    `This task comes from ${sender}, another computer of the same user.`,
    scopeNote,
    'End with a clear summary of what you checked, ran, or changed.',
    '',
    task,
  ].join('\n')
}

/** Tasks of one worker. */
export class WorkerTasks {
  private readonly tasks = new Map<string, Task>()
  private readonly starting = new Set<string>()

  /**
   * @param host - how tasks run.
   * @param maxWaitMs - longest wait one request may hold.
   * @param models - the models paired computers lend.
   */
  constructor(
    private readonly host: TaskHost,
    private readonly maxWaitMs: number,
    private readonly models: BorrowedModels,
    private readonly v2?: WorkerTasksV2,
    private readonly options: WorkerTasksOptions = {},
  ) {}

  /**
   * Forget an unpaired computer's models and pending approvals; its tasks' Sessions stay.
   * @param id - the computer.
   */
  forget(id: CoordinatorId): void {
    this.models.forget(id)
    this.options.approvalRelay?.forget(id)
  }

  /**
   * Serve one task request.
   * @param path - request path.
   * @param requester - the paired computer.
   * @param body - parsed JSON body.
   * @param signal - ends when the sender stops waiting.
   * @returns the reply, or undefined when the path is neither a task nor a model request.
   */
  handle(path: string, requester: Requester, body: unknown, signal: AbortSignal): Promise<unknown> | undefined {
    switch (path) {
      case '/v1/tasks/start': return this.start(requester, parse(startRequest, body), signal)
      case '/v1/tasks/send': return this.send(requester, parse(sendRequest, body), signal)
      case '/v1/tasks/wait': return this.wait(requester, parse(waitRequest, body), signal)
      case '/v1/tasks/cancel': {
        const task = this.task(requester, parse(cancelRequest, body).taskId)
        this.options.approvalRelay?.unregisterSession(task.sessionId)
        this.host.cancel(task.sessionId)
        return Promise.resolve({})
      }
      default: {
        const approvalReply = this.options.approvalRelay?.handle(path, requester, body, signal)
        if (approvalReply !== undefined) return approvalReply
        const v2Reply = this.v2?.handle(path, requester, body, signal)
        if (v2Reply !== undefined) return v2Reply
        return this.models.handle(path, requester, body, signal)
      }
    }
  }

  private async start(
    requester: Requester, request: ReturnType<typeof startRequest.parse>, signal: AbortSignal,
  ): Promise<StartedReply> {
    const { taskId } = request
    if (this.tasks.has(taskId) || this.starting.has(taskId)) throw new WireError('bad-request', 'A task with that ID exists')
    this.starting.add(taskId)
    try {
      const match = request.directory === undefined && request.remotes.length > 0
        ? await this.project(request.remotes, signal)
        : undefined
      const permissionMode = this.options.getPermissionMode?.() ?? 'workspace-write'
      if (match !== undefined) {
        const { project, remote } = match
        const from = request.base === undefined ? undefined : `refs/remotes/${remote}/${request.base}`
        const branchName = request.branch === '' ? `remote-${taskId.slice(0, 8)}` : request.branch
        const started = await this.host.start(project, request.title, branchName, from, signal).catch((error: unknown) => {
          if (error instanceof WireError) throw error
          throw new WireError('task-refused', `The task could not start: ${String(error)}`)
        })
        await this.host.setPermission?.(started.sessionId, permissionMode)
        this.options.approvalRelay?.registerSession(started.sessionId, {
          coordinator: requester.id,
          taskId,
          taskTitle: request.title,
        })
        await this.borrow(requester, started.sessionId, request.model)
        const afterSeq = await this.host.cursor(started.sessionId, signal)
        await this.host.prompt(started.sessionId, remoteTaskPrompt(requester.name, started.branch, remote, request.prompt), signal)
        this.tasks.set(taskId, {
          mode: 'git', coordinator: requester.id, sessionId: started.sessionId, project: project.title, path: started.path,
          branch: started.branch, baseCommit: started.baseCommit, remote, title: request.title, afterSeq,
        })
        return { project: project.title, branch: started.branch, remote }
      }

      if (request.remotes.length > 0 && request.base !== undefined) {
        throw new WireError('task-refused', 'No project open on this computer has the repository; open it in URJARVIS there first')
      }

      const directProject = await this.resolveDirectProject(request.directory, request.workspaceName)
      if (directProject === undefined) {
        throw new WireError('task-refused', 'No workspace is open on this computer; open a workspace in URJARVIS there first')
      }
      const started = await this.host.startDirect(directProject, request.title, signal).catch((error: unknown) => {
        if (error instanceof WireError) throw error
        throw new WireError('task-refused', `The task could not start: ${String(error)}`)
      })
      await this.host.setPermission?.(started.sessionId, permissionMode)
      this.options.approvalRelay?.registerSession(started.sessionId, {
        coordinator: requester.id,
        taskId,
        taskTitle: request.title,
      })
      await this.borrow(requester, started.sessionId, request.model)
      const afterSeq = await this.host.cursor(started.sessionId, signal)
      await this.host.prompt(
        started.sessionId,
        remoteDirectTaskPrompt(requester.name, started.path, request.prompt, request.directory),
        signal,
      )
      this.tasks.set(taskId, {
        mode: 'direct', coordinator: requester.id, sessionId: started.sessionId, project: directProject.title, path: started.path,
        branch: '', baseCommit: '', remote: '', title: request.title, afterSeq,
      })
      return { project: directProject.title, branch: '', remote: '' }
    } finally {
      this.starting.delete(taskId)
    }
  }

  private async send(
    requester: Requester, request: ReturnType<typeof sendRequest.parse>, signal: AbortSignal,
  ): Promise<StartedReply> {
    const task = this.task(requester, request.taskId)
    const state = await this.host.wait(task.sessionId, task.afterSeq, 0, signal)
    if (state.kind !== 'idle') throw new WireError('task-refused', 'The task is still running; wait for it to end or stop it first')
    this.options.approvalRelay?.registerSession(task.sessionId, {
      coordinator: requester.id,
      taskId: request.taskId,
      taskTitle: task.title,
    })
    await this.borrow(requester, task.sessionId, request.model)
    const afterSeq = await this.host.cursor(task.sessionId, signal)
    await this.host.prompt(task.sessionId, request.prompt, signal)
    task.afterSeq = afterSeq
    return { project: task.project, branch: task.branch, remote: task.remote }
  }

  private async wait(requester: Requester, request: ReturnType<typeof waitRequest.parse>, signal: AbortSignal): Promise<WaitReply> {
    const task = this.task(requester, request.taskId)
    const state = await this.host.wait(task.sessionId, task.afterSeq, Math.min(request.waitMs, this.maxWaitMs), signal)
    switch (state.kind) {
      case 'running': return { state: 'running' }
      case 'needs-input': return { state: 'needs-input' }
      case 'idle': {
        this.options.approvalRelay?.unregisterSession(task.sessionId)
        const summary = task.mode === 'git'
          ? await summarizeBranch(task.path, task.baseCommit, task.remote, task.branch, signal)
          : { commits: '', diffStat: '', uncommitted: '', pushed: false }
        return { state: 'finished', answer: state.answer, ...summary }
      }
    }
  }

  /** Make the sender's model the Session's model. */
  private async borrow(requester: Requester, sessionId: SessionId, model: LentModel): Promise<void> {
    const provider = this.models.lend(requester, model)
    await this.host.selectModel(sessionId, {
      provider, model: model.id,
      ...model.reasoningEffort === undefined ? {} : { reasoningEffort: brandString<ReasoningEffortId>(model.reasoningEffort) },
    })
  }

  private task(requester: Requester, taskId: string): Task {
    const task = this.tasks.get(taskId)
    if (task?.coordinator !== requester.id) {
      throw new WireError('not-found', 'This computer has no such task; it may have restarted since the task started')
    }
    return task
  }

  private async resolveDirectProject(directory?: string, workspaceName?: string): Promise<Project | undefined> {
    const projects = this.host.projects()
    const target = directory?.trim()
    let peerCandidate: string | undefined

    if (target !== undefined && target !== '') {
      const normalized = normalizeComparablePath(target)
      const matched = projects.find(
        entry => normalizeComparablePath(entry.path) === normalized
          || entry.title.trim().toLowerCase() === target.toLowerCase(),
      )
      if (matched !== undefined) return matched
      if (isAbsolute(target) && this.host.ensureWorkspace !== undefined) {
        return await this.createPeerWorkspace(target, basename(target) || target)
      }
      peerCandidate = sanitizePeerTitle(target)
    } else if (workspaceName !== undefined && workspaceName.trim() !== '') {
      peerCandidate = sanitizePeerTitle(workspaceName)
    }

    if (peerCandidate !== undefined) {
      const peerLower = peerCandidate.toLowerCase()
      const matchedPeer = projects.find(
        entry => entry.title.trim().toLowerCase() === peerLower
          || basename(entry.path).toLowerCase() === peerLower,
      )
      if (matchedPeer !== undefined) return matchedPeer
      const root = this.options.remoteWorkspaceRoot?.trim()
      if (this.host.ensureWorkspace !== undefined && root !== undefined && root !== '') {
        return await this.createPeerWorkspace(join(root, peerCandidate), peerCandidate)
      }
    }

    return projects[0]
  }

  private async createPeerWorkspace(dirPath: string, title: string): Promise<Project> {
    if (this.host.ensureWorkspace === undefined) {
      throw new WireError('task-refused', 'This computer cannot create a peer workspace automatically')
    }
    try {
      return await this.host.ensureWorkspace(dirPath, title)
    } catch (error: unknown) {
      throw new WireError('task-refused', `Failed to prepare peer workspace "${dirPath}": ${String(error)}`)
    }
  }

  private async project(
    remotes: readonly string[], signal: AbortSignal,
  ): Promise<{ readonly project: Project; readonly remote: string } | undefined> {
    const wanted = new Set(remotes)
    for (const project of this.host.projects()) {
      const remote = (await remotesOf(project.path, signal)).find(entry => wanted.has(normalizeRemote(entry.url)))
      if (remote !== undefined) return { project, remote: remote.name }
    }
    return undefined
  }
}

function parse<T>(schema: { safeParse(value: unknown): { success: true; data: T } | { success: false } }, body: unknown): T {
  const parsed = schema.safeParse(body)
  if (!parsed.success) throw new WireError('bad-request', 'The task request is malformed')
  return parsed.data
}

function normalizeComparablePath(value: string): string {
  return value.replaceAll('\\', '/').replace(/\/+$/, '').toLowerCase()
}

function sanitizePeerTitle(raw: string): string | undefined {
  const trimmed = raw.trim()
  if (trimmed === '' || trimmed === '.' || trimmed === '..') return undefined
  const cleaned = trimmed
    .replace(/[<>:"/\\|?*\u0000-\u001f]+/g, '-')
    .replace(/^\.+/, '')
    .trim()
    .slice(0, 80)
  if (cleaned === '' || cleaned === '.' || cleaned === '..') return undefined
  return cleaned
}
