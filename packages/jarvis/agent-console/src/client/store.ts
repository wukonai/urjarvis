/** Reactive client store and RPC operations for the Agent Console. */

import type { ObservableSnapshot } from '@deepseek-ai/dsh-client-store'
import type { RemoteResult } from '@deepseek-ai/dsh-typert-protocol'
import type { AgentConsoleView, ConsoleCustomAgentInput, ConsoleTaskStatus } from '../types.ts'
import type { AgentConsoleKey } from './locales.ts'

export interface AgentConsoleSnapshot {
  readonly view: AgentConsoleView | undefined
}

export class AgentConsoleStore implements ObservableSnapshot<AgentConsoleSnapshot> {
  private snapshot: AgentConsoleSnapshot = { view: undefined }
  private readonly listeners = new Set<() => void>()

  getSnapshot(): AgentConsoleSnapshot {
    return this.snapshot
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  publish(view: AgentConsoleView | undefined): void {
    this.snapshot = { view }
    for (const listener of this.listeners) listener()
  }
}

export type ConsoleOutcome<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: AgentConsoleKey }

export interface AgentConsoleRemote {
  refreshAgents(): Promise<RemoteResult<AgentConsoleView>>
  upsertCustomAgent(input: ConsoleCustomAgentInput): Promise<RemoteResult<AgentConsoleView>>
  removeCustomAgent(id: string): Promise<RemoteResult<AgentConsoleView>>
  cancelWorker(workerId: string): Promise<RemoteResult<AgentConsoleView>>
  answerQuestion(workerId: string, answer: string, questionId?: string): Promise<RemoteResult<AgentConsoleView>>
  updateTaskStatus(taskId: string, status: ConsoleTaskStatus): Promise<RemoteResult<AgentConsoleView>>
}

export interface AgentConsoleOperations {
  refreshAgents: () => Promise<ConsoleOutcome<AgentConsoleView>>
  upsertCustomAgent: (input: ConsoleCustomAgentInput) => Promise<ConsoleOutcome<AgentConsoleView>>
  removeCustomAgent: (id: string) => Promise<ConsoleOutcome<AgentConsoleView>>
  cancelWorker: (workerId: string) => Promise<ConsoleOutcome<AgentConsoleView>>
  answerQuestion: (workerId: string, answer: string, questionId?: string) => Promise<ConsoleOutcome<AgentConsoleView>>
  updateTaskStatus: (taskId: string, status: ConsoleTaskStatus) => Promise<ConsoleOutcome<AgentConsoleView>>
}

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
