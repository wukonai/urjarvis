/**
 * Requests between the two computers: JSON bodies over HTTPS POST, sent only by the computer that sends tasks. A reply
 * is `{ "result": ... }` with status 200, or `{ "error": { "code", "message" } }` with a 4xx or 500 status. Bodies are bounded
 * in both directions.
 */

import type { IncomingMessage, ServerResponse } from 'node:http'
import { request } from 'node:https'
import type { PinnedTls } from './tls.ts'

/** Codes of the failures a worker replies with. */
export type WireErrorCode =
  | 'bad-request'
  | 'unauthorized'
  | 'not-found'
  | 'too-large'
  | 'ticket-invalid'
  | 'task-refused'
  | 'internal'

/** HTTP status of each failure code. */
const STATUS: Readonly<Record<WireErrorCode, number>> = {
  'bad-request': 400,
  'unauthorized': 401,
  'ticket-invalid': 403,
  'not-found': 404,
  'task-refused': 409,
  'too-large': 413,
  'internal': 500,
}

/** A failure a worker handler raises; the listener replies with its code and message. */
export class WireError extends Error {
  override name = 'WireError'
  /** @param code - failure code. @param message - reason for the sender. */
  constructor(readonly code: WireErrorCode, message: string) {
    super(message)
  }
}

/** Outcome of reading a request body. */
export type BodyRead = { readonly kind: 'ok'; readonly value: unknown } | { readonly kind: 'failed'; readonly error: WireError }

/**
 * Read a JSON body.
 * @param source - the request or reply stream.
 * @param maxBytes - largest accepted body.
 * @returns the parsed value, or the failure to reply with when it is too large, cut off, or not JSON.
 */
export async function readBody(source: AsyncIterable<Buffer>, maxBytes: number): Promise<BodyRead> {
  const chunks: Buffer[] = []
  let size = 0
  try {
    for await (const chunk of source) {
      size += chunk.length
      if (size > maxBytes) return { kind: 'failed', error: new WireError('too-large', `The body is larger than ${maxBytes} bytes`) }
      chunks.push(chunk)
    }
  } catch (error) {
    return { kind: 'failed', error: new WireError('bad-request', `The body was cut off: ${String(error)}`) }
  }
  try {
    const value: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    return { kind: 'ok', value }
  } catch (error) {
    return { kind: 'failed', error: new WireError('bad-request', `The body is not JSON: ${String(error)}`) }
  }
}

/**
 * Reply with a result.
 * @param response - the reply.
 * @param result - JSON value.
 */
export function replyResult(response: ServerResponse, result: unknown): void {
  reply(response, 200, { result })
}

/**
 * Reply with a failure.
 * @param response - the reply.
 * @param error - the failure.
 */
export function replyError(response: ServerResponse, error: WireError): void {
  reply(response, STATUS[error.code], { error: { code: error.code, message: error.message } })
}

function reply(response: ServerResponse, status: number, body: unknown): void {
  const text = JSON.stringify(body)
  response.writeHead(status, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(text), 'cache-control': 'no-store' })
  response.end(text)
}

/** Where and how a sender reaches a worker. */
export interface WireTarget {
  readonly host: string
  readonly port: number
  readonly tls: PinnedTls
  /** Bearer token, or undefined for the pairing request. */
  readonly token: string | undefined
}

/** Limits of one request. */
export interface WireLimits {
  readonly timeoutMs: number
  readonly maxBodyBytes: number
  readonly signal: AbortSignal
}

/** Outcome of a request. */
export type WireResult =
  | { readonly kind: 'ok'; readonly result: unknown }
  | { readonly kind: 'failed'; readonly code: WireErrorCode | 'bad-reply'; readonly message: string }
  | { readonly kind: 'unreachable'; readonly reason: string }

/**
 * Send one request to a worker.
 * @param target - worker address, pinned certificate, and token.
 * @param path - request path.
 * @param body - JSON body.
 * @param limits - time and size limits and cancellation.
 * @returns the result, the worker's failure, or why it could not be reached.
 */
export function call(target: WireTarget, path: string, body: unknown, limits: WireLimits): Promise<WireResult> {
  const { promise, resolve } = Promise.withResolvers<WireResult>()
  const text = JSON.stringify(body)
  const outgoing = request({
    host: target.host,
    port: target.port,
    path,
    method: 'POST',
    ...target.tls,
    agent: false,
    signal: limits.signal,
    timeout: limits.timeoutMs,
    headers: {
      'content-type': 'application/json',
      'content-length': Buffer.byteLength(text),
      ...target.token === undefined ? {} : { authorization: `Bearer ${target.token}` },
    },
  }, (incoming) => {
    void readReply(incoming, limits.maxBodyBytes).then(resolve)
  })
  outgoing.once('timeout', () => { outgoing.destroy(new Error(`no answer within ${limits.timeoutMs} ms`)) })
  outgoing.once('error', (error) => { resolve({ kind: 'unreachable', reason: error.message }) })
  outgoing.end(text)
  return promise
}

async function readReply(incoming: IncomingMessage, maxBytes: number): Promise<WireResult> {
  const read = await readBody(incoming, maxBytes)
  if (read.kind === 'failed') return { kind: 'failed', code: 'bad-reply', message: read.error.message }
  const value = read.value
  if (incoming.statusCode === 200 && isObject(value) && 'result' in value) return { kind: 'ok', result: value.result }
  if (isObject(value) && isObject(value.error) && typeof value.error.code === 'string' && typeof value.error.message === 'string'
    && isWireErrorCode(value.error.code)) {
    return { kind: 'failed', code: value.error.code, message: value.error.message }
  }
  return { kind: 'failed', code: 'bad-reply', message: `The computer replied with status ${String(incoming.statusCode)} and no result` }
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function isWireErrorCode(code: string): code is WireErrorCode {
  return Object.hasOwn(STATUS, code)
}
