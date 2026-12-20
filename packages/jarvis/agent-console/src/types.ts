/**
 * Shared client/host view types for the unified URJARVIS Agent Console.
 * Kept free of Node-only imports so both Host and Browser bundles share the exact contract.
 */

export type ConsoleAgentCategory = 'coding' | 'office' | 'custom'
/** Wire protocol used to drive an external agent CLI. */
export type ConsoleAgentProtocol = 'oar' | 'acp' | 'stream-json' | 'pty'
/** Local login readiness reported during agent discovery. */
export type ConsoleAgentAuthState = 'logged_in' | 'logged_out' | 'unknown'

/** Read-only console projection of one discovered or custom external agent. */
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

/** User-supplied custom CLI agent definition stored by the external-agent registry. */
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

/** Lifecycle status of an orchestrated local worker. */
export type ConsoleWorkerStatus = 'running' | 'waiting_input' | 'idle' | 'completed' | 'cancelled' | 'error'

/** Read-only console projection of one orchestrated local worker. */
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

/** Pending worker question or permission escalation shown in the console. */
export interface ConsoleQuestionView {
  readonly id: string
  readonly workerId: string
  readonly workerTitle: string
  readonly question: string
  readonly options?: readonly string[]
  readonly kind: 'question' | 'permission'
  readonly createdAt: number
}

/** Lifecycle status of a shared task DAG entry. */
export type ConsoleTaskStatus = 'pending' | 'in_progress' | 'completed' | 'cancelled'

/** Read-only console projection of one shared task DAG entry. */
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

/** Read-only console projection of one paired remote computer. */
export interface ConsoleRemoteMachineView {
  readonly id: string
  readonly name: string
  readonly address: string
  readonly pairedAt: number
}

/** Complete aggregated Agent Console snapshot served to the browser. */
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
