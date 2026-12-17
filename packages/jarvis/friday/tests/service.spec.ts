import { Buffer } from 'node:buffer'
import { Context } from '@deepseek-ai/cordis'
import { describe, expect, it } from 'vitest'
import {
  FridayService,
  type FridayEngineCallbacks,
  type FridayEngineClient,
  type FridayEngineLaunchConfig,
  type FridaySessionCapabilities,
} from '../src/index.ts'
import { resolveNativeClientBinary } from '../src/python-runtime.ts'
import type { FridayActResult, FridayExecutionMode, FridayObserveResult } from '../src/types.ts'
import { buildEngineSpawnEnv, buildNativeClientArgs } from '../src/ws-engine.ts'

function encodeCanonicalTestWav(samples = 1600): string {
  const buf = Buffer.alloc(44 + samples * 2)
  buf.write('RIFF', 0, 'ascii')
  buf.writeUInt32LE(buf.length - 8, 4)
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
  buf.writeUInt32LE(samples * 2, 40)
  return buf.toString('base64')
}

class FakeEngineClient implements FridayEngineClient {
  mode: FridayExecutionMode = 'drive'
  sentTexts: string[] = []
  confirmedReplies: Array<{ confirmId: string; approved: boolean }> = []
  stopCount = 0
  closed = false
  nextTaskId = 1

  constructor(readonly callbacks: FridayEngineCallbacks) {}

  async start(initialMode: FridayExecutionMode): Promise<FridaySessionCapabilities> {
    this.mode = initialMode
    return { mode: this.mode, modes: ['dry-run', 'guide', 'drive'], killswitch: 'esc_x2' }
  }

  async sendText(text: string): Promise<void> {
    this.sentTexts.push(text)
    const id = this.nextTaskId++
    this.callbacks.onTaskUpdated?.({
      taskId: id,
      title: text,
      state: 'active',
      notes: [],
      origin: 'user',
    })
  }

  async setMode(mode: FridayExecutionMode): Promise<FridaySessionCapabilities> {
    this.mode = mode
    this.callbacks.onModeChanged?.({ mode: this.mode, modes: ['dry-run', 'guide', 'drive'], killswitch: 'esc_x2' })
    return { mode: this.mode, modes: ['dry-run', 'guide', 'drive'], killswitch: 'esc_x2' }
  }

  async stopTask(): Promise<void> {
    this.stopCount += 1
  }

  async replyConfirm(confirmId: string, approved: boolean): Promise<void> {
    this.confirmedReplies.push({ confirmId, approved })
  }

  async observe(): Promise<FridayObserveResult> {
    return {
      jpegBase64: Buffer.from('fakejpeg').toString('base64'),
      seq: 1,
      width: 1024,
      height: 640,
      mode: this.mode,
      modes: ['dry-run', 'guide', 'drive'],
      killswitch: 'esc_x2',
    }
  }

  async act(lines: readonly string[]): Promise<FridayActResult> {
    return { results: lines.map(line => `${line} (ok)`) }
  }

  async close(): Promise<void> {
    this.closed = true
  }
}

class TestFridayService extends FridayService {
  fakeEngine: FakeEngineClient | undefined
  routerResponder: (userText: string) => string = userText => JSON.stringify({
    action: 'desktop',
    desktopCommand: userText,
  })
  capturedCallbacks: FridayEngineCallbacks | undefined

  protected override resolveLaunchConfig(): FridayEngineLaunchConfig {
    return {
      pythonBin: '/usr/bin/python3',
      engineSrcDir: '/tmp/engine/src',
      v1Url: 'http://127.0.0.1:1/v1',
      token: 'test-token',
      maxEdge: 1024,
      jpegQuality: 60,
      reasoningEffort: 'off',
      confirmations: false,
      dataDir: '',
      runsDir: '',
      platform: 'macos',
    }
  }

  protected override createEngineClient(launch: FridayEngineLaunchConfig): FridayEngineClient {
    void launch
    throw new Error('use createEngineClientWithCallbacks override')
  }

  protected override hasRouterBackend(): boolean {
    return true
  }

  protected override async runRouterCompletion(
    messages: readonly { readonly role: 'system' | 'user'; readonly content: string }[],
  ): Promise<string> {
    const userText = messages.at(-1)?.content ?? ''
    return this.routerResponder(userText)
  }
}

class CallbackCapturerTestFridayService extends TestFridayService {
  override createEngineClient(): FridayEngineClient {
    const callbacks: FridayEngineCallbacks = {
      onTaskUpdated: (update) => {
        Reflect.get(this, 'handleEngineTaskUpdated').call(this, update)
      },
      onConfirmRequest: (req) => {
        Reflect.get(this, 'handleEngineConfirmRequest').call(this, req)
      },
      onSay: (text) => {
        Reflect.get(this, 'handleEngineText').call(this, 'say', text)
      },
      onAnswer: (text) => {
        Reflect.get(this, 'handleEngineText').call(this, 'answer', text)
      },
      onLabel: (label) => {
        Reflect.get(this, 'handleEngineLabel').call(this, label)
      },
      onError: (code, msg) => {
        Reflect.get(this, 'handleEngineError').call(this, code, msg)
      },
      onClosed: (reason) => {
        Reflect.get(this, 'handleEngineClosed').call(this, reason)
      },
    }
    this.capturedCallbacks = callbacks
    this.fakeEngine = new FakeEngineClient(callbacks)
    return this.fakeEngine
  }
}

describe('FridayService', () => {
  it('defaults to drive mode, preserves selected mode across start(), and handles SafetyGate confirmations', async () => {
    const ctx = new Context()
    const service = new CallbackCapturerTestFridayService(ctx, { registerJarvisTools: false })
    expect(service.snapshot().executionMode).toBe('drive')

    const started = await service.start()
    expect(started.active).toBe(true)
    expect(started.executionMode).toBe('drive')
    expect(started.availableModes).toEqual(['dry-run', 'guide', 'drive'])

    await service.submitText('把左边的反重力软件最小化')
    expect(service.fakeEngine?.sentTexts).toEqual(['把左边的反重力软件最小化'])

    service.capturedCallbacks?.onConfirmRequest?.({
      confirmId: 'cfg-1',
      summary: 'press return (focused window)',
      countdownSeconds: 60,
    })
    expect(service.snapshot().pendingConfirm?.confirmId).toBe('cfg-1')

    await service.replyConfirm('cfg-1', true)
    expect(service.snapshot().pendingConfirm).toBeUndefined()
    expect(service.fakeEngine?.confirmedReplies).toEqual([{ confirmId: 'cfg-1', approved: true }])

    service.capturedCallbacks?.onTaskUpdated?.({
      taskId: 1,
      title: '把左边的反重力软件最小化',
      state: 'done',
      notes: ['已将左边的 Antigravity 窗口最小化'],
      origin: 'user',
    })
    const entry = service.snapshot().entries.at(-1)
    expect(entry?.status).toBe('done')
    expect(entry?.reply).toBe('已将左边的 Antigravity 窗口最小化')

    await service.stop()
    expect(service.fakeEngine?.closed).toBe(true)
  })

  it('prevents ignored filler from opening the wake window and filters bystander speech via Tier-2 router', async () => {
    const ctx = new Context()
    let transcript = '你好，星期五。'
    ctx.provide('speechToText', {
      snapshot: () => ({
        selection: { providerId: 'urjarvis' },
        providers: [{ id: 'urjarvis', name: 'URJARVIS ASR', preparation: { phase: 'ready' } }],
      }),
      resolve: (input: { audio: Uint8Array; language?: string }) => input,
      transcribe: async () => ({ text: transcript, audioSeconds: 0.5, inferenceSeconds: 0.2 }),
    } as never)

    const service = new CallbackCapturerTestFridayService(ctx, { registerJarvisTools: false })
    service.routerResponder = (userText) => {
      if (userText.includes('手套')) return JSON.stringify({ action: 'ignore' })
      if (userText.includes('最小化')) return JSON.stringify({ action: 'desktop', desktopCommand: '将左边的 Antigravity 窗口最小化' })
      return JSON.stringify({ action: 'chat', reply: '我在，实控模式随时可以操控桌面。' })
    }

    await service.start()
    const audioBase64 = encodeCanonicalTestWav()

    // 1. "你好，星期五。" opens wake window immediately without triggering LLM.
    await service.submitAudio({ audioBase64 }, new AbortController().signal)
    expect(service.snapshot().entries.at(-1)).toMatchObject({ status: 'done', reply: '我在，请直接说指令' })
    expect(service.snapshot().wakeActiveUntil).toBeTypeOf('number')

    // 2. Bystander chatter is ignored cleanly without calling Freefall.
    transcript = '他手套拿上了没有？'
    await service.submitAudio({ audioBase64 }, new AbortController().signal)
    expect(service.snapshot().entries.at(-1)).toMatchObject({ status: 'ignored', ignoreReason: 'bystander' })
    expect(service.fakeEngine?.sentTexts).toEqual([])

    // 3. Rewritten desktop command reaches Freefall cleanly.
    transcript = '贾维斯，帮我把左边的反重力软件最小化。'
    await service.submitAudio({ audioBase64 }, new AbortController().signal)
    expect(service.fakeEngine?.sentTexts).toEqual(['将左边的 Antigravity 窗口最小化'])

    await service.stop()
  })

  it('supports guide mode streaming say/answer updates and barge-in replacement', async () => {
    const ctx = new Context()
    const service = new CallbackCapturerTestFridayService(ctx, { registerJarvisTools: false })
    await service.setMode('guide')
    await service.start()
    expect(service.snapshot().executionMode).toBe('guide')

    await service.submitText('画面右边按钮是干嘛的？')
    service.capturedCallbacks?.onAnswer?.('右侧按钮用于切换实时语音输入与设置。')
    service.capturedCallbacks?.onTaskUpdated?.({
      taskId: 1,
      title: '画面右边按钮是干嘛的？',
      state: 'done',
      notes: ['右侧按钮用于切换实时语音输入与设置。'],
      origin: 'user',
    })
    expect(service.snapshot().entries.at(-1)).toMatchObject({
      status: 'done',
      route: 'guide',
      reply: '右侧按钮用于切换实时语音输入与设置。',
    })

    // Start a vision task, then interrupt with a fast instant command (barge-in replace).
    await service.submitText('打开设置页面')
    await service.submitText('往下滚动两下')
    expect(service.fakeEngine?.stopCount).toBeGreaterThanOrEqual(1)
    expect(service.snapshot().entries[1]).toMatchObject({ status: 'stopped', reply: '已被新指令打断' })

    await service.stop()
  })

  it('passes FREEFALL_URJARVIS_TOKEN and proxy settings in Python subprocess env', () => {
    const directEnv = buildEngineSpawnEnv(
      {
        pythonBin: '/usr/bin/python3',
        engineSrcDir: '/opt/friday/engine/src',
        v1Url: 'http://127.0.0.1:41234/v1',
        token: 'proxy-bearer-token-value',
        maxEdge: 1024,
        jpegQuality: 60,
        reasoningEffort: 'low',
        confirmations: false,
        dataDir: '/tmp/ff-data',
        runsDir: '/tmp/ff-runs',
        platform: 'macos',
      },
      'owner-hmac-secret',
      { PYTHONPATH: '/existing/site-packages' },
    )

    expect(directEnv.FREEFALL_URJARVIS_TOKEN).toBe('proxy-bearer-token-value')
    expect(directEnv).not.toHaveProperty('FREEFALL_URJARVIS_API_KEY')
    expect(directEnv.FREEFALL_URJARVIS_BASE_URL).toBe('http://127.0.0.1:41234/v1')
    expect(directEnv.FREEFALL_OWNER_TOKEN).toBe('owner-hmac-secret')
    expect(directEnv.FREEFALL_PROVIDER).toBe('urjarvis:default')
    expect(directEnv.FREEFALL_MAX_EDGE).toBe('1024')
    expect(directEnv.FREEFALL_JPEG_QUALITY).toBe('60')
    expect(directEnv.FREEFALL_REASONING_EFFORT).toBe('low')
    expect(directEnv.FREEFALL_CONFIRMATIONS).toBe('0')
    expect(directEnv.FREEFALL_DATA_DIR).toBe('/tmp/ff-data')
    expect(directEnv.FREEFALL_RUNS_DIR).toBe('/tmp/ff-runs')
    expect(directEnv.PYTHONPATH).toContain('/opt/friday/engine/src')
    expect(directEnv.PYTHONPATH).toContain('/existing/site-packages')

    const guardedEnv = buildEngineSpawnEnv(
      {
        pythonBin: '/usr/bin/python3',
        engineSrcDir: '/opt/friday/engine/src',
        v1Url: 'http://127.0.0.1:41234/v1',
        token: 'proxy-bearer-token-value',
        maxEdge: 1024,
        jpegQuality: 60,
        reasoningEffort: 'off',
        confirmations: true,
        dataDir: '/tmp/ff-data',
        runsDir: '/tmp/ff-runs',
        platform: 'macos',
      },
      'owner-hmac-secret',
      {},
    )
    expect(guardedEnv.FREEFALL_CONFIRMATIONS).toBe('1')
  })

  it('builds native macOS freefall-client overlay args and resolves explicit binaries safely', () => {
    expect(buildNativeClientArgs('ws://127.0.0.1:41234/v1/session', 'drive', false)).toEqual([
      'connect',
      '--brain',
      'ws://127.0.0.1:41234/v1/session',
      '--mode',
      'drive',
      '--drive-consent',
      '--confirmations',
      'off',
      '--overlay',
    ])
    expect(buildNativeClientArgs('ws://127.0.0.1:41234/v1/session', 'guide', true)).toEqual([
      'connect',
      '--brain',
      'ws://127.0.0.1:41234/v1/session',
      '--mode',
      'guide',
      '--drive-consent',
      '--confirmations',
      'on',
      '--overlay',
    ])
    expect(resolveNativeClientBinary('/nonexistent/freefall-client')).toBeUndefined()
  })
})
