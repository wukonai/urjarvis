/**
 * Multi-turn resumable worker manager, event-driven wake-up queue, worker escalation hub,
 * Git worktree / non-Git directory isolation, and persistent Task DAG board.
 */

import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import { credentialKey } from '@deepseek-ai/dsh-credentials'
import type { ExternalAgentsService } from '@urjarvis/dsh-external-agents'
import type { ExternalAgentProtocol, ExternalPermissionMode } from '@urjarvis/dsh-external-agents/types'
import { z } from 'zod'
import type {
  CreateOrchestratorTaskRequest,
  OrchestratorTaskStatus,
  OrchestratorTaskView,
  OrchestratorWorkerStatus,
  OrchestratorWorkerView,
  SpawnWorkerRequest,
  UpdateOrchestratorTaskRequest,
  WaitWorkersResult,
  WorkerQuestionView,
} from './types.ts'

const TASKS_KEY = credentialKey('urjarvis-orchestrator', 'tasks')
const MAX_TASKS = 256

interface MutableWorker {
  readonly workerId: string
  readonly name: string
  readonly agentId: string
  readonly protocol: ExternalAgentProtocol
  status: OrchestratorWorkerStatus
  readonly cwd: string
  readonly branch?: string
  readonly worktreePath?: string
  nativeSessionId?: string
  readonly taskId?: string
  lastSummary?: string
  diagnostic?: string
  pendingQuestion?: PendingQuestionInternal
  turnCount: number
  readonly createdAt: number
  updatedAt: number
  abortController?: AbortController
}

interface PendingQuestionInternal {
  readonly view: WorkerQuestionView
  readonly resolve: (answer: string) => void
  readonly reject: (error: Error) => void
}

interface StoredTask {
  readonly id: string
  readonly title: string
  readonly description?: string
  status: OrchestratorTaskStatus
  assignee?: string
  blockedBy: readonly string[]
  writeScopes: readonly string[]
  summary?: string
  readonly createdAt: number
  updatedAt: number
}

const storedTaskSchema = z.object({
  id: z.string().min(1),
  title: z.string().min(1),
  description: z.string().optional(),
  status: z.enum(['pending', 'in_progress', 'completed', 'cancelled']),
  assignee: z.string().optional(),
  blockedBy: z.array(z.string()).default([]),
  writeScopes: z.array(z.string()).default([]),
  summary: z.string().optional(),
  createdAt: z.number().int().nonnegative(),
  updatedAt: z.number().int().nonnegative(),
})

const tasksRecordSchema = z.object({
  version: z.literal(1),
  tasks: z.array(storedTaskSchema).max(MAX_TASKS),
})

function execGit(cwd: string, args: readonly string[]): Promise<{ readonly ok: boolean; readonly stdout: string }> {
  return new Promise((resolve) => {
    execFile('git', [...args], { cwd, timeout: 15_000, windowsHide: true }, (error, stdout) => {
      resolve({ ok: error === null, stdout: stdout.trim() })
    })
  })
}

function sanitizeSlug(raw: string): string {
  const cleaned = raw.toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '')
  return cleaned.length > 0 ? cleaned.slice(0, 40) : `w-${randomUUID().slice(0, 8)}`
}

/**
 * Coordinates background local external-agent workers, multi-turn resume, event-driven wake-ups,
 * worker questions/permission escalations, and a shared Task DAG board.
 */
export class OrchestratorWorkerManager {
  private readonly workers = new Map<string, MutableWorker>()
  private readonly tasks = new Map<string, StoredTask>()
  private readonly wakeListeners = new Set<(workerId: string) => void>()
  private readonly changeListeners = new Set<() => void>()
  private tasksLoaded = false
  private taskCounter = 0

  constructor(
    private readonly ctx: Context,
    private readonly externalAgents: ExternalAgentsService,
    private readonly branchPrefix = 'jarvis-worker-',
  ) {}

  /**
   * Subscribe to any worker or task state mutation; returns an unsubscribe callback.
   * @param listener - callback invoked after each mutation.
   * @returns disposer that unsubscribes the listener.
   */
  onChange(listener: () => void): () => void {
    this.changeListeners.add(listener)
    return () => { this.changeListeners.delete(listener) }
  }

  /** Restore persisted worker mappings and tasks on startup. */
  async restore(): Promise<void> {
    await this.ensureTasksLoaded()
    const sessions = await this.externalAgents.listSessions()
    for (const mapping of sessions) {
      if (mapping.role !== 'worker' || this.workers.has(mapping.id)) continue
      const status: OrchestratorWorkerStatus = mapping.status === 'running' ? 'idle' : mapping.status
      this.workers.set(mapping.id, {
        workerId: mapping.id,
        name: mapping.title ?? mapping.id,
        agentId: mapping.agentId,
        protocol: mapping.protocol,
        status,
        cwd: mapping.cwd,
        ...mapping.branch === undefined ? {} : { branch: mapping.branch },
        ...mapping.worktreePath === undefined ? {} : { worktreePath: mapping.worktreePath },
        ...mapping.nativeSessionId === undefined ? {} : { nativeSessionId: mapping.nativeSessionId },
        ...mapping.lastSummary === undefined ? {} : { lastSummary: mapping.lastSummary },
        turnCount: 1,
        createdAt: mapping.createdAt,
        updatedAt: mapping.updatedAt,
      })
    }
  }

  /**
   * List all known orchestrated workers, newest first.
   * @returns read-only worker views ordered by update time.
   */
  listWorkers(): OrchestratorWorkerView[] {
    return [...this.workers.values()]
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .map(w => this.toWorkerView(w))
  }

  /**
   * Inspect one worker by id.
   * @param workerId - worker identifier.
   * @returns matching worker view, or `undefined` when absent.
   */
  getWorker(workerId: string): OrchestratorWorkerView | undefined {
    const worker = this.workers.get(workerId)
    return worker === undefined ? undefined : this.toWorkerView(worker)
  }

  /**
   * List all currently unanswered worker questions / permission escalations.
   * @returns pending question views ordered by creation time.
   */
  listPendingQuestions(): WorkerQuestionView[] {
    const result: WorkerQuestionView[] = []
    for (const worker of this.workers.values()) {
      if (worker.pendingQuestion !== undefined) {
        result.push(worker.pendingQuestion.view)
      }
    }
    return result.sort((a, b) => a.createdAt - b.createdAt)
  }

  /**
   * Spawn a new background external-agent worker, creating an isolated Git worktree
   * (or non-Git task subdirectory) when `isolate !== false`.
   * @param request - agent id, prompt, cwd, and optional isolation/task options.
   * @returns initial view of the spawned worker.
   */
  async spawnWorker(request: SpawnWorkerRequest): Promise<OrchestratorWorkerView> {
    const descriptor = await this.externalAgents.getAgent(request.agentId)
    if (descriptor === undefined || !descriptor.available) {
      throw new Error(`external agent "${request.agentId}" is not available on this computer`)
    }
    if (request.taskId !== undefined) {
      await this.ensureTasksLoaded()
      if (!this.tasks.has(request.taskId)) {
        throw new Error(`unknown task "${request.taskId}"`)
      }
    }

    const workerId = `wrk_${randomUUID().slice(0, 12)}`
    const slug = sanitizeSlug(request.name ?? `${request.agentId}-${workerId.slice(-6)}`)
    const isolate = request.isolate !== false
    const workspace = isolate
      ? await this.prepareIsolatedWorkspace(request.cwd, slug)
      : { cwd: request.cwd }

    const now = Date.now()
    const worker: MutableWorker = {
      workerId,
      name: request.name ?? slug,
      agentId: descriptor.id,
      protocol: descriptor.protocol,
      status: 'running',
      cwd: workspace.cwd,
      ...workspace.branch === undefined ? {} : { branch: workspace.branch },
      ...workspace.worktreePath === undefined ? {} : { worktreePath: workspace.worktreePath },
      ...request.taskId === undefined ? {} : { taskId: request.taskId },
      turnCount: 0,
      createdAt: now,
      updatedAt: now,
    }
    this.workers.set(workerId, worker)

    if (request.taskId !== undefined) {
      await this.updateTask({ taskId: request.taskId, status: 'in_progress', assignee: workerId }).catch(() => {})
    }

    this.launchTurn(worker, request.prompt, request.permissionMode ?? 'workspace-write', request.timeoutMs)
    return this.toWorkerView(worker)
  }

  /**
   * Send a follow-up prompt to an existing worker, resuming its `nativeSessionId`.
   * @param workerId - target worker identifier.
   * @param prompt - follow-up prompt text.
   * @param options - optional permission mode and timeout override.
   * @returns worker view after the turn starts.
   */
  sendToWorker(
    workerId: string,
    prompt: string,
    options?: { readonly permissionMode?: ExternalPermissionMode; readonly timeoutMs?: number },
  ): Promise<OrchestratorWorkerView> {
    const worker = this.workers.get(workerId)
    if (worker === undefined) {
      throw new Error(`unknown worker "${workerId}"`)
    }
    if (worker.status === 'running' || worker.status === 'waiting_input') {
      throw new Error(`worker "${workerId}" is currently ${worker.status}; wait or answer its pending question first`)
    }
    this.launchTurn(worker, prompt, options?.permissionMode ?? 'workspace-write', options?.timeoutMs)
    return Promise.resolve(this.toWorkerView(worker))
  }

  /**
   * Cancel a running or waiting worker.
   * @param workerId - target worker identifier.
   * @returns worker view after cancellation.
   */
  cancelWorker(workerId: string): OrchestratorWorkerView {
    const worker = this.workers.get(workerId)
    if (worker === undefined) {
      throw new Error(`unknown worker "${workerId}"`)
    }
    if (worker.pendingQuestion !== undefined) {
      const pending = worker.pendingQuestion
      delete worker.pendingQuestion
      pending.reject(new Error('worker cancelled'))
    }
    worker.abortController?.abort(new Error('cancelled by coordinator'))
    delete worker.abortController
    worker.status = 'cancelled'
    worker.updatedAt = Date.now()
    void this.persistWorker(worker)
    this.notifyWake(workerId)
    return this.toWorkerView(worker)
  }

  /**
   * Event-driven async wait for one or more workers (no polling).
   * Wakes immediately if any target worker is already terminal or waiting on a question,
   * otherwise suspends until the next worker state transition or timeout.
   * @param workerIds - optional worker ids to watch; all workers when omitted.
   * @param timeoutMs - maximum wait duration in milliseconds.
   * @param signal - optional abort signal cancelling the wait.
   * @returns terminal worker views, pending questions, and whether the wait timed out.
   */
  async waitWorkers(
    workerIds?: readonly string[],
    timeoutMs: number = 300_000,
    signal?: AbortSignal,
  ): Promise<WaitWorkersResult> {
    const targetIds = workerIds !== undefined && workerIds.length > 0
      ? workerIds
      : [...this.workers.keys()]

    const snapshotForTargets = (): {
      readonly workers: OrchestratorWorkerView[]
      readonly pendingQuestions: WorkerQuestionView[]
      readonly hasReadyEvent: boolean
    } => {
      const views: OrchestratorWorkerView[] = []
      const questions: WorkerQuestionView[] = []
      let hasReadyEvent = false
      for (const id of targetIds) {
        const w = this.workers.get(id)
        if (w === undefined) continue
        views.push(this.toWorkerView(w))
        if (w.pendingQuestion !== undefined) {
          questions.push(w.pendingQuestion.view)
          hasReadyEvent = true
        } else if (w.status !== 'running') {
          hasReadyEvent = true
        }
      }
      return { workers: views, pendingQuestions: questions, hasReadyEvent }
    }

    const initial = snapshotForTargets()
    if (initial.workers.length === 0 || initial.hasReadyEvent) {
      return {
        wokenBy: 'immediate',
        workers: initial.workers,
        pendingQuestions: initial.pendingQuestions,
      }
    }

    const targetSet = new Set(targetIds)
    return await new Promise<WaitWorkersResult>((resolve) => {
      let settled = false
      const handle: { timer?: ReturnType<typeof setTimeout> } = {}
      const finish = (wokenBy: 'event' | 'timeout'): void => {
        if (settled) return
        settled = true
        this.wakeListeners.delete(onWake)
        clearTimeout(handle.timer)
        signal?.removeEventListener('abort', onAbort)
        const snap = snapshotForTargets()
        resolve({
          wokenBy,
          workers: snap.workers,
          pendingQuestions: snap.pendingQuestions,
        })
      }

      const onWake = (changedWorkerId: string): void => {
        if (!targetSet.has(changedWorkerId)) return
        const snap = snapshotForTargets()
        if (snap.hasReadyEvent) finish('event')
      }

      const onAbort = (): void => { finish('timeout') }
      this.wakeListeners.add(onWake)
      signal?.addEventListener('abort', onAbort, { once: true })
      handle.timer = setTimeout(() => { finish('timeout') }, Math.max(1, timeoutMs))
      if (signal?.aborted) finish('timeout')
    })
  }

  /**
   * Called by a worker (via MCP `ask_coordinator` or high-risk permission escalation) to pause
   * and wait for the coordinator or user to provide an answer.
   * @param workerId - worker asking the question.
   * @param prompt - question or escalation text.
   * @param options - optional kind, choices, and detail for the UI card.
   * @returns the coordinator's reply text.
   */
  askCoordinator(
    workerId: string,
    prompt: string,
    options?: { readonly kind?: 'question' | 'permission'; readonly choices?: readonly string[]; readonly detail?: string },
  ): Promise<string> {
    const worker = this.workers.get(workerId)
    if (worker === undefined) {
      return Promise.reject(new Error(`unknown worker "${workerId}"`))
    }
    if (worker.pendingQuestion !== undefined) {
      return Promise.reject(new Error(`worker "${workerId}" already has a pending question "${worker.pendingQuestion.view.questionId}"`))
    }

    const questionView: WorkerQuestionView = {
      questionId: `q_${randomUUID().slice(0, 10)}`,
      workerId,
      kind: options?.kind ?? 'question',
      prompt,
      ...options?.choices === undefined ? {} : { options: options.choices },
      ...options?.detail === undefined ? {} : { detail: options.detail },
      createdAt: Date.now(),
    }

    return new Promise<string>((resolve, reject) => {
      worker.pendingQuestion = { view: questionView, resolve, reject }
      worker.status = 'waiting_input'
      worker.updatedAt = Date.now()
      void this.persistWorker(worker)
      this.notifyWake(workerId)
    })
  }

  /**
   * Called by the coordinator (or human UI) to answer a worker's pending question or permission escalation.
   * @param workerId - worker holding the pending question.
   * @param answer - reply text or permission decision.
   * @param questionId - optional question id that must match the active one.
   * @returns worker view after resuming.
   */
  answerWorkerQuestion(workerId: string, answer: string, questionId?: string): OrchestratorWorkerView {
    const worker = this.workers.get(workerId)
    if (worker === undefined) {
      throw new Error(`unknown worker "${workerId}"`)
    }
    const pending = worker.pendingQuestion
    if (pending === undefined) {
      throw new Error(`worker "${workerId}" has no pending question`)
    }
    if (questionId !== undefined && pending.view.questionId !== questionId) {
      throw new Error(`questionId "${questionId}" does not match active question "${pending.view.questionId}"`)
    }
    delete worker.pendingQuestion
    worker.status = 'running'
    worker.updatedAt = Date.now()
    pending.resolve(answer)
    void this.persistWorker(worker)
    this.notifyChange()
    return this.toWorkerView(worker)
  }

  // ── Task DAG Board ────────────────────────────────────────────────────────────

  /**
   * List every task on the shared DAG board, oldest first.
   * @returns task views ordered by creation time.
   */
  async listTasks(): Promise<OrchestratorTaskView[]> {
    await this.ensureTasksLoaded()
    return [...this.tasks.values()]
      .sort((a, b) => a.createdAt - b.createdAt)
      .map(task => this.toTaskView(task))
  }

  /**
   * Create a task on the shared DAG board.
   * @param request - title, optional description, blockers, assignee, and write scopes.
   * @returns created task view.
   */
  async createTask(request: CreateOrchestratorTaskRequest): Promise<OrchestratorTaskView> {
    await this.ensureTasksLoaded()
    const title = request.title.trim()
    if (title.length === 0) throw new Error('task title must not be empty')
    const blockedBy = [...new Set(request.blockedBy ?? [])]
    for (const blockerId of blockedBy) {
      if (!this.tasks.has(blockerId)) {
        throw new Error(`blocker task "${blockerId}" does not exist`)
      }
    }
    const now = Date.now()
    const id = `task-${++this.taskCounter}-${randomUUID().slice(0, 6)}`
    const task: StoredTask = {
      id,
      title,
      ...request.description === undefined ? {} : { description: request.description },
      status: 'pending',
      ...request.assignee === undefined ? {} : { assignee: request.assignee },
      blockedBy,
      writeScopes: [...(request.writeScopes ?? [])],
      createdAt: now,
      updatedAt: now,
    }
    this.tasks.set(id, task)
    await this.persistTasks()
    this.notifyChange()
    return this.toTaskView(task)
  }

  /**
   * Update a task's status, assignment, blockers, summary, or write scopes.
   * @param request - task id plus fields to change.
   * @returns updated task view.
   */
  async updateTask(request: UpdateOrchestratorTaskRequest): Promise<OrchestratorTaskView> {
    await this.ensureTasksLoaded()
    const task = this.tasks.get(request.taskId)
    if (task === undefined) {
      throw new Error(`unknown task "${request.taskId}"`)
    }
    if (request.blockedBy !== undefined) {
      const nextBlockedBy = [...new Set(request.blockedBy)]
      for (const blockerId of nextBlockedBy) {
        if (blockerId === task.id) throw new Error('a task cannot block itself')
        if (!this.tasks.has(blockerId)) throw new Error(`blocker task "${blockerId}" does not exist`)
      }
      for (const blockerId of nextBlockedBy) {
        if (this.blockerReaches(blockerId, task.id)) {
          throw new Error(`task "${task.id}" cannot be blocked by "${blockerId}": that would create a dependency cycle`)
        }
      }
      task.blockedBy = nextBlockedBy
    }
    if (request.status === 'in_progress' || request.status === 'completed') {
      const unresolved = task.blockedBy.filter((blockerId) => {
        const blocker = this.tasks.get(blockerId)
        return blocker !== undefined && blocker.status !== 'completed'
      })
      if (unresolved.length > 0) {
        throw new Error(`task "${task.id}" is blocked by incomplete task(s): ${unresolved.join(', ')}`)
      }
    }
    if (request.status !== undefined) task.status = request.status
    if (request.assignee !== undefined) task.assignee = request.assignee
    if (request.summary !== undefined) task.summary = request.summary
    if (request.writeScopes !== undefined) task.writeScopes = [...request.writeScopes]
    task.updatedAt = Date.now()
    await this.persistTasks()
    this.notifyChange()
    return this.toTaskView(task)
  }

  /** Stop all live workers during plugin teardown. */
  disposeAll(): void {
    for (const worker of this.workers.values()) {
      if (worker.pendingQuestion !== undefined) {
        worker.pendingQuestion.reject(new Error('orchestrator shutting down'))
        delete worker.pendingQuestion
      }
      worker.abortController?.abort(new Error('orchestrator shutting down'))
    }
  }

  // ── Internals ─────────────────────────────────────────────────────────────────

  private launchTurn(
    worker: MutableWorker,
    prompt: string,
    permissionMode: ExternalPermissionMode,
    timeoutMs?: number,
  ): void {
    const abortController = new AbortController()
    worker.abortController = abortController
    worker.status = 'running'
    delete worker.diagnostic
    worker.turnCount += 1
    worker.updatedAt = Date.now()
    void this.persistWorker(worker)
    this.notifyChange()

    void this.externalAgents.run({
      agentId: worker.agentId,
      prompt,
      cwd: worker.cwd,
      role: 'worker',
      workerId: worker.workerId,
      ...worker.nativeSessionId === undefined ? {} : { resumeSessionId: worker.nativeSessionId },
      permissionMode,
      ...timeoutMs === undefined ? {} : { timeoutMs },
      signal: abortController.signal,
      onPermissionRequest: async (permReq) => {
        const reply = await this.askCoordinator(
          worker.workerId,
          `Permission requested (${permReq.toolKind}): ${permReq.title}`,
          {
            kind: 'permission',
            choices: ['allow', 'deny'],
            ...permReq.detail === undefined ? {} : { detail: permReq.detail },
          },
        )
        return reply.trim().toLowerCase().startsWith('allow') ? 'allow' : 'deny'
      },
    }).then(async (result) => {
      if (worker.abortController !== abortController) return
      if (result.nativeSessionId !== undefined) worker.nativeSessionId = result.nativeSessionId
      if (result.answer.length > 0) worker.lastSummary = result.answer.slice(0, 2_000)
      if (result.diagnostic === undefined) delete worker.diagnostic
      else worker.diagnostic = result.diagnostic
      worker.status = result.stopReason === 'completed'
        ? 'completed'
        : result.stopReason === 'aborted'
          ? 'cancelled'
          : 'error'
      worker.updatedAt = Date.now()
      await this.persistWorker(worker)
      if (worker.taskId !== undefined && result.stopReason === 'completed') {
        await this.updateTask({
          taskId: worker.taskId,
          status: 'completed',
          ...worker.lastSummary === undefined ? {} : { summary: worker.lastSummary },
        }).catch(() => {})
      }
      this.notifyWake(worker.workerId)
    }).catch(async (error: unknown) => {
      if (worker.abortController !== abortController) return
      worker.status = 'error'
      worker.diagnostic = error instanceof Error ? error.message : String(error)
      worker.updatedAt = Date.now()
      await this.persistWorker(worker)
      this.notifyWake(worker.workerId)
    })
  }

  private async prepareIsolatedWorkspace(
    baseCwd: string,
    slug: string,
  ): Promise<{ readonly cwd: string; readonly branch?: string; readonly worktreePath?: string }> {
    const insideGit = await execGit(baseCwd, ['rev-parse', '--show-toplevel'])
    if (insideGit.ok && insideGit.stdout.length > 0) {
      const hasHead = await execGit(insideGit.stdout, ['rev-parse', '--verify', 'HEAD'])
      if (hasHead.ok) {
        const branch = `${this.branchPrefix}${slug}`
        const worktreePath = join(insideGit.stdout, '.agents', 'worktrees', branch)
        await mkdir(join(insideGit.stdout, '.agents', 'worktrees'), { recursive: true })
        const added = await execGit(insideGit.stdout, ['worktree', 'add', '-b', branch, worktreePath, 'HEAD'])
        if (added.ok) {
          return { cwd: worktreePath, branch, worktreePath }
        }
      }
    }

    // Non-Git workspace fallback: isolate each worker in its own task subdirectory.
    const isolatedDir = join(baseCwd, '.urjarvis-workers', slug)
    await mkdir(isolatedDir, { recursive: true })
    return { cwd: isolatedDir }
  }

  private toWorkerView(worker: MutableWorker): OrchestratorWorkerView {
    return {
      workerId: worker.workerId,
      name: worker.name,
      agentId: worker.agentId,
      protocol: worker.protocol,
      status: worker.status,
      cwd: worker.cwd,
      ...worker.branch === undefined ? {} : { branch: worker.branch },
      ...worker.worktreePath === undefined ? {} : { worktreePath: worker.worktreePath },
      ...worker.nativeSessionId === undefined ? {} : { nativeSessionId: worker.nativeSessionId },
      ...worker.taskId === undefined ? {} : { taskId: worker.taskId },
      ...worker.lastSummary === undefined ? {} : { lastSummary: worker.lastSummary },
      ...worker.diagnostic === undefined ? {} : { diagnostic: worker.diagnostic },
      ...worker.pendingQuestion === undefined ? {} : { pendingQuestion: worker.pendingQuestion.view },
      turnCount: worker.turnCount,
      createdAt: worker.createdAt,
      updatedAt: worker.updatedAt,
    }
  }

  private blockerReaches(startId: string, targetId: string): boolean {
    const seen = new Set<string>()
    const stack = [startId]
    while (stack.length > 0) {
      const current = stack.pop()
      if (current === undefined || seen.has(current)) continue
      if (current === targetId) return true
      seen.add(current)
      for (const next of this.tasks.get(current)?.blockedBy ?? []) stack.push(next)
    }
    return false
  }

  private toTaskView(task: StoredTask): OrchestratorTaskView {
    const ready = task.status === 'pending' && task.blockedBy.every((blockerId) => {
      const blocker = this.tasks.get(blockerId)
      return blocker === undefined || blocker.status === 'completed'
    })
    return {
      id: task.id,
      title: task.title,
      ...task.description === undefined ? {} : { description: task.description },
      status: task.status,
      ...task.assignee === undefined ? {} : { assignee: task.assignee },
      blockedBy: [...task.blockedBy],
      writeScopes: [...task.writeScopes],
      ready,
      ...task.summary === undefined ? {} : { summary: task.summary },
      createdAt: task.createdAt,
      updatedAt: task.updatedAt,
    }
  }

  private async persistWorker(worker: MutableWorker): Promise<void> {
    await this.externalAgents.saveSession({
      id: worker.workerId,
      role: 'worker',
      agentId: worker.agentId,
      protocol: worker.protocol,
      ...worker.nativeSessionId === undefined ? {} : { nativeSessionId: worker.nativeSessionId },
      cwd: worker.cwd,
      ...worker.branch === undefined ? {} : { branch: worker.branch },
      ...worker.worktreePath === undefined ? {} : { worktreePath: worker.worktreePath },
      title: worker.name,
      ...worker.lastSummary === undefined ? {} : { lastSummary: worker.lastSummary },
      status: worker.status,
      createdAt: worker.createdAt,
      updatedAt: worker.updatedAt,
    }).catch(() => {})
  }

  private async ensureTasksLoaded(): Promise<void> {
    if (this.tasksLoaded) return
    this.tasksLoaded = true
    const credentials = this.ctx.get('credentials')
    if (credentials === undefined) return
    const record = await credentials.readRecord(TASKS_KEY)
    if (record === undefined || record.kind !== 'grant') return
    const parsed = tasksRecordSchema.safeParse(record.payload)
    if (!parsed.success) return
    for (const item of parsed.data.tasks) {
      this.tasks.set(item.id, {
        id: item.id,
        title: item.title,
        ...item.description === undefined ? {} : { description: item.description },
        status: item.status,
        ...item.assignee === undefined ? {} : { assignee: item.assignee },
        blockedBy: item.blockedBy,
        writeScopes: item.writeScopes,
        ...item.summary === undefined ? {} : { summary: item.summary },
        createdAt: item.createdAt,
        updatedAt: item.updatedAt,
      })
    }
    this.taskCounter = Math.max(this.taskCounter, this.tasks.size)
  }

  private async persistTasks(): Promise<void> {
    const credentials = this.ctx.get('credentials')
    if (credentials === undefined) return
    const tasks = [...this.tasks.values()].slice(-MAX_TASKS)
    await credentials.modifyRecord(TASKS_KEY, () => Promise.resolve({
      kind: 'grant',
      payload: { version: 1, tasks },
    })).catch(() => {})
  }

  private notifyWake(workerId: string): void {
    for (const listener of this.wakeListeners) {
      try { listener(workerId) } catch (error) { void error /* isolated */ }
    }
    this.notifyChange()
  }

  private notifyChange(): void {
    for (const listener of this.changeListeners) {
      try { listener() } catch (error) { void error /* isolated */ }
    }
  }
}
