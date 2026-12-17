/** The Other computers page's state, followed from the Host's `urjarvisRemoteWorkers/watch` stream, and its operations. */
import type { ObservableSnapshot } from '@deepseek-ai/dsh-client-store'
import type { RemoteResult } from '@deepseek-ai/dsh-typert-protocol'
import type {
  CoordinatorId, MachineCheck, MachineId, MachineView, PairingCode, RemoteApprovalDecision, RemotePermissionMode,
  RemoteWorkersView, WorkerView,
} from '../types.ts'
import type { RemoteWorkersKey } from './locales.ts'

/** What the page knows about this computer. */
export interface RemoteWorkersSnapshot {
  /** Latest Host state; undefined until the first one arrives. */
  readonly view: RemoteWorkersView | undefined
}

/** Holds the latest Host state and notifies subscribers. */
export class RemoteWorkersStore implements ObservableSnapshot<RemoteWorkersSnapshot> {
  private snapshot: RemoteWorkersSnapshot = { view: undefined }
  private readonly listeners = new Set<() => void>()

  /** @returns the current state. */
  getSnapshot(): RemoteWorkersSnapshot {
    return this.snapshot
  }

  /** @param listener - called after each change. @returns unsubscribe. */
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  /**
   * Replace the page's state and notify its readers.
   * @param view - the Host state, or undefined while the stream is not connected.
   */
  publish(view: RemoteWorkersView | undefined): void {
    this.snapshot = { view }
    for (const listener of this.listeners) listener()
  }

  /**
   * Show the worker side an operation returned before the stream delivers it; nothing happens before the first state.
   * @param worker - the worker side the operation returned.
   */
  publishWorker(worker: WorkerView): void {
    const view = this.snapshot.view
    if (view !== undefined) this.publish({ ...view, worker })
  }
}

/** The outcome of an operation: its value, or the copy key of why it failed. */
export type Outcome<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: RemoteWorkersKey }

/** The generated `urjarvisRemoteWorkers` client methods the page calls. */
export interface RemoteWorkersRemote {
  setAccepting(accepting: boolean): Promise<RemoteResult<WorkerView>>
  setPermissionMode(mode: RemotePermissionMode): Promise<RemoteResult<WorkerView>>
  createPairingCode(): Promise<RemoteResult<PairingCode>>
  revokeComputer(id: CoordinatorId): Promise<RemoteResult<WorkerView>>
  pair(code: string, address: string): Promise<RemoteResult<MachineView>>
  checkMachine(id: MachineId): Promise<RemoteResult<MachineCheck>>
  removeMachine(id: MachineId): Promise<RemoteResult<void>>
  decideApproval(id: string, decision: RemoteApprovalDecision): Promise<RemoteResult<void>>
}

/** The page's operations; each reports a failure as the copy key the page shows. */
export interface RemoteWorkersOperations {
  setAccepting: (accepting: boolean) => Promise<Outcome<WorkerView>>
  setPermissionMode: (mode: RemotePermissionMode) => Promise<Outcome<WorkerView>>
  createPairingCode: () => Promise<Outcome<PairingCode>>
  revokeComputer: (id: CoordinatorId) => Promise<Outcome<WorkerView>>
  /** @param address - `host:port`, or an empty string for the code's addresses. */
  pair: (code: string, address: string) => Promise<Outcome<MachineView>>
  checkMachine: (id: MachineId) => Promise<Outcome<MachineCheck>>
  removeMachine: (id: MachineId) => Promise<Outcome<void>>
  decideApproval: (id: string, decision: RemoteApprovalDecision) => Promise<Outcome<void>>
}

const ERROR_TEXT: Readonly<Record<string, RemoteWorkersKey>> = {
  'urjarvisRemoteWorkers/owner-only': 'error.ownerOnly',
  'urjarvisRemoteWorkers/listen-failed': 'error.listenFailed',
  'urjarvisRemoteWorkers/not-accepting': 'error.notAccepting',
  'urjarvisRemoteWorkers/unknown-computer': 'error.unknownComputer',
  'urjarvisRemoteWorkers/invalid-code': 'error.invalidCode',
  'urjarvisRemoteWorkers/invalid-address': 'error.invalidAddress',
  'urjarvisRemoteWorkers/certificate-mismatch': 'error.certificateMismatch',
  'urjarvisRemoteWorkers/unreachable': 'error.unreachable',
  'urjarvisRemoteWorkers/code-used': 'error.codeUsed',
  'urjarvisRemoteWorkers/pair-failed': 'error.pairFailed',
  'urjarvisRemoteWorkers/store-unreadable': 'error.storeUnreadable',
  'urjarvisRemoteWorkers/invalid-permission-mode': 'error.invalidPermissionMode',
  'urjarvisRemoteWorkers/unknown-approval': 'error.unknownApproval',
}

/**
 * Bind the page's operations to the generated client; a call that changes the worker side also updates `store` at
 * once, before the stream delivers it.
 * @param remote - generated `urjarvisRemoteWorkers` client methods.
 * @param store - the page's store.
 * @returns operations that never reject: a failed call, or one that did not reach the Host, is an outcome.
 */
export function remoteWorkersOperations(remote: RemoteWorkersRemote, store: RemoteWorkersStore): RemoteWorkersOperations {
  const reach = async <T>(call: () => Promise<RemoteResult<T>>): Promise<Outcome<T>> => {
    let result: RemoteResult<T>
    try {
      result = await call()
    } catch (error) {
      // An assembly fault of the generated client: the page reports the Host as unreachable.
      void error
      return { ok: false, error: 'error.network' }
    }
    if (result.ok) return { ok: true, value: result.value }
    return { ok: false, error: ERROR_TEXT[result.error.code] ?? 'error.network' }
  }
  const worker = (outcome: Outcome<WorkerView>): Outcome<WorkerView> => {
    if (outcome.ok) store.publishWorker(outcome.value)
    return outcome
  }
  return {
    setAccepting: async accepting => worker(await reach(() => remote.setAccepting(accepting))),
    setPermissionMode: async mode => worker(await reach(() => remote.setPermissionMode(mode))),
    createPairingCode: () => reach(() => remote.createPairingCode()),
    revokeComputer: async id => worker(await reach(() => remote.revokeComputer(id))),
    pair: (code, address) => reach(() => remote.pair(code, address)),
    checkMachine: id => reach(() => remote.checkMachine(id)),
    removeMachine: id => reach(() => remote.removeMachine(id)),
    decideApproval: (id, decision) => reach(() => remote.decideApproval(id, decision)),
  }
}
