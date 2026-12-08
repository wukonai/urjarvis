/**
 * The `delegate_in_worktree` tool: start a worker agent that works in its own Git worktree, so parallel workers
 * never edit the same checkout. The worker's worktree is created and entered just before its first step, and the
 * call returns once that has succeeded or failed.
 */

import { randomUUID } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import type { PreStepDecision } from '@deepseek-ai/dsh-agent'
import { brandString } from '@deepseek-ai/dsh-brand'
import { HarnessError } from '@deepseek-ai/dsh-error'
import { type CreatedWorktree, generatedWorktreeName } from '@deepseek-ai/dsh-experimental-worktree'
import type { SessionId } from '@deepseek-ai/dsh-session'
// Declare `ctx.subagents` and the `working-directory` message source on the shared types.
import type {} from '@deepseek-ai/dsh-subagent'
import type {} from '@deepseek-ai/dsh-working-directory'
import { defineTool, ToolContextUnavailableError } from '@deepseek-ai/dsh-tools'
import { assertNever } from '@deepseek-ai/dsh-util-values'
import Schema from '@deepseek-ai/schemastery'
import { workerPrompt } from './prompt.ts'

/** Cordis plugin name. */
export const name = 'worktree-workers'
/** Services the tool and the first-step worktree creation use. */
export const inject = ['tools', 'subagents', 'worktrees']

/** Delegation settings. */
export interface Config {
  /** Subagent provider that runs each worker; it must run local children so their first step can enter the worktree. */
  provider: string
  /** Model-facing tool name. */
  toolName: string
  /** Prefix of a generated worktree and branch name. */
  branchPrefix: string
}

/** Validation of {@link Config}; every field has a default. */
export const Config: Schema<Config> = Schema.object({
  provider: Schema.string().default('spawn'),
  toolName: Schema.string().default('delegate_in_worktree'),
  branchPrefix: Schema.string().default('worker-'),
})

/** A started worker that ended before its first step, so it has no worktree and did no work. */
export class WorkerEndedError extends HarnessError {
  /**
   * @param worker - the worker's model-facing name.
   */
  constructor(worker: string) {
    super(`worker ${worker} ended before its worktree was created and did no work`, 'WORKER_ENDED_BEFORE_WORKTREE')
  }
}

/** Result fields of a started worker. */
const STARTED_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    name: { type: 'string', required: true },
    branch: { type: 'string', required: true },
    path: { type: 'string', required: true },
  },
} as const

/** How waiting for a worker's worktree ended. */
type WorktreeOutcome =
  | { readonly kind: 'created'; readonly worktree: CreatedWorktree }
  | { readonly kind: 'failed'; readonly error: unknown }
  | { readonly kind: 'ended' }
  | { readonly kind: 'aborted' }

/** A started worker that has not taken its first step. */
interface PendingWorker {
  readonly branch: string
  readonly settle: (outcome: WorktreeOutcome) => void
}

/**
 * Register the delegation tool and create each worker's worktree before its first step.
 * @param ctx - tool registry, subagent runtime, and worktree runtime.
 * @param config - provider, tool name, and generated branch prefix.
 */
export function apply(ctx: Context, config: Config): void {
  // Started workers that have not taken their first step, by worker Session id.
  const pending = new Map<SessionId, PendingWorker>()

  ctx.on('agent/pre-step', async ({ agent, step, signal }, next): Promise<PreStepDecision> => {
    const worker = pending.get(agent.session.id)
    if (step !== 1 || worker === undefined) return await next()
    pending.delete(agent.session.id)
    let worktree: CreatedWorktree
    try {
      worktree = await ctx.worktrees.create(agent, { name: worker.branch }, signal)
    } catch (error) {
      worker.settle({ kind: 'failed', error })
      // Ending the worker's turn keeps it out of the delegating agent's checkout.
      throw error
    }
    worker.settle({ kind: 'created', worktree })
    // Entering queued a working-directory notice. It joins this first step so the first request names the
    // worktree; a declined step drops it, because a parked notice would keep the worker from settling and every
    // request already states the current directory.
    const notices = agent.inbox.nextStep.filter(message => message.source.kind === 'working-directory')
    for (const notice of notices) agent.inbox.remove(notice.id)
    const decision = await next()
    return decision.kind === 'reject' ? decision : { ...decision, messages: [...decision.messages, ...notices] }
  })

  ctx.tools.register(defineTool({
    name: config.toolName,
    description: 'Start a worker agent on a task in its own Git worktree, so workers running at the same time never edit the same files. This session must work inside a Git repository with at least one commit. The worktree gets a new branch from this session\'s current HEAD; uncommitted changes here are not included. The call returns once the worktree exists, with the worker\'s name, branch, and worktree path, and you are notified when the worker finishes. The worker commits its changes on that branch: review them with git (for example `git log HEAD..<branch>` and `git diff HEAD...<branch>`) and merge them with `git merge <branch>`.',
    parameters: {
      description: { type: 'string', description: 'A few words describing the task, shown with the worker.', required: true },
      prompt: { type: 'string', description: 'The complete task for the worker, which sees nothing of this conversation.', required: true },
      name: { type: 'string', description: 'Worker name, also its branch and worktree directory: a few lowercase words joined by hyphens, such as fix-login-retry. It must not name an existing branch. Omit to generate one.' },
    },
    output: {
      schema: STARTED_SCHEMA,
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
    },
    isConcurrencySafe: () => true,
    async execute(args: { description: string; prompt: string; name?: string }, exec) {
      const parent = exec.agent
      if (parent === undefined) throw new ToolContextUnavailableError(`${config.toolName} requires a calling agent`)
      const childId = brandString<SessionId>(randomUUID())
      const branch = args.name ?? generatedWorktreeName(config.branchPrefix, childId)
      const outcome = Promise.withResolvers<WorktreeOutcome>()
      pending.set(childId, { branch, settle: outcome.resolve })
      // Stopping this call stops the wait; a worker that has started keeps running and still gets its worktree.
      const aborted = (): void => { outcome.resolve({ kind: 'aborted' }) }
      exec.signal.addEventListener('abort', aborted, { once: true })
      try {
        const maxDepth = ctx.subagents.resolveMaxDepth()
        const started = await ctx.subagents.startActivation({
          provider: config.provider,
          label: args.description,
          childId,
          ...args.name === undefined ? {} : { name: args.name },
          prompt: [{ type: 'text', text: workerPrompt(branch, args.prompt) }],
          parent,
          // The user's delegation depth setting also bounds workers that delegate again.
          /* v8 ignore next -- only a provider-managed limit, never requested here, resolves to undefined. */
          ...maxDepth === undefined ? {} : { maxDepth },
          signal: exec.signal,
          delivery: 'parent',
        }).catch((error: unknown) => {
          pending.delete(childId)
          throw error
        })
        // A worker that ends before its first step never reaches the pre-step hook.
        const ended = (): void => {
          pending.delete(childId)
          outcome.resolve({ kind: 'ended' })
        }
        void started.result.then(ended, ended)
        const settled = await outcome.promise
        switch (settled.kind) {
          case 'created': return { name: started.name, branch: settled.worktree.branch, path: settled.worktree.path }
          case 'failed': throw settled.error
          case 'ended': throw new WorkerEndedError(started.name)
          case 'aborted': throw exec.signal.reason
          /* v8 ignore next -- WorktreeOutcome is a closed union. */
          default: return assertNever(settled)
        }
      } finally {
        exec.signal.removeEventListener('abort', aborted)
      }
    },
    presentCall: args => ({ card: 'generic', title: config.toolName, rawInput: args }),
  }))
}
