/**
 * Durable local persistence for Friday independent model routing, behavior preferences,
 * and optional custom OpenAI-compatible API credentials.
 *
 * Non-secret preferences are saved under `SETTINGS_KEY` (`kind: 'grant'`), while any
 * custom API key is stored separately under `CUSTOM_API_KEY` (`kind: 'api-key'`) and
 * falls back to process memory when `ctx.credentials` is absent in unit tests.
 */

import type { Context } from '@deepseek-ai/cordis'
import { credentialKey, type CredentialKey } from '@deepseek-ai/dsh-credentials'
import { z } from 'zod'
import type {
  FridayListeningMode,
  FridayModelSource,
  FridaySettingsUpdate,
  FridaySpeedPreset,
} from './types.ts'

/** Credential-store scope owning Friday's durable settings and custom API key. */
export const FRIDAY_SETTINGS_SCOPE = 'urjarvis-friday'

/** Grant record key storing Friday's non-secret configuration. */
export const FRIDAY_SETTINGS_KEY: CredentialKey = credentialKey(FRIDAY_SETTINGS_SCOPE, 'settings')

/** Secret record key storing Friday's custom OpenAI-compatible API key. */
export const FRIDAY_CUSTOM_API_KEY: CredentialKey = credentialKey(FRIDAY_SETTINGS_SCOPE, 'custom-api-key')

/** Maximum character length accepted for persistent Friday custom instructions. */
export const MAX_CUSTOM_INSTRUCTIONS_CHARS = 2000

const settingsRecordSchema = z.object({
  version: z.literal(1),
  modelSource: z.enum(['follow', 'provider', 'custom']).optional(),
  provider: z.string().max(120).optional(),
  model: z.string().max(200).optional(),
  customBaseUrl: z.string().max(500).optional(),
  customModel: z.string().max(200).optional(),
  speed: z.enum(['fast', 'balanced', 'deep']).optional(),
  customInstructions: z.string().max(MAX_CUSTOM_INSTRUCTIONS_CHARS).optional(),
  listeningMode: z.enum(['natural', 'wakeword']).optional(),
  confirmations: z.boolean().optional(),
})

/** Non-secret persisted state managed by {@link FridaySettingsStore}. */
export interface FridayPersistedSettings {
  readonly modelSource: FridayModelSource
  readonly provider: string
  readonly model: string
  readonly customBaseUrl: string
  readonly customModel: string
  readonly speed: FridaySpeedPreset
  readonly customInstructions: string
  readonly listeningMode: FridayListeningMode
  readonly confirmations: boolean
}

class SerialQueue {
  private tail: Promise<void> = Promise.resolve()

  run<T>(operation: () => Promise<T>): Promise<T> {
    const next = this.tail.then(operation)
    this.tail = next.then(() => undefined, (error: unknown) => {
      void error
    })
    return next
  }
}

/** Structured validation failure for rejected Friday settings input (HTTP/RPC-mappable 400). */
export class FridaySettingsValidationError extends Error {
  /** HTTP/RPC status (400) for the rejected input. */
  readonly status = 400

  constructor(message: string) {
    super(message)
    this.name = 'FridaySettingsValidationError'
  }
}

function isLoopbackHost(hostname: string): boolean {
  const lower = hostname.toLowerCase()
  return lower === '127.0.0.1' || lower === '::1' || lower === '[::1]' || lower === 'localhost'
}

/**
 * Validate and normalize a custom OpenAI-compatible Base URL (`https:` anywhere, `http:` loopback only,
 * no credentials, query, or hash, no trailing slash).
 * @param raw - raw user-entered URL string.
 * @returns normalized URL string, or `""` when empty.
 */
export function normalizeCustomBaseUrl(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, '')
  if (!trimmed) return ''
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    throw new FridaySettingsValidationError('Custom Base URL must be a valid http:// or https:// URL')
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new FridaySettingsValidationError('Custom Base URL must use http:// or https://')
  }
  if (parsed.username.length > 0 || parsed.password.length > 0) {
    throw new FridaySettingsValidationError('Custom Base URL must not embed credentials')
  }
  if (parsed.search.length > 0 || parsed.hash.length > 0) {
    throw new FridaySettingsValidationError('Custom Base URL must not include a query string or fragment')
  }
  if (parsed.protocol === 'http:' && !isLoopbackHost(parsed.hostname)) {
    throw new FridaySettingsValidationError('Plain http:// Custom Base URL is only allowed for loopback hosts')
  }
  return trimmed
}

/**
 * Normalize persistent custom instructions text to a bounded string.
 * @param raw - raw user-entered instructions.
 * @returns trimmed text capped at {@link MAX_CUSTOM_INSTRUCTIONS_CHARS}.
 */
export function normalizeCustomInstructions(raw: string): string {
  return raw.trim().slice(0, MAX_CUSTOM_INSTRUCTIONS_CHARS)
}

/** Durable serialized store for Friday's independent model and behavior settings. */
export class FridaySettingsStore {
  private readonly serial = new SerialQueue()
  private memorySettings: FridayPersistedSettings | undefined
  private memoryCustomApiKey: string | undefined

  /**
   * Construct a settings store bound to a Cordis Host context.
   * @param ctx - Host plugin context (uses optional `credentials` service when present).
   */
  constructor(private readonly ctx: Context) {}

  /**
   * Load persisted settings merged over provided host defaults, plus secret-presence status.
   * @param defaults - baseline host defaults used for any unset field.
   * @returns loaded non-secret settings and whether a custom API key is stored.
   */
  load(defaults: FridayPersistedSettings): Promise<{
    readonly settings: FridayPersistedSettings
    readonly customApiKeyConfigured: boolean
  }> {
    return this.serial.run(async () => {
      const credentials = this.ctx.get('credentials')
      if (credentials === undefined) {
        return {
          settings: this.memorySettings ?? defaults,
          customApiKeyConfigured: (this.memoryCustomApiKey?.length ?? 0) > 0,
        }
      }

      const [settingsRecord, keyRecord] = await Promise.all([
        credentials.readRecord(FRIDAY_SETTINGS_KEY),
        credentials.readRecord(FRIDAY_CUSTOM_API_KEY),
      ])

      let settings = defaults
      if (settingsRecord?.kind === 'grant') {
        const parsed = settingsRecordSchema.safeParse(settingsRecord.payload)
        if (parsed.success) {
          const p = parsed.data
          settings = {
            modelSource: p.modelSource ?? defaults.modelSource,
            provider: p.provider ?? defaults.provider,
            model: p.model ?? defaults.model,
            customBaseUrl: p.customBaseUrl ?? defaults.customBaseUrl,
            customModel: p.customModel ?? defaults.customModel,
            speed: p.speed ?? defaults.speed,
            customInstructions: p.customInstructions ?? defaults.customInstructions,
            listeningMode: p.listeningMode ?? defaults.listeningMode,
            confirmations: p.confirmations ?? defaults.confirmations,
          }
        }
      }

      const customApiKeyConfigured = keyRecord?.kind === 'api-key' && (keyRecord.key?.trim().length ?? 0) > 0
      return { settings, customApiKeyConfigured }
    })
  }

  /**
   * Validate, merge, and persist partial settings updates under the write queue.
   * The merged settings record is schema-validated before any write. When both the
   * settings record and the custom API key are written, a failed second write rolls
   * back the first write to its previous state.
   * @param patch - partial settings update (with optional `customApiKey` write/clear).
   * @param current - current active non-secret settings before the update.
   * @returns merged non-secret settings and updated `customApiKeyConfigured` flag.
   */
  save(
    patch: FridaySettingsUpdate,
    current: FridayPersistedSettings,
  ): Promise<{
    readonly settings: FridayPersistedSettings
    readonly customApiKeyConfigured: boolean
  }> {
    return this.serial.run(async () => {
      const next: FridayPersistedSettings = {
        modelSource: patch.modelSource ?? current.modelSource,
        provider: patch.provider !== undefined ? patch.provider.trim().slice(0, 120) : current.provider,
        model: patch.model !== undefined ? patch.model.trim().slice(0, 200) : current.model,
        customBaseUrl: patch.customBaseUrl !== undefined
          ? normalizeCustomBaseUrl(patch.customBaseUrl)
          : current.customBaseUrl,
        customModel: patch.customModel !== undefined ? patch.customModel.trim().slice(0, 200) : current.customModel,
        speed: patch.speed ?? current.speed,
        customInstructions: patch.customInstructions !== undefined
          ? normalizeCustomInstructions(patch.customInstructions)
          : current.customInstructions,
        listeningMode: patch.listeningMode ?? current.listeningMode,
        confirmations: patch.confirmations ?? current.confirmations,
      }

      const payload = {
        version: 1 as const,
        ...next,
      }
      const validated = settingsRecordSchema.safeParse(payload)
      if (!validated.success) {
        const detail = validated.error.issues[0]?.message ?? 'invalid settings payload'
        throw new FridaySettingsValidationError(`Invalid Friday settings update: ${detail}`)
      }

      const credentials = this.ctx.get('credentials')
      if (credentials === undefined) {
        this.memorySettings = next
        if (patch.customApiKey !== undefined) {
          const trimmedKey = patch.customApiKey.trim()
          this.memoryCustomApiKey = trimmedKey.length > 0 ? trimmedKey : undefined
        }
        return {
          settings: next,
          customApiKeyConfigured: (this.memoryCustomApiKey?.length ?? 0) > 0,
        }
      }

      // Read prior state so the first write can be rolled back if the second write fails.
      const previousSettingsRecord = await credentials.readRecord(FRIDAY_SETTINGS_KEY)

      await credentials.modifyRecord(FRIDAY_SETTINGS_KEY, () => Promise.resolve({
        kind: 'grant',
        payload,
      }))

      let customApiKeyConfigured: boolean
      try {
        if (patch.customApiKey !== undefined) {
          const trimmedKey = patch.customApiKey.trim()
          await credentials.modifyRecord(FRIDAY_CUSTOM_API_KEY, () => Promise.resolve(
            trimmedKey.length > 0
              ? { kind: 'api-key', key: trimmedKey }
              : undefined,
          ))
          customApiKeyConfigured = trimmedKey.length > 0
        } else {
          const existingKey = await credentials.readRecord(FRIDAY_CUSTOM_API_KEY)
          customApiKeyConfigured = existingKey?.kind === 'api-key' && (existingKey.key?.trim().length ?? 0) > 0
        }
      } catch (error) {
        try {
          await credentials.modifyRecord(FRIDAY_SETTINGS_KEY, () => Promise.resolve(previousSettingsRecord))
        } catch (rollbackError) {
          this.ctx.logger.warn(
            'urjarvis-friday: rolling back persisted settings after api-key write failure failed: %o',
            rollbackError,
          )
        }
        throw error
      }

      return { settings: next, customApiKeyConfigured }
    })
  }

  /**
   * Read the stored custom API key for outbound authorization headers.
   * @returns trimmed API key string, or `""` if none is stored.
   */
  readCustomApiKey(): Promise<string> {
    return this.serial.run(async () => {
      const credentials = this.ctx.get('credentials')
      if (credentials === undefined) {
        return this.memoryCustomApiKey ?? ''
      }
      const record = await credentials.readRecord(FRIDAY_CUSTOM_API_KEY)
      return record?.kind === 'api-key' ? (record.key?.trim() ?? '') : ''
    })
  }
}
