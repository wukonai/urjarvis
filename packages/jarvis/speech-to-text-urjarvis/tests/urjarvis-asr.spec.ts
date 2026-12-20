import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import SpeechToText, { SpeechTranscriptionError } from '@deepseek-ai/dsh-experimental-speech-to-text'
import * as UrjarvisAsrPlugin from '../src/index.ts'

function makeWavePcm16(samples = 1600): Uint8Array {
  const dataSize = samples * 2
  const buf = Buffer.alloc(44 + dataSize)
  buf.write('RIFF', 0, 'ascii')
  buf.writeUInt32LE(36 + dataSize, 4)
  buf.write('WAVE', 8, 'ascii')
  buf.write('fmt ', 12, 'ascii')
  buf.writeUInt32LE(16, 16)
  buf.writeUInt16LE(1, 20)
  buf.writeUInt16LE(1, 22)
  buf.writeUInt32LE(16000, 24)
  buf.writeUInt32LE(32000, 28)
  buf.writeUInt16LE(2, 32)
  buf.writeUInt16LE(16, 34)
  buf.write('data', 36, 'ascii')
  buf.writeUInt32LE(dataSize, 40)
  return new Uint8Array(buf)
}

async function readBody(req: IncomingMessage): Promise<Buffer> {
  const chunks: Uint8Array[] = []
  for await (const c of req) {
    chunks.push(c instanceof Uint8Array ? c : Buffer.from(String(c)))
  }
  return Buffer.concat(chunks)
}

async function startServer(
  handler: (req: IncomingMessage, res: ServerResponse, body: Buffer) => void,
): Promise<{ url: string; close: () => Promise<void> }> {
  const server = createServer((req, res) => {
    void readBody(req).then((body) => { handler(req, res, body) })
  })
  await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve) })
  const addr = server.address() as AddressInfo
  return {
    url: `http://127.0.0.1:${addr.port}`,
    close: () => new Promise<void>((resolve, reject) => {
      server.close((err) => {
        if (err) reject(err)
        else resolve()
      })
    }),
  }
}

function matching(pattern: RegExp): unknown {
  return expect.stringMatching(pattern)
}

describe('@urjarvis/dsh-speech-to-text-urjarvis', () => {
  const ENV_NAME = 'URJARVIS_ASR_TEST_KEY'

  afterEach(() => {
    delete process.env.URJARVIS_ASR_TEST_KEY
  })

  it('sends multipart WAV with model and bearer token, omits auto language, and passes explicit language', async () => {
    const requests: Array<{ path: string | undefined; auth: string | undefined; bodyText: string }> = []
    const srv = await startServer((req, res, body) => {
      requests.push({
        path: req.url,
        auth: req.headers.authorization,
        bodyText: body.toString('latin1'),
      })
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ text: '向上滚动一屏', duration_ms: 900 }))
    })

    process.env[ENV_NAME] = 'sk-test-asr-secret'
    const ctx = new Context()
    await ctx.plugin(SpeechToText, { defaultProvider: 'urjarvis-asr', language: 'auto' })
    await ctx.plugin(UrjarvisAsrPlugin, {
      baseURL: `${srv.url}/v1`,
      apiKeyEnv: ENV_NAME,
      model: 'qwen3-asr-1.7b',
    })

    try {
      const snap = ctx.speechToText.snapshot()
      expect(snap.providers).toHaveLength(1)
      expect(snap.providers[0]!.preparation.phase).toBe('ready')

      const wav = makeWavePcm16()
      const specAuto = ctx.speechToText.resolve({ audio: wav })
      const resAuto = await ctx.speechToText.transcribe(specAuto, AbortSignal.timeout(5000))
      expect(resAuto.text).toBe('向上滚动一屏')
      expect(resAuto.audioSeconds).toBeCloseTo(0.9, 3)

      const specZh = ctx.speechToText.resolve({ audio: wav, language: 'zh' })
      await ctx.speechToText.transcribe(specZh, AbortSignal.timeout(5000))

      expect(requests).toHaveLength(2)
      expect(requests[0]!.path).toBe('/v1/audio/transcriptions')
      expect(requests[0]!.auth).toBe('Bearer sk-test-asr-secret')
      expect(requests[0]!.bodyText).toContain('name="model"\r\n\r\nqwen3-asr-1.7b')
      expect(requests[0]!.bodyText).not.toContain('name="language"')
      expect(requests[0]!.bodyText).not.toContain('name="prompt"')
      expect(requests[1]!.bodyText).toContain('name="language"\r\n\r\nzh')
    } finally {
      await ctx.fiber.dispose()
      await srv.close()
    }
  })

  it('includes multipart prompt hotwords when configured', async () => {
    const requests: string[] = []
    const srv = await startServer((_req, res, body) => {
      requests.push(body.toString('utf8'))
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ text: '贾维斯，往下滚动' }))
    })

    process.env[ENV_NAME] = 'sk-test-asr-secret'
    const ctx = new Context()
    await ctx.plugin(SpeechToText, { defaultProvider: 'urjarvis-asr', language: 'zh' })
    await ctx.plugin(UrjarvisAsrPlugin, {
      baseURL: `${srv.url}/v1`,
      apiKeyEnv: ENV_NAME,
      prompt: '贾维斯, Jarvis, 反重力',
    })

    try {
      const spec = ctx.speechToText.resolve({ audio: makeWavePcm16(), language: 'zh' })
      await ctx.speechToText.transcribe(spec, AbortSignal.timeout(5000))
      expect(requests).toHaveLength(1)
      expect(requests[0]).toContain('name="prompt"\r\n\r\n贾维斯, Jarvis, 反重力')
    } finally {
      await ctx.fiber.dispose()
      await srv.close()
    }
  })

  it('rejects malformed audio before network and maps HTTP status errors', async () => {
    let statusToSend = 401
    let hits = 0
    const srv = await startServer((_req, res) => {
      hits++
      res.writeHead(statusToSend, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ error: { message: 'denied' } }))
    })

    process.env[ENV_NAME] = 'sk-test-asr-secret'
    const ctx = new Context()
    await ctx.plugin(SpeechToText, { defaultProvider: 'urjarvis-asr', language: 'zh' })
    await ctx.plugin(UrjarvisAsrPlugin, { baseURL: `${srv.url}/v1`, apiKeyEnv: ENV_NAME })

    try {
      const badSpec = ctx.speechToText.resolve({ audio: new Uint8Array([1, 2, 3, 4]) })
      await expect(ctx.speechToText.transcribe(badSpec, AbortSignal.timeout(5000))).rejects.toMatchObject({
        name: 'SpeechTranscriptionError',
        code: 'invalid-audio',
      })
      expect(hits).toBe(0)

      const goodSpec = ctx.speechToText.resolve({ audio: makeWavePcm16() })
      await expect(ctx.speechToText.transcribe(goodSpec, AbortSignal.timeout(5000))).rejects.toMatchObject({
        code: 'api-key-invalid',
      })

      statusToSend = 429
      await expect(ctx.speechToText.transcribe(goodSpec, AbortSignal.timeout(5000))).rejects.toMatchObject({
        code: 'rate-limited',
      })

      statusToSend = 500
      const err500 = await ctx.speechToText.transcribe(goodSpec, AbortSignal.timeout(5000)).catch((e: unknown) => e)
      expect(err500).toBeInstanceOf(SpeechTranscriptionError)
      expect((err500 as SpeechTranscriptionError).code).toBe('service-error')
    } finally {
      await ctx.fiber.dispose()
      await srv.close()
    }
  })

  it('uses ctx.urjarvisAccount origin and credential fallback, rejecting on 401 and tracking sign-in state', async () => {
    let status = 200
    const srv = await startServer((req, res) => {
      expect(req.url).toBe('/v1/audio/transcriptions')
      expect(req.headers.authorization).toBe('Bearer account-tok')
      res.writeHead(status, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ text: 'ok' }))
    })

    let signedIn = false
    const reject = vi.fn(async () => {
      signedIn = false
    })
    const ctx = new Context()
    ctx.provide('urjarvisAccount', {
      origin: srv.url,
      requestCredential: async () => (signedIn
        ? { headers: { authorization: 'Bearer account-tok' }, revoked: new AbortController().signal, reject }
        : undefined),
    } as never)

    await ctx.plugin(SpeechToText, { defaultProvider: 'urjarvis-asr', language: 'zh' })
    await ctx.plugin(UrjarvisAsrPlugin, {})

    try {
      expect(ctx.speechToText.snapshot().providers[0]!.preparation).toEqual({
        phase: 'unavailable',
        reason: 'sign-in-required',
      })

      signedIn = true
      ctx.emit('urjarvis-account/signed-in')
      await new Promise(resolve => setTimeout(resolve, 10))
      expect(ctx.speechToText.snapshot().providers[0]!.preparation).toEqual({ phase: 'ready' })

      const spec = ctx.speechToText.resolve({ audio: makeWavePcm16() })
      expect((await ctx.speechToText.transcribe(spec, AbortSignal.timeout(5000))).text).toBe('ok')

      status = 401
      await expect(ctx.speechToText.transcribe(spec, AbortSignal.timeout(5000))).rejects.toMatchObject({
        code: 'sign-in-required',
      })
      expect(reject).toHaveBeenCalledOnce()
    } finally {
      await ctx.fiber.dispose()
      await srv.close()
    }
  })

  it('refuses to send the account credential to a custom gateway on another origin', async () => {
    let hits = 0
    const srv = await startServer((_req, res) => {
      hits++
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ text: 'leaked' }))
    })
    const ctx = new Context()
    const credential = {
      headers: { authorization: 'Bearer account-tok' },
      revoked: new AbortController().signal,
      reject: vi.fn(async () => {}),
    }
    ctx.provide('urjarvisAccount', {
      origin: 'https://wukonai.cn',
      requestCredential: async () => credential,
    } as never)
    await ctx.plugin(SpeechToText, { defaultProvider: 'urjarvis-asr', language: 'zh' })
    await ctx.plugin(UrjarvisAsrPlugin, { baseURL: `${srv.url}/v1` })
    try {
      await expect.poll(() => ctx.speechToText.snapshot().providers[0]!.preparation).toEqual({
        phase: 'failed',
        message: matching(/outside the signed-in account gateway/u),
      })

      const spec = ctx.speechToText.resolve({ audio: makeWavePcm16() })
      await expect(ctx.speechToText.transcribe(spec, AbortSignal.timeout(5000))).rejects.toMatchObject({
        code: 'service-error',
        message: matching(/outside the signed-in account gateway/u),
      })
      expect(hits).toBe(0)
      expect(credential.reject).not.toHaveBeenCalled()
    } finally {
      await ctx.fiber.dispose()
      await srv.close()
    }
  })

  it('allows the account credential when a custom baseURL shares the account origin', async () => {
    let auth: string | undefined
    const srv = await startServer((req, res) => {
      auth = req.headers.authorization
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ text: '同源' }))
    })
    const ctx = new Context()
    ctx.provide('urjarvisAccount', {
      origin: srv.url,
      requestCredential: async () => ({
        headers: { authorization: 'Bearer account-tok' },
        revoked: new AbortController().signal,
        reject: vi.fn(async () => {}),
      }),
    } as never)
    await ctx.plugin(SpeechToText, { defaultProvider: 'urjarvis-asr', language: 'zh' })
    await ctx.plugin(UrjarvisAsrPlugin, { baseURL: `${srv.url}/v1` })
    try {
      await expect.poll(() => ctx.speechToText.snapshot().providers[0]!.preparation).toEqual({ phase: 'ready' })
      const spec = ctx.speechToText.resolve({ audio: makeWavePcm16() })
      expect((await ctx.speechToText.transcribe(spec, AbortSignal.timeout(5000))).text).toBe('同源')
      expect(auth).toBe('Bearer account-tok')
    } finally {
      await ctx.fiber.dispose()
      await srv.close()
    }
  })

  it('redacts credential-shaped upstream error text and caps its length', async () => {
    const srv = await startServer((_req, res) => {
      res.writeHead(429, { 'content-type': 'application/json' })
      res.end(JSON.stringify({
        error: {
          message: 'denied Authorization: Bearer topsecret-token sk-abcdefgh12345678 ?api_key=leak and token=other plus '
            + 'x'.repeat(400),
        },
      }))
    })
    process.env[ENV_NAME] = 'sk-test-asr-secret'
    const ctx = new Context()
    await ctx.plugin(SpeechToText, { defaultProvider: 'urjarvis-asr', language: 'zh' })
    await ctx.plugin(UrjarvisAsrPlugin, { baseURL: `${srv.url}/v1`, apiKeyEnv: ENV_NAME })
    try {
      const spec = ctx.speechToText.resolve({ audio: makeWavePcm16() })
      const error = await ctx.speechToText.transcribe(spec, AbortSignal.timeout(5000)).catch((e: unknown) => e)
      expect(error).toBeInstanceOf(SpeechTranscriptionError)
      const message = (error as SpeechTranscriptionError).message
      expect((error as SpeechTranscriptionError).code).toBe('rate-limited')
      expect(message).not.toContain('topsecret-token')
      expect(message).not.toContain('sk-abcdefgh12345678')
      expect(message).not.toContain('leak')
      expect(message).not.toContain('other')
      expect(message).toContain('Authorization: [redacted]')
      expect(message).toContain('api_key=[redacted]')
      expect(message.length).toBeLessThanOrEqual('URJARVIS ASR failed: HTTP 429: '.length + 200)
    } finally {
      await ctx.fiber.dispose()
      await srv.close()
    }
  })

  it('reports a failed readiness state instead of sign-in-required when apiKeyEnv has no endpoint', async () => {
    const ctx = new Context()
    await ctx.plugin(SpeechToText, { defaultProvider: 'urjarvis-asr', language: 'zh' })
    await ctx.plugin(UrjarvisAsrPlugin, { apiKeyEnv: ENV_NAME })
    try {
      await expect.poll(() => ctx.speechToText.snapshot().providers[0]!.preparation).toEqual({
        phase: 'failed',
        message: 'No URJARVIS ASR endpoint or account service is configured',
      })
      const spec = ctx.speechToText.resolve({ audio: makeWavePcm16() })
      await expect(ctx.speechToText.transcribe(spec, AbortSignal.timeout(5000))).rejects.toMatchObject({
        code: 'service-unavailable',
        message: 'No URJARVIS ASR endpoint or account service is configured',
      })
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('rejects cleartext non-loopback baseURL or embedded URL credentials at plugin activation', async () => {
    const ctx = new Context()
    await ctx.plugin(SpeechToText, { defaultProvider: 'urjarvis-asr', language: 'zh' })
    try {
      await expect(ctx.plugin(UrjarvisAsrPlugin, { baseURL: 'http://example.com/v1' })).rejects.toThrow(/https:\/\//)
      await expect(ctx.plugin(UrjarvisAsrPlugin, { baseURL: 'https://user:pass@api.wukonai.cn/v1' })).rejects.toThrow(/credentials/)
    } finally {
      await ctx.fiber.dispose()
    }
  })
})
