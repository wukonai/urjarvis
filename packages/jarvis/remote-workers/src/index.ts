/**
 * Cross-computer dispatch. The `urjarvisRemoteWorkers` Remote lets this computer accept tasks from paired computers,
 * which is off until the user turns it on, make one-time pairing codes, and unpair a computer; and lets it pair with
 * another computer from its code, reach it, and forget it. The two computers talk over HTTPS that the sending computer
 * always opens, and the sender pins the worker's self-signed certificate from the code. While a computer is paired, the
 * `dispatch_to_computer` tool sends it tasks, which run there as Sessions of its app.
 */

import { Service } from '@deepseek-ai/cordis'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-credentials'
import { MAX_TIMER_DELAY_MS } from '@deepseek-ai/dsh-timeout'
import { principalOf, Remote, RemoteError, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import z from '@deepseek-ai/schemastery'
import { registerDispatch } from './dispatch.ts'
import { BorrowedModels } from './model-borrow.ts'
import { defaultName, SenderSide } from './sender.ts'
import { sessionTaskHost } from './session-host.ts'
import type {
  Config, CoordinatorId, MachineCheck, MachineId, MachineView, PairingCode, RemoteWorkersView, WorkerView,
} from './types.ts'
import { WorkerSide } from './worker.ts'
import { WorkerTasks } from './worker-tasks.ts'

export type * from './types.ts'
export type { PairingOffer } from './pairing.ts'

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
  })

  private readonly workerSide: WorkerSide
  private readonly senderSide: SenderSide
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
    } = resolved
    for (const [key, total] of [
      ['pollWaitMs and requestTimeoutMs', pollWaitMs + resolved.requestTimeoutMs],
      ['retryDelayMs times 30', retryDelayMs * 30],
    ] as const) {
      if (total > MAX_TIMER_DELAY_MS) throw new Error(`remote-workers: ${key} must be no greater than ${MAX_TIMER_DELAY_MS}`)
    }
    // A borrowed model's request waits one collecting request for pickup, and one heartbeat for output.
    const silenceMs = pollWaitMs + resolved.requestTimeoutMs
    const models = new BorrowedModels({ routePrefix: `${provider}:`, pickupMs: silenceMs, idleMs: silenceMs, maxWaitMs: pollWaitMs })
    ctx.inject(['llm'], (sub) => { sub.effect(() => models.attach(sub.llm), 'remote-workers: borrowed models') })
    const tasks = new WorkerTasks(sessionTaskHost(ctx), pollWaitMs, models)
    this.workerSide = new WorkerSide(ctx, { port, host, name, pairingTtlMs, maxModelBytes, ...limits }, tasks)
    this.senderSide = new SenderSide(ctx, { name, ...limits })
    registerDispatch(ctx, this.senderSide, {
      toolName, provider, branchPrefix, pollWaitMs, unreachableLimitMs, retryDelayMs, maxModelBytes,
      requestTimeoutMs: resolved.requestTimeoutMs,
    })
  }

  /** Start the listener when the user left accepting tasks on; it stops when the plugin unloads. */
  async [Service.init](): Promise<void> {
    this.ctx.effect(() => () => {
      this.closed = true
      for (const follower of this.followers) follower()
      return this.workerSide.close()
    }, 'remote-workers: listener')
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
          const view: RemoteWorkersView = { worker: this.workerSide.view(), machines }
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
  }

  private ownerOnly(): void {
    if (principalOf(this.ctx.invocation) !== undefined) {
      throw new RemoteError('urjarvisRemoteWorkers/owner-only', 'Only the owner of this computer can change pairing', {})
    }
  }
}

export default RemoteWorkersService
