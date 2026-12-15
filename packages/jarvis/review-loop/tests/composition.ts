/**
 * The review loop's real Loader composition for its specs: the session store, Agents, projections, the local
 * filesystem and subprocess runtime behind a pass-through sandbox, the working directory, forge, forge-session, the
 * forge panel, the LLM runtime with a scripted model, the given code host providers, the review loop, and, when a spec
 * drives turns, the tool runtime and the agent loop.
 */

import { randomUUID } from 'node:crypto'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import Include from '@deepseek-ai/cordis-plugin-include'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import AgentRegistry from '@deepseek-ai/dsh-agent'
import type { Agent, ModelSelection } from '@deepseek-ai/dsh-agent'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import { createInboxStub, createLiveSession, MemorySessionDataService, registerTestAgent } from '@deepseek-ai/dsh-agent-loop-testkit'
import ForgePanelController from '@deepseek-ai/dsh-experimental-client-ui-forge'
import ForgeService from '@deepseek-ai/dsh-experimental-forge'
import type { ForgeProvider } from '@deepseek-ai/dsh-experimental-forge'
import ForgeSessionService from '@deepseek-ai/dsh-experimental-forge-session'
import LocalFileSystem from '@deepseek-ai/dsh-fs-local'
import LlmRuntime, { LlmAdapter } from '@deepseek-ai/dsh-llm'
import type { GenerateOptions, LlmResolvedModelInfo, StreamChunk } from '@deepseek-ai/dsh-llm'
import SandboxProvider from '@deepseek-ai/dsh-sandbox'
import type { ConfinedArgv } from '@deepseek-ai/dsh-sandbox'
import SandboxPolicyService from '@deepseek-ai/dsh-sandbox-policy'
import SessionStore from '@deepseek-ai/dsh-session-store'
import type { Session, SessionId } from '@deepseek-ai/dsh-session'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import LocalSubprocessRuntime from '@deepseek-ai/dsh-subprocess-local'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import * as NativeToolRegistry from '@deepseek-ai/dsh-tool-registry-native'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import WorkingDirectoryService from '@deepseek-ai/dsh-working-directory'
import ReviewLoopService from '../src/index.ts'

/** The provider route the scripted model serves. */
export const SCRIPTED = 'scripted'

/** A sandbox that runs every command unconfined. */
class PassThroughSandbox extends SandboxProvider {
  confine(argv: readonly string[]): Promise<ConfinedArgv> {
    return Promise.resolve({ argv: [...argv], enforcement: 'full', denialSignatures: [], runnerFailureRules: [] })
  }
}

/** One scripted reply: the chunks a request streams, or a function of the request that yields them. */
export type ScriptedReply = (options: GenerateOptions) => AsyncIterable<StreamChunk>

/**
 * A reply that streams `text` as one text block and stops.
 * @param text - the reply's text.
 * @returns the reply.
 */
export function textReply(text: string): ScriptedReply {
  return async function* () {
    yield { type: 'block-start', index: 0, blockType: 'text' }
    yield { type: 'text-delta', index: 0, text }
    yield { type: 'block-end', index: 0, block: { type: 'text', text } }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
}

/** A model whose requests take the scripted replies in order, recording each request. */
export class ScriptedModel extends LlmAdapter {
  /** Every request in call order. */
  readonly requests: GenerateOptions[] = []
  /** Replies the next requests take, in order. */
  readonly replies: ScriptedReply[] = []
  /** Reasoning metadata of every model; none when undefined. */
  reasoning: LlmResolvedModelInfo['reasoning']
  /** What resolving a model rejects with, when set. */
  resolveFailure: { readonly reason: unknown } | undefined

  override async resolveModel(provider: string, model: string): Promise<LlmResolvedModelInfo> {
    if (this.resolveFailure !== undefined) throw this.resolveFailure.reason
    return { provider, id: model, name: model, ...this.reasoning === undefined ? {} : { reasoning: this.reasoning } }
  }

  override async *stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    this.requests.push(options)
    const reply = this.replies.shift()
    if (reply === undefined) throw new Error('the scripted model has no reply left')
    yield* reply(options)
  }
}

/** The plugins a spec that drives turns adds: the tool runtime and the agent loop. */
const TURN_MODULES: readonly (readonly [string, unknown])[] = [
  ['@deepseek-ai/dsh-tools', ToolRuntime],
  ['@deepseek-ai/dsh-tool-registry-native', NativeToolRegistry],
  ['@deepseek-ai/dsh-agent-loop', AgentLoop],
]

/** What a composition serves and how the review loop is configured. */
export interface CompositionOptions {
  /** Directory of the test cordis.yml, the filesystem's directory, and the sandbox policy's workspace root. */
  readonly root: string
  /** Code host providers forge serves. */
  readonly providers: readonly ForgeProvider[]
  /** The model on the {@link SCRIPTED} route. */
  readonly model: ScriptedModel
  /** Extra `config` lines of the review loop. */
  readonly config?: readonly string[]
  /** Whether to load the tool runtime and the agent loop, so `ctx.agentLoop` creates Agents that run turns. */
  readonly agentLoop?: boolean
}

/**
 * Boot the composition from a test cordis.yml written into `root`; the caller disposes the returned context's fiber.
 * @param options - the root, the providers, the model, and the review loop's configuration.
 * @returns the booted context.
 */
export async function compose(options: CompositionOptions): Promise<Context> {
  const { root, providers, model } = options
  const modules = new Map<string, unknown>([
    ['test:session-data', MemorySessionDataService],
    ['@deepseek-ai/dsh-session-store', SessionStore],
    ['@deepseek-ai/dsh-agent', AgentRegistry],
    ['@deepseek-ai/dsh-session-projection', SessionProjectionRegistry],
    ['@deepseek-ai/dsh-system-prompt', SystemPrompt],
    ['@deepseek-ai/dsh-fs-local', LocalFileSystem],
    ['@deepseek-ai/dsh-subprocess-local', LocalSubprocessRuntime],
    ['test:sandbox', PassThroughSandbox],
    ['@deepseek-ai/dsh-sandbox-policy', SandboxPolicyService],
    ['@deepseek-ai/dsh-working-directory', WorkingDirectoryService],
    ['@deepseek-ai/dsh-experimental-forge', ForgeService],
    ['test:providers', { name: 'test-providers', inject: ['forge'], apply(ctx: Context) {
      for (const provider of providers) ctx.forge.register(provider)
    } }],
    ['@deepseek-ai/dsh-experimental-forge-session', ForgeSessionService],
    ['@deepseek-ai/dsh-experimental-client-ui-forge', ForgePanelController],
    ['@deepseek-ai/dsh-llm', LlmRuntime],
    ['test:model', { name: 'test-model', inject: ['llm'], apply(ctx: Context) { ctx.llm.registerAdapter([SCRIPTED], model) } }],
    ['@urjarvis/dsh-review-loop', ReviewLoopService],
    ...options.agentLoop === true ? TURN_MODULES : [],
  ])
  const rows: Readonly<Record<string, readonly string[]>> = {
    '@deepseek-ai/dsh-fs-local': [`cwd: ${JSON.stringify(root)}`],
    '@deepseek-ai/dsh-sandbox-policy': ['mode: workspace-write', `workspaceRoot: ${JSON.stringify(root)}`],
    '@deepseek-ai/dsh-experimental-forge': ['activeIntervalMs: 600000', 'idleIntervalMs: 600000'],
    '@urjarvis/dsh-review-loop': options.config ?? [],
    '@deepseek-ai/dsh-agent-loop': ['agents: []'],
  }
  const configPath = join(root, 'cordis.yml')
  await writeFile(configPath, [...modules.keys()].flatMap((name) => {
    const lines = rows[name] ?? []
    return [`- name: 'cordis:${name}'`, ...lines.length === 0 ? [] : ['  config:', ...lines.map(line => `    ${line}`)]]
  }).join('\n') + '\n')
  const ctx = new Context()
  try {
    ctx.baseUrl = pathToFileURL(root).href + '/'
    await ctx.plugin(Loader)
    ctx.loader.builtins.include = Include
    for (const [specifier, plugin] of modules) ctx.loader.builtins[specifier] = plugin
    await ctx.loader.create({ name: 'cordis:include', config: { path: pathToFileURL(configPath).href } })
    await ctx.loader.await()
    for (const entry of ctx.loader.entries()) await entry.fiber?.await()
    return ctx
  } catch (error) {
    await ctx.fiber.dispose()
    throw error
  }
}

/**
 * Register an idle Agent for a Session whose model selection the test sets; it drives no turns.
 * @param ctx - the composition.
 * @param session - the Session the Agent drives.
 * @param selection - the Agent's current model selection.
 * @returns the registered Agent.
 */
export async function draftAgent(ctx: Context, session: Session, selection: () => Readonly<ModelSelection> | undefined): Promise<Agent> {
  const refuse = (): never => {
    throw new Error('the review loop specs drive no turns')
  }
  const agent: Agent = {
    id: session.id, session, options: {}, status: 'idle', ctx: ctx.plugin(() => {}).ctx, inbox: createInboxStub(),
    model: { current: selection, select: refuse },
    send: refuse, followup: refuse, steer: refuse, inject: refuse, runMaintenance: refuse,
    cancel() {},
    whenIdle: () => Promise.resolve(),
  }
  await registerTestAgent(ctx, agent)
  return agent
}

/**
 * Create a live Session in `ctx.sessions` for review-loop specs.
 * @param ctx - the composition.
 * @param cwd - optional working directory metadata.
 * @param id - explicit Session id; defaults to a fresh UUID.
 * @returns the live Session.
 */
export async function createTestSession(ctx: Context, cwd?: string, id = `rl-${randomUUID()}`): Promise<Session> {
  return createLiveSession(ctx, {
    id: brandString<SessionId>(id),
    ...cwd === undefined ? {} : { meta: { cwd } },
  })
}
