/**
 * The URJARVIS model catalog (`GET /api/urjarvis/model-catalog`, schema 1.0.0) and origin helper for
 * dual-region URJARVIS Cloud gateways (`https://wukonai.com` and `https://wukonai.cn`).
 */
import type { LlmModelBadge } from '@deepseek-ai/dsh-llm'
import type { DeepSeekCatalogModel } from '@deepseek-ai/dsh-llm-deepseek'

/** Provider route id for URJARVIS Cloud models. */
export const PROVIDER = 'urjarvis'
/** Provider display name in the model selector. */
export const PROVIDER_NAME = process.env.DSH_CLIENT_JARVIS_EDITION === 'cn' ? '贾维斯云' : 'URJARVIS Cloud'

/** One selectable model. */
export interface UrjarvisModel extends DeepSeekCatalogModel {
  /** Price shown beside the name, such as `¥2/8/M` or `$2/8/M`; absent for unpriced models. */
  readonly priceLabel?: string
}

/** The models the account may use. */
export interface UrjarvisCatalog {
  /** Gateway's catalog version, for diagnostics. */
  readonly version: string
  /** Model new conversations start with; one of {@link models} unless the catalog is empty. */
  readonly defaultModelId: string | undefined
  /** Enabled models in the gateway's order. */
  readonly models: readonly UrjarvisModel[]
}

/** Catalog schema this client reads. */
export const CATALOG_SCHEMA = '1.0.0'
/** Most models taken from one catalog, as the gateway caps it. */
const MAX_MODELS = 128
/** Capability tags that mean a model reads images. */
const IMAGE_CAPABILITIES: ReadonlySet<string> = new Set(['vision', 'image', 'images', 'multimodal'])
/** The gateway's label for a model without a price. */
const UNPRICED = '未定价'

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined
}

function positiveInteger(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : undefined
}

/**
 * Whether `endpoint` belongs to the gateway at `origin`; the session token goes nowhere else.
 * @param endpoint - request URL.
 * @param origin - gateway origin.
 * @returns true for the same origin.
 */
export function sameOrigin(endpoint: string, origin: string): boolean {
  try { return new URL(endpoint).origin === new URL(origin).origin } catch { return false }
}

/**
 * Read one catalog response.
 * @param data - `data` of a successful catalog response.
 * @returns the enabled models, in order, with the default model id.
 * @throws {Error} when the schema version is not {@link CATALOG_SCHEMA} or the body is not a catalog.
 */
export function parseCatalog(data: unknown): UrjarvisCatalog {
  if (!record(data) || !Array.isArray(data.models)) throw new Error('llm-urjarvis: the gateway returned no model catalog')
  if (data.schema_version !== CATALOG_SCHEMA) {
    throw new Error(`llm-urjarvis: model catalog schema ${String(data.schema_version)} is not ${CATALOG_SCHEMA}`)
  }
  const seen = new Set<string>()
  const ordered = data.models
    .filter(record)
    .map((entry, index) => ({ entry, index, order: typeof entry.sort_order === 'number' ? entry.sort_order : Number.MAX_SAFE_INTEGER }))
    .sort((left, right) => left.order - right.order || left.index - right.index)
  const models: UrjarvisModel[] = []
  for (const { entry } of ordered) {
    const id = text(entry.id)
    if (id === undefined || entry.enabled === false || seen.has(id)) continue
    seen.add(id)
    const capabilities = Array.isArray(entry.capabilities) ? entry.capabilities.filter(item => typeof item === 'string') : []
    const description = text(entry.description)
    const priceLabel = text(entry.price_label)
    const contextWindow = positiveInteger(entry.context_window)
    const maxTokens = positiveInteger(entry.max_output_tokens)
    models.push({
      id,
      name: text(entry.label) ?? text(entry.name) ?? id,
      ...description === undefined ? {} : { description },
      ...contextWindow === undefined ? {} : { contextWindow },
      ...maxTokens === undefined ? {} : { maxTokens },
      inputModalities: capabilities.some(item => IMAGE_CAPABILITIES.has(item.toLowerCase())) ? ['text', 'image'] : ['text'],
      ...priceLabel === undefined || priceLabel === UNPRICED ? {} : { priceLabel },
    })
    if (models.length === MAX_MODELS) break
  }
  const requested = text(data.default_model_id)
  const defaultModelId = requested !== undefined && seen.has(requested) ? requested : models[0]?.id
  return { version: text(data.catalog_version) ?? '', defaultModelId, models }
}

/**
 * The selector badge for one model: its price.
 * @param model - catalog model.
 * @returns a neutral price badge, or undefined for an unpriced model.
 */
export function priceBadge(model: UrjarvisModel): LlmModelBadge | undefined {
  return model.priceLabel === undefined ? undefined : { text: model.priceLabel, tone: 'neutral' }
}

/**
 * The model fields the Messages adapter reads, without the price.
 * @param model - catalog model.
 * @returns the adapter's catalog entry.
 */
export function adapterModel(model: UrjarvisModel): DeepSeekCatalogModel {
  const { priceLabel: _price, ...entry } = model
  return entry
}
