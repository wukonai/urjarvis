/**
 * `@urjarvis/dsh-agent-console` — Host service aggregating local external agents,
 * orchestrated workers, pending worker questions/approvals, task DAG state, and
 * paired remote computers for the unified Agent Console sidebar & engine switcher.
 */

import { Context } from '@deepseek-ai/cordis'
import { Remote, RemoteError, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import z from '@deepseek-ai/schemastery'
import type {} from '@urjarvis/dsh-external-agents'
import type {} from '@urjarvis/dsh-orchestrator-mcp'
import type {} from '@urjarvis/dsh-remote-workers'
import type {
  AgentConsoleView,
  ConsoleAgentView,
  ConsoleCustomAgentInput,
  ConsoleQuestionView,
  ConsoleRemoteMachineView,
  ConsoleTaskStatus,
  ConsoleTaskView,
  ConsoleWorkerView,
} from './types.ts'

export type * from './types.ts'

/** Host configuration for `AgentConsoleService`. */
export interface Config {
  /** Maximum number of workers returned in one snapshot. */
  readonly maxWorkers?: number
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Unified Agent Console aggregation service. */
    urjarvisAgentConsole: AgentConsoleService
  }
}

/**
 * Cordis host service (`ctx.urjarvisAgentConsole`) serving the Agent Console sidebar
 * and composer engine switcher through Typert `@Remote` methods and a live `watch` stream.
 */
export class AgentConsoleService extends TypertRemoteService {
  static inject: readonly string[] = []

  static Config: z<Config> = z.object({
    maxWorkers: z.number().min(1).max(500).default(100),
  })

  private readonly maxWorkers: number

  constructor(ctx: Context, config: Config = {}) {
    super(ctx, 'urjarvisAgentConsole')
    this.maxWorkers = config.maxWorkers ?? 100
  }

  /**
   * Collect a fresh unified snapshot of detected local agents, workers, questions, DAG tasks, and remote machines.
   * @returns aggregated read-only console view.
   */
  @Remote
  async snapshot(): Promise<AgentConsoleView> {
    const externalAgents = this.ctx.get('urjarvisExternalAgents')
    const orchestrator = this.ctx.get('urjarvisOrchestrator')
    const remoteWorkers = this.ctx.get('urjarvisRemoteWorkers')

    const allAgents = externalAgents === undefined ? [] : await externalAgents.listAgents()
    const customList = externalAgents === undefined ? [] : await externalAgents.listCustomAgents()

    // Dynamically show ONLY locally detected available agents + user-registered custom CLIs.
    const visibleAgents: ConsoleAgentView[] = allAgents
      .filter(a => a.available || a.category === 'custom')
      .map(a => ({
        id: a.id,
        name: a.name,
        category: a.category,
        protocol: a.protocol,
        available: a.available,
        authState: a.authState,
        ...a.version === undefined ? {} : { version: a.version },
        ...a.command === undefined ? {} : { command: a.command },
        ...a.detail === undefined ? {} : { detail: a.detail },
        supportsMcp: a.capabilities.mcp,
        supportsResume: a.capabilities.resume,
      }))

    const customAgents: ConsoleCustomAgentInput[] = customList.map(c => ({
      id: c.id,
      name: c.name,
      category: c.category ?? 'custom',
      command: c.command,
      ...c.args === undefined ? {} : { args: c.args },
      protocol: c.protocol,
      ...c.promptFlag === undefined ? {} : { promptFlag: c.promptFlag },
      ...c.cwdFlag === undefined ? {} : { cwdFlag: c.cwdFlag },
      ...c.resumeFlag === undefined ? {} : { resumeFlag: c.resumeFlag },
      ...c.mcpConfigFlag === undefined ? {} : { mcpConfigFlag: c.mcpConfigFlag },
    }))

    const rawWorkers = orchestrator === undefined ? [] : orchestrator.listWorkers().slice(0, this.maxWorkers)
    const workers: ConsoleWorkerView[] = rawWorkers.map(w => ({
      id: w.workerId,
      title: w.name,
      agentId: w.agentId,
      status: w.status,
      cwd: w.cwd,
      ...w.branch === undefined ? {} : { branch: w.branch },
      turnCount: w.turnCount,
      updatedAt: w.updatedAt,
      ...w.lastSummary === undefined ? {} : { lastAnswer: w.lastSummary },
      ...w.diagnostic === undefined ? {} : { diagnostic: w.diagnostic },
      ...w.pendingQuestion === undefined
        ? {}
        : {
          pendingQuestion: {
            id: w.pendingQuestion.questionId,
            workerId: w.pendingQuestion.workerId,
            workerTitle: w.name,
            question: w.pendingQuestion.prompt,
            ...w.pendingQuestion.options === undefined ? {} : { options: w.pendingQuestion.options },
            kind: w.pendingQuestion.kind,
            createdAt: w.pendingQuestion.createdAt,
          },
        },
    }))

    const workerTitles = new Map(rawWorkers.map(w => [w.workerId, w.name]))
    const rawQuestions = orchestrator === undefined ? [] : orchestrator.listPendingQuestions()
    const questions: ConsoleQuestionView[] = rawQuestions.map(q => ({
      id: q.questionId,
      workerId: q.workerId,
      workerTitle: workerTitles.get(q.workerId) ?? q.workerId,
      question: q.prompt,
      ...q.options === undefined ? {} : { options: q.options },
      kind: q.kind,
      createdAt: q.createdAt,
    }))
    const remoteApprovals: ConsoleQuestionView[] = remoteWorkers === undefined
      ? []
      : remoteWorkers.pendingApprovals().map(a => ({
        id: `remote-approval:${a.id}`,
        workerId: `remote:${a.machineId}`,
        workerTitle: `${a.machineName} · ${a.taskTitle}`,
        question: `[${a.toolName}] ${a.reason ?? 'Permission requested'}`,
        options: ['Allow', 'Deny'],
        kind: 'permission',
        createdAt: a.createdAt,
      }))

    const rawTasks = orchestrator === undefined ? [] : await orchestrator.listTasks()
    const tasks: ConsoleTaskView[] = rawTasks.map(t => ({
      id: t.id,
      title: t.title,
      ...t.description === undefined ? {} : { description: t.description },
      status: t.status,
      blockedBy: [...t.blockedBy],
      writeScopes: [...t.writeScopes],
      ...t.assignee === undefined ? {} : { assignedWorkerId: t.assignee },
      ready: t.ready,
      updatedAt: t.updatedAt,
    }))

    let remoteMachines: ConsoleRemoteMachineView[] = []
    if (remoteWorkers !== undefined) {
      try {
        const list = await remoteWorkers.machines()
        remoteMachines = list.map(m => ({
          id: String(m.id),
          name: m.name,
          address: m.address,
          pairedAt: m.pairedAt,
        }))
      } catch (error) {
        this.ctx.logger.warn('urjarvis-agent-console: listing paired remote computers failed', error)
        remoteMachines = []
      }
    }

    return {
      agents: visibleAgents,
      customAgents,
      workers,
      questions: [...questions, ...remoteApprovals],
      tasks,
      remoteMachines,
    }
  }

  /**
   * Force re-probing local external agents and return the updated snapshot.
   * @returns refreshed console view.
   */
  @Remote
  async refreshAgents(): Promise<AgentConsoleView> {
    const externalAgents = this.ctx.get('urjarvisExternalAgents')
    if (externalAgents !== undefined) {
      await externalAgents.refreshAgents()
    }
    return await this.snapshot()
  }

  /**
   * Register or update a custom CLI agent from the Agent Console UI.
   * @param input - custom agent definition to store.
   * @returns console view after the change.
   */
  @Remote
  async upsertCustomAgent(input: ConsoleCustomAgentInput): Promise<AgentConsoleView> {
    const externalAgents = this.ctx.get('urjarvisExternalAgents')
    if (externalAgents === undefined) {
      throw new RemoteError('urjarvisAgentConsole/unavailable', 'External agents service is not enabled', {})
    }
    await externalAgents.upsertCustomAgent(input)
    return await this.snapshot()
  }

  /**
   * Remove a custom CLI agent by id from the Agent Console UI.
   * @param id - custom agent identifier to delete.
   * @returns console view after the change.
   */
  @Remote
  async removeCustomAgent(id: string): Promise<AgentConsoleView> {
    const externalAgents = this.ctx.get('urjarvisExternalAgents')
    if (externalAgents === undefined) {
      throw new RemoteError('urjarvisAgentConsole/unavailable', 'External agents service is not enabled', {})
    }
    await externalAgents.removeCustomAgent(id)
    return await this.snapshot()
  }

  /**
   * Cancel a running or waiting local worker.
   * @param workerId - orchestrator worker identifier.
   * @returns console view after cancellation.
   */
  @Remote
  async cancelWorker(workerId: string): Promise<AgentConsoleView> {
    const orchestrator = this.ctx.get('urjarvisOrchestrator')
    if (orchestrator === undefined) {
      throw new RemoteError('urjarvisAgentConsole/unavailable', 'Orchestrator service is not enabled', {})
    }
    orchestrator.cancelWorker(workerId)
    return await this.snapshot()
  }

  /**
   * Answer a worker's pending question or permission escalation card.
   * @param workerId - orchestrator worker identifier.
   * @param answer - user reply or allow/reject text.
   * @param questionId - optional pending question or remote-approval identifier.
   * @returns console view after the answer is routed.
   */
  @Remote
  async answerQuestion(workerId: string, answer: string, questionId?: string): Promise<AgentConsoleView> {
    if (questionId !== undefined && questionId.startsWith('remote-approval:')) {
      const remoteWorkers = this.ctx.get('urjarvisRemoteWorkers')
      if (remoteWorkers === undefined) {
        throw new RemoteError('urjarvisAgentConsole/unavailable', 'Remote workers service is not enabled', {})
      }
      const approvalId = questionId.slice('remote-approval:'.length)
      const normalized = answer.trim().toLowerCase()
      const isAllow = normalized === 'y'
        || /\b(allow|approve|yes)\b/.test(normalized)
        || normalized.includes('允许')
        || normalized.includes('同意')
      await remoteWorkers.decideApproval(approvalId, isAllow ? 'allow' : 'reject', new AbortController().signal)
      return await this.snapshot()
    }
    const orchestrator = this.ctx.get('urjarvisOrchestrator')
    if (orchestrator === undefined) {
      throw new RemoteError('urjarvisAgentConsole/unavailable', 'Orchestrator service is not enabled', {})
    }
    orchestrator.answerWorkerQuestion(workerId, answer, questionId)
    return await this.snapshot()
  }

  /**
   * Update a task status on the shared Task DAG board.
   * @param taskId - shared task identifier.
   * @param status - new task status.
   * @returns console view after the update.
   */
  @Remote
  async updateTaskStatus(taskId: string, status: ConsoleTaskStatus): Promise<AgentConsoleView> {
    const orchestrator = this.ctx.get('urjarvisOrchestrator')
    if (orchestrator === undefined) {
      throw new RemoteError('urjarvisAgentConsole/unavailable', 'Orchestrator service is not enabled', {})
    }
    await orchestrator.updateTask({ taskId, status })
    return await this.snapshot()
  }

  /**
   * Stream live Agent Console snapshots whenever local agents, workers, or tasks change.
   * @param signal - abort signal ending the stream.
   * @returns async iterable of updated console views.
   */
  @Remote({ name: 'watch', mode: 'stream' })
  async *watch(signal: AbortSignal): AsyncIterable<AgentConsoleView> {
    const state = { dirty: false }
    let wake: (() => void) | undefined
    const trigger = (): void => {
      state.dirty = true
      const fn = wake
      wake = undefined
      fn?.()
    }
    const isAborted = (): boolean => signal.aborted

    const offAgents = this.ctx.on('urjarvis-external-agents/updated', trigger)
    const offOrchestrator = this.ctx.on('urjarvis-orchestrator/updated', trigger)
    const offRemoteApprovals = this.ctx.get('urjarvisRemoteWorkers')?.watchApprovals(trigger)
    const onAbort = (): void => { trigger() }
    signal.addEventListener('abort', onAbort, { once: true })

    try {
      yield await this.snapshot()
      while (!isAborted()) {
        if (!state.dirty) {
          await new Promise<void>((resolve) => { wake = resolve })
        }
        if (isAborted()) break
        state.dirty = false
        yield await this.snapshot()
      }
    } finally {
      offAgents()
      offOrchestrator()
      offRemoteApprovals?.()
      signal.removeEventListener('abort', onAbort)
    }
  }
}

export default AgentConsoleService
