/** Reactive client store and RPC operations for the Agent Console. */

import type { ObservableSnapshot } from '@deepseek-ai/dsh-client-store'
import type { RemoteResult } from '@deepseek-ai/dsh-typert-protocol'
import type { AgentConsoleView, ConsoleCustomAgentInput, ConsoleTaskStatus } from '../types.ts'
import type { AgentConsoleKey } from './locales.ts'

/** Snapshot published to subscribers of the Agent Console client store. */
export interface AgentConsoleSnapshot {
  readonly view: AgentConsoleView | undefined
}

/** Observable snapshot store for the Agent Console client. */
export class AgentConsoleStore implements ObservableSnapshot<AgentConsoleSnapshot> {
  private snapshot: AgentConsoleSnapshot = { view: undefined }
  private readonly listeners = new Set<() => void>()

  getSnapshot(): AgentConsoleSnapshot {
    return this.snapshot
  }

  /**
   * Subscribe to snapshot changes.
   * @param listener - callback invoked after each publish.
   * @returns disposer that removes the listener.
   */
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  /**
   * Publish a new snapshot and notify listeners.
   * @param view - latest console view, or `undefined` while unavailable.
   */
  publish(view: AgentConsoleView | undefined): void {
    this.snapshot = { view }
    for (const listener of this.listeners) listener()
  }
}

/** Result of one Agent Console RPC operation with a localized error key on failure. */
export type ConsoleOutcome<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: AgentConsoleKey }

/** Typert remote methods used by the Agent Console client. */
export interface AgentConsoleRemote {
  refreshAgents(): Promise<RemoteResult<AgentConsoleView>>
  upsertCustomAgent(input: ConsoleCustomAgentInput): Promise<RemoteResult<AgentConsoleView>>
  removeCustomAgent(id: string): Promise<RemoteResult<AgentConsoleView>>
  cancelWorker(workerId: string): Promise<RemoteResult<AgentConsoleView>>
  answerQuestion(workerId: string, answer: string, questionId?: string): Promise<RemoteResult<AgentConsoleView>>
  updateTaskStatus(taskId: string, status: ConsoleTaskStatus): Promise<RemoteResult<AgentConsoleView>>
}

/** Client-side operations wrapping remote calls and updating the store. */
export interface AgentConsoleOperations {
  refreshAgents: () => Promise<ConsoleOutcome<AgentConsoleView>>
  upsertCustomAgent: (input: ConsoleCustomAgentInput) => Promise<ConsoleOutcome<AgentConsoleView>>
  removeCustomAgent: (id: string) => Promise<ConsoleOutcome<AgentConsoleView>>
  cancelWorker: (workerId: string) => Promise<ConsoleOutcome<AgentConsoleView>>
  answerQuestion: (workerId: string, answer: string, questionId?: string) => Promise<ConsoleOutcome<AgentConsoleView>>
  updateTaskStatus: (taskId: string, status: ConsoleTaskStatus) => Promise<ConsoleOutcome<AgentConsoleView>>
}

/**
 * Create client operations bound to a remote and snapshot store.
 * @param remote - mounted `urjarvisAgentConsole` remote methods.
 * @param store - snapshot store updated after successful calls.
 * @returns typed operations for the Agent Console UI.
 */
export function agentConsoleOperations(remote: AgentConsoleRemote, store: AgentConsoleStore): AgentConsoleOperations {
  const run = async (call: () => Promise<RemoteResult<AgentConsoleView>>): Promise<ConsoleOutcome<AgentConsoleView>> => {
    try {
      const result = await call()
      if (!result.ok) return { ok: false, error: 'error.actionFailed' }
      store.publish(result.value)
      return { ok: true, value: result.value }
    } catch {
      return { ok: false, error: 'error.actionFailed' }
    }
  }

  return {
    refreshAgents: () => run(() => remote.refreshAgents()),
    upsertCustomAgent: input => run(() => remote.upsertCustomAgent(input)),
    removeCustomAgent: id => run(() => remote.removeCustomAgent(id)),
    cancelWorker: workerId => run(() => remote.cancelWorker(workerId)),
    answerQuestion: (workerId, answer, questionId) => run(() => remote.answerQuestion(workerId, answer, questionId)),
    updateTaskStatus: (taskId, status) => run(() => remote.updateTaskStatus(taskId, status)),
  }
}
