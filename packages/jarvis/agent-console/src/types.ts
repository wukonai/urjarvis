/**
 * Shared client/host view types for the unified URJARVIS Agent Console.
 * Kept free of Node-only imports so both Host and Browser bundles share the exact contract.
 */

export type ConsoleAgentCategory = 'coding' | 'office' | 'custom'
export type ConsoleAgentProtocol = 'oar' | 'acp' | 'stream-json' | 'pty'
export type ConsoleAgentAuthState = 'logged_in' | 'logged_out' | 'unknown'

export interface ConsoleAgentView {
  readonly id: string
  readonly name: string
  readonly category: ConsoleAgentCategory
  readonly protocol: ConsoleAgentProtocol
  readonly available: boolean
  readonly authState: ConsoleAgentAuthState
  readonly version?: string
  readonly command?: string
  readonly detail?: string
  readonly supportsMcp: boolean
  readonly supportsResume: boolean
}

export interface ConsoleCustomAgentInput {
  readonly id: string
  readonly name: string
  readonly category: ConsoleAgentCategory
  readonly command: string
  readonly args?: readonly string[]
  readonly protocol: 'acp' | 'stream-json' | 'pty'
  readonly promptFlag?: string
  readonly cwdFlag?: string
  readonly resumeFlag?: string
  readonly mcpConfigFlag?: string
}

export type ConsoleWorkerStatus = 'running' | 'waiting_input' | 'idle' | 'completed' | 'cancelled' | 'error'

export interface ConsoleWorkerView {
  readonly id: string
  readonly title: string
  readonly agentId: string
  readonly status: ConsoleWorkerStatus
  readonly cwd: string
  readonly branch?: string
  readonly turnCount: number
  readonly updatedAt: number
  readonly lastAnswer?: string
  readonly diagnostic?: string
  readonly pendingQuestion?: ConsoleQuestionView
}

export interface ConsoleQuestionView {
  readonly id: string
  readonly workerId: string
  readonly workerTitle: string
  readonly question: string
  readonly options?: readonly string[]
  readonly kind: 'question' | 'permission'
  readonly createdAt: number
}

export type ConsoleTaskStatus = 'pending' | 'in_progress' | 'completed' | 'cancelled'

export interface ConsoleTaskView {
  readonly id: string
  readonly title: string
  readonly description?: string
  readonly status: ConsoleTaskStatus
  readonly blockedBy: readonly string[]
  readonly writeScopes: readonly string[]
  readonly assignedWorkerId?: string
  readonly ready: boolean
  readonly updatedAt: number
}

export interface ConsoleRemoteMachineView {
  readonly id: string
  readonly name: string
  readonly address: string
  readonly pairedAt: number
}

export interface AgentConsoleView {
  /** Only locally detected available agents plus user-configured custom CLIs. */
  readonly agents: readonly ConsoleAgentView[]
  readonly customAgents: readonly ConsoleCustomAgentInput[]
  readonly workers: readonly ConsoleWorkerView[]
  readonly questions: readonly ConsoleQuestionView[]
  readonly tasks: readonly ConsoleTaskView[]
  readonly remoteMachines: readonly ConsoleRemoteMachineView[]
}

declare module '@deepseek-ai/dsh-typert-protocol' {
  interface RemoteErrorDetailsMap {
    /** External agents or orchestrator service is unavailable on this host. */
    'urjarvisAgentConsole/unavailable': Record<string, never>
  }
}
