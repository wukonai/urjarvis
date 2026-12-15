/**
 * Shared types for `@urjarvis/dsh-orchestrator-mcp`: multi-turn resumable workers,
 * worker-to-coordinator escalations, task DAG board, and orchestrator configuration.
 * @module @urjarvis/dsh-orchestrator-mcp/types
 */

import type { ExternalAgentProtocol, ExternalPermissionMode } from '@urjarvis/dsh-external-agents/types'

/** Lifecycle state of one orchestrated worker. */
export type OrchestratorWorkerStatus =
  | 'running'
  | 'waiting_input'
  | 'idle'
  | 'completed'
  | 'cancelled'
  | 'error'

/** Pending question or high-risk permission escalation raised by a worker. */
export interface WorkerQuestionView {
  readonly questionId: string
  readonly workerId: string
  readonly kind: 'question' | 'permission'
  readonly prompt: string
  readonly options?: readonly string[]
  readonly detail?: string
  readonly createdAt: number
}

/** Public snapshot of one orchestrated worker. */
export interface OrchestratorWorkerView {
  readonly workerId: string
  readonly name: string
  readonly agentId: string
  readonly protocol: ExternalAgentProtocol
  readonly status: OrchestratorWorkerStatus
  readonly cwd: string
  readonly branch?: string
  readonly worktreePath?: string
  readonly nativeSessionId?: string
  readonly taskId?: string
  readonly lastSummary?: string
  readonly diagnostic?: string
  readonly pendingQuestion?: WorkerQuestionView
  readonly turnCount: number
  readonly createdAt: number
  readonly updatedAt: number
}

/** Request to spawn a new background external-agent worker. */
export interface SpawnWorkerRequest {
  readonly agentId: string
  readonly prompt: string
  readonly cwd: string
  readonly name?: string
  readonly taskId?: string
  readonly isolate?: boolean
  readonly permissionMode?: ExternalPermissionMode
  readonly timeoutMs?: number
}

/** Task status in the orchestrator DAG board. */
export type OrchestratorTaskStatus = 'pending' | 'in_progress' | 'completed' | 'cancelled'

/** One task node in the orchestrator shared DAG board. */
export interface OrchestratorTaskView {
  readonly id: string
  readonly title: string
  readonly description?: string
  readonly status: OrchestratorTaskStatus
  readonly assignee?: string
  readonly blockedBy: readonly string[]
  readonly writeScopes: readonly string[]
  readonly ready: boolean
  readonly summary?: string
  readonly createdAt: number
  readonly updatedAt: number
}

/** Input to create a task on the DAG board. */
export interface CreateOrchestratorTaskRequest {
  readonly title: string
  readonly description?: string
  readonly assignee?: string
  readonly blockedBy?: readonly string[]
  readonly writeScopes?: readonly string[]
}

/** Input to update an existing task on the DAG board. */
export interface UpdateOrchestratorTaskRequest {
  readonly taskId: string
  readonly status?: OrchestratorTaskStatus
  readonly assignee?: string
  readonly summary?: string
  readonly blockedBy?: readonly string[]
  readonly writeScopes?: readonly string[]
}

/** Snapshot returned by `wait_workers` when one or more workers wake the coordinator. */
export interface WaitWorkersResult {
  readonly wokenBy: 'event' | 'immediate' | 'timeout'
  readonly workers: readonly OrchestratorWorkerView[]
  readonly pendingQuestions: readonly WorkerQuestionView[]
}

/** Configuration for `@urjarvis/dsh-orchestrator-mcp`. */
export interface Config {
  /** Whether to auto-inject the local MCP server into external agents (default true). */
  autoInjectMcp?: boolean
  /** Default timeout (ms) for `wait_workers` when omitted by the caller (default 300_000). */
  defaultWaitTimeoutMs?: number
  /** Default Git branch prefix for isolated worker worktrees (default `jarvis-worker-`). */
  branchPrefix?: string
  /** Whether to also register the orchestrator tools on `ctx.tools` for built-in agents (default true). */
  registerBuiltinTools?: boolean
}
