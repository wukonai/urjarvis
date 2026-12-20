import { Buffer } from 'node:buffer'
import { existsSync } from 'node:fs'
import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import AgentDefaultModelConfig from '@deepseek-ai/dsh-agent-default-model'
import type { SaveImageAttachment } from '@deepseek-ai/dsh-attachment'
import type { AttachmentId } from '@deepseek-ai/dsh-attachment/types'
import { brandString } from '@deepseek-ai/dsh-brand'
import LlmRuntime, { LlmAdapter, type GenerateOptions, type LlmModelInfo, type StreamChunk } from '@deepseek-ai/dsh-llm'
import { describe, expect, it } from 'vitest'
import {
  FridayService,
  type FridayEngineCallbacks,
  type FridayEngineClient,
  type FridayEngineLaunchConfig,
  type FridaySessionCapabilities,
} from '../src/index.ts'
import { FridayModelProxy, buildTinyTestPngDataUrl, readBoundedResponseText, resolveCustomChatCompletionsUrl } from '../src/model-proxy.ts'
import { resolveEngineSrcDir, resolveNativeClientBinary } from '../src/python-runtime.ts'
import { FRIDAY_CUSTOM_API_KEY, FRIDAY_SETTINGS_KEY, FridaySettingsStore } from '../src/settings-store.ts'
import type { FridayActResult, FridayExecutionMode, FridayObserveResult } from '../src/types.ts'
import { EmbeddedFreefallWsClient, buildEngineSpawnEnv, buildNativeClientArgs, resolveCoordinateSpaceForModel, type FridayCoordinateSpace } from '../src/ws-engine.ts'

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
  overlayTexts: string[] = []
  clearOverlayCount = 0
  customInstructionsLog: string[] = []
  confirmationsLog: boolean[] = []
  coordinateSpacesLog: FridayCoordinateSpace[] = []
  clearMemoryCount = 0
  confirmedReplies: Array<{ confirmId: string; approved: boolean }> = []
  stopCount = 0
  closed = false
  nextTaskId = 1
  emitActiveOnSend = true

  constructor(readonly callbacks: FridayEngineCallbacks) {}

  async start(initialMode: FridayExecutionMode): Promise<FridaySessionCapabilities> {
    this.mode = initialMode
    return { mode: this.mode, modes: ['dry-run', 'guide', 'drive'], killswitch: 'esc_x2' }
  }

  async sendText(text: string): Promise<void> {
    this.sentTexts.push(text)
    const id = this.nextTaskId++
    if (!this.emitActiveOnSend) return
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

  async showOverlayText(text: string): Promise<void> {
    this.overlayTexts.push(text)
  }

  async clearOverlay(): Promise<void> {
    this.clearOverlayCount += 1
  }

  async setCustomInstructions(text: string): Promise<void> {
    this.customInstructionsLog.push(text)
  }

  async setConfirmations(enabled: boolean): Promise<void> {
    this.confirmationsLog.push(enabled)
  }

  async setCoordinateSpace(space: FridayCoordinateSpace): Promise<void> {
    this.coordinateSpacesLog.push(space)
  }

  async clearMemory(): Promise<void> {
    this.clearMemoryCount += 1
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
    this.routerCalls += 1
    const userText = messages.at(-1)?.content ?? ''
    return this.routerResponder(userText)
  }
  routerCalls = 0
}

class CallbackCapturerTestFridayService extends TestFridayService {
  override createEngineClient(): FridayEngineClient {
    const callbacks: FridayEngineCallbacks = {
      onTaskUpdated: (update) => {
        Reflect.get(this, 'handleEngineTaskUpdated').call(this, update)
      },
      onActionOk: (taskId, verb) => {
        Reflect.get(this, 'handleEngineActionOk').call(this, taskId, verb)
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
    const service = new CallbackCapturerTestFridayService(ctx, { registerJarvisTools: false, useTextRouter: true })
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

    const service = new CallbackCapturerTestFridayService(ctx, { registerJarvisTools: false, useTextRouter: true })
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
    const service = new CallbackCapturerTestFridayService(ctx, { registerJarvisTools: false, useTextRouter: true })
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

  it('forwards wake-only replies to native overlay and clears overlay on 隐藏/stop', async () => {
    const ctx = new Context()
    const service = new CallbackCapturerTestFridayService(ctx, { registerJarvisTools: false, useTextRouter: false })
    await service.start()

    await service.submitText('你好星期五')
    expect(service.fakeEngine?.overlayTexts).toEqual(['我在，请直接说指令'])

    const clearSnap = await service.submitText('隐藏')
    expect(service.fakeEngine?.clearOverlayCount).toBe(1)
    expect(service.fakeEngine?.sentTexts).toEqual([])
    expect(clearSnap.entries.length).toBe(1)

    await service.stop()
    expect(service.fakeEngine?.clearOverlayCount).toBe(2)
  })

  it('answers self-identity questions locally without sending them to the engine', async () => {
    const ctx = new Context()
    const service = new CallbackCapturerTestFridayService(ctx, { registerJarvisTools: false, useTextRouter: false })
    await service.start()

    const snap = await service.submitText('你是什么模型？')
    expect(service.fakeEngine?.sentTexts).toEqual([])
    expect(service.fakeEngine?.overlayTexts).toEqual(['我是星期五（Friday），贾维斯的桌面助手'])
    expect(snap.entries.at(-1)).toMatchObject({
      status: 'done',
      route: 'chat',
      instant: true,
      reply: '我是星期五（Friday），贾维斯的桌面助手',
      elapsedMs: 0,
    })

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
    expect(directEnv.FREEFALL_LOG_SESSIONS).toBe('1')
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
      '--pointer-tolerance',
      'assistive',
      '--no-interrupt-planning',
      '--frontmost-elements',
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
      '--pointer-tolerance',
      'assistive',
      '--no-interrupt-planning',
      '--frontmost-elements',
      '--overlay',
    ])
    expect(resolveNativeClientBinary('/nonexistent/freefall-client')).toBeUndefined()
  })

  it('resolves embedded engine/src directory containing freefall/friday_server.py', () => {
    const dir = resolveEngineSrcDir()
    expect(dir).toBeDefined()
    expect(dir?.replaceAll('\\', '/')).toMatch(/\/engine\/src$/u)
    expect(existsSync(join(dir!, 'freefall', 'friday_server.py'))).toBe(true)
  })

  it('passes utterances directly to Freefall without blind Tier-2 text-router rewriting by default', async () => {
    const ctx = new Context()
    let transcript = '再滑动一下'
    ctx.provide('speechToText', {
      snapshot: () => ({
        selection: { providerId: 'urjarvis' },
        providers: [{ id: 'urjarvis', name: 'URJARVIS ASR', preparation: { phase: 'ready' } }],
      }),
      resolve: (input: { audio: Uint8Array; language?: string }) => input,
      transcribe: async () => ({ text: transcript, audioSeconds: 0.4, inferenceSeconds: 0.1 }),
    } as never)

    const service = new CallbackCapturerTestFridayService(ctx, { registerJarvisTools: false })
    service.routerResponder = () => {
      throw new Error('Tier-2 text router must not run when useTextRouter defaults to false')
    }
    await service.start()
    const audioBase64 = encodeCanonicalTestWav()

    await service.submitAudio({ audioBase64 }, new AbortController().signal)
    expect(service.fakeEngine?.sentTexts).toEqual(['再滑动一下'])

    transcript = '你好，星期五。'
    await service.submitAudio({ audioBase64 }, new AbortController().signal)
    expect(service.snapshot().entries.at(-1)).toMatchObject({ status: 'done', reply: '我在，请直接说指令' })

    await service.submitText('看看我现在屏幕上有什么')
    expect(service.fakeEngine?.sentTexts).toEqual(['再滑动一下', '看看我现在屏幕上有什么'])
    expect(service.routerCalls).toBe(0)

    await service.stop()
  })

  it('filters unwoken ambient speech via bystanderFilter without rewriting passed commands or interrupting active tasks', async () => {
    const ctx = new Context()
    let transcript = '关闭反重力软件，哎不要关闭，最小化反重力软件'
    ctx.provide('speechToText', {
      snapshot: () => ({
        selection: { providerId: 'urjarvis' },
        providers: [{ id: 'urjarvis', name: 'URJARVIS ASR', preparation: { phase: 'ready' } }],
      }),
      resolve: (input: { audio: Uint8Array; language?: string }) => input,
      transcribe: async () => ({ text: transcript, audioSeconds: 0.5, inferenceSeconds: 0.1 }),
    } as never)

    const service = new CallbackCapturerTestFridayService(ctx, { registerJarvisTools: false })
    service.routerResponder = (userText) => {
      if (userText.includes('朋友刚才把浏览器关掉了吗')) return '{"action":"ignore"}'
      if (userText.includes('甘露山') || userText.includes('好多去那儿')) return '{"action":"ignore"}'
      return '{"action":"pass","desktopCommand":"SHOULD NEVER REWRITE"}'
    }
    await service.start()
    const audioBase64 = encodeCanonicalTestWav()

    // Genuine command passes verbatim without rewriting even while running.
    await service.submitAudio({ audioBase64 }, new AbortController().signal)
    expect(service.fakeEngine?.sentTexts).toEqual(['关闭反重力软件，哎不要关闭，最小化反重力软件'])
    expect(service.routerCalls).toBe(1)

    // Room chatter longer than the short-noise cutoff reaches the Tier-2 bystander filter and is ignored
    // without interrupting the active task.
    transcript = '甘露山文创城搞的是私汤温泉度假酒店。'
    await service.submitAudio({ audioBase64 }, new AbortController().signal)
    expect(service.fakeEngine?.sentTexts).toEqual(['关闭反重力软件，哎不要关闭，最小化反重力软件'])
    expect(service.snapshot().entries.at(-1)).toMatchObject({ status: 'ignored', ignoreReason: 'bystander' })
    expect(service.snapshot().busy).toBe(true)
    expect(service.routerCalls).toBe(2)

    transcript = '好多去那儿过周末的。'
    await service.submitAudio({ audioBase64 }, new AbortController().signal)
    expect(service.fakeEngine?.sentTexts).toEqual(['关闭反重力软件，哎不要关闭，最小化反重力软件'])
    expect(service.routerCalls).toBe(3)

    // Unwoken speech mentioning UI terms but classified as bystander by Tier-2 filter is still ignored safely.
    transcript = '朋友刚才把浏览器关掉了吗'
    await service.submitAudio({ audioBase64 }, new AbortController().signal)
    expect(service.fakeEngine?.sentTexts).toEqual(['关闭反重力软件，哎不要关闭，最小化反重力软件'])
    expect(service.snapshot().entries.at(-1)).toMatchObject({ status: 'ignored', ignoreReason: 'bystander' })
    expect(service.routerCalls).toBe(4)

    // Wakeword-prefixed utterance bypasses both desktop-intent gate and bystander filter completely.
    transcript = '星期五，甘露山怎么样'
    await service.submitAudio({ audioBase64 }, new AbortController().signal)
    expect(service.fakeEngine?.sentTexts).toEqual([
      '关闭反重力软件，哎不要关闭，最小化反重力软件',
      '甘露山怎么样',
    ])
    expect(service.routerCalls).toBe(4)

    // Typed command in command pill also bypasses both gates.
    await service.submitText('甘露山怎么样')
    expect(service.fakeEngine?.sentTexts).toEqual([
      '关闭反重力软件，哎不要关闭，最小化反重力软件',
      '甘露山怎么样',
      '甘露山怎么样',
    ])
    expect(service.routerCalls).toBe(4)

    await service.stop()
  })

  it('sets lastError on submitAudio when speechToText is unavailable', async () => {
    const ctx = new Context()
    const service = new CallbackCapturerTestFridayService(ctx, { registerJarvisTools: false, useTextRouter: true })
    const ac = new AbortController()
    await expect(service.submitAudio({ audioBase64: encodeCanonicalTestWav() }, ac.signal)).rejects.toMatchObject({
      code: 'friday/speech-unavailable',
    })
    expect(service.snapshot().lastError).toBe('Speech-to-text service is unavailable')
  })

  it('ignores stale task updates, deduplicates rapid voice retries, preserves action progress, and notifies timeout', async () => {
    const ctx = new Context()
    let transcript = '去点一下并行开发A。'
    ctx.provide('speechToText', {
      snapshot: () => ({
        selection: { providerId: 'urjarvis' },
        providers: [{ id: 'urjarvis', name: 'URJARVIS ASR', preparation: { phase: 'ready' } }],
      }),
      resolve: (input: { audio: Uint8Array; language?: string }) => input,
      transcribe: async () => ({ text: transcript, audioSeconds: 0.4, inferenceSeconds: 0.1 }),
    } as never)

    const service = new CallbackCapturerTestFridayService(ctx, {
      registerJarvisTools: false,
      useTextRouter: false,
      bystanderFilter: false,
      taskTimeoutMs: 1200,
    })
    await service.start()

    const audioBase64 = encodeCanonicalTestWav()
    await service.submitAudio({ audioBase64 }, new AbortController().signal)
    expect(service.fakeEngine?.sentTexts).toEqual(['去点一下并行开发A。'])

    // Rapid voice retry naming the same core target must not cancel/restart the in-flight task
    transcript = '并行开发A。'
    await service.submitAudio({ audioBase64 }, new AbortController().signal)
    expect(service.fakeEngine?.sentTexts).toEqual(['去点一下并行开发A。'])
    expect(service.fakeEngine?.stopCount).toBe(0)

    // Action progress recorded on task 1 is preserved instead of overwritten as generic interrupted
    service.capturedCallbacks?.onActionOk?.(1, 'click')
    transcript = '去点一下并行开发G。'
    await service.submitAudio({ audioBase64 }, new AbortController().signal)
    expect(service.fakeEngine?.sentTexts).toEqual(['去点一下并行开发A。', '去点一下并行开发G。'])
    expect(service.snapshot().entries[0]).toMatchObject({
      status: 'done',
      reply: '已执行 1 步操作（随后切换至新指令）',
    })

    // Late stopped event for prior taskId <= minTaskId must never hijack/settle an unbound new task
    expect(service.snapshot().entries[1]?.status).toBe('running')
    service.fakeEngine!.emitActiveOnSend = false
    transcript = '打开计算器'
    await service.submitAudio({ audioBase64 }, new AbortController().signal)
    expect(service.snapshot().activeTaskId).toBeUndefined()
    service.capturedCallbacks?.onTaskUpdated?.({
      taskId: 2,
      title: 'old task',
      state: 'stopped',
      notes: ['stale stop'],
      origin: 'user',
    })
    expect(service.snapshot().entries.at(-1)?.status).toBe('running')

    // Timeout sends overlay notification in addition to settling the timed-out task
    await new Promise(resolve => setTimeout(resolve, 1300))
    expect(service.fakeEngine?.overlayTexts).toContain('任务执行超时，已停止')
    expect(service.snapshot().entries.at(-1)?.status).toBe('stopped')

    await service.stop()
  })
})

class StubLlmAdapter extends LlmAdapter {
  readonly calls: Array<{ provider: string; model: string }> = []

  constructor(private readonly catalogs: Readonly<Record<string, readonly LlmModelInfo[]>>) {
    super()
  }

  override providerInfo(provider: string) {
    return { id: provider, name: provider }
  }

  override async listModels(provider: string): Promise<readonly LlmModelInfo[]> {
    return this.catalogs[provider] ?? []
  }

  override async *stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    this.calls.push({ provider: options.provider, model: options.model })
    const text = `${options.provider}/${options.model}`
    yield { type: 'block-start', index: 0, blockType: 'text' }
    yield { type: 'text-delta', index: 0, text }
    yield { type: 'block-end', index: 0, block: { type: 'text', text } }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
}

describe('FridayModelProxy', () => {
  it('skips registered external-agent CLI wrapper provider and picks a registered vision model', async () => {
    const ctx = new Context()
    await ctx.plugin(LlmRuntime)
    await ctx.plugin(AgentDefaultModelConfig, { provider: 'external-agent', model: 'claude' })

    const adapter = new StubLlmAdapter({
      'external-agent': [{ provider: 'external-agent', id: 'claude', name: 'Claude Code', inputModalities: ['text'] }],
      'byok': [{ provider: 'byok', id: 'text-only', name: 'Text Only', inputModalities: ['text'] }],
      'urjarvis': [
        { provider: 'urjarvis', id: 'deepseek-flash', name: 'DeepSeek Flash', inputModalities: ['text'] },
        { provider: 'urjarvis', id: 'qwen4-35b', name: 'Qwen4 35B', inputModalities: ['text', 'image'] },
      ],
    })
    ctx.llm.registerAdapter(['external-agent', 'byok', 'urjarvis'], adapter)

    const proxy = new FridayModelProxy(ctx, { host: '127.0.0.1', port: 0 })
    const addr = await proxy.start()
    try {
      const response = await fetch(`${addr.v1Url}/chat/completions`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${addr.token}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          model: 'urjarvis:default',
          stream: false,
          messages: [{ role: 'user', content: 'ping' }],
        }),
      })
      expect(response.status).toBe(200)
      const body = await response.json() as { choices: Array<{ message: { content: string } }> }
      expect(body.choices[0]?.message.content).toBe('urjarvis/qwen4-35b')
      expect(adapter.calls).toEqual([{ provider: 'urjarvis', model: 'qwen4-35b' }])
    } finally {
      await proxy.stop()
      await ctx.fiber.dispose()
    }
  })

  it('upgrades a text-only agentDefaultModel to a vision-capable model when the request carries image_url', async () => {
    const ctx = new Context()
    await ctx.plugin(LlmRuntime)
    await ctx.plugin(AgentDefaultModelConfig, { provider: 'byok', model: 'text-only' })

    const adapter = new StubLlmAdapter({
      byok: [{ provider: 'byok', id: 'text-only', name: 'Text Only', inputModalities: ['text'] }],
      urjarvis: [{ provider: 'urjarvis', id: 'qwen4-35b', name: 'Qwen4 35B', inputModalities: ['text', 'image'] }],
    })
    ctx.llm.registerAdapter(['byok', 'urjarvis'], adapter)
    const attachmentsStub: Pick<NonNullable<Context['attachments']>, 'imageHostPath' | 'saveImages'> = {
      imageHostPath: () => undefined,
      saveImages: async (images: readonly SaveImageAttachment[]) => images.map((img, i) => ({
        attachmentId: brandString<AttachmentId>(`att-${i}`),
        mediaType: img.mediaType,
        width: 1,
        height: 1,
        bytes: img.data.byteLength,
      })),
    }
    ctx.provide('attachments', attachmentsStub as NonNullable<Context['attachments']>)

    const proxy = new FridayModelProxy(ctx, { host: '127.0.0.1', port: 0, cleanupTransientImages: false })
    const addr = await proxy.start()
    try {
      const tinyPngBase64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
      const response = await fetch(`${addr.v1Url}/chat/completions`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${addr.token}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          model: 'default',
          stream: false,
          messages: [{
            role: 'user',
            content: [
              { type: 'text', text: 'describe screen' },
              { type: 'image_url', image_url: { url: `data:image/png;base64,${tinyPngBase64}` } },
            ],
          }],
        }),
      })
      expect(response.status).toBe(200)
      expect(adapter.calls).toEqual([{ provider: 'urjarvis', model: 'qwen4-35b' }])
    } finally {
      await proxy.stop()
      await ctx.fiber.dispose()
    }
  })

  it('upgrades un-resolved urjarvis/urjarvis default placeholder to a real catalog vision model', async () => {
    const ctx = new Context()
    await ctx.plugin(LlmRuntime)
    await ctx.plugin(AgentDefaultModelConfig, { provider: 'urjarvis', model: 'urjarvis' })

    const adapter = new StubLlmAdapter({
      urjarvis: [
        { provider: 'urjarvis', id: 'text-only', name: 'Text Only', inputModalities: ['text'] },
        { provider: 'urjarvis', id: 'gpt-6.2-sol', name: 'GPT 6.2 Sol', inputModalities: ['text', 'image'] },
      ],
    })
    ctx.llm.registerAdapter(['urjarvis'], adapter)

    const proxy = new FridayModelProxy(ctx, { host: '127.0.0.1', port: 0 })
    const addr = await proxy.start()
    try {
      const response = await fetch(`${addr.v1Url}/chat/completions`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${addr.token}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          model: 'default',
          stream: false,
          messages: [{ role: 'user', content: 'ping' }],
        }),
      })
      expect(response.status).toBe(200)
      expect(adapter.calls).toEqual([{ provider: 'urjarvis', model: 'gpt-6.2-sol' }])
    } finally {
      await proxy.stop()
      await ctx.fiber.dispose()
    }
  })

  it('routes urjarvis thinking-off calls directly to upstream /v1/chat/completions with enable_thinking=false and streams SSE', async () => {
    const received: Array<{ url: string; auth: string | undefined; body: Record<string, unknown> }> = []
    const upstream = createServer((req, res) => {
      void (async () => {
        const chunks: Uint8Array[] = []
        for await (const chunk of req) {
          chunks.push(chunk instanceof Uint8Array ? chunk : Buffer.from(String(chunk)))
        }
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>
        received.push({
          url: req.url ?? '',
          auth: req.headers.authorization,
          body,
        })
        res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8' })
        res.write('data: {"id":"1","object":"chat.completion.chunk","created":1,"model":"qwen4-35b","choices":[{"index":0,"delta":{"content":"看到桌面了"},"finish_reason":null}]}\n\n')
        res.write('data: [DONE]\n\n')
        res.end()
      })()
    })
    await new Promise<void>((resolve) => {
      upstream.listen(0, '127.0.0.1', () => { resolve() })
    })
    const upstreamPort = (upstream.address() as AddressInfo).port

    const ctx = new Context()
    await ctx.plugin(LlmRuntime)
    const adapter = new StubLlmAdapter({
      urjarvis: [{ provider: 'urjarvis', id: 'qwen4-35b', name: 'Qwen4 35B', inputModalities: ['text', 'image'] }],
    })
    ctx.llm.registerAdapter(['urjarvis'], adapter)
    const accountStub: Pick<NonNullable<Context['urjarvisAccount']>, 'origin' | 'requestCredential'> = {
      origin: `http://127.0.0.1:${upstreamPort}`,
      requestCredential: async () => ({
        headers: { authorization: 'Bearer test-cn-session' },
        revoked: new AbortController().signal,
        reject: async () => {},
      }),
    }
    ctx.provide('urjarvisAccount', accountStub as NonNullable<Context['urjarvisAccount']>)

    const proxy = new FridayModelProxy(ctx, {
      host: '127.0.0.1',
      port: 0,
      resolveReasoningEffort: () => 'off',
    })
    const addr = await proxy.start()
    try {
      const response = await fetch(`${addr.v1Url}/chat/completions`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${addr.token}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          model: 'urjarvis:default',
          stream: true,
          messages: [{ role: 'user', content: 'ping' }],
        }),
      })
      expect(response.status).toBe(200)
      const sseText = await response.text()
      expect(sseText).toContain('看到桌面了')
      expect(adapter.calls).toEqual([])
      expect(received).toHaveLength(1)
      expect(received[0]?.url).toBe('/v1/chat/completions')
      expect(received[0]?.auth).toBe('Bearer test-cn-session')
      expect(received[0]?.body).toMatchObject({
        model: 'qwen4-35b',
        stream: true,
        reasoning_effort: 'none',
        chat_template_kwargs: { enable_thinking: false },
      })
    } finally {
      await proxy.stop()
      await ctx.fiber.dispose()
      await new Promise<void>((resolve) => {
        upstream.close(() => { resolve() })
      })
    }
  })

  it('generates a valid tiny test PNG data URL and normalizes OpenAI-compatible custom URLs', () => {
    const dataUrl = buildTinyTestPngDataUrl()
    expect(dataUrl.startsWith('data:image/png;base64,')).toBe(true)
    const bytes = Buffer.from(dataUrl.slice('data:image/png;base64,'.length), 'base64')
    expect(bytes.subarray(0, 8)).toEqual(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
    expect(bytes.toString('ascii', 12, 16)).toBe('IHDR')
    expect(bytes.readUInt32BE(16)).toBe(16)
    expect(bytes.readUInt32BE(20)).toBe(16)
    expect(bytes.toString('ascii')).toContain('IEND')

    expect(resolveCustomChatCompletionsUrl('https://api.example.com')).toBe('https://api.example.com/v1/chat/completions')
    expect(resolveCustomChatCompletionsUrl('https://api.wukonai.cn/v1/')).toBe('https://api.wukonai.cn/v1/chat/completions')
    expect(resolveCustomChatCompletionsUrl('http://127.0.0.1:8080/custom/v2/chat/completions')).toBe(
      'http://127.0.0.1:8080/custom/v2/chat/completions',
    )
  })

  it('routes independent provider/model and custom OpenAI-compatible API without modifying agentDefaultModel', async () => {
    const customCalls: Array<{ url: string; auth: string | undefined; model: unknown; stream: unknown }> = []
    const customServer = createServer((req, res) => {
      void (async () => {
        const chunks: Uint8Array[] = []
        for await (const chunk of req) {
          chunks.push(chunk instanceof Uint8Array ? chunk : Buffer.from(String(chunk)))
        }
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>
        customCalls.push({
          url: req.url ?? '',
          auth: req.headers.authorization,
          model: body.model,
          stream: body.stream,
        })
        if (body.stream === true) {
          res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8' })
          res.write('data: {"id":"c1","object":"chat.completion.chunk","created":1,"model":"my-vlm","choices":[{"index":0,"delta":{"content":"custom-stream"},"finish_reason":null}]}\n\n')
          res.write('data: [DONE]\n\n')
          res.end()
          return
        }
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({
          id: 'c1',
          object: 'chat.completion',
          choices: [{ index: 0, message: { role: 'assistant', content: 'Red square.' } }],
        }))
      })()
    })
    await new Promise<void>((resolve) => {
      customServer.listen(0, '127.0.0.1', () => { resolve() })
    })
    const customPort = (customServer.address() as AddressInfo).port

    const ctx = new Context()
    await ctx.plugin(LlmRuntime)
    await ctx.plugin(AgentDefaultModelConfig, { provider: 'urjarvis', model: 'qwen4-35b' })

    const adapter = new StubLlmAdapter({
      urjarvis: [
        { provider: 'urjarvis', id: 'qwen4-35b', name: 'Qwen4 35B', inputModalities: ['text', 'image'] },
        { provider: 'urjarvis', id: 'deepseek-flash', name: 'DeepSeek Flash', inputModalities: ['text', 'image'] },
      ],
      byok: [{ provider: 'byok', id: 'local-vlm', name: 'Local VLM', inputModalities: ['text', 'image'] }],
    })
    ctx.llm.registerAdapter(['urjarvis', 'byok'], adapter)

    let routeMode: 'provider' | 'custom' = 'provider'
    const proxy = new FridayModelProxy(ctx, {
      host: '127.0.0.1',
      port: 0,
      resolveRoute: () => (routeMode === 'provider'
        ? { kind: 'provider', provider: 'byok', model: 'local-vlm' }
        : {
          kind: 'custom',
          baseUrl: `http://127.0.0.1:${customPort}/v1`,
          apiKey: 'sk-custom-secret',
          model: 'my-vlm',
        }),
    })
    const addr = await proxy.start()
    try {
      // 1. Provider override bypasses agentDefaultModel (urjarvis/qwen4-35b)
      const providerResp = await fetch(`${addr.v1Url}/chat/completions`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${addr.token}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          model: 'urjarvis:default',
          stream: false,
          messages: [{ role: 'user', content: 'ping' }],
        }),
      })
      expect(providerResp.status).toBe(200)
      expect(adapter.calls).toEqual([{ provider: 'byok', model: 'local-vlm' }])
      expect(ctx.agentDefaultModel.currentSelection()).toEqual({ provider: 'urjarvis', model: 'qwen4-35b' })

      // 2. Custom OpenAI-compatible SSE forwarding with Bearer auth
      routeMode = 'custom'
      const customResp = await fetch(`${addr.v1Url}/chat/completions`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${addr.token}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          model: 'default',
          stream: true,
          messages: [{ role: 'user', content: 'ping' }],
        }),
      })
      expect(customResp.status).toBe(200)
      expect(await customResp.text()).toContain('custom-stream')
      expect(customCalls[0]).toMatchObject({
        url: '/v1/chat/completions',
        auth: 'Bearer sk-custom-secret',
        model: 'my-vlm',
        stream: true,
      })

      // 3. One-shot vision probe via testRoute()
      const probe = await proxy.testRoute(
        {
          kind: 'custom',
          baseUrl: `http://127.0.0.1:${customPort}/v1`,
          apiKey: 'sk-custom-secret',
          model: 'my-vlm',
        },
        'off',
        new AbortController().signal,
      )
      expect(probe.ok).toBe(true)
      expect(probe.resolvedModel).toBe('my-vlm')
      expect(probe.reply).toBe('Red square.')
    } finally {
      await proxy.stop()
      await ctx.fiber.dispose()
      await new Promise<void>((resolve) => {
        customServer.close(() => { resolve() })
      })
    }
  })
})

describe('FridaySettingsStore & FridayService settings RPCs', () => {
  it('persists non-secret grant record and isolated api-key record without ever exposing secret values', async () => {
    const records = new Map<string, unknown>()
    const ctx = new Context()
    const credsStub: Pick<NonNullable<Context['credentials']>, 'readRecord' | 'modifyRecord'> = {
      readRecord: async key => records.get(key) as never,
      modifyRecord: async (key, updater) => {
        const current = records.get(key) as never
        const next = await updater(current)
        if (next === undefined) records.delete(key)
        else records.set(key, next)
        return next
      },
    }
    ctx.provide('credentials', credsStub as NonNullable<Context['credentials']>)

    const store = new FridaySettingsStore(ctx)
    const saved = await store.save(
      {
        modelSource: 'custom',
        customBaseUrl: 'https://api.example.com/v1/',
        customModel: 'qwen-vl',
        customApiKey: 'sk-super-secret',
        speed: 'balanced',
        customInstructions: '  Always use concise Chinese replies.  ',
        listeningMode: 'wakeword',
        confirmations: true,
      },
      {
        modelSource: 'follow',
        provider: '',
        model: '',
        customBaseUrl: '',
        customModel: '',
        speed: 'fast',
        customInstructions: '',
        listeningMode: 'natural',
        confirmations: false,
      },
    )
    expect(saved.customApiKeyConfigured).toBe(true)
    expect(saved.settings.customBaseUrl).toBe('https://api.example.com/v1')
    expect(saved.settings.customInstructions).toBe('Always use concise Chinese replies.')
    expect(await store.readCustomApiKey()).toBe('sk-super-secret')
    expect(JSON.stringify(records.get(FRIDAY_SETTINGS_KEY))).not.toContain(
      'sk-super-secret',
    )
    expect(records.get(FRIDAY_CUSTOM_API_KEY)).toEqual({
      kind: 'api-key',
      key: 'sk-super-secret',
    })

    // Clearing via empty string removes key cleanly
    const cleared = await store.save({ customApiKey: '' }, saved.settings)
    expect(cleared.customApiKeyConfigured).toBe(false)
    expect(await store.readCustomApiKey()).toBe('')
  })

  it('pushes live instructions/confirmations/memory reset and lists eligible vision models', async () => {
    const ctx = new Context()
    await ctx.plugin(LlmRuntime)
    const adapter = new StubLlmAdapter({
      'external-agent': [{ provider: 'external-agent', id: 'codex', name: 'Codex', inputModalities: ['text'] }],
      'urjarvis': [
        { provider: 'urjarvis', id: 'deepseek-flash', name: 'DeepSeek Flash', inputModalities: ['text', 'image'] },
        { provider: 'urjarvis', id: 'grok-4.7', name: 'Grok 4.7', inputModalities: ['text'] },
      ],
    })
    ctx.llm.registerAdapter(['external-agent', 'urjarvis'], adapter)

    const service = new CallbackCapturerTestFridayService(ctx, { registerJarvisTools: false })
    await service.start()

    const available = await service.listAvailableModels()
    expect(available).toEqual([
      {
        provider: 'urjarvis',
        providerName: 'urjarvis',
        model: 'deepseek-flash',
        label: 'DeepSeek Flash',
        supportsVision: true,
      },
      {
        provider: 'urjarvis',
        providerName: 'urjarvis',
        model: 'grok-4.7',
        label: 'Grok 4.7',
        supportsVision: false,
      },
    ])

    const updated = await service.updateSettings({
      modelSource: 'provider',
      provider: 'urjarvis',
      model: 'deepseek-flash',
      speed: 'fast',
      customInstructions: 'Prefer shortcuts',
      confirmations: true,
      listeningMode: 'wakeword',
    })
    expect(updated.effectiveModelLabel).toBe('urjarvis/deepseek-flash')
    expect(service.fakeEngine?.customInstructionsLog).toEqual(['Prefer shortcuts'])
    expect(service.fakeEngine?.confirmationsLog).toEqual([true])
    expect(service.fakeEngine?.coordinateSpacesLog).toContain('norm1000')
    expect(service.snapshot().listeningMode).toBe('wakeword')

    await service.updateSettings({
      modelSource: 'provider',
      provider: 'openai',
      model: 'gpt-4o',
    })
    expect(service.fakeEngine?.coordinateSpacesLog.at(-1)).toBe('pixels')

    await service.resetMemory()
    expect(service.fakeEngine?.clearMemoryCount).toBe(1)
    expect(service.fakeEngine?.clearOverlayCount).toBeGreaterThanOrEqual(1)

    await service.stop()
    await ctx.fiber.dispose()
  })

  it('resolves model coordinate spaces and passes FREEFALL_COORDINATE_SPACE into engine spawn env', () => {
    expect(resolveCoordinateSpaceForModel('urjarvis/deepseek-flash')).toBe('norm1000')
    expect(resolveCoordinateSpaceForModel('deepseek-flash')).toBe('norm1000')
    expect(resolveCoordinateSpaceForModel('qwen3-vl:8b')).toBe('norm1000')
    expect(resolveCoordinateSpaceForModel('gemini-2.5-flash')).toBe('norm1000')
    expect(resolveCoordinateSpaceForModel('gpt-4o')).toBe('pixels')
    expect(resolveCoordinateSpaceForModel('qwen2.5-vl-7b')).toBe('pixels')

    const env = buildEngineSpawnEnv(
      {
        pythonBin: '/usr/bin/python3',
        engineSrcDir: '/tmp/engine/src',
        v1Url: 'http://127.0.0.1:9999/v1',
        token: 'tok',
        maxEdge: 1024,
        jpegQuality: 60,
        reasoningEffort: 'off',
        confirmations: false,
        dataDir: '/tmp/data',
        runsDir: '/tmp/runs',
        platform: 'macos',
        coordinateSpace: 'norm1000',
      },
      'owner-tok',
      {},
    )
    expect(env.FREEFALL_COORDINATE_SPACE).toBe('norm1000')
  })
})

describe('Friday host hardening', () => {
  it('streams bounded router/proxy responses and cancels at the exact byte limit', async () => {
    expect(await readBoundedResponseText(new Response('abcdef'), 6, 'too large')).toBe('abcdef')
    await expect(readBoundedResponseText(new Response('abc'), 2, 'too large')).rejects.toThrow('too large')

    let cancelled = false
    const oversized = new ReadableStream<Uint8Array>({
      pull(controller) {
        controller.enqueue(new Uint8Array([1, 2, 3, 4, 5]))
      },
      cancel() {
        cancelled = true
      },
    })
    await expect(readBoundedResponseText(new Response(oversized), 8, 'router too large')).rejects.toThrow('router too large')
    expect(cancelled).toBe(true)
  })

  it('exposes engine timeout and proxy response limits through validated Config defaults and overrides', () => {
    const defaults = FridayService.Config({})
    expect(defaults.maxProxyResponseBytes).toBe(16 * 1024 * 1024)
    expect(defaults.engineRequestTimeoutMs).toBe(20_000)
    expect(defaults.engineStartTimeoutMs).toBe(20_000)
    expect(defaults.engineNativeStartTimeoutMs).toBe(25_000)
    expect(defaults.engineReadyTimeoutMs).toBe(15_000)
    expect(defaults.engineStopTimeoutMs).toBe(5_000)
    expect(defaults.engineActTimeoutMs).toBe(90_000)

    const overridden = FridayService.Config({
      maxProxyResponseBytes: 4096,
      engineRequestTimeoutMs: 1200,
      engineReadyTimeoutMs: 900,
    })
    expect(overridden.maxProxyResponseBytes).toBe(4096)
    expect(overridden.engineRequestTimeoutMs).toBe(1200)
    expect(overridden.engineReadyTimeoutMs).toBe(900)
  })

  it('rejects non-loopback ready endpoints immediately instead of waiting for the ready timeout', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'urjarvis-friday-ready-'))
    const script = join(dir, 'fake-python.sh')
    await writeFile(script, '#!/bin/sh\necho \'{"ready":true,"ws_url":"ws://evil.example:9/v1/session","control_url":"ws://evil.example:9/v1/control"}\'\nsleep 30\n', { encoding: 'utf8' })
    await chmod(script, 0o755)
    const client = new EmbeddedFreefallWsClient({
      pythonBin: script,
      engineSrcDir: dir,
      v1Url: 'http://127.0.0.1:1/v1',
      token: 'test-token',
      maxEdge: 1024,
      jpegQuality: 60,
      reasoningEffort: 'off',
      confirmations: false,
      dataDir: '',
      runsDir: '',
      platform: 'linux',
    }, {}, { readyTimeoutMs: 10_000 })
    const startedAt = Date.now()
    try {
      await expect(client.start('drive')).rejects.toThrow('non-loopback')
      expect(Date.now() - startedAt).toBeLessThan(5_000)
    } finally {
      await client.close()
      await rm(dir, { recursive: true, force: true })
    }
  })
})
