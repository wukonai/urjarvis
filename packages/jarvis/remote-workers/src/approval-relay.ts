/**
 * Pull-based approval forwarding between a paired worker computer and its coordinator.
 * Connections always open from coordinator -> worker, matching `model-borrow.ts` and `model-lend.ts`:
 * while at least one dispatched task runs on a worker, the coordinator long-polls `/v1/approvals/next`
 * and sends the user's decision back via `/v1/approvals/decide`.
 */

import { randomUUID } from 'node:crypto'
import { setTimeout as sleep } from 'node:timers/promises'
import type { Context } from '@deepseek-ai/cordis'
import type { SessionId } from '@deepseek-ai/dsh-session'
import { RemoteError } from '@deepseek-ai/dsh-typert-protocol'
import type { ApprovalOutcome, ApprovalRequestEvent } from '@deepseek-ai/dsh-user-approval/types'
import {
  approvalDecideReply,
  approvalDecideRequest,
  approvalNextRequest,
  wireApprovalPrompt,
  type WireApprovalPrompt,
} from './approval-wire.ts'
import type { SenderSide } from './sender.ts'
import type { CoordinatorId, MachineId, MachineView, RemoteApprovalDecision, RemoteApprovalView } from './types.ts'
import { WireError } from './wire.ts'
import type { Requester } from './worker-tasks.ts'

/** Maximum retry backoff factor on coordinator long-poll failures. */
const MAX_RETRY_FACTOR = 30

/** Metadata linking a worker Session to the coordinator task that created it. */
export interface RemoteSessionOwner {
  readonly coordinator: CoordinatorId
  readonly taskId: string
  readonly taskTitle: string
}

interface PendingWorkerApproval {
  readonly id: string
  readonly coordinator: CoordinatorId
  readonly prompt: WireApprovalPrompt
  collected: boolean
  settled: boolean
  resolve: (outcome: ApprovalOutcome) => void
}

/**
 * Worker side: intercepts `approval/request` for Sessions owned by a paired coordinator,
 * queues each prompt for pull collection on `/v1/approvals/next`, and awaits `/v1/approvals/decide`
 * (or a decisive local UI answer) before returning the closed `ApprovalOutcome`.
 */
export class WorkerApprovalRelay {
  private readonly owners = new Map<SessionId, RemoteSessionOwner>()
  private readonly pending = new Map<string, PendingWorkerApproval>()
  private readonly collectors = new Map<CoordinatorId, Set<() => void>>()

  constructor(private readonly maxWaitMs: number) {}

  /**
   * Track a Session as belonging to a remote task from `owner.coordinator`.
   * @param sessionId - worker Session id.
   * @param owner - coordinator and task metadata owning the Session.
   */
  registerSession(sessionId: SessionId, owner: RemoteSessionOwner): void {
    this.owners.set(sessionId, owner)
  }

  /**
   * Stop tracking a Session and cancel any of its still-pending remote approvals.
   * @param sessionId - worker Session id to forget.
   */
  unregisterSession(sessionId: SessionId): void {
    const owner = this.owners.get(sessionId)
    this.owners.delete(sessionId)
    if (owner === undefined) return
    for (const entry of [...this.pending.values()]) {
      if (entry.coordinator === owner.coordinator && entry.prompt.taskId === owner.taskId) {
        this.settle(entry, 'cancelled')
      }
    }
  }

  /**
   * Cancel every pending approval queued for an unpaired coordinator.
   * @param coordinatorId - coordinator whose sessions and prompts are dropped.
   */
  forget(coordinatorId: CoordinatorId): void {
    for (const [sessionId, owner] of this.owners) {
      if (owner.coordinator === coordinatorId) this.owners.delete(sessionId)
    }
    for (const entry of [...this.pending.values()]) {
      if (entry.coordinator === coordinatorId) this.settle(entry, 'cancelled')
    }
    this.wakeCollectors(coordinatorId)
  }

  /** Cancel every pending approval when the plugin stops. */
  dispose(): void {
    this.owners.clear()
    for (const entry of [...this.pending.values()]) {
      this.settle(entry, 'cancelled')
    }
    for (const coordinatorId of [...this.collectors.keys()]) {
      this.wakeCollectors(coordinatorId)
    }
  }

  /**
   * Hook into the Host's `approval/request` waterfall while this plugin is active.
   * @param ctx - Cordis host context carrying the approval event.
   * @returns disposer that detaches the waterfall listener.
   */
  attach(ctx: Context): () => void {
    return ctx.on('approval/request', (request: ApprovalRequestEvent, next: () => Promise<ApprovalOutcome>) => {
      return this.onApprovalRequest(request, next)
    }, { prepend: true })
  }

  /**
   * Serve `/v1/approvals/next` and `/v1/approvals/decide`.
   * @param path - request path.
   * @param requester - authenticated coordinator requester.
   * @param body - parsed JSON request body.
   * @param signal - request cancellation signal.
   * @returns handler promise for approval routes, or `undefined` for other paths.
   */
  handle(path: string, requester: Requester, body: unknown, signal: AbortSignal): Promise<unknown> | undefined {
    switch (path) {
      case '/v1/approvals/next': {
        const parsed = approvalNextRequest.safeParse(body)
        if (!parsed.success) throw new WireError('bad-request', 'The approval poll request is malformed')
        return this.next(requester.id, Math.min(parsed.data.waitMs, this.maxWaitMs), signal)
      }
      case '/v1/approvals/decide': {
        const parsed = approvalDecideRequest.safeParse(body)
        if (!parsed.success) throw new WireError('bad-request', 'The approval decision request is malformed')
        return Promise.resolve(this.decide(requester.id, parsed.data.id, parsed.data.decision))
      }
      default:
        return undefined
    }
  }

  private async onApprovalRequest(
    request: ApprovalRequestEvent,
    next: () => Promise<ApprovalOutcome>,
  ): Promise<ApprovalOutcome> {
    const owner = this.owners.get(request.agent.session.id)
    if (owner === undefined) {
      return await next()
    }
    if (request.signal?.aborted) {
      return 'cancelled'
    }

    const id = randomUUID()
    const createdAt = Date.now()
    const prompt: WireApprovalPrompt = {
      id,
      taskId: owner.taskId,
      taskTitle: owner.taskTitle,
      toolName: request.toolName,
      ...request.reason === undefined ? {} : { reason: request.reason },
      createdAt,
    }

    return await new Promise<ApprovalOutcome>((resolve) => {
      const entry: PendingWorkerApproval = {
        id,
        coordinator: owner.coordinator,
        prompt,
        collected: false,
        settled: false,
        resolve: (outcome: ApprovalOutcome) => {
          request.signal?.removeEventListener('abort', onAbort)
          resolve(outcome)
        },
      }
      const onAbort = (): void => {
        this.settle(entry, 'cancelled')
      }
      request.signal?.addEventListener('abort', onAbort, { once: true })

      this.pending.set(id, entry)
      this.wakeCollectors(owner.coordinator)

      // Allow a local worker UI to decide if present, while ignoring 'unavailable' from headless/UI-less hosts.
      void Promise.resolve().then(() => next()).then((localOutcome) => {
        if (localOutcome !== 'unavailable') {
          this.settle(entry, localOutcome)
        }
      }, () => {
        // Ignore downstream errors; keep waiting for coordinator or abort.
      })
    })
  }

  private next(coordinatorId: CoordinatorId, waitMs: number, signal: AbortSignal): Promise<{ approval: WireApprovalPrompt | null }> {
    const takeUncollected = (): WireApprovalPrompt | null => {
      for (const entry of this.pending.values()) {
        if (entry.coordinator === coordinatorId && !entry.settled && !entry.collected) {
          entry.collected = true
          return entry.prompt
        }
      }
      return null
    }

    const immediate = takeUncollected()
    if (immediate !== null || waitMs <= 0 || signal.aborted) {
      return Promise.resolve({ approval: immediate })
    }

    return new Promise((resolve) => {
      let done = false
      let group = this.collectors.get(coordinatorId)
      if (group === undefined) {
        group = new Set()
        this.collectors.set(coordinatorId, group)
      }
      const finish = (approval: WireApprovalPrompt | null): void => {
        if (done) return
        done = true
        clearTimeout(timer)
        signal.removeEventListener('abort', onWake)
        group.delete(onWake)
        if (group.size === 0) this.collectors.delete(coordinatorId)
        resolve({ approval })
      }
      const onWake = (): void => {
        if (signal.aborted) {
          finish(null)
          return
        }
        const picked = takeUncollected()
        if (picked !== null) finish(picked)
      }
      const timer = setTimeout(() => { finish(null) }, waitMs)
      signal.addEventListener('abort', onWake, { once: true })
      group.add(onWake)
    })
  }

  private decide(
    coordinatorId: CoordinatorId,
    id: string,
    decision: RemoteApprovalDecision,
  ): { readonly resolved: boolean } {
    const entry = this.pending.get(id)
    if (entry === undefined || entry.coordinator !== coordinatorId || entry.settled) {
      return approvalDecideReply.parse({ resolved: false })
    }
    this.settle(entry, decision === 'allow' ? 'allowed-once' : 'rejected')
    return approvalDecideReply.parse({ resolved: true })
  }

  private settle(entry: PendingWorkerApproval, outcome: ApprovalOutcome): void {
    if (entry.settled) return
    entry.settled = true
    this.pending.delete(entry.id)
    entry.resolve(outcome)
  }

  private wakeCollectors(coordinatorId: CoordinatorId): void {
    const group = this.collectors.get(coordinatorId)
    if (group === undefined) return
    for (const wake of [...group]) wake()
  }
}

/** Polling and retry timings for the coordinator approval relay. */
export interface CoordinatorApprovalOptions {
  readonly pollWaitMs: number
  readonly requestTimeoutMs: number
  readonly retryDelayMs: number
}

interface MachineWatcher {
  tasks: number
  readonly stop: AbortController
}

/**
 * Coordinator side: while dispatched tasks run on a paired machine, pulls pending approval
 * prompts via `/v1/approvals/next`, exposes them to the UI, and posts decisions via `/v1/approvals/decide`.
 */
export class CoordinatorApprovalRelay {
  private readonly watchers = new Map<MachineId, MachineWatcher>()
  private readonly pending = new Map<string, RemoteApprovalView>()
  private readonly listeners = new Set<() => void>()

  constructor(
    private readonly sender: SenderSide,
    private readonly options: CoordinatorApprovalOptions,
  ) {}

  /**
   * Subscribe to changes in the pending approval list.
   * @param listener - callback invoked after each change.
   * @returns disposer that unsubscribes the listener.
   */
  watch(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  /**
   * Return all currently pending approvals sorted oldest first.
   * @returns snapshot array of pending remote approvals.
   */
  list(): RemoteApprovalView[] {
    return [...this.pending.values()].sort((a, b) => a.createdAt - b.createdAt)
  }

  /**
   * Begin polling a paired machine for approvals while a dispatched task runs on it.
   * @param machine - paired machine to watch.
   * @returns disposer that stops watching when the last task ends.
   */
  watchMachine(machine: MachineView): () => void {
    let watcher = this.watchers.get(machine.id)
    if (watcher === undefined) {
      watcher = { tasks: 0, stop: new AbortController() }
      this.watchers.set(machine.id, watcher)
      void this.pollLoop(machine, watcher)
    }
    watcher.tasks += 1
    const current = watcher
    return () => {
      current.tasks -= 1
      if (current.tasks > 0) return
      current.stop.abort(new Error('no remote task running on machine'))
      if (this.watchers.get(machine.id) === current) {
        this.watchers.delete(machine.id)
      }
      this.clearMachine(machine.id)
    }
  }

  /**
   * Drop any pending approvals associated with a removed or idle machine.
   * @param machineId - machine whose pending approvals are removed.
   */
  clearMachine(machineId: MachineId): void {
    let removed = false
    for (const [id, item] of this.pending) {
      if (item.machineId === machineId) {
        this.pending.delete(id)
        removed = true
      }
    }
    if (removed) this.emitChanged()
  }

  /**
   * Send the user's allow/reject decision back to the worker holding the approval prompt.
   * @param id - pending approval prompt id.
   * @param decision - allow or reject decision.
   * @param signal - request cancellation signal.
   */
  async decide(id: string, decision: RemoteApprovalDecision, signal: AbortSignal): Promise<void> {
    const item = this.pending.get(id)
    if (item === undefined) {
      throw new RemoteError('urjarvisRemoteWorkers/unknown-approval', 'No pending remote approval matches that ID', {})
    }
    const result = await this.sender.request(
      item.machineId,
      '/v1/approvals/decide',
      { id, decision },
      signal,
    )
    if (result.kind === 'ok') {
      const parsed = approvalDecideReply.safeParse(result.result)
      if (!parsed.success) {
        throw new RemoteError('urjarvisRemoteWorkers/unreachable', 'Remote computer returned malformed approval reply', {})
      }
      this.pending.delete(id)
      this.emitChanged()
      return
    }
    if (result.kind === 'failed') {
      if (result.code === 'not-found') {
        this.pending.delete(id)
        this.emitChanged()
        return
      }
      throw new RemoteError('urjarvisRemoteWorkers/unreachable', result.message, {})
    }
    throw new RemoteError('urjarvisRemoteWorkers/unreachable', result.reason, {})
  }

  /** Stop all active polling loops and clear pending approvals. */
  dispose(): void {
    for (const watcher of this.watchers.values()) {
      watcher.stop.abort(new Error('remote workers plugin stopped'))
    }
    this.watchers.clear()
    if (this.pending.size > 0) {
      this.pending.clear()
      this.emitChanged()
    }
  }

  private async pollLoop(machine: MachineView, watcher: MachineWatcher): Promise<void> {
    const { pollWaitMs, requestTimeoutMs, retryDelayMs } = this.options
    const signal = watcher.stop.signal
    let delay = retryDelayMs
    while (!signal.aborted) {
      let ok = false
      try {
        const result = await this.sender.request(
          machine.id,
          '/v1/approvals/next',
          { waitMs: pollWaitMs },
          signal,
          { timeoutMs: pollWaitMs + requestTimeoutMs },
        )
        if (result.kind === 'ok') {
          const parsed = approvalNextRequestReply(result.result)
          if (parsed !== undefined) {
            ok = true
            if (parsed.approval !== null) {
              const a = parsed.approval
              this.pending.set(a.id, {
                id: a.id,
                machineId: machine.id,
                machineName: machine.name,
                taskId: a.taskId,
                taskTitle: a.taskTitle,
                toolName: a.toolName,
                ...a.reason === undefined ? {} : { reason: a.reason },
                createdAt: a.createdAt,
              })
              this.emitChanged()
            }
          }
        } else if (result.kind === 'failed' && result.code === 'not-found') {
          // Older remote worker without approval relay endpoint; stop polling quietly.
          return
        }
      } catch {
        return
      }
      if (ok) {
        delay = retryDelayMs
        continue
      }
      try {
        await sleep(delay, undefined, { signal })
      } catch {
        return
      }
      delay = Math.min(delay * 2, retryDelayMs * MAX_RETRY_FACTOR)
    }
  }

  private emitChanged(): void {
    for (const listener of this.listeners) listener()
  }
}

function approvalNextRequestReply(value: unknown): { readonly approval: WireApprovalPrompt | null } | undefined {
  if (typeof value !== 'object' || value === null || !('approval' in value)) return undefined
  const raw = value.approval
  if (raw === null) return { approval: null }
  const parsed = wireApprovalPrompt.safeParse(raw)
  return parsed.success ? { approval: parsed.data } : undefined
}
