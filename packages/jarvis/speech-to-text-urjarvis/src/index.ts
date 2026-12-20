/**
 * URJARVIS OpenAI-compatible speech recognition provider (`/v1/audio/transcriptions`),
 * defaulting to `qwen3-asr-1.7b` and supporting either an explicit API-key gateway
 * (`baseURL` + `apiKeyEnv`) or `ctx.urjarvisAccount` sign-in credentials.
 *
 * @module @urjarvis/dsh-speech-to-text-urjarvis
 */
import { randomUUID } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import { SpeechTranscriptionError } from '@deepseek-ai/dsh-experimental-speech-to-text'
import type {
  SpeechFailureCode,
  SpeechInput,
  SpeechPreparation,
  SpeechPreparationState,
  SpeechProviderId,
  Transcript,
} from '@deepseek-ai/dsh-experimental-speech-to-text/types'
import { validateWave } from '@deepseek-ai/dsh-experimental-speech-to-text/wave'
import { MAX_TIMER_DELAY_MS } from '@deepseek-ai/dsh-timeout'
import z from '@deepseek-ai/schemastery'
import { z as zod } from 'zod'
import type {} from '@urjarvis/dsh-account'

/** Cordis plugin name. */
export const name = 'speech-to-text-urjarvis'

/** Required Host services. */
export const inject = ['speechToText'] as const

const SUPPORTED_LANGUAGES: readonly string[] = ['auto', 'zh', 'en', 'yue', 'ja', 'ko']
const MESSAGE_LIMIT = 200

const STATUS_FAILURES: ReadonlyMap<number, SpeechFailureCode> = new Map<number, SpeechFailureCode>([
  [400, 'invalid-audio'],
  [402, 'quota-exceeded'],
  [404, 'service-unavailable'],
  [408, 'timeout'],
  [413, 'invalid-audio'],
  [429, 'rate-limited'],
  [503, 'rate-limited'],
  [504, 'timeout'],
])

const recognizedSchema = zod.object({ text: zod.string(), duration_ms: zod.number().optional() })
const failureSchema = zod.object({ error: zod.object({ message: zod.string() }) })

class ResponseTooLarge extends Error {}

/** Plugin configuration for `@urjarvis/dsh-speech-to-text-urjarvis`. */
export interface Config {
  /** Unique provider id registered into `ctx.speechToText`. */
  providerId?: string
  /** Human-readable provider label displayed in settings. */
  displayName?: string
  /** Base OpenAI-compatible v1 URL (e.g. `https://api.wukonai.cn/v1`); empty uses `ctx.urjarvisAccount.origin`. */
  baseURL?: string
  /** Environment variable holding the Bearer API key; empty uses `ctx.urjarvisAccount` sign-in credentials. */
  apiKeyEnv?: string
  /** ASR model id sent in the multipart `model` field (`qwen3-asr-1.7b` by default). */
  model?: string
  /** Optional recognition biasing prompt / hotwords sent when non-empty. */
  prompt?: string
  /** Request timeout including response body, in milliseconds. */
  timeoutMs?: number
  /** Largest accepted WAV recording size, in bytes. */
  maxRequestBytes?: number
  /** Longest accepted WAV recording duration, in seconds. */
  maxDurationSeconds?: number
  /** Maximum response body size read from the ASR service, in bytes. */
  maxResponseBytes?: number
}

/** Validated configuration schema for `@urjarvis/dsh-speech-to-text-urjarvis`. */
export const Config: z<Config, Required<Config>> = z.object({
  providerId: z.string().min(1).default('urjarvis-asr'),
  displayName: z.string().min(1).default('URJARVIS ASR (Qwen3)'),
  baseURL: z.string().default(''),
  apiKeyEnv: z.string().default(''),
  model: z.string().min(1).default('qwen3-asr-1.7b'),
  prompt: z.string().default(''),
  timeoutMs: z.natural().min(1).max(MAX_TIMER_DELAY_MS).default(30_000),
  maxRequestBytes: z.natural().min(1).default(8 * 1024 * 1024),
  maxDurationSeconds: z.number().min(1).default(120),
  maxResponseBytes: z.natural().min(1).default(64 * 1024),
})

interface ResolvedOptions {
  readonly providerId: SpeechProviderId
  readonly displayName: string
  readonly baseURL: string
  readonly apiKeyEnv: string
  readonly model: string
  readonly prompt: string
  readonly timeoutMs: number
  readonly maxRequestBytes: number
  readonly maxDurationSeconds: number
  readonly maxResponseBytes: number
}

type ResolvedAuth =
  | { readonly kind: 'api-key'; readonly headers: Readonly<Record<string, string>> }
  | {
    readonly kind: 'account'
    readonly headers: Readonly<Record<string, string>>
    readonly revoked: AbortSignal
    readonly reject: () => Promise<void>
  }
  | { readonly kind: 'none'; readonly headers: Readonly<Record<string, string>> }

function isLoopbackHost(hostname: string): boolean {
  const bare = hostname.replace(/^\[|\]$/g, '').toLowerCase()
  return bare === '127.0.0.1' || bare === 'localhost' || bare === '::1'
}

function validateBaseUrl(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, '')
  if (trimmed.length === 0) return ''
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    throw new Error(`Invalid URJARVIS ASR baseURL: ${trimmed}`)
  }
  if (parsed.username !== '' || parsed.password !== '') {
    throw new Error('URJARVIS ASR baseURL must not contain embedded credentials')
  }
  if (parsed.protocol !== 'https:' && (parsed.protocol !== 'http:' || !isLoopbackHost(parsed.hostname))) {
    throw new Error('URJARVIS ASR baseURL must use https:// or loopback http://')
  }
  return trimmed
}

function resolveOptions(rawConfig: Config): ResolvedOptions {
  const parsed = Config(rawConfig)
  return {
    providerId: brandString<SpeechProviderId>(parsed.providerId),
    displayName: parsed.displayName,
    baseURL: validateBaseUrl(parsed.baseURL),
    apiKeyEnv: parsed.apiKeyEnv.trim(),
    model: parsed.model,
    prompt: parsed.prompt.trim(),
    timeoutMs: parsed.timeoutMs,
    maxRequestBytes: parsed.maxRequestBytes,
    maxDurationSeconds: parsed.maxDurationSeconds,
    maxResponseBytes: parsed.maxResponseBytes,
  }
}

function recordingSeconds(audio: Uint8Array, maxDurationSeconds: number, maxBytes: number): number {
  let seconds: number
  try {
    seconds = validateWave(audio, maxDurationSeconds)
  } catch (error) {
    throw new SpeechTranscriptionError('invalid-audio', (error as Error).message, { cause: error })
  }
  if (audio.byteLength > maxBytes) {
    throw new SpeechTranscriptionError('invalid-audio', `Recording is ${audio.byteLength} bytes; the service accepts ${maxBytes}`)
  }
  return seconds
}

function encodeMultipart(
  audio: Uint8Array,
  model: string,
  language: string,
  prompt: string,
): { body: Uint8Array<ArrayBuffer>; contentType: string } {
  const boundary = `urjarvis-asr-${randomUUID()}`
  const parts: Uint8Array[] = [
    Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="recording.wav"\r\nContent-Type: audio/wav\r\n\r\n`),
    audio,
    Buffer.from(`\r\n--${boundary}\r\nContent-Disposition: form-data; name="model"\r\n\r\n${model}\r\n`),
  ]
  if (language.length > 0 && language !== 'auto') {
    parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="language"\r\n\r\n${language}\r\n`))
  }
  if (prompt.length > 0) {
    parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="prompt"\r\n\r\n${prompt}\r\n`))
  }
  parts.push(Buffer.from(`--${boundary}--\r\n`))
  return {
    body: Buffer.concat(parts),
    contentType: `multipart/form-data; boundary=${boundary}`,
  }
}

function readEnvKey(name: string): string | undefined {
  if (name.length === 0) return undefined
  const value = process.env[name]?.trim()
  return value && value.length > 0 ? value : undefined
}

function isLoopbackEndpoint(endpoint: string): boolean {
  try {
    const parsed = new URL(endpoint)
    return parsed.protocol === 'http:' && isLoopbackHost(parsed.hostname)
  } catch {
    return false
  }
}

function sameOrigin(endpoint: string, origin: string): boolean {
  try {
    return new URL(endpoint).origin === new URL(origin).origin
  } catch {
    return false
  }
}

const CROSS_ORIGIN_MESSAGE = 'URJARVIS ASR baseURL is outside the signed-in account gateway; configure apiKeyEnv for a custom endpoint'
const NO_ENDPOINT_MESSAGE = 'No URJARVIS ASR endpoint or account service is configured'

const REDACTION_PATTERNS: readonly (readonly [RegExp, string])[] = [
  [/\b(Authorization\s*[:=]\s*)(?:Bearer\s+)?[^\s,;"']+/giu, '$1[redacted]'],
  [/\b(Bearer\s+)[^\s,;"']+/giu, '$1[redacted]'],
  [/(^|[\s?&])((?:api[_-]?key|key|token|access_token|authorization)=)[^&\s"']+/giu, '$1$2[redacted]'],
  [/\b(sk-[A-Za-z0-9_-]{8,})\b/gu, '[redacted]'],
  [/\burj_session_[A-Za-z0-9_.-]+/gu, '[redacted]'],
]

function redactUpstreamMessage(message: string): string {
  let redacted = message
  for (const [pattern, replacement] of REDACTION_PATTERNS) redacted = redacted.replace(pattern, replacement)
  return redacted.slice(0, MESSAGE_LIMIT)
}

function resolveEndpoint(ctx: Context, options: ResolvedOptions): string | undefined {
  if (options.baseURL.length > 0) return `${options.baseURL}/audio/transcriptions`
  const account = ctx.get('urjarvisAccount')
  if (account !== undefined) return `${account.origin.replace(/\/+$/, '')}/v1/audio/transcriptions`
  return undefined
}

async function resolveAuth(ctx: Context, options: ResolvedOptions, endpoint: string): Promise<ResolvedAuth> {
  if (options.apiKeyEnv.length > 0) {
    const key = readEnvKey(options.apiKeyEnv)
    if (key === undefined) {
      throw new SpeechTranscriptionError('sign-in-required', `ASR API key environment variable ${options.apiKeyEnv} is unset`)
    }
    return { kind: 'api-key', headers: { authorization: `Bearer ${key}` } }
  }
  const account = ctx.get('urjarvisAccount')
  if (account !== undefined) {
    if (!sameOrigin(endpoint, account.origin)) {
      throw new SpeechTranscriptionError('service-error', CROSS_ORIGIN_MESSAGE)
    }
    const credential = await account.requestCredential()
    if (credential !== undefined) {
      return {
        kind: 'account',
        headers: credential.headers,
        revoked: credential.revoked,
        reject: () => credential.reject(),
      }
    }
    throw new SpeechTranscriptionError('sign-in-required', 'URJARVIS ASR requires an active URJARVIS account session')
  }
  if (isLoopbackEndpoint(endpoint)) {
    return { kind: 'none', headers: {} }
  }
  throw new SpeechTranscriptionError('sign-in-required', 'URJARVIS ASR requires an API key env or URJARVIS account sign-in')
}

async function readBounded(response: Response, limit: number): Promise<string> {
  const chunks: Uint8Array[] = []
  let total = 0
  for await (const chunk of response.body ?? []) {
    total += chunk.byteLength
    if (total > limit) throw new ResponseTooLarge(`response exceeds ${limit} bytes`)
    chunks.push(chunk)
  }
  return Buffer.concat(chunks).toString('utf8')
}

function describeError(error: unknown): string {
  if (!(error instanceof Error)) return String(error)
  const cause = error.cause instanceof Error ? error.cause.message : undefined
  return cause === undefined ? error.message : `${error.message} (${cause})`
}

class AsrReadiness implements SpeechPreparation {
  private current: SpeechPreparationState = { phase: 'unavailable', reason: 'sign-in-required' }
  private readonly listeners = new Set<() => void>()
  private disposed = false
  private refreshSeq = 0

  constructor(private readonly evaluate: () => Promise<SpeechPreparationState>) {}

  snapshot(): SpeechPreparationState {
    return this.current
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  prepare(): void {
    void this.refresh()
  }

  async cancel(): Promise<void> {}

  private isActive(seq: number): boolean {
    return !this.disposed && seq === this.refreshSeq
  }

  async refresh(): Promise<void> {
    if (this.disposed) return
    const seq = ++this.refreshSeq
    let next: SpeechPreparationState
    try {
      next = await this.evaluate()
    } catch (error) {
      next = { phase: 'failed', message: describeError(error) }
    }
    if (!this.isActive(seq)) return
    if (JSON.stringify(next) === JSON.stringify(this.current)) return
    this.current = next
    for (const listener of [...this.listeners]) listener()
  }

  dispose(): void {
    this.disposed = true
    this.listeners.clear()
  }
}

async function inspectReadiness(ctx: Context, options: ResolvedOptions): Promise<SpeechPreparationState> {
  const endpoint = resolveEndpoint(ctx, options)
  if (endpoint === undefined) {
    return options.apiKeyEnv.length > 0
      ? { phase: 'failed', message: NO_ENDPOINT_MESSAGE }
      : { phase: 'unavailable', reason: 'sign-in-required' }
  }
  if (options.apiKeyEnv.length > 0) {
    return readEnvKey(options.apiKeyEnv) !== undefined
      ? { phase: 'ready' }
      : { phase: 'unavailable', reason: 'sign-in-required' }
  }
  const account = ctx.get('urjarvisAccount')
  if (account !== undefined) {
    if (!sameOrigin(endpoint, account.origin)) return { phase: 'failed', message: CROSS_ORIGIN_MESSAGE }
    const credential = await account.requestCredential()
    return credential !== undefined
      ? { phase: 'ready' }
      : { phase: 'unavailable', reason: 'sign-in-required' }
  }
  return isLoopbackEndpoint(endpoint) ? { phase: 'ready' } : { phase: 'unavailable', reason: 'sign-in-required' }
}

async function transcribeAudio(
  ctx: Context,
  options: ResolvedOptions,
  input: SpeechInput,
  signal: AbortSignal,
): Promise<Transcript> {
  signal.throwIfAborted()
  const started = performance.now()
  const seconds = recordingSeconds(input.audio, options.maxDurationSeconds, options.maxRequestBytes)
  const endpoint = resolveEndpoint(ctx, options)
  if (endpoint === undefined) {
    throw new SpeechTranscriptionError('service-unavailable', NO_ENDPOINT_MESSAGE)
  }
  const auth = await resolveAuth(ctx, options, endpoint)
  const { body, contentType } = encodeMultipart(input.audio, options.model, input.language, options.prompt)
  const timeout = AbortSignal.timeout(options.timeoutMs)
  const revoked = auth.kind === 'account' ? auth.revoked : undefined
  const combined = AbortSignal.any(revoked === undefined ? [signal, timeout] : [signal, timeout, revoked])

  const throwInterrupted = (error: unknown): never => {
    signal.throwIfAborted()
    if (revoked?.aborted === true) {
      throw new SpeechTranscriptionError('sign-in-required', 'The URJARVIS account signed out during recognition')
    }
    if (timeout.aborted) {
      throw new SpeechTranscriptionError('timeout', `URJARVIS ASR timed out after ${options.timeoutMs} ms`)
    }
    throw new SpeechTranscriptionError('service-unavailable', `URJARVIS ASR request failed: ${describeError(error)}`, { cause: error })
  }

  let response: Response
  try {
    response = await fetch(endpoint, {
      method: 'POST',
      body,
      redirect: 'error',
      signal: combined,
      headers: { ...auth.headers, 'content-type': contentType },
    })
  } catch (error) {
    return throwInterrupted(error)
  }

  if (response.status === 401) {
    try {
      await response.body?.cancel()
    } catch (cancelError) {
      void cancelError
    }
    if (auth.kind === 'api-key') {
      throw new SpeechTranscriptionError('api-key-invalid', 'The URJARVIS ASR API key was rejected (HTTP 401)')
    }
    if (auth.kind === 'account') {
      await auth.reject()
      throw new SpeechTranscriptionError('sign-in-required', 'The URJARVIS account session was rejected (HTTP 401)')
    }
    throw new SpeechTranscriptionError('sign-in-required', 'URJARVIS ASR rejected the unauthenticated request (HTTP 401)')
  }

  let text: string
  try {
    text = await readBounded(response, options.maxResponseBytes)
  } catch (error) {
    if (error instanceof ResponseTooLarge) {
      throw new SpeechTranscriptionError('service-error', error.message)
    }
    return throwInterrupted(error)
  }

  let parsedJson: unknown
  try {
    parsedJson = JSON.parse(text)
  } catch (parseError) {
    void parseError
    parsedJson = undefined
  }

  if (response.status === 200) {
    const result = recognizedSchema.safeParse(parsedJson)
    if (!result.success) {
      throw new SpeechTranscriptionError('service-error', 'URJARVIS ASR returned an invalid recognition response')
    }
    const audioSeconds = result.data.duration_ms === undefined ? seconds : result.data.duration_ms / 1000
    return {
      text: result.data.text,
      audioSeconds,
      inferenceSeconds: (performance.now() - started) / 1000,
    }
  }

  const failure = failureSchema.safeParse(parsedJson)
  const detail = failure.success ? `: ${redactUpstreamMessage(failure.data.error.message)}` : ''
  const code = STATUS_FAILURES.get(response.status) ?? 'service-error'
  throw new SpeechTranscriptionError(code, `URJARVIS ASR failed: HTTP ${response.status}${detail}`)
}

/**
 * Register the URJARVIS cloud/custom-gateway OpenAI-compatible ASR provider on `ctx.speechToText`.
 * @param ctx - Host Cordis context supplying `speechToText` and optional `urjarvisAccount`.
 * @param config - validated plugin configuration.
 */
export function apply(ctx: Context, config: Config): void {
  const options = resolveOptions(config)
  const readiness = new AsrReadiness(() => inspectReadiness(ctx, options))
  ctx.effect(() => () => { readiness.dispose() }, 'speech-to-text-urjarvis: readiness')

  const refresh = (): void => {
    void readiness.refresh()
  }
  ctx.on('urjarvis-account/signed-in', refresh)
  ctx.on('urjarvis-account/signed-out', refresh)
  ctx.on('internal/service', (service: string) => {
    if (service === 'urjarvisAccount') refresh()
  })

  ctx.effect(() => ctx.speechToText.register({
    info: {
      id: options.providerId,
      name: options.displayName,
      location: 'cloud',
      languages: SUPPORTED_LANGUAGES,
    },
    preparation: readiness,
    transcribe: async (input, signal) => await transcribeAudio(ctx, options, input, signal),
  }), 'speech-to-text-urjarvis: provider')

  refresh()
}
