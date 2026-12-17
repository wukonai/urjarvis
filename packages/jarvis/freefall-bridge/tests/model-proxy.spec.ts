import { Buffer } from 'node:buffer'
import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { chmod, mkdir, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { AttachmentStore, type ImageAttachmentRef, type SaveImageAttachment, type StoredImageAttachment } from '@deepseek-ai/dsh-attachment'
import type { AttachmentId } from '@deepseek-ai/dsh-attachment/types'
import { brandString } from '@deepseek-ai/dsh-brand'
import AgentDefaultModelConfig from '@deepseek-ai/dsh-agent-default-model'
import SpeechToText, { type SpeechProvider, type SpeechProviderId } from '@deepseek-ai/dsh-experimental-speech-to-text'
import LlmRuntime, {
  LlmAdapter,
  type GenerateOptions,
  type LlmModelInfo,
  type LlmModelReasoningInfo,
  type LlmProviderInfo,
  type LlmResolvedModelInfo,
  type ReasoningEffortId,
  type StreamChunk,
} from '@deepseek-ai/dsh-llm'
import { FreefallModelProxy } from '../src/model-proxy.ts'

class RecordingAdapter extends LlmAdapter {
  lastOptions: GenerateOptions | undefined

  constructor(
    private readonly info: LlmProviderInfo,
    private readonly models: readonly LlmModelInfo[],
    private readonly chunks: readonly StreamChunk[],
    private readonly reasoning?: LlmModelReasoningInfo,
  ) {
    super()
  }

  override providerInfo(): LlmProviderInfo {
    return this.info
  }

  override listModels(): Promise<readonly LlmModelInfo[]> {
    return Promise.resolve(this.models)
  }

  override resolveModel(provider: string, model: string): Promise<LlmResolvedModelInfo> {
    return Promise.resolve({
      provider,
      id: model,
      name: model,
      inputModalities: ['text', 'image'],
      ...this.reasoning === undefined ? {} : { reasoning: this.reasoning },
    })
  }

  override async * stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    this.lastOptions = options
    yield* this.chunks
  }
}

class StubAttachmentStore extends AttachmentStore {
  readonly savedBatches: SaveImageAttachment[][] = []
  private nextId = 0
  override readonly imageLimits = {
    maxImageBytes: 10_000_000,
    maxImagesPerMessage: 8,
    maxMessageImageBytes: 50_000_000,
    maxImagePixels: 16_000_000,
    maxImageDimension: 8192,
    mediaTypes: ['image/jpeg', 'image/png', 'image/webp'] as const,
  }

  override async validateImage(): Promise<void> {}

  override async saveImage(input: SaveImageAttachment): Promise<ImageAttachmentRef> {
    const idx = this.nextId++
    return {
      attachmentId: brandString<AttachmentId>(`sha256:${String(idx).padStart(64, '0')}`),
      mediaType: input.mediaType,
      width: 64,
      height: 64,
      bytes: input.data.byteLength,
      ...input.name === undefined ? {} : { name: input.name },
    }
  }

  override async saveImages(inputs: readonly SaveImageAttachment[]): Promise<readonly ImageAttachmentRef[]> {
    this.savedBatches.push([...inputs])
    return await Promise.all(inputs.map(input => this.saveImage(input)))
  }

  override async readImage(ref: ImageAttachmentRef): Promise<StoredImageAttachment> {
    return { ref, data: new Uint8Array() }
  }
}

class TempFileAttachmentStore extends AttachmentStore {
  override readonly imageLimits = {
    maxImageBytes: 10_000_000,
    maxImagesPerMessage: 8,
    maxMessageImageBytes: 50_000_000,
    maxImagePixels: 16_000_000,
    maxImageDimension: 8192,
    mediaTypes: ['image/jpeg', 'image/png', 'image/webp'] as const,
  }

  constructor(
    ctx: Context,
    private readonly root: string,
    private readonly transformDigest = false,
  ) {
    super(ctx)
  }

  objectPath(id: AttachmentId): string {
    const hex = String(id).replace(/^sha256:/, '')
    return join(this.root, hex)
  }

  override async validateImage(): Promise<void> {}

  override async saveImage(input: SaveImageAttachment): Promise<ImageAttachmentRef> {
    const bytes = this.transformDigest
      ? Buffer.concat([Buffer.from(input.data), Buffer.from('norm')])
      : Buffer.from(input.data)
    const hex = createHash('sha256').update(bytes).digest('hex')
    const attachmentId = brandString<AttachmentId>(`sha256:${hex}`)
    const filePath = this.objectPath(attachmentId)
    await mkdir(this.root, { recursive: true })
    if (!existsSync(filePath)) {
      await writeFile(filePath, bytes)
      await chmod(filePath, 0o400)
    }
    return {
      attachmentId,
      mediaType: input.mediaType,
      width: 64,
      height: 64,
      bytes: bytes.byteLength,
      ...input.name === undefined ? {} : { name: input.name },
    }
  }

  override async readImage(ref: ImageAttachmentRef): Promise<StoredImageAttachment> {
    return { ref, data: await readFile(this.objectPath(ref.attachmentId)) }
  }

  override imageHostPath(ref: ImageAttachmentRef): string {
    return this.objectPath(ref.attachmentId)
  }
}

describe('FreefallModelProxy', () => {
  it('enforces Bearer auth, lists models, streams chat with admitted screenshot images, and forwards STT', async () => {
    const ctx = new Context()
    const proxy = new FreefallModelProxy(ctx)
    await ctx.plugin(LlmRuntime)
    await ctx.plugin(AgentDefaultModelConfig, { provider: 'mock-cloud', model: 'vision-1' })
    await ctx.plugin(StubAttachmentStore)
    await ctx.plugin(SpeechToText, { defaultProvider: 'sensevoice-local', autoOrder: ['sensevoice-local'], language: 'auto' })

    const adapter = new RecordingAdapter(
      { id: 'mock-cloud', name: 'Mock Cloud' },
      [{ provider: 'mock-cloud', id: 'vision-1', name: 'Vision 1' }],
      [
        { type: 'block-start', index: 0, blockType: 'text' },
        { type: 'text-delta', index: 0, text: 'say "你好"\n' },
        { type: 'text-delta', index: 0, text: 'done "ok"\n' },
        { type: 'block-end', index: 0, block: { type: 'text', text: 'say "你好"\ndone "ok"\n' } },
        { type: 'usage', usage: { inputTokens: 12, outputTokens: 6, totalTokens: 18 } },
        { type: 'finish', reason: { kind: 'stop' } },
      ],
    )
    ctx.llm.registerAdapter(['mock-cloud'], adapter)

    const sttProvider: SpeechProvider = {
      info: {
        id: brandString<SpeechProviderId>('sensevoice-local'),
        name: 'SenseVoice Local',
        location: 'host-local',
        languages: ['auto', 'zh', 'en'],
      },
      transcribe: async input => ({
        text: `heard:${input.language}:${input.audio.byteLength}`,
        audioSeconds: 0.5,
        inferenceSeconds: 0.05,
      }),
    }
    ctx.speechToText.register(sttProvider)

    const addr = await proxy.start()
    try {
      expect(addr.host).toBe('127.0.0.1')

      // Missing/invalid token is rejected with 401.
      const unauth = await fetch(`${addr.v1Url}/models`)
      expect(unauth.status).toBe(401)

      // GET /v1/models lists default + registered model.
      const modelsResp = await fetch(`${addr.v1Url}/models`, {
        headers: { authorization: `Bearer ${addr.token}` },
      })
      expect(modelsResp.status).toBe(200)
      const modelsJson = await modelsResp.json() as { data: { id: string }[] }
      expect(modelsJson.data.map(m => m.id)).toContain('default')
      expect(modelsJson.data.map(m => m.id)).toContain('mock-cloud/vision-1')

      // POST /v1/chat/completions streams SSE and admits base64 image into ImageBlock.
      const fakeJpeg = Buffer.from([0xff, 0xd8, 0xff, 0xd9]).toString('base64')
      const chatResp = await fetch(`${addr.v1Url}/chat/completions`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${addr.token}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          model: 'default',
          stream: true,
          messages: [
            { role: 'system', content: 'sys' },
            {
              role: 'user',
              content: [
                { type: 'image_url', image_url: { url: `data:image/jpeg;base64,${fakeJpeg}` } },
                { type: 'text', text: 'click search' },
              ],
            },
          ],
        }),
      })
      expect(chatResp.status).toBe(200)
      const sseBody = await chatResp.text()
      expect(sseBody).toContain('say \\"你好\\"\\n')
      expect(sseBody).toContain('data: [DONE]')
      expect(adapter.lastOptions?.provider).toBe('mock-cloud')
      expect(adapter.lastOptions?.model).toBe('vision-1')
      const userMsg = adapter.lastOptions?.messages.find(m => m.role === 'user')
      expect(userMsg?.content.some(b => b.type === 'image')).toBe(true)

      // Non-streaming chat works too.
      const nonStreamResp = await fetch(`${addr.v1Url}/chat/completions`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${addr.token}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          model: 'mock-cloud/vision-1',
          stream: false,
          messages: [{ role: 'user', content: 'ping' }],
        }),
      })
      expect(nonStreamResp.status).toBe(200)
      const completion = await nonStreamResp.json() as { choices: { message: { content: string } }[] }
      expect(completion.choices[0]?.message.content).toBe('say "你好"\ndone "ok"\n')

      // POST /v1/audio/transcriptions forwards multipart WAV to ctx.speechToText.
      const form = new FormData()
      form.append('language', 'zh')
      form.append('file', new Blob([Buffer.from('RIFF1234WAVE')], { type: 'audio/wav' }), 'audio.wav')
      const sttResp = await fetch(`${addr.v1Url}/audio/transcriptions`, {
        method: 'POST',
        headers: { authorization: `Bearer ${addr.token}` },
        body: form,
      })
      expect(sttResp.status).toBe(200)
      const sttJson = await sttResp.json() as { text: string }
      expect(sttJson.text).toBe('heard:zh:12')
    } finally {
      await proxy.stop()
      await ctx.fiber.dispose()
    }
  })

  it('fails closed with 503 when screenshot image is sent without AttachmentStore or STT without speechToText', async () => {
    const ctx = new Context()
    await ctx.plugin(LlmRuntime)
    ctx.llm.registerAdapter(['mock'], new RecordingAdapter(
      { id: 'mock', name: 'Mock' },
      [{ provider: 'mock', id: 'm1', name: 'M1' }],
      [{ type: 'finish', reason: { kind: 'stop' } }],
    ))
    const proxy = new FreefallModelProxy(ctx)
    const addr = await proxy.start()
    try {
      const chatResp = await fetch(`${addr.v1Url}/chat/completions`, {
        method: 'POST',
        headers: { authorization: `Bearer ${addr.token}`, 'content-type': 'application/json' },
        body: JSON.stringify({
          model: 'mock/m1',
          messages: [{ role: 'user', content: [{ type: 'image_url', image_url: { url: 'data:image/jpeg;base64,AA==' } }] }],
        }),
      })
      expect(chatResp.status).toBe(503)

      const form = new FormData()
      form.append('file', new Blob([Buffer.from('RIFF')], { type: 'audio/wav' }), 'a.wav')
      const sttResp = await fetch(`${addr.v1Url}/audio/transcriptions`, {
        method: 'POST',
        headers: { authorization: `Bearer ${addr.token}` },
        body: form,
      })
      expect(sttResp.status).toBe(503)
    } finally {
      await proxy.stop()
      await ctx.fiber.dispose()
    }
  })

  it('deletes proxy-created transient screenshot objects after completion or mid-stream error', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'freefall-transient-'))
    const ctx = new Context()
    await ctx.plugin(LlmRuntime)
    await ctx.plugin(TempFileAttachmentStore, dir)
    const attachments = ctx.get('attachments')
    if (!(attachments instanceof TempFileAttachmentStore)) {
      throw new Error('expected TempFileAttachmentStore')
    }
    const store: TempFileAttachmentStore = attachments

    let existedDuringStream = false
    let capturedPath = ''
    let shouldError = false
    class InspectingAdapter extends LlmAdapter {
      override providerInfo(): LlmProviderInfo { return { id: 'mock', name: 'Mock' } }
      override listModels(): Promise<readonly LlmModelInfo[]> {
        return Promise.resolve([{ provider: 'mock', id: 'm1', name: 'M1' }])
      }
      override async * stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
        const userMsg = options.messages.find(m => m.role === 'user')
        const img = userMsg?.content.find(b => b.type === 'image')
        if (img && img.type === 'image') {
          const path = store.imageHostPath(img.attachment)
          capturedPath = path ?? ''
          existedDuringStream = path !== undefined && existsSync(path)
        }
        if (shouldError) {
          yield {
            type: 'finish',
            reason: { kind: 'error', failure: { message: 'boom', code: 'UNKNOWN' } },
          }
          return
        }
        yield { type: 'block-start', index: 0, blockType: 'text' }
        yield { type: 'text-delta', index: 0, text: 'done "ok"\n' }
        yield { type: 'block-end', index: 0, block: { type: 'text', text: 'done "ok"\n' } }
        yield { type: 'finish', reason: { kind: 'stop' } }
      }
    }
    ctx.llm.registerAdapter(['mock'], new InspectingAdapter())

    const proxy = new FreefallModelProxy(ctx)
    const addr = await proxy.start()
    try {
      const frame1 = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x01]).toString('base64')
      const resp1 = await fetch(`${addr.v1Url}/chat/completions`, {
        method: 'POST',
        headers: { authorization: `Bearer ${addr.token}`, 'content-type': 'application/json' },
        body: JSON.stringify({
          model: 'mock/m1',
          stream: true,
          messages: [{ role: 'user', content: [{ type: 'image_url', image_url: { url: `data:image/jpeg;base64,${frame1}` } }] }],
        }),
      })
      expect(resp1.status).toBe(200)
      await resp1.text()
      expect(existedDuringStream).toBe(true)
      expect(capturedPath.length).toBeGreaterThan(0)
      expect(existsSync(capturedPath)).toBe(false)

      // Also cleans up when upstream errors mid-stream.
      shouldError = true
      existedDuringStream = false
      const frame2 = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x02]).toString('base64')
      const resp2 = await fetch(`${addr.v1Url}/chat/completions`, {
        method: 'POST',
        headers: { authorization: `Bearer ${addr.token}`, 'content-type': 'application/json' },
        body: JSON.stringify({
          model: 'mock/m1',
          stream: true,
          messages: [{ role: 'user', content: [{ type: 'image_url', image_url: { url: `data:image/jpeg;base64,${frame2}` } }] }],
        }),
      })
      expect(resp2.status).toBe(200)
      await resp2.text()
      expect(existedDuringStream).toBe(true)
      expect(existsSync(capturedPath)).toBe(false)
    } finally {
      await proxy.stop()
      await ctx.fiber.dispose()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('preserves pre-existing durable attachments and refcounts concurrent identical frames', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'freefall-refcount-'))
    const ctx = new Context()
    await ctx.plugin(LlmRuntime)
    await ctx.plugin(TempFileAttachmentStore, dir)
    const attachments = ctx.get('attachments')
    if (!(attachments instanceof TempFileAttachmentStore)) {
      throw new Error('expected TempFileAttachmentStore')
    }

    // 1. Pre-seed a durable chat image on disk with identical bytes.
    const durableBytes = Buffer.from([0xff, 0xd8, 0xff, 0xe1, 0x42])
    const durableRef = await attachments.saveImage({ data: durableBytes, mediaType: 'image/jpeg', name: 'chat-image.jpg' })
    const durablePath = attachments.imageHostPath(durableRef)
    expect(existsSync(durablePath)).toBe(true)

    let releaseFirst!: () => void
    const firstGate = new Promise<void>((resolve) => { releaseFirst = resolve })
    let releaseSecond!: () => void
    const secondGate = new Promise<void>((resolve) => { releaseSecond = resolve })
    let streamCount = 0
    class GatedAdapter extends LlmAdapter {
      override providerInfo(): LlmProviderInfo { return { id: 'mock', name: 'Mock' } }
      override listModels(): Promise<readonly LlmModelInfo[]> {
        return Promise.resolve([{ provider: 'mock', id: 'm1', name: 'M1' }])
      }
      override async * stream(): AsyncIterable<StreamChunk> {
        const idx = ++streamCount
        if (idx === 2) await firstGate
        if (idx === 3) await secondGate
        yield { type: 'block-start', index: 0, blockType: 'text' }
        yield { type: 'text-delta', index: 0, text: 'ok' }
        yield { type: 'block-end', index: 0, block: { type: 'text', text: 'ok' } }
        yield { type: 'finish', reason: { kind: 'stop' } }
      }
    }
    ctx.llm.registerAdapter(['mock'], new GatedAdapter())

    const proxy = new FreefallModelProxy(ctx)
    const addr = await proxy.start()
    try {
      // Request 1 uses same bytes as durable chat attachment -> durable file must survive.
      const respDurable = await fetch(`${addr.v1Url}/chat/completions`, {
        method: 'POST',
        headers: { authorization: `Bearer ${addr.token}`, 'content-type': 'application/json' },
        body: JSON.stringify({
          model: 'mock/m1',
          stream: false,
          messages: [{ role: 'user', content: [{ type: 'image_url', image_url: { url: `data:image/jpeg;base64,${durableBytes.toString('base64')}` } }] }],
        }),
      })
      expect(respDurable.status).toBe(200)
      expect(existsSync(durablePath)).toBe(true)

      // Requests 2 & 3 overlap with identical fresh screenshot bytes -> kept until both finish.
      const freshBytes = Buffer.from([0xff, 0xd8, 0xff, 0xe2, 0x99])
      const freshHex = createHash('sha256').update(freshBytes).digest('hex')
      const freshPath = join(dir, freshHex)
      const body = JSON.stringify({
        model: 'mock/m1',
        stream: false,
        messages: [{ role: 'user', content: [{ type: 'image_url', image_url: { url: `data:image/jpeg;base64,${freshBytes.toString('base64')}` } }] }],
      })
      const p2 = fetch(`${addr.v1Url}/chat/completions`, {
        method: 'POST',
        headers: { authorization: `Bearer ${addr.token}`, 'content-type': 'application/json' },
        body,
      })
      while (streamCount < 2) {
        await new Promise(resolve => setTimeout(resolve, 5))
      }
      const p3 = fetch(`${addr.v1Url}/chat/completions`, {
        method: 'POST',
        headers: { authorization: `Bearer ${addr.token}`, 'content-type': 'application/json' },
        body,
      })
      while (streamCount < 3) {
        await new Promise(resolve => setTimeout(resolve, 5))
      }
      expect(existsSync(freshPath)).toBe(true)

      releaseFirst()
      const r2 = await p2
      expect(r2.status).toBe(200)
      expect(existsSync(freshPath)).toBe(true)

      releaseSecond()
      const r3 = await p3
      expect(r3.status).toBe(200)
      expect(existsSync(freshPath)).toBe(false)
    } finally {
      await proxy.stop()
      await ctx.fiber.dispose()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('retains admitted screenshots when cleanupTransientImages is false', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'freefall-keep-'))
    const ctx = new Context()
    await ctx.plugin(LlmRuntime)
    await ctx.plugin(TempFileAttachmentStore, dir)
    ctx.llm.registerAdapter(['mock'], new RecordingAdapter(
      { id: 'mock', name: 'Mock' },
      [{ provider: 'mock', id: 'm1', name: 'M1' }],
      [
        { type: 'block-start', index: 0, blockType: 'text' },
        { type: 'text-delta', index: 0, text: 'ok' },
        { type: 'block-end', index: 0, block: { type: 'text', text: 'ok' } },
        { type: 'finish', reason: { kind: 'stop' } },
      ],
    ))

    const proxy = new FreefallModelProxy(ctx, { cleanupTransientImages: false })
    const addr = await proxy.start()
    try {
      const bytes = Buffer.from([0xff, 0xd8, 0xff, 0xe3, 0x55])
      const path = join(dir, createHash('sha256').update(bytes).digest('hex'))
      const resp = await fetch(`${addr.v1Url}/chat/completions`, {
        method: 'POST',
        headers: { authorization: `Bearer ${addr.token}`, 'content-type': 'application/json' },
        body: JSON.stringify({
          model: 'mock/m1',
          stream: false,
          messages: [{ role: 'user', content: [{ type: 'image_url', image_url: { url: `data:image/jpeg;base64,${bytes.toString('base64')}` } }] }],
        }),
      })
      expect(resp.status).toBe(200)
      expect(existsSync(path)).toBe(true)
    } finally {
      await proxy.stop()
      await ctx.fiber.dispose()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('forwards configured or wire-requested reasoningEffort when supported and omits it cleanly otherwise', async () => {
    const okChunks: StreamChunk[] = [
      { type: 'block-start', index: 0, blockType: 'text' },
      { type: 'text-delta', index: 0, text: 'ok' },
      { type: 'block-end', index: 0, block: { type: 'text', text: 'ok' } },
      { type: 'finish', reason: { kind: 'stop' } },
    ]
    const fullEfforts: LlmModelReasoningInfo = {
      efforts: [
        { id: brandString<ReasoningEffortId>('off'), name: 'Off' },
        { id: brandString<ReasoningEffortId>('minimal'), name: 'Minimal' },
        { id: brandString<ReasoningEffortId>('low'), name: 'Low' },
        { id: brandString<ReasoningEffortId>('high'), name: 'High' },
      ],
    }
    const minOnlyEfforts: LlmModelReasoningInfo = {
      efforts: [
        { id: brandString<ReasoningEffortId>('minimal'), name: 'Minimal' },
        { id: brandString<ReasoningEffortId>('high'), name: 'High' },
      ],
    }

    const ctx = new Context()
    await ctx.plugin(LlmRuntime)
    const fullAdapter = new RecordingAdapter({ id: 'mock-full', name: 'Full' }, [{ provider: 'mock-full', id: 'm1', name: 'M1' }], okChunks, fullEfforts)
    const minOnlyAdapter = new RecordingAdapter({ id: 'mock-min', name: 'Min' }, [{ provider: 'mock-min', id: 'm2', name: 'M2' }], okChunks, minOnlyEfforts)
    const plainAdapter = new RecordingAdapter({ id: 'mock-plain', name: 'Plain' }, [{ provider: 'mock-plain', id: 'm3', name: 'M3' }], okChunks)
    ctx.llm.registerAdapter(['mock-full'], fullAdapter)
    ctx.llm.registerAdapter(['mock-min'], minOnlyAdapter)
    ctx.llm.registerAdapter(['mock-plain'], plainAdapter)

    let configured: 'off' | 'inherit' = 'off'
    const proxy = new FreefallModelProxy(ctx, { resolveReasoningEffort: () => configured })
    const addr = await proxy.start()
    const post = async (body: object) => fetch(`${addr.v1Url}/chat/completions`, {
      method: 'POST',
      headers: { authorization: `Bearer ${addr.token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ stream: false, messages: [{ role: 'user', content: 'hi' }], ...body }),
    })

    try {
      // 1. Default 'off' applies to reasoning-capable model and omits on non-reasoning model
      expect((await post({ model: 'mock-full/m1' })).status).toBe(200)
      expect(fullAdapter.lastOptions?.reasoningEffort).toBe('off')

      expect((await post({ model: 'mock-min/m2' })).status).toBe(200)
      expect(minOnlyAdapter.lastOptions?.reasoningEffort).toBe('minimal')

      expect((await post({ model: 'mock-plain/m3' })).status).toBe(200)
      expect(plainAdapter.lastOptions?.reasoningEffort).toBeUndefined()

      // 2. Inherit omits effort unless wire body explicitly requests one
      configured = 'inherit'
      expect((await post({ model: 'mock-full/m1' })).status).toBe(200)
      expect(fullAdapter.lastOptions?.reasoningEffort).toBeUndefined()

      expect((await post({ model: 'mock-full/m1', reasoning_effort: 'none' })).status).toBe(200)
      expect(fullAdapter.lastOptions?.reasoningEffort).toBe('off')

      expect((await post({ model: 'mock-full/m1', enable_thinking: false })).status).toBe(200)
      expect(fullAdapter.lastOptions?.reasoningEffort).toBe('off')

      expect((await post({ model: 'mock-full/m1', chat_template_kwargs: { enable_thinking: false } })).status).toBe(200)
      expect(fullAdapter.lastOptions?.reasoningEffort).toBe('off')

      expect((await post({ model: 'mock-full/m1', reasoning_effort: 'low' })).status).toBe(200)
      expect(fullAdapter.lastOptions?.reasoningEffort).toBe('low')
    } finally {
      await proxy.stop()
      await ctx.fiber.dispose()
    }
  })
})
