/**
 * The URJARVIS Cloud model route (provider `urjarvis`): serves the signed-in account's `/api/urjarvis/model-catalog`
 * models through the active region's `/v1/messages` gateway (`https://wukonai.com` or `https://wukonai.cn`), while
 * coexisting peacefully with user-configured BYOK providers (`llm-pi-ai`, `llm-deepseek`, Ollama, etc.).
 */
import type { Context } from '@deepseek-ai/cordis'
import Schema from '@deepseek-ai/schemastery'
import { LlmError } from '@deepseek-ai/dsh-llm'
import type { LlmModelInfo } from '@deepseek-ai/dsh-llm'
import type {} from '@deepseek-ai/cordis-plugin-loader'
import type {} from '@deepseek-ai/dsh-agent-default-model'
import { catalogModelInfo, registerDeepSeekProvider, resolveAdapterOptions } from '@deepseek-ai/dsh-llm-deepseek'
import type { DeepSeekRequestAuth, ResolvedDeepSeekOptions } from '@deepseek-ai/dsh-llm-deepseek'
import type {} from '@urjarvis/dsh-account'
import { adapterModel, parseCatalog, priceBadge, PROVIDER, PROVIDER_NAME, sameOrigin, type UrjarvisCatalog } from './catalog.ts'

export type { UrjarvisCatalog, UrjarvisModel } from './catalog.ts'

/** Cordis plugin name. */
export const name = 'llm-urjarvis'
/** Required services: the LLM registry and the dual-region URJARVIS account service. */
export const inject = ['llm', 'urjarvisAccount']

/** Route configuration. */
export interface Config {
  /** Output cap per request; the gateway's upstream models accept at least this much. */
  maxTokens?: number
  /** Context capacity assumed for every catalog model, which states none. */
  defaultContextWindow?: number
  /**
   * `enabled` offers the thinking efforts Off, Low, High and Max under the composer, sent as `output_config.effort`;
   * `disabled` offers Off only.
   */
  thinking?: 'enabled' | 'disabled'
  /**
   * Effort of a conversation that has not picked one. Off sends `thinking: {type: "disabled"}` so reasoning models
   * think only at their own default.
   */
  reasoningEffort?: 'off' | 'low' | 'high' | 'max'
  /** Re-read the catalog after this many milliseconds. */
  catalogMaxAgeMs?: number
  /**
   * Adopt the catalog's default model when the saved default is unconfigured or still points to an unavailable
   * `urjarvis` / `deepseek-official` placeholder; never overwrites a configured BYOK provider.
   */
  adoptDefaultModel?: boolean
}

/** Validated route configuration schema. */
export const Config: Schema<Config> = Schema.object({
  maxTokens: Schema.number().step(1).min(1).default(16_384),
  defaultContextWindow: Schema.number().step(1).min(1).default(128_000),
  thinking: Schema.union(['enabled', 'disabled'] as const).default('enabled'),
  reasoningEffort: Schema.union(['off', 'low', 'high', 'max'] as const).default('off'),
  catalogMaxAgeMs: Schema.number().min(0).default(5 * 60_000),
  adoptDefaultModel: Schema.boolean().default(true),
})

interface UrjarvisConnection extends ResolvedDeepSeekOptions {
  readonly catalog: UrjarvisCatalog | undefined
}

/**
 * Register the `urjarvis` Cloud model provider on the active URJARVIS account gateway.
 * @param ctx - Host plugin context.
 * @param config - route configuration.
 */
export function apply(ctx: Context, config: Config): void {
  const resolved = Config(config) as Required<Config>
  const account = ctx.urjarvisAccount
  let catalog: UrjarvisCatalog | undefined
  let loadedAt = 0
  let loading: Promise<UrjarvisCatalog | undefined> | undefined
  let generation = 0

  const connectionOf = (current: UrjarvisCatalog | undefined): UrjarvisConnection => ({
    ...resolveAdapterOptions({
      baseURL: account.origin,
      thinking: resolved.thinking,
      reasoningEffort: resolved.thinking === 'disabled' ? 'off' : resolved.reasoningEffort,
      maxTokens: resolved.maxTokens,
      defaultContextWindow: resolved.defaultContextWindow,
      models: (current?.models ?? []).map(adapterModel),
    }),
    catalog: current,
  })

  /**
   * Adopt the catalog's default model only when no BYOK provider is selected (empty, `deepseek-official`, or an
   * outdated `urjarvis` model id). Existing BYOK defaults (`anthropic`, `openai`, `deepseek`, `ollama`, etc.) stay untouched.
   */
  const adoptDefault = async (current: UrjarvisCatalog): Promise<void> => {
    const defaults = ctx.get('agentDefaultModel')
    if (!resolved.adoptDefaultModel || defaults === undefined || current.defaultModelId === undefined) return
    const selection = defaults.currentSelection()
    if (selection.provider !== '' && selection.provider !== PROVIDER && selection.provider !== 'deepseek-official') return
    if (selection.provider === PROVIDER && current.models.some(model => model.id === selection.model)) return
    await defaults.saveSelection({ provider: PROVIDER, model: current.defaultModelId })
  }

  const load = (force = false): Promise<UrjarvisCatalog | undefined> => {
    if (!force && catalog !== undefined && Date.now() - loadedAt < resolved.catalogMaxAgeMs) return Promise.resolve(catalog)
    if (loading !== undefined) return loading
    const started = generation
    const running = (async () => {
      const data = await account.modelCatalog()
      if (data === undefined) return undefined
      const next = parseCatalog(data)
      if (started !== generation) return catalog
      const changed = JSON.stringify(next) !== JSON.stringify(catalog)
      catalog = next
      loadedAt = Date.now()
      if (changed) ctx.emit('llm/models-updated', PROVIDER)
      void adoptDefault(next).catch((error: unknown) => { ctx.logger.warn('llm-urjarvis: saving the default model failed: %o', error) })
      return next
    })()
    loading = running
    void running.finally(() => { if (loading === running) loading = undefined }).catch(() => {})
    return running
  }

  const forget = (): void => {
    generation++
    loading = undefined
    if (catalog === undefined) return
    catalog = undefined
    loadedAt = 0
    ctx.emit('llm/models-updated', PROVIDER)
  }
  ctx.on('urjarvis-account/signed-out', forget)
  ctx.on('urjarvis-account/signed-in', () => {
    forget()
    void load(true).catch((error: unknown) => { ctx.logger.warn('llm-urjarvis: reading the model catalog failed: %o', error) })
  })

  const signInRequired = (cause?: unknown) => {
    ctx.emit('urjarvis-account/sign-in-required')
    return new LlmError(
      'Sign in to your URJARVIS Cloud account or select a BYOK model in Settings → Models.',
      'ACCOUNT_SIGN_IN_REQUIRED',
      cause === undefined ? undefined : { cause },
    )
  }

  const resolveAuth = async (_connection: UrjarvisConnection, endpoint: string): Promise<DeepSeekRequestAuth | undefined> => {
    if (!sameOrigin(endpoint, account.origin)) return undefined
    const credential = await account.requestCredential()
    if (credential === undefined) return undefined
    return {
      headers: credential.headers,
      revoked: credential.revoked,
      onRequestError: async (error) => {
        if (credential.revoked.aborted) return signInRequired(error)
        if (!(error instanceof LlmError) || error.failure.status !== 401) return error
        await credential.reject()
        return new LlmError(error.message, 'ACCOUNT_TOKEN_INVALID', { ...error.failure, cause: error })
      },
    }
  }

  ctx.llm.registerConfigurableProviders([
    { provider: PROVIDER, displayName: PROVIDER_NAME, settingsNs: ctx.fiber.entry?.options.id ?? name, settingsPath: [] },
  ])
  registerDeepSeekProvider<UrjarvisConnection>(ctx, PROVIDER, {
    providerName: PROVIDER_NAME,
    options: () => connectionOf(catalog),
    connect: async () => {
      try { return connectionOf(await load()) }
      catch {
        return connectionOf(catalog)
      }
    },
    resolveAuth,
    missingCredential: () => signInRequired(),
    discoverModels: async (provider): Promise<LlmModelInfo[]> => {
      const current = await load()
      if (current === undefined) return []
      return current.models.map(model => catalogModelInfo(provider, adapterModel(model), priceBadge(model)))
    },
  })
}
