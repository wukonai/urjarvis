/**
 * Sending tasks to paired computers. The `dispatch_to_computer` tool starts a task, or a follow-up of an ended one,
 * as a background child of the calling Session through the `remote-computer` subagent backend, so the parent is
 * notified when it ends, like any other background agent. The backend asks the computer for the task's state with
 * long requests until it ends; stopping the child cancels the task there. While the task runs, this computer lends the
 * other one the parent's model. The tool exists only while at least one computer is paired, and its description names
 * them.
 */

import { randomUUID } from 'node:crypto'
import { basename } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import type { Context } from '@deepseek-ai/cordis'
import type { ModelSelection } from '@deepseek-ai/dsh-agent'
import { brandString } from '@deepseek-ai/dsh-brand'
import { HarnessError } from '@deepseek-ai/dsh-error'
import type { ContentBlock, LlmResolvedModelInfo } from '@deepseek-ai/dsh-llm'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type { ResolvedSubagentStartRequest, SubagentProvider, SubagentResult, SubagentRun } from '@deepseek-ai/dsh-subagent'
import { defineTool, ToolContextUnavailableError } from '@deepseek-ai/dsh-tools'
import type { CoordinatorApprovalRelay } from './approval-relay.ts'
import { normalizeRemote, remotesOf } from './git.ts'
import { ModelLending } from './model-lend.ts'
import type { LentModel } from './model-wire.ts'
import type { SenderSide } from './sender.ts'
import { startedReply, waitReply } from './task-wire.ts'
import type { StartedReply, WaitReply } from './task-wire.ts'
import type { MachineView } from './types.ts'
import { v2AgentsReply, v2StartedReply, v2TaskSnapshot, type V2TaskSnapshot, type V2WorkspaceTarget } from './v2-wire.ts'
import type { WireResult } from './wire.ts'

/** What sending tasks needs from the plugin's configuration. */
export interface DispatchOptions {
  readonly toolName: string
  readonly provider: string
  readonly branchPrefix: string
  /** Longest wait of one state request. */
  readonly pollWaitMs: number
  readonly requestTimeoutMs: number
  /** How long a task's computer may stay unreachable before the task is reported lost. */
  readonly unreachableLimitMs: number
  /** First pause before asking an unreachable computer again; each later pause doubles, up to 30 times it. */
  readonly retryDelayMs: number
  /** Largest model request or output batch of a lent model, in bytes. */
  readonly maxModelBytes: number
}

/** A task the tool asked the backend to start or continue. */
interface Plan {
  readonly mode: 'v1' | 'v2'
  readonly machine: MachineView
  readonly taskId: string
  readonly kind: 'start' | 'send'
  readonly title: string
  readonly prompt: string
  readonly branch: string
  readonly base: string | undefined
  readonly directory: string | undefined
  readonly agentId: string | undefined
  readonly gitRequested: boolean
  /** The parent's model, by its route here, omitted when running a Protocol v2 native remote agent. */
  readonly selection: ModelSelection | undefined
  /** The parent's model, as the other computer sees it, omitted for Protocol v2 tasks. */
  readonly model: LentModel | undefined
  reply?: StartedReply
}

/** Arguments of the tool. */
interface DispatchArgs {
  readonly computer: string
  readonly description: string
  readonly prompt: string
  readonly task?: string
  readonly branch?: string
  readonly base?: string
  readonly directory?: string
  readonly agent?: string
}

const STARTED_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    computer: { type: 'string', required: true },
    task: { type: 'string', required: true },
    agent: { type: 'string', required: true },
    project: { type: 'string', required: true },
    branch: { type: 'string', required: true },
  },
} as const

/** The longest pause between two state requests, as a multiple of the first. */
const MAX_RETRY_FACTOR = 30

/**
 * Register the tool and the backend while the tool and subagent services exist.
 * @param ctx - the plugin context.
 * @param sender - the paired computers.
 * @param options - names and limits.
 * @param approvalRelay - optional coordinator approval relay for remote prompts.
 */
export function registerDispatch(
  ctx: Context,
  sender: SenderSide,
  options: DispatchOptions,
  approvalRelay?: CoordinatorApprovalRelay,
): void {
  ctx.inject(['tools', 'subagents', 'llm'], (sub) => {
    // The tool hands each task to the backend through its prompt array, which the subagent service passes on as is.
    const plans = new WeakMap<readonly ContentBlock[], Plan>()
    // Tasks whose child is running, so a follow-up waits for the end.
    const running = new Set<string>()
    // Tasks executed via Protocol v2 so follow-ups resume over `/v2/tasks/send`.
    const v2Tasks = new Set<string>()

    const lending = new ModelLending(sub.llm, sender, options)
    sub.effect(() => () => { lending.dispose() }, 'remote-workers: lent models')

    sub.subagents.registerProvider(remoteProvider(sender, options, lending, plans, running, v2Tasks, approvalRelay))

    const tool = (machines: readonly MachineView[]) => defineTool({
      name: options.toolName,
      description: toolDescription(machines),
      parameters: {
        computer: { type: 'string', description: 'Name of the paired computer that runs the task.', required: true },
        description: { type: 'string', description: 'A few words describing the task, shown with it.', required: true },
        prompt: { type: 'string', description: 'The complete task, or the follow-up message when `task` is set. The other computer sees nothing of this conversation.', required: true },
        task: { type: 'string', description: 'ID of an ended task on that computer to continue: `prompt` goes to its Session and worktree.' },
        branch: { type: 'string', description: 'New branch for a new Git repository task, a few lowercase words joined by hyphens. Omit to generate one (ignored for non-Git direct workspace tasks).' },
        base: { type: 'string', description: 'Branch of the repository\'s remote to start a new Git task from, such as main; the computer fetches it first. Omit to start from that computer\'s current commit or run outside a Git checkout.' },
        directory: { type: 'string', description: 'Optional target directory path or workspace name on the paired computer for non-Git, system operations, device flashing, or Office tasks.' },
        agent: { type: 'string', description: 'Optional external agent ID installed on the paired computer (Protocol v2) to execute directly without borrowing this session\'s model.' },
      },
      output: {
        schema: STARTED_SCHEMA,
        render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
      },
      isConcurrencySafe: () => true,
      async execute(args: DispatchArgs, exec) {
        const parent = exec.agent
        if (parent === undefined) throw new ToolContextUnavailableError(`${options.toolName} requires a calling agent`)
        const machine = pickComputer(await sender.machines(), args.computer)
        if (args.task !== undefined && running.has(args.task)) {
          throw new HarnessError(`Task ${args.task} is still running; wait for its notice or stop it first`, 'REMOTE_TASK_RUNNING')
        }
        const selection = parent.model.current()
        const v2Mode = args.agent !== undefined
          || (args.task === undefined && selection === undefined)
          || (args.task !== undefined && v2Tasks.has(args.task))
        if (!v2Mode && selection === undefined) {
          throw new HarnessError('This session has no model to lend the other computer', 'REMOTE_TASK_NO_MODEL')
        }
        const model = !v2Mode && selection !== undefined
          ? lentModelOf(selection, await sub.llm.resolveModelInfo(selection.provider, selection.model, exec.signal))
          : undefined
        const taskId = args.task ?? randomUUID()
        const plan: Plan = {
          mode: v2Mode ? 'v2' : 'v1',
          machine, taskId, kind: args.task === undefined ? 'start' : 'send', title: args.description, prompt: args.prompt,
          branch: args.branch ?? `${options.branchPrefix}${taskId.slice(0, 8)}`, base: args.base,
          directory: args.directory, agentId: args.agent, gitRequested: args.branch !== undefined || args.base !== undefined,
          selection, model,
        }
        const prompt: ContentBlock[] = [{ type: 'text', text: args.prompt }]
        plans.set(prompt, plan)
        const activation = await sub.subagents.startActivation({
          provider: options.provider, label: args.description, prompt, parent, signal: exec.signal, delivery: 'parent',
        })
        // The backend stored the reply before the activation was published.
        const reply = plan.reply as StartedReply
        return { computer: machine.name, task: taskId, agent: activation.name, project: reply.project, branch: reply.branch }
      },
      presentCall: args => ({ card: 'generic', title: options.toolName, rawInput: args }),
    })

    // Register the tool for the current computers, and again after each change.
    sub.effect(() => {
      let unregister: (() => void) | undefined
      const unwatch = sender.watch((machines) => {
        unregister?.()
        unregister = undefined
        if (machines instanceof Error) {
          sub.logger.warn('remote-workers: no task can be sent: %s', String(machines.cause))
          return
        }
        if (machines.length > 0) unregister = sub.tools.register(tool(machines))
      })
      return () => {
        unwatch()
        unregister?.()
      }
    }, 'remote-workers: dispatch tool')
  })
}

/**
 * The model-facing description, naming the paired computers.
 * @param machines - the paired computers, at least one.
 * @returns the description.
 */
export function toolDescription(machines: readonly MachineView[]): string {
  const names = machines.map(machine => machine.name).join(', ')
  return `Send a task to another computer of the user. Paired computers: ${names}. Works both for shared Git repositories (running in an isolated Git worktree and branch on the paired computer) and for non-Git system operations, device tasks, or Office workflows — automatically creating or reusing a matching peer workspace when no shared repo exists, and forwarding worker permission prompts back to this computer. Use \`directory\` to target a specific remote folder/workspace or \`agent\` to invoke a native external agent installed on that computer. Returns once started with the task ID, agent name, workspace/project, and branch; you are notified when it ends. To follow up on an ended task, call again with its \`task\` ID.`
}

/**
 * Describe a model for the computer it is lent to.
 * @param selection - the model and reasoning effort of the dispatching Session.
 * @param info - the model's metadata here.
 * @returns what the other computer's Session sees of the model.
 */
export function lentModelOf(selection: ModelSelection, info: LlmResolvedModelInfo): LentModel {
  return {
    id: selection.model, name: info.name,
    ...selection.reasoningEffort === undefined ? {} : { reasoningEffort: selection.reasoningEffort },
    ...info.context === undefined ? {} : { contextWindow: info.context.contextWindow },
    ...info.defaultMaxTokens === undefined ? {} : { defaultMaxTokens: info.defaultMaxTokens },
    ...info.reasoning === undefined ? {} : { reasoning: info.reasoning },
  }
}

/**
 * Find the computer the model named, by name regardless of case or by ID.
 * @param machines - the paired computers.
 * @param wanted - the name or ID.
 * @returns the computer.
 * @throws when none or several match, listing the computers.
 */
export function pickComputer(machines: readonly MachineView[], wanted: string): MachineView {
  const key = wanted.trim().toLowerCase()
  const found = machines.filter(machine => machine.name.toLowerCase() === key || machine.id === wanted.trim())
  if (found.length === 1 && found[0] !== undefined) return found[0]
  const list = machines.map(machine => `${machine.name} (${machine.id})`).join(', ')
  if (found.length > 1) throw new HarnessError(`More than one paired computer is named ${wanted}; pass one of these IDs: ${list}`, 'REMOTE_COMPUTER_AMBIGUOUS')
  throw new HarnessError(`No paired computer is named ${wanted}; the paired computers are ${list || 'none'}`, 'REMOTE_COMPUTER_UNKNOWN')
}

function remoteProvider(
  sender: SenderSide, options: DispatchOptions, lending: ModelLending, plans: WeakMap<readonly ContentBlock[], Plan>,
  running: Set<string>, v2Tasks: Set<string>, approvalRelay?: CoordinatorApprovalRelay,
): SubagentProvider {
  return {
    name: options.provider,
    capabilities: { agentOptions: false, agentPreset: false, outputSchema: false, depthLimit: false },
    inheritsParentContext: false,
    async start(request: ResolvedSubagentStartRequest): Promise<SubagentRun> {
      const plan = plans.get(request.prompt)
      if (plan === undefined) {
        throw new HarnessError(`The ${options.provider} backend runs only tasks of ${options.toolName}`, 'REMOTE_COMPUTER_NO_TASK')
      }
      plans.delete(request.prompt)
      // Lend first for v1 tasks: the worker's Session asks for the model as soon as it starts.
      const release = plan.mode === 'v1' && plan.selection !== undefined ? lending.lend(plan.machine, plan.selection) : undefined
      const releaseApprovals = approvalRelay?.watchMachine(plan.machine)
      try {
        plan.reply = await startTask(sender, plan, request)
      } catch (error) {
        releaseApprovals?.()
        release?.()
        throw error
      }
      if (plan.mode === 'v2') v2Tasks.add(plan.taskId)
      running.add(plan.taskId)
      return remoteRun(sender, options, plan, () => {
        running.delete(plan.taskId)
        releaseApprovals?.()
        release?.()
      })
    },
  }
}

async function resolveRemoteAgentId(sender: SenderSide, plan: Plan, signal: AbortSignal): Promise<string> {
  if (plan.agentId !== undefined && plan.agentId.trim() !== '') return plan.agentId.trim()
  const res = await sender.request(plan.machine.id, '/v2/agents', {}, signal)
  signal.throwIfAborted()
  if (res.kind === 'ok') {
    const parsed = v2AgentsReply.safeParse(res.result)
    const firstAvailable = parsed.success ? parsed.data.agents.find(a => a.available) : undefined
    if (firstAvailable !== undefined) return firstAvailable.id
  }
  if (plan.selection === undefined) {
    throw new HarnessError(
      'This session has no model to lend the other computer, and the remote computer has no available external agents',
      'REMOTE_TASK_NO_MODEL',
    )
  }
  throw new HarnessError(`${plan.machine.name} has no available external agents for Protocol v2 execution`, 'REMOTE_TASK_REFUSED')
}

async function startTask(sender: SenderSide, plan: Plan, request: ResolvedSubagentStartRequest): Promise<StartedReply> {
  const { machine, taskId } = plan
  if (plan.mode === 'v2') {
    let result: WireResult
    if (plan.kind === 'send') {
      result = await sender.request(machine.id, '/v2/tasks/send', { taskId, prompt: plan.prompt }, request.signal)
    } else {
      const agentId = await resolveRemoteAgentId(sender, plan, request.signal)
      const remotes = plan.directory === undefined
        ? [...new Set((await remotesOf(request.cwd, request.signal)).map(remote => normalizeRemote(remote.url)))]
        : []
      const workspace: V2WorkspaceTarget = plan.directory === undefined && remotes.length > 0 && plan.gitRequested
        ? {
          kind: 'git',
          remotes,
          branch: plan.branch,
          ...plan.base === undefined ? {} : { base: plan.base },
        }
        : {
          kind: 'directory',
          ...plan.directory === undefined ? {} : { path: plan.directory },
          isolate: plan.directory === undefined,
        }
      result = await sender.request(machine.id, '/v2/tasks/start', {
        taskId,
        title: plan.title,
        prompt: plan.prompt,
        agentId,
        workspace,
        permissionMode: 'workspace-write',
        collectArtifacts: true,
      }, request.signal)
    }
    request.signal.throwIfAborted()
    switch (result.kind) {
      case 'unreachable': throw new HarnessError(`${machine.name} did not answer: ${result.reason}`, 'REMOTE_COMPUTER_UNREACHABLE')
      case 'failed': throw new HarnessError(`${machine.name} refused the task: ${result.message}`, 'REMOTE_TASK_REFUSED')
      case 'ok': {
        const reply = v2StartedReply.safeParse(result.result)
        if (!reply.success) throw new HarnessError(`${machine.name} replied with something other than a started v2 task`, 'REMOTE_TASK_REFUSED')
        return { project: reply.data.cwd, branch: reply.data.branch ?? '', remote: '' }
      }
    }
  }

  let result: WireResult
  let nonGitRequest = false
  if (plan.kind === 'send') {
    result = await sender.request(machine.id, '/v1/tasks/send', { taskId, prompt: plan.prompt, model: plan.model }, request.signal)
  } else {
    const remotes = plan.directory !== undefined
      ? []
      : [...new Set((await remotesOf(request.cwd, request.signal)).map(remote => normalizeRemote(remote.url)))]
    nonGitRequest = remotes.length === 0 || plan.directory !== undefined
    const rawWsName = basename(request.cwd).trim()
    const workspaceName = rawWsName !== '' && rawWsName !== '.' && rawWsName !== '/' ? rawWsName : undefined
    if (nonGitRequest) {
      result = await sender.request(machine.id, '/v1/tasks/start', {
        taskId, title: plan.title, prompt: plan.prompt, remotes: [], branch: '',
        ...plan.directory === undefined ? {} : { directory: plan.directory },
        ...workspaceName === undefined ? {} : { workspaceName },
        model: plan.model,
      }, request.signal)
    } else {
      result = await sender.request(machine.id, '/v1/tasks/start', {
        taskId, title: plan.title, prompt: plan.prompt, remotes, branch: plan.branch, model: plan.model,
        ...workspaceName === undefined ? {} : { workspaceName },
        ...plan.base === undefined ? {} : { base: plan.base },
      }, request.signal)
    }
  }
  request.signal.throwIfAborted()
  switch (result.kind) {
    case 'unreachable': throw new HarnessError(`${machine.name} did not answer: ${result.reason}`, 'REMOTE_COMPUTER_UNREACHABLE')
    case 'failed': {
      if (nonGitRequest && result.code === 'bad-request') {
        throw new HarnessError(
          `${machine.name} refused the task: ${result.message} (non-Git directory dispatch requires URJARVIS v0.4.6+ on ${machine.name})`,
          'REMOTE_TASK_REFUSED',
        )
      }
      throw new HarnessError(`${machine.name} refused the task: ${result.message}`, 'REMOTE_TASK_REFUSED')
    }
    case 'ok': {
      const reply = startedReply.safeParse(result.result)
      if (!reply.success) throw new HarnessError(`${machine.name} replied with something other than a started task`, 'REMOTE_TASK_REFUSED')
      return reply.data
    }
  }
}

function remoteRun(sender: SenderSide, options: DispatchOptions, plan: Plan, ended: () => void): SubagentRun {
  const stop = new AbortController()
  let settled = false
  const result = follow(sender, options, plan, stop.signal).finally(() => {
    settled = true
    ended()
  })
  const cancelPath = plan.mode === 'v2' ? '/v2/tasks/cancel' : '/v1/tasks/cancel'
  return {
    id: brandString<SessionId>(randomUUID()),
    result,
    async dispose() {
      if (!settled && !stop.signal.aborted) {
        stop.abort(new Error('stopped'))
        // Best effort: an unreachable computer finishes the task on its own.
        await sender.request(plan.machine.id, cancelPath, { taskId: plan.taskId }, AbortSignal.timeout(options.requestTimeoutMs))
          .catch((error: unknown) => {
            // The computer was unpaired meanwhile, so there is nobody to tell.
            void error
          })
      }
      await result
    },
  }
}

async function follow(sender: SenderSide, options: DispatchOptions, plan: Plan, signal: AbortSignal): Promise<SubagentResult> {
  const { machine, taskId } = plan
  const aborted: SubagentResult = { output: [], stopReason: 'aborted' }
  const waitPath = plan.mode === 'v2' ? '/v2/tasks/wait' : '/v1/tasks/wait'
  let troubleSince: number | undefined
  let delay = options.retryDelayMs
  for (;;) {
    let result: WireResult
    try {
      result = await sender.request(machine.id, waitPath, { taskId, waitMs: options.pollWaitMs }, signal, {
        timeoutMs: options.pollWaitMs + options.requestTimeoutMs,
      })
    } catch (error) {
      return failed(`${machine.name} was unpaired while the task ran: ${String(error)}`)
    }
    // A stopped request reads as unreachable; the wait below then ends the loop.
    let trouble: string
    if (result.kind === 'ok') {
      if (plan.mode === 'v2') {
        const snap = v2TaskSnapshot.safeParse(result.result)
        if (snap.success) {
          if (snap.data.status !== 'running') return finishedV2(plan, snap.data)
          troubleSince = undefined
          delay = options.retryDelayMs
          continue
        }
        trouble = 'it replied with something other than a v2 task snapshot'
      } else {
        const reply = waitReply.safeParse(result.result)
        if (reply.success && reply.data.state === 'finished') return finished(plan, reply.data)
        if (reply.success) {
          troubleSince = undefined
          delay = options.retryDelayMs
          continue
        }
        trouble = 'it replied with something other than a task state'
      }
    } else if (result.kind === 'failed') {
      if (result.code === 'not-found') return failed(`${machine.name} no longer knows task ${taskId}; it may have restarted, and its Session there shows how far the task got`)
      if (result.code === 'unauthorized') return failed(`${machine.name} no longer accepts this computer; pair them again`)
      trouble = result.message
    } else {
      trouble = result.reason
    }
    troubleSince ??= Date.now()
    if (Date.now() - troubleSince >= options.unreachableLimitMs) {
      return failed(`Lost contact with ${machine.name} (${trouble}); task ${taskId} may still be running there`)
    }
    try {
      await sleep(delay, undefined, { signal })
    } catch (error) {
      // Stopped while waiting to ask again.
      void error
      return aborted
    }
    delay = Math.min(delay * 2, options.retryDelayMs * MAX_RETRY_FACTOR)
  }
}

function failed(diagnostic: string): SubagentResult {
  return { output: [], stopReason: 'error', diagnostic }
}

function finishedV2(plan: Plan, snap: V2TaskSnapshot): SubagentResult {
  const { machine, taskId } = plan
  const artifactLines = snap.artifacts.length === 0
    ? []
    : ['Artifacts:', ...snap.artifacts.map(a => `- ${a.path} (${a.size} bytes, sha256: ${a.sha256})`)]
  const lines = [
    `Task ${taskId} on ${machine.name} via external agent ${snap.agentId} (${snap.cwd}${snap.branch === undefined ? '' : `, branch ${snap.branch}`}).`,
    ...snap.diagnostic === undefined ? [] : [`Diagnostic: ${snap.diagnostic}`],
    ...artifactLines,
  ]
  const details = lines.join('\n')
  if (snap.status === 'cancelled') {
    return { output: snap.answer === '' ? [] : [{ type: 'text', text: `${snap.answer}\n\n${details}` }], stopReason: 'aborted' }
  }
  if (snap.status === 'error') {
    return {
      output: [{ type: 'text', text: snap.answer === '' ? details : `${snap.answer}\n\n${details}` }],
      stopReason: 'error',
      diagnostic: snap.diagnostic ?? `External agent task ended with status error on ${machine.name}`,
    }
  }
  return {
    output: [{ type: 'text', text: snap.answer === '' ? details : `${snap.answer}\n\n${details}` }],
    stopReason: 'completed',
  }
}

/**
 * The parent's notice of an ended task: the task's answer, then where its changes are.
 * @param plan - the task.
 * @param reply - the computer's final state.
 * @returns the result.
 */
function finished(plan: Plan, reply: Extract<WaitReply, { state: 'finished' }>): SubagentResult {
  const { machine, taskId } = plan
  const { project, branch, remote } = plan.reply as StartedReply
  const lines = branch === ''
    ? [`Task ${taskId} on ${machine.name} (workspace ${project}).`]
    : [
      `Task ${taskId} on ${machine.name}, project ${project}, branch ${branch}: ${reply.pushed ? `pushed to its remote ${remote}` : 'not pushed'}.`,
      ...reply.commits === '' ? ['No commits.'] : ['Commits:', reply.commits],
      ...reply.diffStat === '' ? [] : ['Changed files:', reply.diffStat],
      ...reply.uncommitted === '' ? [] : ['Uncommitted changes left on that computer:', reply.uncommitted],
    ]
  const details = lines.join('\n')
  if (reply.answer === '') {
    return {
      output: [{ type: 'text', text: details }],
      stopReason: 'error',
      diagnostic: `The task ended without an answer on ${machine.name}; its Session there shows why`,
    }
  }
  return { output: [{ type: 'text', text: `${reply.answer}\n\n${details}` }], stopReason: 'completed' }
}
