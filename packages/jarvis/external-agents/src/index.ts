/**
 * `@urjarvis/dsh-external-agents` — Zero-login local external agent discovery, custom CLI registry,
 * hybrid OAR/ACP/PTY execution runtime, main-session LLM route (`external-agent`), and subagent provider.
 *
 * @module @urjarvis/dsh-external-agents
 */

import { Context, Service } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-agent-default-model'
import type {} from '@deepseek-ai/dsh-credentials'
import type {} from '@deepseek-ai/dsh-llm'
import type {} from '@deepseek-ai/dsh-subagent'
import type {} from '@deepseek-ai/dsh-subprocess'
import { MAX_TIMER_DELAY_MS } from '@deepseek-ai/dsh-timeout'
import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import type {} from '@deepseek-ai/dsh-working-directory'
import z from '@deepseek-ai/schemastery'
import { discoverExternalAgents, DEFAULT_PROBE_TIMEOUT_MS, type DiscoveryOptions } from './discovery.ts'
import { runAcpAgent } from './drivers/acp.ts'
import { runOarAgent } from './drivers/oar.ts'
import { runPtyOrStreamJsonAgent } from './drivers/pty.ts'
import { mergeEnvLayers } from './environment.ts'
import { ExternalAgentLlmAdapter } from './llm-adapter.ts'
import { ExternalAgentsStore } from './store.ts'
import { createExternalSubagentProvider } from './subagent-provider.ts'
import type {
  Config,
  CustomExternalAgentConfig,
  ExternalAgentDescriptor,
  ExternalAgentRunRequest,
  ExternalAgentRunResult,
  ExternalMcpProvider,
  ExternalMcpServer,
  ExternalSessionMapping,
} from './types.ts'

export type * from './types.ts'
export { discoverExternalAgents, DEFAULT_PROBE_TIMEOUT_MS, type DiscoveryOptions } from './discovery.ts'
export { ExternalAgentsStore, SCOPE, CUSTOM_AGENTS_KEY, SESSIONS_KEY, customAgentSchema } from './store.ts'
export { ExternalAgentLlmAdapter, extractPromptForExternalAgent } from './llm-adapter.ts'
export { stripAnsi, runPtyOrStreamJsonAgent } from './drivers/pty.ts'
export { runAcpAgent } from './drivers/acp.ts'
export { runOarAgent, type OarDriverOptions } from './drivers/oar.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Local external agent discovery, custom CLI registry, and hybrid execution runtime. */
    urjarvisExternalAgents: ExternalAgentsService
  }
  interface Events {
    /** Local external agent catalog changed (refresh or custom CLI add/remove). @mode emit */
    'urjarvis-external-agents/updated'(): void
  }
}

const DEFAULT_PROVIDER_ROUTE = 'external-agent'
const DEFAULT_SUBAGENT_PROVIDER = 'external-agent'
const DEFAULT_PROBE_CACHE_MS = 30_000

/** Optional test hooks for deterministic service tests without spawning real binaries. */
export interface ExternalAgentsTestHooks {
  readonly discoveryOptions?: DiscoveryOptions
  readonly runOar?: typeof runOarAgent
  readonly runAcp?: typeof runAcpAgent
  readonly runPty?: typeof runPtyOrStreamJsonAgent
}

/**
 * Cordis service (`ctx.urjarvisExternalAgents`) owning local external-agent discovery,
 * custom CLI registrations, lightweight native-session resume mappings, orchestrator MCP
 * injection, and hybrid execution across OAR / ACP / stream-json / PTY runtimes.
 */
export class ExternalAgentsService extends TypertRemoteService {
  static inject: readonly string[] = []

  static Config: z<Config> = z.object({
    providerRoute: z.string().min(1).default(DEFAULT_PROVIDER_ROUTE),
    subagentProvider: z.string().min(1).default(DEFAULT_SUBAGENT_PROVIDER),
    probeCacheMs: z.number().min(0).max(MAX_TIMER_DELAY_MS).default(DEFAULT_PROBE_CACHE_MS),
    probeTimeoutMs: z.number().min(100).max(MAX_TIMER_DELAY_MS).default(DEFAULT_PROBE_TIMEOUT_MS),
    defaultTimeoutMs: z.number().min(1).max(MAX_TIMER_DELAY_MS),
    checkAuthStatus: z.boolean().default(true),
  })

  /** Persistent store for custom CLI agents and session mappings. */
  readonly store: ExternalAgentsStore
  private readonly providerRoute: string
  private readonly subagentProvider: string
  private readonly probeCacheMs: number
  private readonly probeTimeoutMs: number
  private readonly defaultTimeoutMs: number | undefined
  private readonly checkAuthStatus: boolean
  private readonly staticCustomAgents: readonly CustomExternalAgentConfig[]
  private readonly mcpProviders = new Set<ExternalMcpProvider>()
  private readonly testHooks: ExternalAgentsTestHooks

  private cachedAgents: readonly ExternalAgentDescriptor[] | undefined
  private cachedAt = 0
  private inflightDiscovery: Promise<readonly ExternalAgentDescriptor[]> | undefined
  private discoverySeq = 0

  constructor(ctx: Context, config: Config = {}, testHooks: ExternalAgentsTestHooks = {}) {
    super(ctx, 'urjarvisExternalAgents')
    this.store = new ExternalAgentsStore(ctx)
    this.providerRoute = config.providerRoute ?? DEFAULT_PROVIDER_ROUTE
    this.subagentProvider = config.subagentProvider ?? DEFAULT_SUBAGENT_PROVIDER
    this.probeCacheMs = config.probeCacheMs ?? DEFAULT_PROBE_CACHE_MS
    this.probeTimeoutMs = config.probeTimeoutMs ?? DEFAULT_PROBE_TIMEOUT_MS
    this.defaultTimeoutMs = config.defaultTimeoutMs
    this.checkAuthStatus = config.checkAuthStatus ?? true
    this.staticCustomAgents = config.customAgents ?? []
    this.testHooks = testHooks
  }

  protected [Service.init](): void {
    const ctx = this.ctx
    ctx.inject(['llm'], (sub) => {
      const adapter = new ExternalAgentLlmAdapter(sub, this)
      sub.llm.registerAdapter([this.providerRoute], adapter)
    })
    ctx.inject(['subagents'], (sub) => {
      sub.subagents.registerProvider(createExternalSubagentProvider(this.subagentProvider, this))
    })

    // Warm discovery asynchronously and adopt a ready local agent as default only when zero-login
    // and no BYOK / Cloud default is already active.
    void this.listAgents({ force: true })
      .then(agents => this.maybeAdoptZeroLoginDefault(agents))
      .catch((error: unknown) => {
        ctx.logger.warn('external-agents: initial discovery failed: %o', error)
      })
  }

  /**
   * Register an orchestrator MCP/CLI injection provider; returns a disposer.
   * @param provider - provider supplying MCP servers and CLI env overlays.
   * @returns disposer that unregisters the provider.
   */
  registerMcpProvider(provider: ExternalMcpProvider): () => void {
    this.mcpProviders.add(provider)
    return () => {
      this.mcpProviders.delete(provider)
    }
  }

  /**
   * Discover (or return cached) built-in and custom external agents on this machine.
   * @param options - set `force` to bypass the probe cache.
   * @returns descriptors for available and configured external agents.
   */
  @Remote
  async listAgents(options?: { readonly force?: boolean }): Promise<readonly ExternalAgentDescriptor[]> {
    const force = options?.force ?? false
    if (!force && this.cachedAgents !== undefined && Date.now() - this.cachedAt < this.probeCacheMs) {
      return this.cachedAgents
    }
    if (!force && this.inflightDiscovery !== undefined) return this.inflightDiscovery

    const seq = ++this.discoverySeq
    const running = (async (): Promise<readonly ExternalAgentDescriptor[]> => {
      const storedCustom = await this.store.listCustomAgents()
      const mergedCustom = new Map<string, CustomExternalAgentConfig>()
      for (const entry of this.staticCustomAgents) mergedCustom.set(entry.id, entry)
      for (const entry of storedCustom) mergedCustom.set(entry.id, entry)

      const agents = await discoverExternalAgents({
        checkAuthStatus: this.checkAuthStatus,
        probeTimeoutMs: this.probeTimeoutMs,
        customAgents: [...mergedCustom.values()],
        ...this.testHooks.discoveryOptions,
      })
      if (seq === this.discoverySeq) {
        this.cachedAgents = agents
        this.cachedAt = Date.now()
      }
      return agents
    })()

    this.inflightDiscovery = running
    try {
      return await running
    } finally {
      if (this.inflightDiscovery === running) this.inflightDiscovery = undefined
    }
  }

  /**
   * Force a fresh local probe and notify LLM model selectors.
   * @returns freshly discovered external agent descriptors.
   */
  @Remote
  async refreshAgents(): Promise<readonly ExternalAgentDescriptor[]> {
    const agents = await this.listAgents({ force: true })
    this.notifyCatalogChanged()
    return agents
  }

  /**
   * Look up one discovered agent by id.
   * @param id - agent identifier.
   * @returns matching descriptor, or `undefined` when absent.
   */
  async getAgent(id: string): Promise<ExternalAgentDescriptor | undefined> {
    const agents = await this.listAgents()
    return agents.find(entry => entry.id === id)
  }

  /**
   * List user-registered custom CLI agents.
   * @returns stored custom agent definitions.
   */
  @Remote
  async listCustomAgents(): Promise<readonly CustomExternalAgentConfig[]> {
    return await this.store.listCustomAgents()
  }

  /**
   * Register or update a custom CLI agent and refresh discovery.
   * @param input - custom agent definition to store.
   * @returns normalized saved custom agent definition.
   */
  @Remote
  async upsertCustomAgent(input: CustomExternalAgentConfig): Promise<CustomExternalAgentConfig> {
    const saved = await this.store.upsertCustomAgent(input)
    this.discoverySeq += 1
    this.cachedAgents = undefined
    await this.listAgents({ force: true })
    this.notifyCatalogChanged()
    return saved
  }

  /**
   * Remove a custom CLI agent by id and refresh discovery.
   * @param id - custom agent identifier to remove.
   * @returns whether a matching entry existed and was removed.
   */
  @Remote
  async removeCustomAgent(id: string): Promise<boolean> {
    const removed = await this.store.removeCustomAgent(id)
    if (removed) {
      this.discoverySeq += 1
      this.cachedAgents = undefined
      await this.listAgents({ force: true })
      this.notifyCatalogChanged()
    }
    return removed
  }

  /**
   * List persisted lightweight session/worker mappings.
   * @returns stored session mappings ordered by update time.
   */
  @Remote
  async listSessions(): Promise<readonly ExternalSessionMapping[]> {
    return await this.store.listSessions()
  }

  /**
   * Read one persisted session mapping by id.
   * @param id - internal session mapping identifier.
   * @returns matching mapping, or `undefined` when absent.
   */
  async getSession(id: string): Promise<ExternalSessionMapping | undefined> {
    return await this.store.getSession(id)
  }

  /**
   * Save or update one persisted session mapping.
   * @param mapping - session mapping to store.
   * @returns normalized stored mapping.
   */
  async saveSession(mapping: ExternalSessionMapping): Promise<ExternalSessionMapping> {
    return await this.store.saveSession(mapping)
  }

  /**
   * Delete one persisted session mapping.
   * @param id - internal session mapping identifier.
   * @returns whether a matching mapping was removed.
   */
  async deleteSession(id: string): Promise<boolean> {
    return await this.store.deleteSession(id)
  }

  /**
   * Execute one turn on an external agent using its optimal protocol (`oar` / `acp` / `stream-json` / `pty`),
   * automatically injecting orchestrator MCP servers & CLI environment variables when providers are registered.
   * @param request - agent id, prompt, working directory, and cancellation signal.
   * @returns run result with answer text, stop reason, and session id.
   */
  async run(request: ExternalAgentRunRequest): Promise<ExternalAgentRunResult> {
    const descriptor = await this.getAgent(request.agentId)
    if (descriptor === undefined) {
      return {
        answer: '',
        stopReason: 'error',
        diagnostic: `unknown external agent "${request.agentId}"`,
      }
    }
    if (!descriptor.available) {
      return {
        answer: '',
        stopReason: 'error',
        diagnostic: descriptor.detail ?? `external agent "${request.agentId}" is not installed on this computer`,
      }
    }

    const role = request.role ?? 'worker'
    const injectedMcp: ExternalMcpServer[] = [...(request.mcpServers ?? [])]
    const injectedEnvLayers: Readonly<Record<string, string | null>>[] = []
    const systemInstructions: string[] = []

    for (const provider of this.mcpProviders) {
      try {
        const injection = await provider({
          role,
          agent: descriptor,
          cwd: request.cwd,
          ...request.sessionId === undefined ? {} : { sessionId: request.sessionId },
          ...request.workerId === undefined ? {} : { workerId: request.workerId },
        })
        if (injection === undefined) continue
        if (injection.mcpServers !== undefined) injectedMcp.push(...injection.mcpServers)
        if (injection.env !== undefined) injectedEnvLayers.push(injection.env)
        if (injection.systemInstruction !== undefined && injection.systemInstruction.trim().length > 0) {
          systemInstructions.push(injection.systemInstruction.trim())
        }
      } catch (error: unknown) {
        this.ctx.logger.warn('external-agents: MCP provider failed: %o', error)
      }
    }

    const combinedEnv = mergeEnvLayers(...injectedEnvLayers, request.env)
    const effectiveTimeout = request.timeoutMs ?? this.defaultTimeoutMs
    const enrichedRequest: ExternalAgentRunRequest = {
      ...request,
      signal: request.signal ?? new AbortController().signal,
      mcpServers: injectedMcp,
      env: combinedEnv,
      ...effectiveTimeout === undefined ? {} : { timeoutMs: effectiveTimeout },
    }
    const systemInstruction = systemInstructions.length === 0 ? undefined : systemInstructions.join('\n\n')

    if (descriptor.protocol === 'oar') {
      const oarRunner = this.testHooks.runOar ?? runOarAgent
      return await oarRunner(descriptor, enrichedRequest, {
        ...systemInstruction === undefined ? {} : { systemInstruction },
      })
    }

    const subprocess = this.ctx.get('subprocess')
    if (subprocess === undefined) {
      return {
        answer: '',
        stopReason: 'error',
        diagnostic: `external agent "${descriptor.id}" (${descriptor.protocol}) requires the subprocess service`,
      }
    }

    if (descriptor.protocol === 'acp') {
      const acpRunner = this.testHooks.runAcp ?? runAcpAgent
      return await acpRunner(subprocess, descriptor, enrichedRequest, {
        ...systemInstruction === undefined ? {} : { systemInstruction },
      })
    }

    const ptyRunner = this.testHooks.runPty ?? runPtyOrStreamJsonAgent
    return await ptyRunner(subprocess, descriptor, enrichedRequest, {
      ...systemInstruction === undefined ? {} : { systemInstruction },
    })
  }

  private notifyCatalogChanged(): void {
    this.ctx.emit('urjarvis-external-agents/updated')
    if (this.ctx.get('llm') !== undefined) {
      this.ctx.emit('llm/models-updated', this.providerRoute)
    }
  }

  /**
   * Adopt a ready local external agent as the default model ONLY when the user has not
   * configured a BYOK provider and is not using an active Cloud model.
   */
  private async maybeAdoptZeroLoginDefault(agents: readonly ExternalAgentDescriptor[]): Promise<void> {
    const defaults = this.ctx.get('agentDefaultModel')
    if (defaults === undefined) return
    const selection = defaults.currentSelection()
    const isUnconfiguredPlaceholder = selection.provider === ''
      || selection.provider === 'deepseek-official'
      || (selection.provider === 'urjarvis' && selection.model === 'urjarvis')
    if (!isUnconfiguredPlaceholder) return

    const preferred = agents.find(a => a.available && a.authState === 'logged_in')
      ?? agents.find(a => a.available)
    if (preferred === undefined) return

    await defaults.saveSelection({ provider: this.providerRoute, model: preferred.id })
  }
}

export default ExternalAgentsService
