/**
 * Loopback (`127.0.0.1`) OpenAI-compatible HTTP proxy backed by URJARVIS `ctx.llm`,
 * `ctx.attachments`, and optional `ctx.speechToText`.
 *
 * - `GET  /v1/models` enumerates available providers/models plus `"default"`.
 * - `POST /v1/chat/completions` streams OpenAI SSE chunks (or JSON when `stream: false`),
 *   admitting base64 `image_url` screenshots through `ctx.attachments` and cleaning transient files immediately.
 * - `POST /v1/audio/transcriptions` accepts multipart WAV audio and forwards to `ctx.speechToText` when mounted.
 */

import { Buffer } from 'node:buffer'
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import { access, chmod, unlink } from 'node:fs/promises'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { deflateSync } from 'node:zlib'
import type { Context } from '@deepseek-ai/cordis'
import type { ImageAttachmentRef, ImageMediaType, SaveImageAttachment } from '@deepseek-ai/dsh-attachment'
import type { AttachmentId } from '@deepseek-ai/dsh-attachment/types'
import type {} from '@deepseek-ai/dsh-agent-default-model'
import { brandString } from '@deepseek-ai/dsh-brand'
import type {} from '@deepseek-ai/dsh-experimental-speech-to-text'
import type {} from '@urjarvis/dsh-account'
import {
  createUserMessage,
  LlmError,
  type ContentBlock,
  type LlmModelInfo,
  type LlmResolvedModelInfo,
  type MessageId,
  type ReasoningEffortId,
  type RequestMessage,
  type TokenUsage,
} from '@deepseek-ai/dsh-llm'
import type { FridayModelTestResult } from './types.ts'

/** Reasoning-effort setting applied by {@link FridayModelProxy} (`'inherit'` leaves the upstream provider default intact). */
export type FridayReasoningEffort = 'off' | 'minimal' | 'low' | 'medium' | 'high' | 'inherit'

/** Dynamic model routing selection resolved for each Friday request. */
export type FridayResolvedRoute =
  | { readonly kind: 'follow' }
  | { readonly kind: 'provider'; readonly provider: string; readonly model: string }
  | { readonly kind: 'custom'; readonly baseUrl: string; readonly apiKey: string; readonly model: string }

/** Bound host/port and per-instance Bearer token for {@link FridayModelProxy}. */
export interface FridayProxyAddress {
  readonly host: string
  readonly port: number
  readonly baseUrl: string
  readonly v1Url: string
  readonly token: string
}

/** Configuration options for {@link FridayModelProxy}. */
export interface FridayModelProxyOptions {
  readonly host: string
  readonly port: number
  readonly maxBodyBytes: number
  /** Maximum upstream response body bytes admitted by the proxy (default 16 MiB). */
  readonly maxResponseBytes?: number
  readonly fallbackProvider?: string
  readonly fallbackModel?: string
  /** Remove proxy-admitted transient screenshot objects once the request completes. Default: `true`. */
  readonly cleanupTransientImages?: boolean
  /** Resolve the configured reasoning effort for Friday turns (`'off'` by default). */
  readonly resolveReasoningEffort?: () => FridayReasoningEffort
  /** Optional dynamic route override returning `follow`, a specific `provider/model`, or a `custom` OpenAI API. */
  readonly resolveRoute?: () => Promise<FridayResolvedRoute> | FridayResolvedRoute
}

interface RawOpenAIPart {
  readonly type?: string
  readonly text?: string
  readonly image_url?: { readonly url?: string }
}

interface RawOpenAIMessage {
  readonly role?: string
  readonly content?: string | readonly RawOpenAIPart[]
}

const DATA_URL_IMAGE = /^data:(image\/(?:[jJ][pP][eE][gG]|[pP][nN][gG]|[wW][eE][bB][pP]));base64,([A-Za-z0-9+/=\r\n]+)$/
const DEFAULT_MAX_BODY_BYTES = 20 * 1024 * 1024
const DIRECT_MAX_ERROR_BYTES = 16 * 1024
const DEFAULT_MAX_RESPONSE_BYTES = 16 * 1024 * 1024
/** CLI coding-agent adapters (Claude Code, Codex, etc.) spawn multi-second subprocesses and must not hijack Friday's VLM/router route. */
const EXCLUDED_DEFAULT_PROVIDERS: ReadonlySet<string> = new Set(['external-agent'])
const LANGUAGE_TAG = /^(?:auto|[a-z]{2,3}(?:-[a-z0-9]{2,8})*)$/i

/**
 * Redact credential-shaped substrings (`Bearer`/`Authorization` tokens and `key=`/`token=` query parameters)
 * from text surfaced to users or logs.
 * @param text - raw upstream or internal error text.
 * @returns text with credential values replaced by `[redacted]`.
 */
export function redactSensitive(text: string): string {
  return text
    .replaceAll(/\b(Authorization\s*[:=]\s*)(?:Bearer\s+)?\S+/gi, '$1[redacted]')
    .replaceAll(/\b(Bearer\s+)\S+/gi, '$1[redacted]')
    .replaceAll(/([?&](?:api[_-]?key|key|token|access_token|authorization)=)[^&\s]+/gi, '$1[redacted]')
    .replaceAll(/\b(sk-[A-Za-z0-9_-]{8,})\b/g, '[redacted]')
}

async function readBoundedErrorMessage(response: Response, fallback: string): Promise<string> {
  if (response.body === null) return fallback
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    while (total < DIRECT_MAX_ERROR_BYTES) {
      const { done, value } = await reader.read()
      if (done) break
      const remaining = DIRECT_MAX_ERROR_BYTES - total
      chunks.push(value.byteLength > remaining ? value.subarray(0, remaining) : value)
      total += Math.min(value.byteLength, remaining)
    }
  } catch (readError) {
    // Preserve status fallback when error stream fails mid-read.
    void readError
    return fallback
  } finally {
    void reader.cancel().catch(() => {})
    reader.releaseLock()
  }
  const rawText = Buffer.concat(chunks).toString('utf8').trim()
  if (!rawText) return fallback
  try {
    const parsed: unknown = JSON.parse(rawText)
    if (typeof parsed === 'object' && parsed !== null) {
      const errField: unknown = Reflect.get(parsed, 'error')
      if (typeof errField === 'object' && errField !== null) {
        const msg: unknown = Reflect.get(errField, 'message')
        if (typeof msg === 'string' && msg.trim().length > 0) return redactSensitive(msg.trim())
      }
      const msg: unknown = Reflect.get(parsed, 'message')
      if (typeof msg === 'string' && msg.trim().length > 0) return redactSensitive(msg.trim())
    }
  } catch (parseError) {
    // Non-JSON upstream error body; fall through to raw text snippet.
    void parseError
  }
  return redactSensitive(rawText.slice(0, 300))
}

/**
 * Read an upstream response body with a hard byte cap. Oversized responses are cancelled and rejected with 502.
 * @param response - upstream fetch response.
 * @param maxBytes - maximum accepted body byte length.
 * @returns complete body buffer.
 */
async function readBoundedResponseBuffer(response: Response, maxBytes: number): Promise<Buffer> {
  if (response.body === null) return Buffer.alloc(0)
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  let cancelled = false
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      total += value.byteLength
      if (total > maxBytes) {
        cancelled = true
        await reader.cancel().catch(() => {})
        throw new HttpStatusError(502, `Upstream response exceeds ${maxBytes} byte limit`)
      }
      chunks.push(value)
    }
  } finally {
    if (!cancelled) await reader.cancel().catch(() => {})
    reader.releaseLock()
  }
  return Buffer.concat(chunks)
}

/**
 * Read an upstream response body with a hard byte cap. Oversized responses are cancelled and rejected.
 * @param response - upstream fetch response.
 * @param maxBytes - maximum accepted body byte length.
 * @param oversizeMessage - error message thrown when the body exceeds `maxBytes`.
 * @returns complete body decoded as UTF-8 text.
 */
export async function readBoundedResponseText(response: Response, maxBytes: number, oversizeMessage: string): Promise<string> {
  if (response.body === null) return ''
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  let cancelled = false
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      total += value.byteLength
      if (total > maxBytes) {
        cancelled = true
        await reader.cancel().catch((error: unknown) => { void error })
        throw new Error(oversizeMessage)
      }
      chunks.push(value)
    }
  } finally {
    if (!cancelled) await reader.cancel().catch((error: unknown) => { void error })
    reader.releaseLock()
  }
  return Buffer.concat(chunks).toString('utf8')
}

/**
 * Read an upstream JSON response with a hard byte cap.
 * @param response - upstream fetch response.
 * @param maxBytes - maximum accepted body byte length.
 * @returns parsed JSON value.
 */
async function readBoundedJson(response: Response, maxBytes: number): Promise<unknown> {
  const buf = await readBoundedResponseBuffer(response, maxBytes)
  return JSON.parse(buf.toString('utf8'))
}

class HttpStatusError extends Error {
  constructor(readonly status: number, message: string) {
    super(message)
  }
}

function sendJson(res: ServerResponse, status: number, payload: unknown): void {
  if (res.writableEnded) return
  const body = JSON.stringify(payload)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    'cache-control': 'no-store',
  })
  res.end(body)
}

function parseBearer(req: IncomingMessage, expectedToken: string): boolean {
  const header = req.headers.authorization
  if (typeof header !== 'string' || !header.startsWith('Bearer ')) return false
  const candidate = header.slice('Bearer '.length)
  const expected = Buffer.from(expectedToken, 'utf8')
  const actual = Buffer.from(candidate, 'utf8')
  if (expected.length !== actual.length) return false
  return timingSafeEqual(expected, actual)
}

async function readBodyBuffer(req: IncomingMessage, maxBytes: number): Promise<Buffer> {
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    for await (const chunk of req) {
      const buf = chunk instanceof Uint8Array ? chunk : Buffer.from(String(chunk), 'utf8')
      total += buf.byteLength
      if (total > maxBytes) {
        throw new HttpStatusError(413, `Request body exceeds ${maxBytes} byte limit`)
      }
      chunks.push(buf)
    }
  } catch (error) {
    // Stop reading and release the request stream when the body is oversized or reading fails.
    if (!req.destroyed) {
      req.destroy()
    }
    throw error
  }
  return Buffer.concat(chunks)
}

function normalizeModelName(raw: unknown): string {
  if (typeof raw !== 'string') return 'default'
  const trimmed = raw.trim()
  if (trimmed.length === 0 || trimmed === 'urjarvis' || trimmed === 'urjarvis:default') return 'default'
  return trimmed.startsWith('urjarvis:') ? trimmed.slice('urjarvis:'.length) || 'default' : trimmed
}

type LlmRegistry = NonNullable<Context['llm']>

async function safeListModels(llm: LlmRegistry, providerId: string): Promise<readonly LlmModelInfo[]> {
  try {
    return await llm.listModels(providerId)
  } catch (error) {
    // Skip providers whose catalog lookup currently fails so configured fallbacks still resolve.
    void error
    return []
  }
}

function pickBestModel(models: readonly LlmModelInfo[]): LlmModelInfo | undefined {
  return models.find(model => model.inputModalities?.includes('image') === true) ?? models[0]
}

function hasImageUrlContent(rawMessages: readonly RawOpenAIMessage[]): boolean {
  for (const msg of rawMessages) {
    if (!Array.isArray(msg.content)) continue
    const parts: readonly RawOpenAIPart[] = msg.content
    if (parts.some(part => part.type === 'image_url')) return true
  }
  return false
}

function normalizeMediaType(mime: string): ImageMediaType {
  const lower = mime.toLowerCase()
  if (lower === 'image/png' || lower === 'image/webp') return lower
  return 'image/jpeg'
}

async function pathExists(filePath: string): Promise<boolean> {
  try {
    await access(filePath)
    return true
  } catch (error) {
    // Missing or unreadable candidates count as absent before admission.
    void error
    return false
  }
}

async function removeTransientFile(filePath: string): Promise<void> {
  try {
    await chmod(filePath, 0o600)
  } catch (error) {
    // Ignore missing file or unsupported mode; unlink attempts removal regardless.
    void error
  }
  try {
    await unlink(filePath)
  } catch (error) {
    // Best-effort cleanup of transient frame; ignore already-removed or locked files.
    void error
  }
}

interface TranslatedMessagesResult {
  readonly messages: RequestMessage[]
  readonly pendingImages: readonly SaveImageAttachment[]
  readonly imageSlots: readonly { messageIndex: number; blockIndex: number; imageIndex: number }[]
  readonly drafts: Array<{ role: 'system' | 'user' | 'assistant'; textParts: string[]; blocks: Array<ContentBlock | null> }>
}

function collectDraftMessages(rawMessages: readonly RawOpenAIMessage[]): Omit<TranslatedMessagesResult, 'messages'> {
  const pendingImages: SaveImageAttachment[] = []
  const imageSlots: { messageIndex: number; blockIndex: number; imageIndex: number }[] = []
  const drafts: Array<{ role: 'system' | 'user' | 'assistant'; textParts: string[]; blocks: Array<ContentBlock | null> }> = []

  for (const msg of rawMessages) {
    const role = msg.role
    if (role !== 'system' && role !== 'user' && role !== 'assistant') {
      throw new HttpStatusError(400, `Unsupported message role: ${String(role)}`)
    }
    const textParts: string[] = []
    const blocks: Array<ContentBlock | null> = []
    if (typeof msg.content === 'string') {
      if (msg.content.length > 0) {
        textParts.push(msg.content)
        blocks.push({ type: 'text', text: msg.content })
      }
    } else if (Array.isArray(msg.content)) {
      const parts: readonly RawOpenAIPart[] = msg.content
      for (const part of parts) {
        if (part.type === 'text' && typeof part.text === 'string' && part.text.length > 0) {
          textParts.push(part.text)
          blocks.push({ type: 'text', text: part.text })
        } else if (part.type === 'image_url' && typeof part.image_url?.url === 'string') {
          if (role !== 'user') {
            throw new HttpStatusError(400, 'Image inputs are only supported in user messages')
          }
          const match = DATA_URL_IMAGE.exec(part.image_url.url.trim())
          if (!match?.[1] || !match[2]) {
            throw new HttpStatusError(400, 'image_url must be a base64 JPEG, PNG, or WebP data URI')
          }
          const data = Buffer.from(match[2].replaceAll(/\s+/g, ''), 'base64')
          const imageIndex = pendingImages.length
          pendingImages.push({
            data: new Uint8Array(data.buffer, data.byteOffset, data.byteLength),
            mediaType: normalizeMediaType(match[1]),
            name: `friday-frame-${imageIndex + 1}`,
          })
          imageSlots.push({ messageIndex: drafts.length, blockIndex: blocks.length, imageIndex })
          blocks.push(null)
        }
      }
    }
    drafts.push({ role, textParts, blocks })
  }

  return { pendingImages, imageSlots, drafts }
}

function finalizeDraftMessages(
  drafts: Array<{ role: 'system' | 'user' | 'assistant'; textParts: string[]; blocks: Array<ContentBlock | null> }>,
  imageSlots: readonly { messageIndex: number; blockIndex: number; imageIndex: number }[],
  savedRefs: readonly ImageAttachmentRef[],
): RequestMessage[] {
  for (const slot of imageSlots) {
    const ref = savedRefs[slot.imageIndex]
    const draft = drafts[slot.messageIndex]
    if (!ref || !draft) {
      throw new HttpStatusError(500, 'AttachmentStore returned mismatched image count')
    }
    draft.blocks[slot.blockIndex] = { type: 'image', attachment: ref }
  }

  const out: RequestMessage[] = []
  for (const draft of drafts) {
    if (draft.role === 'system') {
      const text = draft.textParts.join('\n')
      out.push({
        id: brandString<MessageId>(randomUUID()),
        role: 'system',
        content: text.length === 0 ? [] : [{ type: 'text', text }],
        source: { kind: 'system-prompt' },
      })
    } else if (draft.role === 'user') {
      const content = draft.blocks.filter((b): b is ContentBlock => b !== null)
      out.push(createUserMessage({ content, source: { kind: 'user' } }))
    } else {
      const content = draft.blocks.filter((b): b is ContentBlock => b !== null)
      out.push({
        id: brandString<MessageId>(randomUUID()),
        role: 'assistant',
        content,
        source: { kind: 'model', provider: 'urjarvis', model: 'proxy' },
      })
    }
  }
  return out
}

function parseMultipartForm(
  body: Buffer,
  contentType: string,
): { file?: Uint8Array; language: string } {
  const match = /boundary=(?:"([^"]+)"|([^;\s]+))/i.exec(contentType)
  const boundary = match?.[1] ?? match?.[2]
  if (!boundary) {
    throw new HttpStatusError(400, 'Missing multipart boundary in audio transcription request')
  }
  const delimiter = Buffer.from(`--${boundary}`, 'latin1')
  const crlfcrlf = Buffer.from('\r\n\r\n', 'latin1')
  let file: Uint8Array | undefined
  let language = 'auto'
  let offset = body.indexOf(delimiter)
  while (offset >= 0) {
    const partStart = offset + delimiter.byteLength
    if (body.subarray(partStart, partStart + 2).equals(Buffer.from('--', 'latin1'))) break
    const headerStart = body.subarray(partStart, partStart + 2).equals(Buffer.from('\r\n', 'latin1'))
      ? partStart + 2
      : partStart
    const headerEnd = body.indexOf(crlfcrlf, headerStart)
    if (headerEnd < 0) break
    const nextDelimiter = body.indexOf(delimiter, headerEnd + 4)
    if (nextDelimiter < 0) break
    let contentEnd = nextDelimiter
    if (contentEnd >= 2 && body[contentEnd - 2] === 13 && body[contentEnd - 1] === 10) {
      contentEnd -= 2
    }
    const headersText = body.subarray(headerStart, headerEnd).toString('utf8')
    const nameMatch = /name="([^"]+)"/i.exec(headersText)
    const fieldName = nameMatch?.[1]
    const payload = body.subarray(headerEnd + 4, contentEnd)
    if (fieldName === 'file') {
      file = new Uint8Array(payload.buffer, payload.byteOffset, payload.byteLength)
    } else if (fieldName === 'language') {
      const value = payload.toString('utf8').trim()
      if (value.length > 0) {
        if (value.length > 35 || !LANGUAGE_TAG.test(value)) {
          throw new HttpStatusError(400, 'Invalid language tag')
        }
        language = value
      }
    }
    offset = nextDelimiter
  }
  return { ...file === undefined ? {} : { file }, language }
}

function formatUsage(usage: TokenUsage | undefined): {
  prompt_tokens: number
  completion_tokens: number
  total_tokens: number
} | undefined {
  if (!usage) return undefined
  const prompt = usage.inputTokens + (usage.cacheReadTokens ?? 0) + (usage.cacheWriteTokens ?? 0)
  return {
    prompt_tokens: prompt,
    completion_tokens: usage.outputTokens,
    total_tokens: usage.totalTokens ?? prompt + usage.outputTokens,
  }
}

type ConcreteReasoningEffort = Exclude<FridayReasoningEffort, 'inherit'>

function parseRequestedReasoningEffort(body: {
  reasoning_effort?: unknown
  enable_thinking?: unknown
  chat_template_kwargs?: unknown
  thinking?: unknown
}): ConcreteReasoningEffort | undefined {
  if (typeof body.reasoning_effort === 'string') {
    const normalized = body.reasoning_effort.trim().toLowerCase()
    if (normalized === 'none' || normalized === 'off') return 'off'
    if (normalized === 'minimal' || normalized === 'low' || normalized === 'medium' || normalized === 'high') {
      return normalized
    }
  }
  if (body.enable_thinking === false) return 'off'
  if (typeof body.chat_template_kwargs === 'object' && body.chat_template_kwargs !== null) {
    const kwargs = body.chat_template_kwargs as { enable_thinking?: unknown }
    if (kwargs.enable_thinking === false) return 'off'
  }
  if (typeof body.thinking === 'object' && body.thinking !== null) {
    const thinking = body.thinking as { type?: unknown }
    if (thinking.type === 'disabled') return 'off'
  }
  return undefined
}

function selectModelReasoningEffort(
  modelInfo: LlmResolvedModelInfo,
  desired: ConcreteReasoningEffort,
): ReasoningEffortId | undefined {
  const efforts = modelInfo.reasoning?.efforts
  if (!efforts || efforts.length === 0) return undefined
  const exact = efforts.find(e => e.id === desired)
  if (exact) return exact.id
  if (desired === 'off') return efforts[0]?.id
  return undefined
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1)
    }
    table[n] = c >>> 0
  }
  return table
})()

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff
  for (let i = 0; i < bytes.length; i++) {
    const byte = bytes[i] ?? 0
    const entry = CRC_TABLE[(c ^ byte) & 0xff] ?? 0
    c = entry ^ (c >>> 8)
  }
  return (c ^ 0xffffffff) >>> 0
}

function pngChunk(type: string, payload: Uint8Array): Buffer {
  const len = Buffer.alloc(4)
  len.writeUInt32BE(payload.byteLength, 0)
  const tag = Buffer.from(type, 'ascii')
  const crcInput = Buffer.concat([tag, payload])
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(crcInput), 0)
  return Buffer.concat([len, tag, payload, crc])
}

/**
 * Generate a valid tiny 16×16 solid red PNG data URL for multimodal connectivity checks.
 * @returns `data:image/png;base64,...` URI containing a 16×16 RGB PNG.
 */
export function buildTinyTestPngDataUrl(): string {
  const width = 16
  const height = 16
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0)
  ihdr.writeUInt32BE(height, 4)
  ihdr[8] = 8
  ihdr[9] = 2
  const stride = 1 + width * 3
  const raw = Buffer.alloc(stride * height)
  for (let y = 0; y < height; y++) {
    const rowStart = y * stride
    raw[rowStart] = 0
    for (let x = 0; x < width; x++) {
      const px = rowStart + 1 + x * 3
      raw[px] = 220
      raw[px + 1] = 36
      raw[px + 2] = 36
    }
  }
  const png = Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', deflateSync(raw)),
    pngChunk('IEND', Buffer.alloc(0)),
  ])
  return `data:image/png;base64,${png.toString('base64')}`
}

function isLoopbackHost(hostname: string): boolean {
  const lower = hostname.toLowerCase()
  return lower === '127.0.0.1' || lower === '::1' || lower === '[::1]' || lower === 'localhost'
}

/**
 * Normalize an OpenAI-compatible Base URL to its `/chat/completions` endpoint.
 * Preserves explicit `/chat/completions`, appends `/chat/completions` to versioned paths such as `/v1`,
 * and appends `/v1/chat/completions` when no path segment is supplied. Rejects embedded credentials,
 * query strings, fragments, and non-loopback plain `http:` URLs.
 * @param baseUrl - user-supplied HTTP/HTTPS base URL.
 * @returns concrete POST endpoint URL.
 */
export function resolveCustomChatCompletionsUrl(baseUrl: string): string {
  const trimmed = baseUrl.trim().replace(/\/+$/, '')
  if (!trimmed) {
    throw new HttpStatusError(400, 'Custom Base URL is required')
  }
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    throw new HttpStatusError(400, 'Custom Base URL must be a valid http:// or https:// URL')
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new HttpStatusError(400, 'Custom Base URL must use http:// or https://')
  }
  if (parsed.username.length > 0 || parsed.password.length > 0) {
    throw new HttpStatusError(400, 'Custom Base URL must not embed credentials')
  }
  if (parsed.search.length > 0 || parsed.hash.length > 0) {
    throw new HttpStatusError(400, 'Custom Base URL must not include a query string or fragment')
  }
  if (parsed.protocol === 'http:' && !isLoopbackHost(parsed.hostname)) {
    throw new HttpStatusError(400, 'Plain http:// Custom Base URL is only allowed for loopback hosts')
  }
  const cleanPath = parsed.pathname.replace(/\/+$/, '')
  if (cleanPath.endsWith('/chat/completions')) {
    return trimmed
  }
  const endpoint = cleanPath === ''
    ? new URL('/v1/chat/completions', parsed.origin)
    : new URL(`${cleanPath}/chat/completions`, parsed.origin)
  return endpoint.toString()
}

function extractOpenAIChoiceText(payload: unknown): string {
  if (typeof payload !== 'object' || payload === null) return ''
  const choices: unknown = Reflect.get(payload, 'choices')
  if (!Array.isArray(choices) || choices.length === 0) return ''
  const first: unknown = choices[0]
  if (typeof first !== 'object' || first === null) return ''
  const message: unknown = Reflect.get(first, 'message')
  if (typeof message !== 'object' || message === null) return ''
  const content: unknown = Reflect.get(message, 'content')
  return typeof content === 'string' ? content.trim() : ''
}

/**
 * Local loopback HTTP server bridging Friday's embedded Freefall `urjarvis:` provider and
 * lightweight router calls to URJARVIS `ctx.llm`, `ctx.attachments`, and `ctx.speechToText`.
 */
export class FridayModelProxy {
  private readonly host: string
  private readonly port: number
  private readonly maxBodyBytes: number
  private readonly maxResponseBytes: number
  private readonly fallbackProvider: string | undefined
  private readonly fallbackModel: string | undefined
  private readonly cleanupTransientImages: boolean
  private readonly resolveReasoningEffort: () => FridayReasoningEffort
  private readonly resolveRoute: (() => Promise<FridayResolvedRoute> | FridayResolvedRoute) | undefined
  private readonly token = randomBytes(32).toString('hex')
  private readonly activeRequests = new Set<AbortController>()
  private readonly transientImages = new Map<string, { count: number; createdByProxy: boolean }>()
  private readonly pendingCleanups = new Set<Promise<void>>()
  private server: Server | undefined
  private addressInfo: FridayProxyAddress | undefined

  /**
   * @param ctx - Cordis context hosting `llm`, optional `agentDefaultModel`, `attachments`, and `speechToText`.
   * @param options - host, port, body size cap, cleanup behavior, and optional route overrides.
   */
  constructor(private readonly ctx: Context, options?: Partial<FridayModelProxyOptions>) {
    this.host = options?.host ?? '127.0.0.1'
    this.port = options?.port ?? 0
    this.maxBodyBytes = options?.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES
    this.maxResponseBytes = options?.maxResponseBytes ?? DEFAULT_MAX_RESPONSE_BYTES
    this.fallbackProvider = options?.fallbackProvider
    this.fallbackModel = options?.fallbackModel
    this.cleanupTransientImages = options?.cleanupTransientImages ?? true
    this.resolveReasoningEffort = options?.resolveReasoningEffort ?? (() => 'off')
    this.resolveRoute = options?.resolveRoute
  }

  /**
   * Return the listening loopback address and bearer token once started.
   * @returns bound address and token, or `undefined` when stopped.
   */
  address(): FridayProxyAddress | undefined {
    return this.addressInfo
  }

  /**
   * Start listening on loopback and return the bound address and token.
   * @returns bound address, port, URLs, and per-instance bearer token.
   */
  async start(): Promise<FridayProxyAddress> {
    if (this.addressInfo !== undefined) return this.addressInfo
    const server = createServer((req, res) => {
      void this.handleRequest(req, res)
    })
    this.server = server
    await new Promise<void>((resolve, reject) => {
      const onError = (err: Error): void => {
        server.off('listening', onListening)
        reject(err)
      }
      const onListening = (): void => {
        server.off('error', onError)
        resolve()
      }
      server.once('error', onError)
      server.once('listening', onListening)
      server.listen(this.port, this.host)
    })
    const bound = server.address() as AddressInfo | null
    if (!bound || typeof bound === 'string') {
      await this.stop()
      throw new Error('FridayModelProxy failed to bind a TCP port')
    }
    const host = bound.address.includes(':') ? `[${bound.address}]` : bound.address
    const baseUrl = `http://${host}:${bound.port}`
    this.addressInfo = {
      host: bound.address,
      port: bound.port,
      baseUrl,
      v1Url: `${baseUrl}/v1`,
      token: this.token,
    }
    return this.addressInfo
  }

  /** Abort in-flight proxy requests and close the loopback HTTP server. */
  async stop(): Promise<void> {
    for (const controller of this.activeRequests) {
      controller.abort(new Error('FridayModelProxy stopped'))
    }
    this.activeRequests.clear()
    const server = this.server
    this.server = undefined
    this.addressInfo = undefined
    if (server) {
      await new Promise<void>((resolve) => {
        server.close(() => { resolve() })
      })
    }
    if (this.pendingCleanups.size > 0) {
      await Promise.allSettled([...this.pendingCleanups])
    }
  }

  private async admitTransientMessages(
    rawMessages: readonly RawOpenAIMessage[],
  ): Promise<{ messages: RequestMessage[]; heldPaths: string[] }> {
    const { pendingImages, imageSlots, drafts } = collectDraftMessages(rawMessages)
    if (pendingImages.length === 0) {
      return { messages: finalizeDraftMessages(drafts, imageSlots, []), heldPaths: [] }
    }
    const attachments = this.ctx.get('attachments')
    if (attachments === undefined) {
      throw new HttpStatusError(503, 'AttachmentStore service is required to admit screenshot images')
    }

    const rawChecks = this.cleanupTransientImages
      ? await Promise.all(pendingImages.map(async (img) => {
        const rawId = brandString<AttachmentId>(`sha256:${createHash('sha256').update(img.data).digest('hex')}`)
        const candidatePath = attachments.imageHostPath({
          attachmentId: rawId,
          mediaType: img.mediaType,
          width: 1,
          height: 1,
          bytes: img.data.byteLength,
        })
        const existedBefore = candidatePath !== undefined && await pathExists(candidatePath)
        return { rawId, existedBefore }
      }))
      : []
    const saved = await attachments.saveImages(pendingImages)
    const heldPaths: string[] = []

    if (this.cleanupTransientImages) {
      for (let i = 0; i < saved.length; i++) {
        const ref = saved[i]
        if (!ref) continue
        const hostPath = attachments.imageHostPath(ref)
        if (hostPath === undefined) continue
        const existing = this.transientImages.get(hostPath)
        if (existing !== undefined) {
          existing.count += 1
        } else {
          const rawCheck = rawChecks[i]
          // Only delete files whose pre-save absence and matching attachment id prove the proxy created them.
          const createdByProxy = rawCheck !== undefined
            && rawCheck.rawId === ref.attachmentId
            && !rawCheck.existedBefore
          this.transientImages.set(hostPath, { count: 1, createdByProxy })
        }
        heldPaths.push(hostPath)
      }
    }

    return { messages: finalizeDraftMessages(drafts, imageSlots, saved), heldPaths }
  }

  private async releaseTransientImages(paths: readonly string[]): Promise<void> {
    if (!this.cleanupTransientImages || paths.length === 0) return
    const unlinks: Promise<void>[] = []
    for (const hostPath of paths) {
      const entry = this.transientImages.get(hostPath)
      if (!entry) continue
      entry.count -= 1
      if (entry.count <= 0) {
        this.transientImages.delete(hostPath)
        if (entry.createdByProxy) {
          const task = removeTransientFile(hostPath)
          this.pendingCleanups.add(task)
          void task.finally(() => {
            this.pendingCleanups.delete(task)
          })
          unlinks.push(task)
        }
      }
    }
    if (unlinks.length > 0) {
      await Promise.allSettled(unlinks)
    }
  }

  private async resolveTarget(
    requestedModel: string,
    needsVision = false,
  ): Promise<{ provider: string; model: string }> {
    const normalized = normalizeModelName(requestedModel)
    if (normalized !== 'default') {
      const slash = normalized.indexOf('/')
      if (slash > 0 && slash < normalized.length - 1) {
        const provider = normalized.slice(0, slash)
        if (EXCLUDED_DEFAULT_PROVIDERS.has(provider)) {
          throw new HttpStatusError(400, `Provider "${provider}" is not available for Friday requests`)
        }
        return { provider, model: normalized.slice(slash + 1) }
      }
      if (EXCLUDED_DEFAULT_PROVIDERS.has(normalized)) {
        throw new HttpStatusError(400, `Provider "${normalized}" is not available for Friday requests`)
      }
    }

    const llm = this.ctx.get('llm')
    if (llm === undefined) {
      throw new HttpStatusError(503, 'URJARVIS LLM service is not available')
    }

    const providers = llm.listProviders()
    const eligibleProviders = providers.filter(p => !EXCLUDED_DEFAULT_PROVIDERS.has(p.id))
    const eligibleIds = new Set(eligibleProviders.map(p => p.id))
    const listed = new Map<string, readonly LlmModelInfo[]>()
    const listFor = async (providerId: string): Promise<readonly LlmModelInfo[]> => {
      const cached = listed.get(providerId)
      if (cached !== undefined) return cached
      const models = await safeListModels(llm, providerId)
      listed.set(providerId, models)
      return models
    }

    let textOnlySelection: { provider: string; model: string } | undefined
    const selection = this.ctx.get('agentDefaultModel')?.currentSelection()
    if (selection && selection.provider.length > 0 && selection.model.length > 0 && eligibleIds.has(selection.provider)) {
      const models = await listFor(selection.provider)
      const exact = models.find(m => m.id === selection.model)
      if (exact !== undefined) {
        const isDeclaredTextOnly = exact.inputModalities !== undefined && !exact.inputModalities.includes('image')
        if (!needsVision || !isDeclaredTextOnly) {
          return { provider: selection.provider, model: selection.model }
        }
        const localVision = models.find(m => m.inputModalities?.includes('image') === true)
        if (localVision !== undefined) {
          return { provider: selection.provider, model: localVision.id }
        }
        textOnlySelection = { provider: selection.provider, model: selection.model }
      } else {
        const picked = pickBestModel(models)
        if (picked !== undefined) {
          const isDeclaredTextOnly = picked.inputModalities !== undefined && !picked.inputModalities.includes('image')
          if (!needsVision || !isDeclaredTextOnly) {
            return { provider: selection.provider, model: picked.id }
          }
          textOnlySelection = { provider: selection.provider, model: picked.id }
        } else if (selection.provider !== 'urjarvis') {
          if (!needsVision) {
            return { provider: selection.provider, model: selection.model }
          }
          textOnlySelection = { provider: selection.provider, model: selection.model }
        }
      }
    }

    if (this.fallbackProvider && this.fallbackModel && eligibleIds.has(this.fallbackProvider)) {
      return { provider: this.fallbackProvider, model: this.fallbackModel }
    }

    const orderedProviders = [
      ...eligibleProviders.filter(p => p.id === 'urjarvis'),
      ...eligibleProviders.filter(p => p.id !== 'urjarvis'),
    ]
    for (const p of orderedProviders) {
      const models = await listFor(p.id)
      const vision = models.find(m => m.inputModalities?.includes('image') === true)
      if (vision) return { provider: p.id, model: vision.id }
    }
    if (textOnlySelection !== undefined) {
      return textOnlySelection
    }
    for (const p of orderedProviders) {
      const models = await listFor(p.id)
      const first = models[0]
      if (first) return { provider: p.id, model: first.id }
    }

    throw new HttpStatusError(503, 'No configured URJARVIS LLM provider/model is available')
  }

  private async handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (!parseBearer(req, this.token)) {
      sendJson(res, 401, { error: { message: 'Unauthorized', code: 'unauthorized' } })
      return
    }
    const controller = new AbortController()
    this.activeRequests.add(controller)
    const onClose = (): void => {
      if (!res.writableEnded) controller.abort(new Error('Client disconnected'))
    }
    res.on('close', onClose)
    try {
      const path = (req.url ?? '/').split('?', 1)[0]
      if (req.method === 'GET' && path === '/v1/models') {
        await this.handleModels(res)
      } else if (req.method === 'POST' && path === '/v1/chat/completions') {
        await this.handleChatCompletions(req, res, controller.signal)
      } else if (req.method === 'POST' && path === '/v1/audio/transcriptions') {
        await this.handleTranscriptions(req, res, controller.signal)
      } else {
        sendJson(res, 404, { error: { message: `Unsupported route: ${req.method ?? ''} ${path}` } })
      }
    } catch (error) {
      this.writeError(res, error)
    } finally {
      res.off('close', onClose)
      this.activeRequests.delete(controller)
    }
  }

  private writeError(res: ServerResponse, error: unknown): void {
    if (res.headersSent) {
      if (!res.writableEnded) {
        const message = error instanceof Error ? error.message : 'Upstream stream failed'
        res.write(`data: ${JSON.stringify({ error: { message: redactSensitive(message) } })}\n\n`)
        res.end()
      }
      return
    }
    if (error instanceof HttpStatusError) {
      sendJson(res, error.status, { error: { message: redactSensitive(error.message) } })
      return
    }
    if (error instanceof LlmError) {
      const status = error.failure.status ?? (error.failure.code === 'ACCOUNT_SIGN_IN_REQUIRED' ? 401 : 502)
      sendJson(res, status, { error: { message: redactSensitive(error.message), code: error.failure.code } })
      return
    }
    const message = error instanceof Error ? error.message : 'Internal proxy error'
    sendJson(res, 500, { error: { message: redactSensitive(message) } })
  }

  private async handleModels(res: ServerResponse): Promise<void> {
    const entries: { id: string; object: 'model'; owned_by: string }[] = [
      { id: 'default', object: 'model', owned_by: 'urjarvis' },
    ]
    const llm = this.ctx.get('llm')
    if (llm !== undefined) {
      for (const provider of llm.listProviders()) {
        if (EXCLUDED_DEFAULT_PROVIDERS.has(provider.id)) continue
        const models = await safeListModels(llm, provider.id)
        for (const m of models) {
          entries.push({ id: `${provider.id}/${m.id}`, object: 'model', owned_by: provider.id })
        }
      }
    }
    sendJson(res, 200, { object: 'list', data: entries })
  }

  private async handleChatCompletions(
    req: IncomingMessage,
    res: ServerResponse,
    signal: AbortSignal,
  ): Promise<void> {
    const rawBody = await readBodyBuffer(req, this.maxBodyBytes)
    let parsed: unknown
    try {
      parsed = JSON.parse(rawBody.toString('utf8'))
    } catch {
      throw new HttpStatusError(400, 'Invalid JSON body')
    }
    if (typeof parsed !== 'object' || parsed === null) {
      throw new HttpStatusError(400, 'Request body must be a JSON object')
    }
    const body = parsed as {
      model?: unknown
      messages?: unknown
      stream?: unknown
      max_tokens?: unknown
      temperature?: unknown
      reasoning_effort?: unknown
      enable_thinking?: unknown
      chat_template_kwargs?: unknown
      thinking?: unknown
    }
    if (!Array.isArray(body.messages)) {
      throw new HttpStatusError(400, 'Request body must include a messages array')
    }

    const rawMessages = body.messages as readonly RawOpenAIMessage[]
    const needsVision = hasImageUrlContent(rawMessages)
    const maxTokens = typeof body.max_tokens === 'number' && Number.isInteger(body.max_tokens) && body.max_tokens > 0
      ? body.max_tokens
      : undefined
    const temperature = typeof body.temperature === 'number' && Number.isFinite(body.temperature)
      ? body.temperature
      : undefined
    const wantsStream = body.stream !== false
    const configuredEffort = this.resolveReasoningEffort()
    const desiredEffort = parseRequestedReasoningEffort(body)
      ?? (configuredEffort === 'inherit' ? undefined : configuredEffort)

    const requestedModel = normalizeModelName(body.model)
    const dynamicRoute = requestedModel === 'default' && this.resolveRoute !== undefined
      ? await this.resolveRoute()
      : { kind: 'follow' as const }

    if (dynamicRoute.kind === 'custom') {
      await this.handleCustomChatCompletions(
        rawMessages,
        dynamicRoute,
        { maxTokens, temperature, wantsStream, desiredEffort },
        res,
        signal,
      )
      return
    }

    const target = dynamicRoute.kind === 'provider'
      ? { provider: dynamicRoute.provider, model: dynamicRoute.model }
      : await this.resolveTarget(typeof body.model === 'string' ? body.model : 'default', needsVision)

    if (
      await this.tryDirectUrjarvisChatCompletions(
        rawMessages,
        target,
        { maxTokens, temperature, wantsStream, desiredEffort },
        res,
        signal,
      )
    ) {
      return
    }

    const { messages, heldPaths } = await this.admitTransientMessages(rawMessages)
    let released = false
    const releaseOnce = async (): Promise<void> => {
      if (released) return
      released = true
      await this.releaseTransientImages(heldPaths)
    }
    try {
      const llm = this.ctx.get('llm')
      if (llm === undefined) {
        throw new HttpStatusError(503, 'URJARVIS LLM service is not available')
      }
      const reasoningEffort = desiredEffort === undefined
        ? undefined
        : selectModelReasoningEffort(
          await llm.resolveModelInfo(target.provider, target.model, signal),
          desiredEffort,
        )

      const prepared = await llm.prepareCall(
        {
          provider: target.provider,
          model: target.model,
          ...maxTokens === undefined ? {} : { maxTokens },
          ...temperature === undefined ? {} : { temperature },
          ...reasoningEffort === undefined ? {} : { reasoningEffort },
        },
        signal,
      )

      const completionId = `chatcmpl_${randomUUID()}`
      const created = Math.floor(Date.now() / 1000)
      const modelLabel = `${target.provider}/${target.model}`

      if (wantsStream) {
        res.writeHead(200, {
          'content-type': 'text/event-stream; charset=utf-8',
          'cache-control': 'no-cache, no-transform',
          connection: 'keep-alive',
        })
        for await (const chunk of prepared.stream({ ...prepared.config, messages, signal })) {
          if (signal.aborted) break
          if (chunk.type === 'text-delta') {
            const event = {
              id: completionId,
              object: 'chat.completion.chunk',
              created,
              model: modelLabel,
              choices: [{ index: 0, delta: { content: chunk.text }, finish_reason: null }],
            }
            res.write(`data: ${JSON.stringify(event)}\n\n`)
          } else if (chunk.type === 'usage') {
            const event = {
              id: completionId,
              object: 'chat.completion.chunk',
              created,
              model: modelLabel,
              choices: [],
              usage: formatUsage(chunk.usage),
            }
            res.write(`data: ${JSON.stringify(event)}\n\n`)
          } else if (chunk.type === 'finish') {
            if (chunk.reason.kind === 'error' || chunk.reason.kind === 'aborted') {
              res.write(`data: ${JSON.stringify({ error: { message: chunk.reason.failure.message, code: chunk.reason.failure.code } })}\n\n`)
            } else {
              const event = {
                id: completionId,
                object: 'chat.completion.chunk',
                created,
                model: modelLabel,
                choices: [{ index: 0, delta: {}, finish_reason: chunk.reason.kind === 'max-tokens' ? 'length' : 'stop' }],
              }
              res.write(`data: ${JSON.stringify(event)}\n\n`)
            }
          }
        }
        await releaseOnce()
        if (!res.writableEnded) {
          res.write('data: [DONE]\n\n')
          res.end()
        }
        return
      }

      let text = ''
      let usage: TokenUsage | undefined
      let finishReason: 'stop' | 'length' = 'stop'
      for await (const chunk of prepared.stream({ ...prepared.config, messages, signal })) {
        if (chunk.type === 'text-delta') text += chunk.text
        else if (chunk.type === 'usage') usage = chunk.usage
        else if (chunk.type === 'finish') {
          if (chunk.reason.kind === 'error' || chunk.reason.kind === 'aborted') {
            throw LlmError.fromFailure(chunk.reason.failure)
          }
          if (chunk.reason.kind === 'max-tokens') finishReason = 'length'
        }
      }
      await releaseOnce()
      sendJson(res, 200, {
        id: completionId,
        object: 'chat.completion',
        created,
        model: modelLabel,
        choices: [{ index: 0, message: { role: 'assistant', content: text }, finish_reason: finishReason }],
        ...usage === undefined ? {} : { usage: formatUsage(usage) },
      })
    } finally {
      await releaseOnce()
    }
  }

  private async pipeOpenAIUpstreamResponse(
    upstream: Response,
    wantsStream: boolean,
    res: ServerResponse,
    signal: AbortSignal,
  ): Promise<void> {
    if (wantsStream) {
      res.writeHead(200, {
        'content-type': 'text/event-stream; charset=utf-8',
        'cache-control': 'no-cache, no-transform',
        connection: 'keep-alive',
      })
      if (upstream.body !== null) {
        const reader = upstream.body.getReader()
        let done = false
        try {
          while (!signal.aborted && !res.writableEnded) {
            const chunk = await reader.read()
            if (chunk.done) {
              done = true
              break
            }
            res.write(chunk.value)
          }
        } finally {
          if (!done) await reader.cancel().catch(() => {})
          reader.releaseLock()
        }
      }
      if (!res.writableEnded) {
        res.end()
      }
      return
    }

    const buf = await readBoundedResponseBuffer(upstream, this.maxResponseBytes)
    if (!res.writableEnded) {
      res.writeHead(200, {
        'content-type': 'application/json; charset=utf-8',
        'content-length': buf.byteLength,
        'cache-control': 'no-store',
      })
      res.end(buf)
    }
  }

  private buildOpenAICompatibleBody(
    model: string,
    rawMessages: readonly RawOpenAIMessage[],
    options: {
      readonly maxTokens: number | undefined
      readonly temperature: number | undefined
      readonly wantsStream: boolean
      readonly desiredEffort: ConcreteReasoningEffort | undefined
    },
  ): string {
    return JSON.stringify({
      model,
      messages: rawMessages,
      stream: options.wantsStream,
      max_tokens: options.maxTokens ?? 2048,
      ...options.temperature === undefined ? {} : { temperature: options.temperature },
      ...options.desiredEffort === 'off'
        ? {
          reasoning_effort: 'none',
          chat_template_kwargs: { enable_thinking: false },
          ...model.toLowerCase().includes('deepseek') ? { thinking: { type: 'disabled' } } : {},
        }
        : {},
    })
  }

  private async fetchCustomChatCompletions(
    rawMessages: readonly RawOpenAIMessage[],
    route: Extract<FridayResolvedRoute, { kind: 'custom' }>,
    options: {
      readonly maxTokens: number | undefined
      readonly temperature: number | undefined
      readonly wantsStream: boolean
      readonly desiredEffort: ConcreteReasoningEffort | undefined
    },
    signal: AbortSignal,
  ): Promise<Response> {
    const model = route.model.trim()
    if (!model) {
      throw new HttpStatusError(400, 'Custom Model ID is required')
    }
    const endpoint = resolveCustomChatCompletionsUrl(route.baseUrl)
    const headers: Record<string, string> = {
      'content-type': 'application/json',
      ...route.apiKey.trim().length > 0 ? { authorization: `Bearer ${route.apiKey.trim()}` } : {},
    }
    const upstream = await fetch(endpoint, {
      method: 'POST',
      redirect: 'error',
      signal,
      headers,
      body: this.buildOpenAICompatibleBody(model, rawMessages, options),
    })
    if (!upstream.ok) {
      const detail = await readBoundedErrorMessage(upstream, `Custom upstream HTTP ${upstream.status}`)
      throw new HttpStatusError(upstream.status, detail)
    }
    return upstream
  }

  private async fetchUrjarvisChatCompletions(
    rawMessages: readonly RawOpenAIMessage[],
    model: string,
    options: {
      readonly maxTokens: number | undefined
      readonly temperature: number | undefined
      readonly wantsStream: boolean
      readonly desiredEffort: ConcreteReasoningEffort | undefined
    },
    signal: AbortSignal,
  ): Promise<Response | undefined> {
    const account = this.ctx.get('urjarvisAccount')
    if (account === undefined) return undefined
    const credential = await account.requestCredential()
    if (credential === undefined) return undefined

    const combinedSignal = AbortSignal.any([signal, credential.revoked])
    const endpoint = `${account.origin.replace(/\/+$/, '')}/v1/chat/completions`
    let upstream: Response
    try {
      upstream = await fetch(endpoint, {
        method: 'POST',
        redirect: 'error',
        signal: combinedSignal,
        headers: {
          ...credential.headers,
          'content-type': 'application/json',
        },
        body: this.buildOpenAICompatibleBody(model, rawMessages, options),
      })
    } catch (error) {
      if (credential.revoked.aborted && !signal.aborted) {
        throw new HttpStatusError(401, 'Sign in to your URJARVIS Cloud account or select a BYOK model.')
      }
      throw error
    }

    if (upstream.status === 401) {
      try {
        await upstream.body?.cancel()
      } catch (cancelError) {
        // Ignore stream cancel error after 401 status before credential rejection.
        void cancelError
      }
      await credential.reject()
      throw new HttpStatusError(401, 'URJARVIS cloud session was rejected (HTTP 401)')
    }

    if (!upstream.ok) {
      const detail = await readBoundedErrorMessage(upstream, `URJARVIS upstream HTTP ${upstream.status}`)
      throw new HttpStatusError(upstream.status, detail)
    }
    return upstream
  }

  private async handleCustomChatCompletions(
    rawMessages: readonly RawOpenAIMessage[],
    route: Extract<FridayResolvedRoute, { kind: 'custom' }>,
    options: {
      readonly maxTokens: number | undefined
      readonly temperature: number | undefined
      readonly wantsStream: boolean
      readonly desiredEffort: ConcreteReasoningEffort | undefined
    },
    res: ServerResponse,
    signal: AbortSignal,
  ): Promise<void> {
    const upstream = await this.fetchCustomChatCompletions(rawMessages, route, options, signal)
    await this.pipeOpenAIUpstreamResponse(upstream, options.wantsStream, res, signal)
  }

  private async tryDirectUrjarvisChatCompletions(
    rawMessages: readonly RawOpenAIMessage[],
    target: { readonly provider: string; readonly model: string },
    options: {
      readonly maxTokens: number | undefined
      readonly temperature: number | undefined
      readonly wantsStream: boolean
      readonly desiredEffort: ConcreteReasoningEffort | undefined
    },
    res: ServerResponse,
    signal: AbortSignal,
  ): Promise<boolean> {
    if (target.provider !== 'urjarvis' || options.desiredEffort !== 'off') {
      return false
    }
    const upstream = await this.fetchUrjarvisChatCompletions(rawMessages, target.model, options, signal)
    if (upstream === undefined) return false
    await this.pipeOpenAIUpstreamResponse(upstream, options.wantsStream, res, signal)
    return true
  }

  /**
   * Resolve the current display label for Friday's `follow` route without starting a request.
   * @returns `"provider/model"` when resolvable, or `""` if no provider is configured yet.
   */
  async peekFollowModelLabel(): Promise<string> {
    try {
      const target = await this.resolveTarget('default', true)
      return `${target.provider}/${target.model}`
    } catch {
      return ''
    }
  }

  /**
   * Run a single non-streaming vision connectivity check against a candidate Friday route.
   * @param route - candidate route (`follow`, explicit `provider`, or `custom` OpenAI API).
   * @param effort - reasoning effort override to apply for the probe.
   * @param signal - abort signal bounding the probe request.
   * @returns latency, resolved model label, short vision reply, or error message.
   */
  async testRoute(
    route: FridayResolvedRoute,
    effort: ConcreteReasoningEffort | undefined,
    signal: AbortSignal,
  ): Promise<FridayModelTestResult> {
    const startedAt = Date.now()
    const rawMessages: readonly RawOpenAIMessage[] = [
      {
        role: 'user',
        content: [
          { type: 'text', text: 'What color is this square? Reply in 3 words or less.' },
          { type: 'image_url', image_url: { url: buildTinyTestPngDataUrl() } },
        ],
      },
    ]

    let resolvedLabel = ''
    try {
      if (route.kind === 'custom') {
        resolvedLabel = route.model.trim() || 'custom'
        const upstream = await this.fetchCustomChatCompletions(
          rawMessages,
          route,
          { maxTokens: 64, temperature: 0, wantsStream: false, desiredEffort: effort },
          signal,
        )
        const reply = extractOpenAIChoiceText(await readBoundedJson(upstream, this.maxResponseBytes))
        return {
          ok: true,
          latencyMs: Math.max(0, Date.now() - startedAt),
          resolvedModel: resolvedLabel,
          ...reply ? { reply: reply.slice(0, 120) } : {},
          visionSupported: true,
        }
      }

      const target = route.kind === 'provider'
        ? { provider: route.provider, model: route.model }
        : await this.resolveTarget('default', true)
      resolvedLabel = `${target.provider}/${target.model}`

      if (target.provider === 'urjarvis' && effort === 'off') {
        const upstream = await this.fetchUrjarvisChatCompletions(
          rawMessages,
          target.model,
          { maxTokens: 64, temperature: 0, wantsStream: false, desiredEffort: effort },
          signal,
        )
        if (upstream !== undefined) {
          const reply = extractOpenAIChoiceText(await readBoundedJson(upstream, this.maxResponseBytes))
          return {
            ok: true,
            latencyMs: Math.max(0, Date.now() - startedAt),
            resolvedModel: resolvedLabel,
            ...reply ? { reply: reply.slice(0, 120) } : {},
            visionSupported: true,
          }
        }
      }

      const llm = this.ctx.get('llm')
      if (llm === undefined) {
        throw new Error('URJARVIS LLM service is not available')
      }
      const modelInfo = await llm.resolveModelInfo(target.provider, target.model, signal)
      const reasoningEffort = effort === undefined ? undefined : selectModelReasoningEffort(modelInfo, effort)
      const { messages, heldPaths } = await this.admitTransientMessages(rawMessages)
      try {
        const prepared = await llm.prepareCall(
          {
            provider: target.provider,
            model: target.model,
            maxTokens: 64,
            temperature: 0,
            ...reasoningEffort === undefined ? {} : { reasoningEffort },
          },
          signal,
        )
        let reply = ''
        for await (const chunk of prepared.stream({ ...prepared.config, messages, signal })) {
          if (chunk.type === 'text-delta') reply += chunk.text
          else if (chunk.type === 'finish' && (chunk.reason.kind === 'error' || chunk.reason.kind === 'aborted')) {
            throw LlmError.fromFailure(chunk.reason.failure)
          }
        }
        return {
          ok: true,
          latencyMs: Math.max(0, Date.now() - startedAt),
          resolvedModel: resolvedLabel,
          ...reply.trim() ? { reply: reply.trim().slice(0, 120) } : {},
          visionSupported: true,
        }
      } finally {
        await this.releaseTransientImages(heldPaths)
      }
    } catch (error) {
      return {
        ok: false,
        latencyMs: Math.max(0, Date.now() - startedAt),
        resolvedModel: resolvedLabel || (route.kind === 'custom' ? route.model : ''),
        visionSupported: false,
        error: error instanceof Error ? error.message : String(error),
      }
    }
  }

  private async handleTranscriptions(
    req: IncomingMessage,
    res: ServerResponse,
    signal: AbortSignal,
  ): Promise<void> {
    const stt = this.ctx.get('speechToText')
    if (stt === undefined) {
      throw new HttpStatusError(503, 'URJARVIS speechToText service is not mounted')
    }
    const contentType = req.headers['content-type']
    if (typeof contentType !== 'string' || !contentType.toLowerCase().includes('multipart/form-data')) {
      throw new HttpStatusError(400, 'Expected multipart/form-data audio upload')
    }
    const rawBody = await readBodyBuffer(req, this.maxBodyBytes)
    const { file, language } = parseMultipartForm(rawBody, contentType)
    if (file === undefined || file.byteLength === 0) {
      throw new HttpStatusError(400, 'Missing audio file field in transcription request')
    }
    const spec = stt.resolve({ audio: file, language })
    const transcript = await stt.transcribe(spec, signal)
    sendJson(res, 200, { text: transcript.text })
  }
}
