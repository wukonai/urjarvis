/**
 * Pure presets, clipboard parser, URL normalizer, and edition ordering for Settings -> Models Quick-Fill.
 * Keeps zero sponsor/commercial slots and routes every provider (including DeepSeek) through `llm-pi-ai`
 * so parallel BYOK configuration works identically with `@urjarvis/dsh-jarvis-bundle`.
 */

export type ModelProtocol =
  | 'openai-completions'
  | 'anthropic-messages'
  | 'openai-responses'
  | 'google-generative-ai'

/** Edition/group bucket a Quick-Fill preset belongs to. */
export type PresetGroup = 'cn' | 'global' | 'custom'
/** How a preset is persisted and probed: built-in catalog, fixed custom route, or user-named endpoint. */
export type PresetKind = 'catalog' | 'custom' | 'custom-user'
/** Quick-Fill tab identifiers in edition order. */
export type QuickFillTab = 'popular' | 'cn' | 'global'

/** Alternate endpoint button shown for a preset. */
export interface PresetEndpointOption {
  readonly labelKey:
    | 'qf.endpoint.dashscopeStd'
    | 'qf.endpoint.dashscopeCoding'
    | 'qf.endpoint.kimiStd'
    | 'qf.endpoint.kimiCoding'
    | 'qf.endpoint.glmStd'
    | 'qf.endpoint.glmCoding'
  readonly url: string
}

/** Preset descriptor rendered in the Quick-Fill grid and saved under `llm-pi-ai.providers`. */
export interface OfficialModelPreset {
  readonly id: string
  readonly group: PresetGroup
  readonly popular: boolean
  readonly kind: PresetKind
  readonly route: string
  readonly api: ModelProtocol
  readonly baseURL: string
  readonly keyUrl: string
  readonly models: readonly string[]
  readonly altEndpoints?: readonly PresetEndpointOption[]
  readonly hasEndpointHint?: boolean
}

/** Built-in model provider presets in source order (user-edition ordering applies via the helpers below). */
export const OFFICIAL_MODEL_PRESETS: readonly OfficialModelPreset[] = [
  {
    id: 'deepseek',
    group: 'cn',
    popular: true,
    kind: 'custom',
    route: 'deepseek',
    api: 'openai-completions',
    baseURL: 'https://api.deepseek.com',
    keyUrl: 'https://platform.deepseek.com/api_keys',
    models: ['deepseek-chat', 'deepseek-reasoner'],
  },
  {
    id: 'dashscope',
    group: 'cn',
    popular: true,
    kind: 'custom',
    route: 'dashscope',
    api: 'openai-completions',
    baseURL: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    altEndpoints: [
      { labelKey: 'qf.endpoint.dashscopeStd', url: 'https://dashscope.aliyuncs.com/compatible-mode/v1' },
      { labelKey: 'qf.endpoint.dashscopeCoding', url: 'https://token-plan.cn-beijing.maas.aliyuncs.com/compatible-mode/v1' },
    ],
    keyUrl: 'https://bailian.console.aliyun.com/?apiKey=1',
    models: ['qwen3-max', 'qwen3-coder-plus', 'qwen-plus-latest', 'qwen-vl-max-latest'],
  },
  {
    id: 'volcengine-ark',
    group: 'cn',
    popular: true,
    kind: 'custom',
    route: 'volcengine-ark',
    api: 'openai-completions',
    baseURL: 'https://ark.cn-beijing.volces.com/api/v3',
    keyUrl: 'https://console.volcengine.com/ark/region:ark+cn-beijing/apiKey',
    hasEndpointHint: true,
    models: ['doubao-seed-1-6-250615', 'doubao-1-5-pro-32k-250115', 'deepseek-v3-250324', 'deepseek-r1-250528'],
  },
  {
    id: 'moonshotai-cn',
    group: 'cn',
    popular: true,
    kind: 'catalog',
    route: 'moonshotai-cn',
    api: 'openai-completions',
    baseURL: 'https://api.moonshot.cn/v1',
    altEndpoints: [
      { labelKey: 'qf.endpoint.kimiStd', url: 'https://api.moonshot.cn/v1' },
      { labelKey: 'qf.endpoint.kimiCoding', url: 'https://api.kimi.com/coding/v1' },
    ],
    keyUrl: 'https://platform.moonshot.cn/console/api-keys',
    models: [],
  },
  {
    id: 'bigmodel-cn',
    group: 'cn',
    popular: true,
    kind: 'custom',
    route: 'bigmodel-cn',
    api: 'openai-completions',
    baseURL: 'https://open.bigmodel.cn/api/paas/v4',
    altEndpoints: [
      { labelKey: 'qf.endpoint.glmStd', url: 'https://open.bigmodel.cn/api/paas/v4' },
      { labelKey: 'qf.endpoint.glmCoding', url: 'https://open.bigmodel.cn/api/coding/paas/v4' },
    ],
    keyUrl: 'https://open.bigmodel.cn/usercenter/apikeys',
    models: ['glm-4.5', 'glm-4.5-air', 'glm-4-plus', 'glm-4v-plus-0111'],
  },
  {
    id: 'minimax-cn',
    group: 'cn',
    popular: true,
    kind: 'catalog',
    route: 'minimax-cn',
    api: 'anthropic-messages',
    baseURL: 'https://api.minimaxi.com/anthropic',
    keyUrl: 'https://platform.minimaxi.com/user-center/basic-information/interface-key',
    models: [],
  },
  {
    id: 'openai',
    group: 'global',
    popular: true,
    kind: 'catalog',
    route: 'openai',
    api: 'openai-responses',
    baseURL: 'https://api.openai.com/v1',
    keyUrl: 'https://platform.openai.com/api-keys',
    models: [],
  },
  {
    id: 'anthropic',
    group: 'global',
    popular: true,
    kind: 'catalog',
    route: 'anthropic',
    api: 'anthropic-messages',
    baseURL: 'https://api.anthropic.com',
    keyUrl: 'https://console.anthropic.com/settings/keys',
    models: [],
  },
  {
    id: 'google',
    group: 'global',
    popular: true,
    kind: 'catalog',
    route: 'google',
    api: 'google-generative-ai',
    baseURL: 'https://generativelanguage.googleapis.com/v1beta',
    keyUrl: 'https://aistudio.google.com/apikey',
    models: ['gemini-2.5-flash', 'gemini-2.5-pro'],
  },
  {
    id: 'custom-relay',
    group: 'custom',
    popular: true,
    kind: 'custom-user',
    route: 'custom-relay',
    api: 'openai-completions',
    baseURL: '',
    keyUrl: '',
    models: [],
  },
] as const

/**
 * Order presets for one distribution edition (CN puts domestic providers first, Global puts overseas first).
 * @param edition - Active distribution edition.
 * @returns Ordered list of all presets, ending with the custom endpoint card.
 */
export function orderedPresetsForEdition(edition: 'cn' | 'global'): readonly OfficialModelPreset[] {
  const cn = OFFICIAL_MODEL_PRESETS.filter(p => p.group === 'cn')
  const global = OFFICIAL_MODEL_PRESETS.filter(p => p.group === 'global')
  const custom = OFFICIAL_MODEL_PRESETS.filter(p => p.group === 'custom')
  return edition === 'cn' ? [...cn, ...global, ...custom] : [...global, ...cn, ...custom]
}

/**
 * Order tab identifiers for one distribution edition.
 * @param edition - Active distribution edition.
 * @returns Tab ids in display order.
 */
export function orderedGroupsForEdition(edition: 'cn' | 'global'): readonly QuickFillTab[] {
  return edition === 'cn' ? ['popular', 'cn', 'global'] : ['popular', 'global', 'cn']
}

/**
 * Derive the environment-style credential key reference for one provider route.
 * @param route - Provider route id such as `deepseek` or `custom-relay`.
 * @returns Uppercase `*_API_KEY` reference name.
 */
export function deriveKeyRef(route: string): string {
  return `${route.toUpperCase().replace(/[^A-Z0-9]+/g, '_')}_API_KEY`
}

/**
 * Normalize a user-entered custom route name into a `llm-pi-ai.providers` key.
 * @param name - Display name entered in the custom endpoint card.
 * @returns Slug route id; empty names fall back to `custom-relay`.
 */
export function slugifyRoute(name: string): string {
  const clean = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')
  if (!clean) return 'custom-relay'
  return /^[a-z]/.test(clean) ? clean : `relay-${clean}`
}

/**
 * Resolve the effective route key for a preset; the custom endpoint card uses the slug of its name.
 * @param preset - Selected preset.
 * @param customName - Current custom endpoint name input.
 * @returns Route key under which the profile is saved and read.
 */
export function effectiveRouteFor(preset: OfficialModelPreset, customName: string): string {
  return preset.kind === 'custom-user' ? slugifyRoute(customName) : preset.route
}

/**
 * Normalize a base URL by stripping trailing slashes, `.../chat/completions`, or `.../v1/messages`,
 * and appending `/v1` for OpenAI-compatible endpoints at the domain root.
 * @param raw - Entered URL.
 * @param api - Target model protocol.
 * @returns Normalized base URL, or an empty string when input is blank.
 */
export function normalizeBaseUrl(raw: string, api: string): string {
  const u = raw.trim().replace(/\/+$/, '')
  if (!u) return ''
  try {
    const parsed = new URL(u)
    if ((parsed.pathname === '' || parsed.pathname === '/') && api === 'openai-completions') {
      return `${u}/v1`
    }
    if (parsed.pathname.endsWith('/chat/completions')) {
      return u.slice(0, -'/chat/completions'.length)
    }
    if (parsed.pathname.endsWith('/v1/messages') && api === 'anthropic-messages') {
      return u.slice(0, -'/v1/messages'.length)
    }
    return u
  } catch {
    return u
  }
}

/**
 * Match a base URL to a built-in preset by parsed origin and pathname boundary, so a look-alike
 * host such as `api.deepseek.com.evil.example` never matches the DeepSeek preset.
 * @param baseURL - Clipboard or configured URL.
 * @param presets - Candidate presets ordered by edition.
 * @returns Matching non-custom preset, or `undefined` when the URL belongs to a custom endpoint.
 */
export function matchPresetForBaseURL(
  baseURL: string,
  presets: readonly OfficialModelPreset[],
): OfficialModelPreset | undefined {
  const target = parseComparableUrl(baseURL)
  if (target === undefined) return undefined
  return presets.find((preset) => {
    if (preset.kind === 'custom-user' || !preset.baseURL) return false
    const candidate = parseComparableUrl(preset.baseURL)
    if (candidate === undefined || candidate.origin !== target.origin) return false
    return target.pathname === candidate.pathname || target.pathname.startsWith(`${candidate.pathname}/`)
  })
}

function parseComparableUrl(raw: string): { origin: string; pathname: string } | undefined {
  try {
    const parsed = new URL(raw.trim())
    return { origin: parsed.origin, pathname: parsed.pathname.replace(/\/+$/, '') }
  } catch {
    return undefined
  }
}

/** Parsed fields extracted from a clipboard API-key, `.env`, JSON, or `ccswitch://` payload. */
export interface ParsedClipboardConfig {
  readonly name?: string
  readonly baseURL?: string
  readonly apiKey?: string
  readonly model?: string
  readonly api?: string
}

function decodeBase64Json(raw: string): Record<string, unknown> | null {
  try {
    if (typeof atob !== 'function') return null
    const normalized = raw.replace(/-/g, '+').replace(/_/g, '/')
    const binary = atob(normalized)
    const bytes = Uint8Array.from(binary, ch => ch.charCodeAt(0))
    const text = new TextDecoder().decode(bytes)
    const parsed: unknown = JSON.parse(text)
    return typeof parsed === 'object' && parsed !== null ? parsed as Record<string, unknown> : null
  } catch {
    return null
  }
}

function firstString(obj: Record<string, unknown>, keys: readonly string[]): string {
  for (const key of keys) {
    const value = obj[key]
    if (typeof value === 'string' && value.length > 0) return value
  }
  return ''
}

/**
 * Recognise an API key, `.env` block, JSON config, or `ccswitch://` link from clipboard text.
 * @param raw - Clipboard text.
 * @returns Parsed configuration, or `null` when the payload is not recognised.
 */
export function parseClipboardPayload(raw: string): ParsedClipboardConfig | null {
  const text = raw.trim()
  if (!text) return null

  if (/^ccswitch:\/\//i.test(text)) {
    try {
      const url = new URL(text)
      const params = url.searchParams
      let data: { name: string; baseURL: string; apiKey: string; model: string; api: string } = {
        name: params.get('name') || params.get('provider') || '',
        baseURL: params.get('endpoint') || params.get('baseUrl') || params.get('base_url') || params.get('url') || '',
        apiKey: params.get('apiKey') || params.get('api_key') || params.get('key') || params.get('token') || '',
        model: params.get('model') || params.get('defaultModel') || '',
        api: params.get('protocol') || params.get('api') || '',
      }
      const b64 = params.get('data') || params.get('config')
      if (b64) {
        const decoded = decodeBase64Json(b64)
        if (decoded !== null) {
          const env = typeof decoded.env === 'object' && decoded.env !== null
            ? decoded.env as Record<string, unknown>
            : {}
          const envAnthropic = Boolean(env.ANTHROPIC_BASE_URL || env.ANTHROPIC_AUTH_TOKEN)
          data = {
            name: firstString(decoded, ['name']) || data.name,
            baseURL: firstString(decoded, ['endpoint', 'baseURL', 'base_url'])
              || firstString(env, ['ANTHROPIC_BASE_URL', 'OPENAI_BASE_URL'])
              || data.baseURL,
            apiKey: firstString(decoded, ['apiKey', 'api_key'])
              || firstString(env, ['ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_API_KEY', 'OPENAI_API_KEY'])
              || data.apiKey,
            model: firstString(decoded, ['model']) || firstString(env, ['ANTHROPIC_MODEL']) || data.model,
            api: firstString(decoded, ['api']) || (envAnthropic ? 'anthropic-messages' : data.api),
          }
        }
      }
      return data
    } catch {
      return null
    }
  }

  if (text.startsWith('{') || text.includes('\n') || /(?:BASE_URL|API_KEY|AUTH_TOKEN)\s*[:=]/i.test(text)) {
    let baseURL = ''
    let apiKey = ''
    let model = ''
    let api = ''
    try {
      const obj: unknown = JSON.parse(text)
      const root = typeof obj === 'object' && obj !== null ? obj as Record<string, unknown> : {}
      const env = typeof root.env === 'object' && root.env !== null
        ? root.env as Record<string, unknown>
        : root
      baseURL = firstString(env, ['ANTHROPIC_BASE_URL', 'OPENAI_BASE_URL', 'baseURL', 'base_url', 'endpoint'])
      apiKey = firstString(env, ['ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'DEEPSEEK_API_KEY', 'apiKey', 'api_key'])
      model = firstString(env, ['ANTHROPIC_MODEL', 'OPENAI_MODEL', 'model'])
      if (env.ANTHROPIC_BASE_URL || env.ANTHROPIC_AUTH_TOKEN || env.ANTHROPIC_API_KEY) {
        api = 'anthropic-messages'
      }
    } catch {
      const urlMatch = text.match(/https?:\/\/[^\s"'`,;]+/i)
      if (urlMatch) baseURL = urlMatch[0]
      if (/ANTHROPIC_(?:BASE_URL|AUTH_TOKEN|API_KEY)/i.test(text)) api = 'anthropic-messages'
      const keyMatch = text.match(/\b(sk-[A-Za-z0-9._-]{12,}|[A-Za-z0-9]{32,}\.[A-Za-z0-9._-]+)\b/)
      if (keyMatch?.[1]) apiKey = keyMatch[1]
      const modelMatch = text.match(/(?:MODEL|model)\s*[:=]\s*["']?([A-Za-z0-9._/-]+)["']?/)
      if (modelMatch?.[1]) model = modelMatch[1]
    }
    if (baseURL || apiKey) return { baseURL, apiKey, model, api }
  }

  if (!/\s/.test(text) && text.length >= 8) {
    return { apiKey: text }
  }
  return null
}
