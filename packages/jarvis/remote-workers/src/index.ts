/**
 * Cross-computer dispatch. The `urjarvisRemoteWorkers` Remote lets this computer accept tasks from paired computers,
 * which is off until the user turns it on, make one-time pairing codes, and unpair a computer; and lets it pair with
 * another computer from its code, reach it, and forget it. The two computers talk over HTTPS that the sending computer
 * always opens, and the sender pins the worker's self-signed certificate from the code. While a computer is paired, the
 * `dispatch_to_computer` tool sends it tasks, which run there as Sessions of its app.
 */

import { homedir } from 'node:os'
import { join } from 'node:path'
import { Service } from '@deepseek-ai/cordis'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-credentials'
import { MAX_TIMER_DELAY_MS } from '@deepseek-ai/dsh-timeout'
import { principalOf, Remote, RemoteError, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import z from '@deepseek-ai/schemastery'
import { CoordinatorApprovalRelay, WorkerApprovalRelay } from './approval-relay.ts'
import { registerDispatch } from './dispatch.ts'
import { BorrowedModels } from './model-borrow.ts'
import { defaultName, SenderSide } from './sender.ts'
import { sessionTaskHost } from './session-host.ts'
import type {
  Config, CoordinatorId, MachineCheck, MachineId, MachineView, PairingCode, RemoteApprovalDecision,
  RemoteApprovalView, RemotePermissionMode, RemoteWorkersView, WorkerView,
} from './types.ts'
import { WorkerTasksV2 } from './v2-tasks.ts'
import {
  v2AgentsReply, v2StartedReply, v2TaskSnapshot, v2TasksListReply,
  type V2RemoteAgent, type V2SendRequest, type V2StartRequest, type V2StartedReply, type V2TaskSnapshot, type V2WaitRequest,
} from './v2-wire.ts'
import { WorkerSide } from './worker.ts'
import { WorkerTasks } from './worker-tasks.ts'

export type * from './types.ts'
export type { PairingOffer } from './pairing.ts'
export { collectArtifactsManifest, V2_TASKS_KEY, WorkerTasksV2 } from './v2-tasks.ts'
export type {
  V2AgentsReply, V2ArtifactEntry, V2RemoteAgent, V2SendRequest, V2StartRequest,
  V2StartedReply, V2TaskSnapshot, V2TaskStatus, V2TasksListReply, V2WaitRequest, V2WorkspaceTarget,
} from './v2-wire.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Remote that pairs this computer with others for cross-computer dispatch. */
    urjarvisRemoteWorkers: RemoteWorkersService
  }
}

/** Every Config field with its default applied. */
type ResolvedConfig = Required<Config>

/**
 * Pairs this computer with others: as a worker that accepts their tasks, and as the computer that sends tasks to them.
 * Every method that changes what this computer accepts serves the owner only.
 */
export class RemoteWorkersService extends TypertRemoteService {
  static inject = ['credentials']

  static Config: z<Config> = z.object({
    port: z.natural().max(65_535).default(47_615),
    host: z.string().default('0.0.0.0'),
    machineName: z.string().default(''),
    pairingTtlMs: z.natural().min(1).default(600_000),
    requestTimeoutMs: z.natural().min(1).default(30_000),
    maxBodyBytes: z.natural().min(1).default(1_048_576),
    toolName: z.string().default('dispatch_to_computer'),
    provider: z.string().default('remote-computer'),
    branchPrefix: z.string().default('remote-'),
    pollWaitMs: z.natural().min(1).default(20_000),
    unreachableLimitMs: z.natural().min(1).default(600_000),
    retryDelayMs: z.natural().min(1).default(1_000),
    maxModelBytes: z.natural().min(1).default(33_554_432),
    remoteWorkspaceRoot: z.string().default(''),
  })

  private readonly workerSide: WorkerSide
  private readonly senderSide: SenderSide
  private readonly v2Tasks: WorkerTasksV2
  private readonly workerApprovals: WorkerApprovalRelay
  private readonly coordinatorApprovals: CoordinatorApprovalRelay
  private closed = false
  /** Wakes each `watch` stream when the plugin stops. */
  private readonly followers = new Set<() => void>()

  /** @param ctx - Host with the credential store. @param config - deployment choices. */
  constructor(ctx: Context, config: Config) {
    super(ctx, 'urjarvisRemoteWorkers')
    const resolved = config as ResolvedConfig
    if (resolved.host.trim() === '') throw new Error('remote-workers: host must not be empty')
    for (const key of ['pairingTtlMs', 'requestTimeoutMs', 'pollWaitMs', 'unreachableLimitMs', 'retryDelayMs'] as const) {
      if (resolved[key] > MAX_TIMER_DELAY_MS) throw new Error(`remote-workers: ${key} must be no greater than ${MAX_TIMER_DELAY_MS}`)
    }
    const name = resolved.machineName.trim() === '' ? defaultName() : resolved.machineName.trim()
    const limits = { requestTimeoutMs: resolved.requestTimeoutMs, maxBodyBytes: resolved.maxBodyBytes }
    const {
      port, host, pairingTtlMs, toolName, provider, branchPrefix, pollWaitMs, unreachableLimitMs, retryDelayMs, maxModelBytes,
      remoteWorkspaceRoot,
    } = resolved
    for (const [key, total] of [
      ['pollWaitMs and requestTimeoutMs', pollWaitMs + resolved.requestTimeoutMs],
      ['retryDelayMs times 30', retryDelayMs * 30],
    ] as const) {
      if (total > MAX_TIMER_DELAY_MS) throw new Error(`remote-workers: ${key} must be no greater than ${MAX_TIMER_DELAY_MS}`)
    }
    const workspaceRoot = remoteWorkspaceRoot.trim() === '' ? join(homedir(), 'URJARVIS-Remote') : remoteWorkspaceRoot.trim()
    // A borrowed model's request waits one collecting request for pickup, and one heartbeat for output.
    const silenceMs = pollWaitMs + resolved.requestTimeoutMs
    const models = new BorrowedModels({ routePrefix: `${provider}:`, pickupMs: silenceMs, idleMs: silenceMs, maxWaitMs: pollWaitMs })
    ctx.inject(['llm'], (sub) => { sub.effect(() => models.attach(sub.llm), 'remote-workers: borrowed models') })
    const hostRef = sessionTaskHost(ctx)
    const getPermissionMode = (): RemotePermissionMode => this.workerSide.permissionMode()
    this.v2Tasks = new WorkerTasksV2(ctx, hostRef, pollWaitMs, {
      getPermissionMode,
      remoteWorkspaceRoot: workspaceRoot,
    })
    this.workerApprovals = new WorkerApprovalRelay(pollWaitMs)
    const tasks = new WorkerTasks(hostRef, pollWaitMs, models, this.v2Tasks, {
      getPermissionMode,
      remoteWorkspaceRoot: workspaceRoot,
      approvalRelay: this.workerApprovals,
    })
    this.workerSide = new WorkerSide(ctx, { port, host, name, pairingTtlMs, maxModelBytes, ...limits }, tasks)
    this.senderSide = new SenderSide(ctx, { name, ...limits })
    this.coordinatorApprovals = new CoordinatorApprovalRelay(this.senderSide, {
      pollWaitMs,
      requestTimeoutMs: resolved.requestTimeoutMs,
      retryDelayMs,
    })
    registerDispatch(ctx, this.senderSide, {
      toolName, provider, branchPrefix, pollWaitMs, unreachableLimitMs, retryDelayMs, maxModelBytes,
      requestTimeoutMs: resolved.requestTimeoutMs,
    }, this.coordinatorApprovals)
  }

  /** Start the listener when the user left accepting tasks on; it stops when the plugin unloads. */
  async [Service.init](): Promise<void> {
    this.ctx.effect(() => this.workerApprovals.attach(this.ctx), 'remote-workers: approval relay')
    this.ctx.effect(() => () => {
      this.closed = true
      for (const follower of this.followers) follower()
      this.workerApprovals.dispose()
      this.coordinatorApprovals.dispose()
      this.v2Tasks.disposeAll()
      return this.workerSide.close()
    }, 'remote-workers: listener')
    await this.v2Tasks.load()
    await this.workerSide.load()
  }

  /**
   * Describe this computer as a worker.
   * @returns whether it accepts tasks, where it listens, and the computers paired with it.
   */
  @Remote
  worker(): WorkerView {
    return this.workerSide.view()
  }

  /**
   * Follow both sides of this computer: the current state first, then each change.
   * @param signal - subscription lifetime.
   * @returns the states, each different from the one before.
   */
  @Remote({ name: 'watch', mode: 'stream' })
  async *watch(signal: AbortSignal): AsyncIterable<RemoteWorkersView> {
    let machines: readonly MachineView[] | null | undefined
    let pending = true
    let wake: (() => void) | undefined
    let last: string | undefined
    const changed = (): void => {
      pending = true
      wake?.()
    }
    const stopped = (): boolean => this.closed || signal.aborted
    const stopWorker = this.workerSide.watch(changed)
    const stopApprovals = this.coordinatorApprovals.watch(changed)
    const stopMachines = this.senderSide.watch((next) => {
      machines = next instanceof Error ? null : next
      changed()
    })
    signal.addEventListener('abort', changed, { once: true })
    this.followers.add(changed)
    try {
      while (!stopped()) {
        if (pending && machines !== undefined) {
          pending = false
          const view: RemoteWorkersView = {
            worker: this.workerSide.view(),
            machines,
            pendingApprovals: this.coordinatorApprovals.list(),
          }
          const key = JSON.stringify(view)
          if (key === last) continue
          last = key
          yield view
          continue
        }
        await new Promise<void>((resolve) => { wake = resolve })
      }
    } finally {
      stopWorker()
      stopApprovals()
      stopMachines()
      this.followers.delete(changed)
      signal.removeEventListener('abort', changed)
    }
  }

  /**
   * Turn accepting tasks from paired computers on or off. Paired computers stay paired while it is off.
   * @param accepting - the user's choice.
   * @param signal - request cancellation.
   * @returns this computer as a worker afterwards.
   * @throws `urjarvisRemoteWorkers/owner-only` for a caller other than the owner; `urjarvisRemoteWorkers/listen-failed`
   * when the listener cannot start.
   */
  @Remote
  async setAccepting(accepting: boolean, signal: AbortSignal): Promise<WorkerView> {
    signal.throwIfAborted()
    this.ownerOnly()
    return this.workerSide.setAccepting(accepting)
  }

  /**
   * Set the default permission preset applied to remote tasks running on this computer.
   * @param mode - `'workspace-write'` (default) or `'full-access'` (unattended).
   * @param signal - request cancellation.
   * @returns this computer as a worker afterwards.
   */
  @Remote
  async setPermissionMode(mode: RemotePermissionMode, signal: AbortSignal): Promise<WorkerView> {
    signal.throwIfAborted()
    this.ownerOnly()
    return this.workerSide.setPermissionMode(mode)
  }

  /**
   * Resolve a pending approval prompt forwarded from a paired worker computer.
   * @param id - approval prompt ID.
   * @param decision - `'allow'` or `'reject'`.
   * @param signal - request cancellation.
   */
  @Remote
  async decideApproval(id: string, decision: RemoteApprovalDecision, signal: AbortSignal): Promise<void> {
    signal.throwIfAborted()
    this.ownerOnly()
    const raw: unknown = decision
    if (raw !== 'allow' && raw !== 'reject') {
      throw new RemoteError('urjarvisRemoteWorkers/unknown-approval', `Invalid decision "${String(raw)}"`, {})
    }
    await this.coordinatorApprovals.decide(id, decision, signal)
  }

  /**
   * Current pending remote approvals for aggregation services such as Agent Console.
   * @returns pending remote approval views.
   */
  pendingApprovals(): readonly RemoteApprovalView[] {
    return this.coordinatorApprovals.list()
  }

  /**
   * Subscribe to pending remote approval changes on this computer.
   * @param listener - callback invoked after each change.
   * @returns disposer that unsubscribes the listener.
   */
  watchApprovals(listener: () => void): () => void {
    return this.coordinatorApprovals.watch(listener)
  }

  /**
   * Make a one-time pairing code for another computer, which expires after `pairingTtlMs`.
   * @param signal - request cancellation.
   * @returns the code and when it expires.
   * @throws `urjarvisRemoteWorkers/owner-only` for a caller other than the owner; `urjarvisRemoteWorkers/not-accepting`
   * while accepting tasks is off.
   */
  @Remote
  createPairingCode(signal: AbortSignal): PairingCode {
    signal.throwIfAborted()
    this.ownerOnly()
    return this.workerSide.createPairingCode()
  }

  /**
   * Unpair a computer that sends this one tasks; its token stops working at once.
   * @param id - the computer.
   * @param signal - request cancellation.
   * @returns this computer as a worker afterwards.
   * @throws `urjarvisRemoteWorkers/owner-only` for a caller other than the owner; `urjarvisRemoteWorkers/unknown-computer`
   * when it is not paired.
   */
  @Remote
  async revokeComputer(id: CoordinatorId, signal: AbortSignal): Promise<WorkerView> {
    signal.throwIfAborted()
    this.ownerOnly()
    return this.workerSide.revoke(id)
  }

  /**
   * List the computers this one can send tasks to.
   * @returns them, in pairing order.
   * @throws `urjarvisRemoteWorkers/store-unreadable` when the stored list cannot be read.
   */
  @Remote
  machines(): Promise<MachineView[]> {
    return this.senderSide.machines()
  }

  /**
   * Pair with a computer that accepts tasks, from the code it showed.
   * @param code - the pasted pairing code.
   * @param address - `host:port` to reach it at instead of the code's addresses, or an empty string for those.
   * @param signal - request cancellation.
   * @returns the paired computer.
   * @throws `urjarvisRemoteWorkers/owner-only` for a caller other than the owner; `invalid-code`, `invalid-address`,
   * `certificate-mismatch`, `unreachable`, `code-used`, and `pair-failed` as named by {@link SenderSide.pair}.
   */
  @Remote
  async pair(code: string, address: string, signal: AbortSignal): Promise<MachineView> {
    signal.throwIfAborted()
    this.ownerOnly()
    return this.senderSide.pair(code, address === '' ? undefined : address, signal)
  }

  /**
   * Reach a paired computer.
   * @param id - the computer.
   * @param signal - request cancellation.
   * @returns its name when it answers, or why it did not.
   * @throws `urjarvisRemoteWorkers/unknown-computer` when it is not paired.
   */
  @Remote
  checkMachine(id: MachineId, signal: AbortSignal): Promise<MachineCheck> {
    return this.senderSide.check(id, signal)
  }

  /**
   * Forget a paired computer, and ask it to drop this computer's token when it answers.
   * @param id - the computer.
   * @param signal - request cancellation.
   * @throws `urjarvisRemoteWorkers/owner-only` for a caller other than the owner; `urjarvisRemoteWorkers/unknown-computer`
   * when it is not paired.
   */
  @Remote
  async removeMachine(id: MachineId, signal: AbortSignal): Promise<void> {
    signal.throwIfAborted()
    this.ownerOnly()
    await this.senderSide.remove(id, signal)
    this.coordinatorApprovals.clearMachine(id)
  }

  /**
   * Protocol v2: list native external agents installed on a paired remote computer.
   * @param id - paired computer id.
   * @param signal - request cancellation signal.
   * @returns remote agent descriptors reported by the paired computer.
   */
  async listRemoteAgents(id: MachineId, signal: AbortSignal): Promise<V2RemoteAgent[]> {
    const res = await this.senderSide.request(id, '/v2/agents', {}, signal)
    if (res.kind !== 'ok') throw new RemoteError('urjarvisRemoteWorkers/unreachable', res.kind === 'failed' ? res.message : res.reason, {})
    const parsed = v2AgentsReply.safeParse(res.result)
    if (!parsed.success) throw new RemoteError('urjarvisRemoteWorkers/unreachable', 'Remote computer returned malformed v2 agent list', {})
    return parsed.data.agents
  }

  /**
   * Protocol v2: start a remote task directly on a native external agent installed on the paired computer
   * (no borrowed model required), supporting both Git repositories and plain non-Git directories.
   * @param id - paired computer id.
   * @param request - task prompt, agent id, workspace target, and options.
   * @param signal - request cancellation signal.
   * @returns started task metadata from the paired computer.
   */
  async startRemoteV2Task(id: MachineId, request: V2StartRequest, signal: AbortSignal): Promise<V2StartedReply> {
    const res = await this.senderSide.request(id, '/v2/tasks/start', request, signal)
    if (res.kind !== 'ok') throw new RemoteError('urjarvisRemoteWorkers/unreachable', res.kind === 'failed' ? res.message : res.reason, {})
    const parsed = v2StartedReply.safeParse(res.result)
    if (!parsed.success) throw new RemoteError('urjarvisRemoteWorkers/unreachable', 'Remote computer returned malformed v2 task start reply', {})
    return parsed.data
  }

  /**
   * Protocol v2: send a follow-up prompt to an existing remote v2 task (resuming its native session).
   * @param id - paired computer id.
   * @param request - task id, follow-up prompt, and options.
   * @param signal - request cancellation signal.
   * @returns started task metadata from the paired computer.
   */
  async sendRemoteV2Task(id: MachineId, request: V2SendRequest, signal: AbortSignal): Promise<V2StartedReply> {
    const res = await this.senderSide.request(id, '/v2/tasks/send', request, signal)
    if (res.kind !== 'ok') throw new RemoteError('urjarvisRemoteWorkers/unreachable', res.kind === 'failed' ? res.message : res.reason, {})
    const parsed = v2StartedReply.safeParse(res.result)
    if (!parsed.success) throw new RemoteError('urjarvisRemoteWorkers/unreachable', 'Remote computer returned malformed v2 task send reply', {})
    return parsed.data
  }

  /**
   * Protocol v2: wait for a remote v2 task to finish and collect its answer and SHA-256 artifact manifest.
   * @param id - paired computer id.
   * @param request - task id and maximum wait duration.
   * @param signal - request cancellation signal.
   * @returns task snapshot with status, answer, and artifacts.
   */
  async waitRemoteV2Task(id: MachineId, request: V2WaitRequest, signal: AbortSignal): Promise<V2TaskSnapshot> {
    const res = await this.senderSide.request(id, '/v2/tasks/wait', request, signal, { timeoutMs: request.waitMs + 30_000 })
    if (res.kind !== 'ok') throw new RemoteError('urjarvisRemoteWorkers/unreachable', res.kind === 'failed' ? res.message : res.reason, {})
    const parsed = v2TaskSnapshot.safeParse(res.result)
    if (!parsed.success) throw new RemoteError('urjarvisRemoteWorkers/unreachable', 'Remote computer returned malformed v2 task snapshot', {})
    return parsed.data
  }

  /**
   * Protocol v2: cancel a running remote v2 task.
   * @param id - paired computer id.
   * @param taskId - remote task id to cancel.
   * @param signal - request cancellation signal.
   * @returns task snapshot after cancellation.
   */
  async cancelRemoteV2Task(id: MachineId, taskId: string, signal: AbortSignal): Promise<V2TaskSnapshot> {
    const res = await this.senderSide.request(id, '/v2/tasks/cancel', { taskId }, signal)
    if (res.kind !== 'ok') throw new RemoteError('urjarvisRemoteWorkers/unreachable', res.kind === 'failed' ? res.message : res.reason, {})
    const parsed = v2TaskSnapshot.safeParse(res.result)
    if (!parsed.success) throw new RemoteError('urjarvisRemoteWorkers/unreachable', 'Remote computer returned malformed v2 cancel snapshot', {})
    return parsed.data
  }

  /**
   * Protocol v2: list persisted remote v2 tasks (including tasks recovered after a host restart).
   * @param id - paired computer id.
   * @param signal - request cancellation signal.
   * @returns task snapshots stored on the paired computer.
   */
  async listRemoteV2Tasks(id: MachineId, signal: AbortSignal): Promise<V2TaskSnapshot[]> {
    const res = await this.senderSide.request(id, '/v2/tasks/list', {}, signal)
    if (res.kind !== 'ok') throw new RemoteError('urjarvisRemoteWorkers/unreachable', res.kind === 'failed' ? res.message : res.reason, {})
    const parsed = v2TasksListReply.safeParse(res.result)
    if (!parsed.success) throw new RemoteError('urjarvisRemoteWorkers/unreachable', 'Remote computer returned malformed v2 task list', {})
    return parsed.data.tasks
  }

  private ownerOnly(): void {
    if (principalOf(this.ctx.invocation) !== undefined) {
      throw new RemoteError('urjarvisRemoteWorkers/owner-only', 'Only the owner of this computer can change pairing', {})
    }
  }
}

export default RemoteWorkersService
