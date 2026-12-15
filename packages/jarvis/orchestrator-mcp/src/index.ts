/**
 * `@urjarvis/dsh-orchestrator-mcp` — Local HTTP MCP orchestrator, CLI bridge, resumable
 * multi-agent worker manager, event-driven wake-up queue, and shared Task DAG board.
 *
 * @module @urjarvis/dsh-orchestrator-mcp
 */

import { Context, Service } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-credentials'
import { MAX_TIMER_DELAY_MS } from '@deepseek-ai/dsh-timeout'
import type {} from '@deepseek-ai/dsh-tools'
import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import type {} from '@deepseek-ai/dsh-working-directory'
import z from '@deepseek-ai/schemastery'
import type {} from '@urjarvis/dsh-external-agents'
import { buildCliBridgeEnv, buildCliSkillInstruction } from './cli-bridge.ts'
import { buildOrchestratorToolSpecs, LocalOrchestratorHttpServer, type OrchestratorToolSpec } from './mcp-server.ts'
import { registerBuiltinOrchestratorTools } from './tools.ts'
import type {
  Config,
  CreateOrchestratorTaskRequest,
  OrchestratorTaskView,
  OrchestratorWorkerView,
  SpawnWorkerRequest,
  UpdateOrchestratorTaskRequest,
  WaitWorkersResult,
  WorkerQuestionView,
} from './types.ts'
import { OrchestratorWorkerManager } from './worker-manager.ts'

export type * from './types.ts'
export { OrchestratorWorkerManager } from './worker-manager.ts'
export { LocalOrchestratorHttpServer, buildOrchestratorToolSpecs, type OrchestratorToolSpec } from './mcp-server.ts'
export { buildCliBridgeEnv, buildCliSkillInstruction, resolveOrchestratorCliPath } from './cli-bridge.ts'
export { parseCliCommand, runOrchestratorCli } from './cli.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Unified local multi-agent orchestrator, MCP server, and shared Task DAG board. */
    urjarvisOrchestrator: OrchestratorMcpService
  }
  interface Events {
    /** Emitted whenever worker status, pending questions, or task DAG state changes. @mode emit */
    'urjarvis-orchestrator/updated'(): void
  }
}

const DEFAULT_WAIT_TIMEOUT_MS = 300_000
const DEFAULT_BRANCH_PREFIX = 'jarvis-worker-'

/**
 * Cordis service (`ctx.urjarvisOrchestrator`) exposing local HTTP MCP + CLI bridge injection
 * for external agents, parity tools for built-in agents, and `@Remote` RPCs for the Agent Console UI.
 */
export class OrchestratorMcpService extends TypertRemoteService {
  static inject = ['urjarvisExternalAgents']

  static Config: z<Config> = z.object({
    autoInjectMcp: z.boolean().default(true),
    defaultWaitTimeoutMs: z.number().min(100).max(MAX_TIMER_DELAY_MS).default(DEFAULT_WAIT_TIMEOUT_MS),
    branchPrefix: z.string().min(1).default(DEFAULT_BRANCH_PREFIX),
    registerBuiltinTools: z.boolean().default(true),
  })

  readonly manager: OrchestratorWorkerManager
  readonly httpServer: LocalOrchestratorHttpServer
  private readonly toolSpecs: readonly OrchestratorToolSpec[]
  private readonly autoInjectMcp: boolean
  private readonly registerBuiltinTools: boolean

  constructor(ctx: Context, config: Config = {}) {
    super(ctx, 'urjarvisOrchestrator')
    this.autoInjectMcp = config.autoInjectMcp ?? true
    this.registerBuiltinTools = config.registerBuiltinTools ?? true
    const defaultWaitTimeoutMs = config.defaultWaitTimeoutMs ?? DEFAULT_WAIT_TIMEOUT_MS
    const branchPrefix = config.branchPrefix ?? DEFAULT_BRANCH_PREFIX

    this.manager = new OrchestratorWorkerManager(ctx, ctx.urjarvisExternalAgents, branchPrefix)
    this.toolSpecs = buildOrchestratorToolSpecs(ctx.urjarvisExternalAgents, this.manager, defaultWaitTimeoutMs)
    this.httpServer = new LocalOrchestratorHttpServer(this.toolSpecs, () => this.defaultCwd())
  }

  protected async [Service.init](): Promise<void> {
    const ctx = this.ctx
    await this.manager.restore()
    await this.httpServer.start()

    const unsubChanges = this.manager.onChange(() => {
      ctx.emit('urjarvis-orchestrator/updated')
    })

    const disposeMcpProvider = this.autoInjectMcp
      ? ctx.urjarvisExternalAgents.registerMcpProvider((injectionCtx) => {
        const cliEnv = buildCliBridgeEnv(this.httpServer, {
          role: injectionCtx.role,
          ...injectionCtx.workerId === undefined ? {} : { workerId: injectionCtx.workerId },
          cwd: injectionCtx.cwd,
        })
        if (injectionCtx.agent.capabilities.mcp) {
          return {
            mcpServers: [
              this.httpServer.mcpServerFor({
                role: injectionCtx.role,
                ...injectionCtx.workerId === undefined ? {} : { workerId: injectionCtx.workerId },
                cwd: injectionCtx.cwd,
              }),
            ],
            env: cliEnv,
          }
        }
        return {
          env: cliEnv,
          systemInstruction: buildCliSkillInstruction(injectionCtx.role),
        }
      })
      : undefined

    if (this.registerBuiltinTools) {
      ctx.inject(['tools'], (sub) => {
        registerBuiltinOrchestratorTools(sub, this.toolSpecs, () => this.defaultCwd())
      })
    }

    ctx.effect(() => () => {
      unsubChanges()
      disposeMcpProvider?.()
      this.manager.disposeAll()
      return this.httpServer.close()
    }, 'urjarvis-orchestrator: lifecycle')
  }

  /** List all local orchestrated workers. */
  @Remote
  listWorkers(): OrchestratorWorkerView[] {
    return this.manager.listWorkers()
  }

  /** Inspect one worker by id. */
  @Remote
  getWorker(workerId: string): OrchestratorWorkerView | undefined {
    return this.manager.getWorker(workerId)
  }

  /** List all pending worker questions and permission escalations. */
  @Remote
  listPendingQuestions(): WorkerQuestionView[] {
    return this.manager.listPendingQuestions()
  }

  /** Spawn a new local external-agent worker. */
  @Remote
  async spawnWorker(request: SpawnWorkerRequest): Promise<OrchestratorWorkerView> {
    return await this.manager.spawnWorker({
      ...request,
      cwd: request.cwd.trim().length > 0 ? request.cwd : this.defaultCwd(),
    })
  }

  /** Send a follow-up message to an existing worker, resuming its native session. */
  @Remote
  async sendToWorker(workerId: string, prompt: string): Promise<OrchestratorWorkerView> {
    return await this.manager.sendToWorker(workerId, prompt)
  }

  /** Cancel a running or waiting worker. */
  @Remote
  cancelWorker(workerId: string): OrchestratorWorkerView {
    return this.manager.cancelWorker(workerId)
  }

  /** Answer a worker's pending question or permission escalation. */
  @Remote
  answerWorkerQuestion(workerId: string, answer: string, questionId?: string): OrchestratorWorkerView {
    return this.manager.answerWorkerQuestion(workerId, answer, questionId)
  }

  /** Event-driven async wait for workers. */
  async waitWorkers(workerIds?: readonly string[], timeoutMs?: number, signal?: AbortSignal): Promise<WaitWorkersResult> {
    return await this.manager.waitWorkers(workerIds, timeoutMs, signal)
  }

  /** List all tasks on the shared DAG board. */
  @Remote
  async listTasks(): Promise<OrchestratorTaskView[]> {
    return await this.manager.listTasks()
  }

  /** Create a task on the shared DAG board. */
  @Remote
  async createTask(request: CreateOrchestratorTaskRequest): Promise<OrchestratorTaskView> {
    return await this.manager.createTask(request)
  }

  /** Update a task on the shared DAG board. */
  @Remote
  async updateTask(request: UpdateOrchestratorTaskRequest): Promise<OrchestratorTaskView> {
    return await this.manager.updateTask(request)
  }

  private defaultCwd(): string {
    return this.ctx.get('workingDirectory')?.defaultDirectory ?? process.cwd()
  }
}

export default OrchestratorMcpService
