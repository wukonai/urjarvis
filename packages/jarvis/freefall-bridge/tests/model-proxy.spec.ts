import { Buffer } from 'node:buffer'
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
  type LlmProviderInfo,
  type LlmResolvedModelInfo,
  type StreamChunk,
} from '@deepseek-ai/dsh-llm'
import { FreefallModelProxy } from '../src/model-proxy.ts'

class RecordingAdapter extends LlmAdapter {
  lastOptions: GenerateOptions | undefined

  constructor(
    private readonly info: LlmProviderInfo,
    private readonly models: readonly LlmModelInfo[],
    private readonly chunks: readonly StreamChunk[],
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
})
