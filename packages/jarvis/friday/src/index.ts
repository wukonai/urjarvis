/**
 * `@urjarvis/dsh-friday` — Unified URJARVIS (贾维斯) Friday Host service:
 * embedded Freefall MIT engine over native owner-authenticated WebSocket (zero MCP),
 * three-tier open-mic voice router, SafetyGate modal confirmation bridge,
 * and native Jarvis conversation tools (`friday_*`).
 *
 * @module @urjarvis/dsh-friday
 */

import { Buffer } from 'node:buffer'
import { randomUUID } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { Service, type Context } from '@deepseek-ai/cordis'
import { Remote, RemoteError, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import z from '@deepseek-ai/schemastery'
import type {} from '@deepseek-ai/dsh-experimental-speech-to-text'
import { registerJarvisFridayTools, type FridayToolBackend } from './jarvis-tools.ts'
import { FridayModelProxy, type FridayProxyAddress, type FridayReasoningEffort } from './model-proxy.ts'
import { resolveEngineSrcDir, resolveNativeClientBinary, resolvePythonExecutable } from './python-runtime.ts'
import type {
  FridayActResult,
  FridayAudioInput,
  FridayEntry,
  FridayExecutionMode,
  FridayListeningMode,
  FridayObserveResult,
  FridayPendingConfirm,
  FridayRoute,
  FridayView,
} from './types.ts'
import {
  buildRouterMessages,
  cleanTranscript,
  fallbackRouteDecision,
  formatFridayReply,
  parseRouterDecision,
  precheckUtterance,
  type Tier2RouteDecision,
} from './utterance-router.ts'
import {
  EmbeddedFreefallWsClient,
  type FridayConfirmRequest,
  type FridayEngineClient,
  type FridayEngineLaunchConfig,
  type FridayEnginePlatform,
  type FridayTaskUpdate,
} from './ws-engine.ts'

export type * from './types.ts'
export type { FridayProxyAddress, FridayReasoningEffort } from './model-proxy.ts'
export type {
  FridayConfirmRequest,
  FridayEngineCallbacks,
  FridayEngineClient,
  FridayEngineLaunchConfig,
  FridayEnginePlatform,
  FridaySessionCapabilities,
  FridayTaskUpdate,
} from './ws-engine.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Unified Friday desktop companion and embedded Freefall engine service. */
    urjarvisFriday: FridayService
  }
}

/** Validated runtime configuration for {@link FridayService}. */
export interface Config {
  /** Default execution mode on startup (`drive` operates OS input through SafetyGate; `guide` answers without acting). */
  readonly defaultMode: FridayExecutionMode
  /** Default microphone filtering mode (`natural` or `wakeword`). */
  readonly defaultListeningMode: FridayListeningMode
  /** Explicit Python 3.11+ interpreter path; empty triggers automatic runtime discovery. */
  readonly pythonBin: string
  /** Explicit compiled native `freefall-client` binary path; empty triggers automatic discovery. */
  readonly nativeClientBin: string
  /** Prefer the compiled native `freefall-client --overlay` client over Python `local_io` when available. */
  readonly useNativeClient: boolean
  /** Max captured long edge in pixels sent to Freefall vision (`320`–`2560`, default `1024`). */
  readonly maxEdge: number
  /** JPEG compression quality (`20`–`95`, default `60`). */
  readonly jpegQuality: number
  /** Reasoning effort forwarded through {@link FridayModelProxy} (`off` by default for low latency). */
  readonly reasoningEffort: FridayReasoningEffort
  /** Require interactive SafetyGate confirmations before mutating actions (`false` executes directly; `Esc × 2` remains active). */
  readonly confirmations: boolean
  /** Loopback bind host for {@link FridayModelProxy} (`127.0.0.1`). */
  readonly proxyHost: string
  /** Loopback port for {@link FridayModelProxy} (`0` picks an ephemeral port). */
  readonly proxyPort: number
  /** Max HTTP body size accepted by {@link FridayModelProxy} in bytes. */
  readonly maxProxyBodyBytes: number
  /** Optional fallback provider when `agentDefaultModel` is unset. */
  readonly fallbackProvider: string
  /** Optional fallback model id when `agentDefaultModel` is unset. */
  readonly fallbackModel: string
  /** Delete transient proxy-admitted screenshot attachments once each model turn ends. */
  readonly cleanupTransientImages: boolean
  /** Freefall data directory override (`$DSH_HOME/friday/data` when empty). */
  readonly dataDir: string
  /** Freefall runs directory override (`$DSH_HOME/friday/runs` when empty). */
  readonly runsDir: string
  /** Register native `friday_*` desktop control tools inside Jarvis sessions. */
  readonly registerJarvisTools: boolean
  /** Maximum decoded WAV payload bytes admitted by `submitAudio`. */
  readonly maxAudioBytes: number
  /** Maximum recording duration in seconds admitted by `submitAudio`. */
  readonly maxDurationSeconds: number
  /** Maximum feed entries retained in memory. */
  readonly maxEntries: number
  /** Maximum wall-clock time in milliseconds to wait for one active Freefall task. */
  readonly taskTimeoutMs: number
  /** Milliseconds to hold an unfinished spoken prefix before offering manual confirmation. */
  readonly fragmentHoldMs: number
  /** Milliseconds an explicit wake word stays open for follow-up utterances. */
  readonly wakeWindowMs: number
  /** Timeout in milliseconds for the lightweight Tier-2 LLM intent router. */
  readonly routerTimeoutMs: number
}

const ConfigSchema: z<Partial<Config>, Config> = z.object({
  defaultMode: z.union([z.const('drive'), z.const('guide'), z.const('dry-run')]).default('drive'),
  defaultListeningMode: z.union([z.const('natural'), z.const('wakeword')]).default('natural'),
  pythonBin: z.string().default(''),
  nativeClientBin: z.string().default(''),
  useNativeClient: z.boolean().default(true),
  maxEdge: z.number().step(1).min(320).max(2560).default(1024),
  jpegQuality: z.number().step(1).min(20).max(95).default(60),
  reasoningEffort: z.union([
    z.const('off'),
    z.const('minimal'),
    z.const('low'),
    z.const('medium'),
    z.const('high'),
    z.const('inherit'),
  ]).default('off'),
  confirmations: z.boolean().default(false),
  proxyHost: z.string().default('127.0.0.1'),
  proxyPort: z.number().step(1).min(0).max(65535).default(0),
  maxProxyBodyBytes: z.number().step(1024).min(1024).max(100 * 1024 * 1024).default(20 * 1024 * 1024),
  fallbackProvider: z.string().default(''),
  fallbackModel: z.string().default(''),
  cleanupTransientImages: z.boolean().default(true),
  dataDir: z.string().default(''),
  runsDir: z.string().default(''),
  registerJarvisTools: z.boolean().default(true),
  maxAudioBytes: z.number().step(1).min(46).default(4 * 1024 * 1024),
  maxDurationSeconds: z.number().min(1).max(180).default(60),
  maxEntries: z.number().step(1).min(5).max(200).default(40),
  taskTimeoutMs: z.number().step(1).min(1000).max(300_000).default(90_000),
  fragmentHoldMs: z.number().step(1).min(0).max(10_000).default(2500),
  wakeWindowMs: z.number().step(1).min(0).max(120_000).default(20_000),
  routerTimeoutMs: z.number().step(1).min(500).max(30_000).default(6000),
})

const TERMINAL_FAILED_STATES = new Set(['error', 'max_turns', 'timeout', 'stuck'])
const TERMINAL_STATES = new Set(['done', 'asked', 'stopped', ...TERMINAL_FAILED_STATES])

interface PendingFragment {
  readonly text: string
  readonly sttMs: number
  readonly expiresAt: number
  readonly timer: ReturnType<typeof setTimeout>
}

interface ActiveTaskTracker {
  readonly entryId: string
  readonly startedAt: number
  readonly waiters: Set<() => void>
  readonly timeoutTimer: ReturnType<typeof setTimeout>
  taskId?: number
  latestReply?: string
  engineError?: string
}

function resolvePlatformToken(): FridayEnginePlatform {
  if (process.platform === 'win32') return 'windows'
  if (process.platform === 'linux') return 'linux'
  return 'macos'
}

function parseCanonicalWaveDurationSeconds(audio: Uint8Array, maxDurationSeconds: number): number {
  const data = Buffer.from(audio.buffer, audio.byteOffset, audio.byteLength)
  if (
    data.length < 46
    || data.toString('ascii', 0, 4) !== 'RIFF'
    || data.toString('ascii', 8, 12) !== 'WAVE'
    || data.toString('ascii', 12, 16) !== 'fmt '
    || data.readUInt32LE(16) !== 16
    || data.readUInt16LE(20) !== 1
    || data.readUInt16LE(22) !== 1
    || data.readUInt32LE(24) !== 16000
    || data.readUInt32LE(28) !== 32000
    || data.readUInt16LE(32) !== 2
    || data.readUInt16LE(34) !== 16
    || data.toString('ascii', 36, 40) !== 'data'
    || data.readUInt32LE(4) !== data.length - 8
    || data.readUInt32LE(40) !== data.length - 44
    || (data.length - 44) % 2 !== 0
  ) {
    throw new Error('Audio must be a canonical 16 kHz mono PCM16 WAV recording')
  }
  const seconds = (data.length - 44) / 32000
  if (seconds > maxDurationSeconds) {
    throw new Error(`Audio exceeds ${maxDurationSeconds} seconds`)
  }
  return seconds
}

function extractCompletionContent(payload: unknown): string {
  if (typeof payload !== 'object' || payload === null) {
    throw new Error('Router returned an empty payload')
  }
  const choices: unknown = Reflect.get(payload, 'choices')
  if (!Array.isArray(choices) || choices.length === 0) {
    throw new Error('Router response missing choices')
  }
  const first: unknown = choices[0]
  if (typeof first !== 'object' || first === null) {
    throw new Error('Router choice is invalid')
  }
  const message: unknown = Reflect.get(first, 'message')
  if (typeof message !== 'object' || message === null) {
    throw new Error('Router response missing message')
  }
  const content: unknown = Reflect.get(message, 'content')
  if (typeof content !== 'string' || content.trim().length === 0) {
    throw new Error('Router returned empty content')
  }
  return content.trim()
}

function resolveStateDir(configured: string, leaf: string): string {
  if (configured.trim().length > 0) return configured.trim()
  const base = process.env.DSH_HOME?.trim()
  const target = base ? join(base, 'friday', leaf) : ''
  if (target) {
    mkdirSync(target, { recursive: true, mode: 0o700 })
  }
  return target
}

/**
 * Unified Cordis Host service (`ctx.urjarvisFriday`) powering the Skydive Friday desktop companion
 * and native `friday_*` Jarvis tools over Freefall's owner-authenticated WebSocket protocol.
 */
export class FridayService extends TypertRemoteService implements FridayToolBackend {
  static inject: readonly string[] = []
  static Config: z<Partial<Config>, Config> = ConfigSchema

  private readonly config: Config
  private readonly watchers = new Set<() => void>()
  private readonly proxy: FridayModelProxy
  private proxyAddress: FridayProxyAddress | undefined
  private proxyStartPromise: Promise<FridayProxyAddress> | undefined
  private active = false
  private engine: FridayEngineClient | undefined
  private engineGeneration = 0
  private engineLabel = 'Idle'
  private listeningMode: FridayListeningMode
  private executionMode: FridayExecutionMode
  private availableModes: readonly FridayExecutionMode[] = ['dry-run', 'guide', 'drive']
  private killswitch: string | null = null
  private activeTask: ActiveTaskTracker | undefined
  private pendingConfirm: FridayPendingConfirm | undefined
  private routerAbort: AbortController | undefined
  private lastTurnAt: number | undefined
  private wakeActiveUntil: number | undefined
  private pendingFragment: PendingFragment | undefined
  private lastError: string | undefined
  private entries: FridayEntry[] = []

  constructor(ctx: Context, config: Partial<Config> = {}) {
    super(ctx, 'urjarvisFriday')
    this.config = ConfigSchema(config)
    this.executionMode = this.config.defaultMode
    this.listeningMode = this.config.defaultListeningMode
    this.proxy = new FridayModelProxy(ctx, {
      host: this.config.proxyHost,
      port: this.config.proxyPort,
      maxBodyBytes: this.config.maxProxyBodyBytes,
      ...this.config.fallbackProvider ? { fallbackProvider: this.config.fallbackProvider } : {},
      ...this.config.fallbackModel ? { fallbackModel: this.config.fallbackModel } : {},
      cleanupTransientImages: this.config.cleanupTransientImages,
      resolveReasoningEffort: () => this.config.reasoningEffort,
    })
  }

  /** Start the loopback model proxy, register optional Jarvis tools, and manage teardown. */
  protected *[Service.init](): Generator<() => Promise<void>, void, void> {
    if (this.ctx.get('llm') !== undefined || this.ctx.get('speechToText') !== undefined) {
      void this.ensureProxyStarted().catch((error: unknown) => {
        this.lastError = error instanceof Error ? error.message : String(error)
      })
    }
    const disposeTools = this.config.registerJarvisTools
      ? registerJarvisFridayTools(this.ctx, this)
      : () => {}

    yield async () => {
      disposeTools()
      await this.disposeFriday()
      await this.proxy.stop()
      this.proxyAddress = undefined
      this.proxyStartPromise = undefined
    }
  }

  /**
   * Return listening proxy coordinates if already started (useful for diagnostics).
   * @returns loopback proxy address metadata, or `undefined` if not running.
   */
  proxyInfo(): FridayProxyAddress | undefined {
    return this.proxyAddress ?? this.proxy.address()
  }

  /** Resolve launch coordinates for the embedded engine, or `undefined` if Python/engine is unavailable. */
  protected resolveLaunchConfig(proxy: FridayProxyAddress): FridayEngineLaunchConfig | undefined {
    const pythonBin = resolvePythonExecutable(this.config.pythonBin)
    const engineSrcDir = resolveEngineSrcDir()
    if (pythonBin === undefined || engineSrcDir === undefined) {
      return undefined
    }
    const nativeClientBin = this.config.useNativeClient
      ? resolveNativeClientBinary(this.config.nativeClientBin)
      : undefined
    return {
      pythonBin,
      engineSrcDir,
      v1Url: proxy.v1Url,
      token: proxy.token,
      maxEdge: this.config.maxEdge,
      jpegQuality: this.config.jpegQuality,
      reasoningEffort: this.config.reasoningEffort,
      confirmations: this.config.confirmations,
      dataDir: resolveStateDir(this.config.dataDir, 'data'),
      runsDir: resolveStateDir(this.config.runsDir, 'runs'),
      platform: resolvePlatformToken(),
      ...nativeClientBin === undefined ? {} : { nativeClientBin },
    }
  }

  /** Create the native WebSocket engine client (overridden in unit tests). */
  protected createEngineClient(launch: FridayEngineLaunchConfig): FridayEngineClient {
    return new EmbeddedFreefallWsClient(launch, {
      onTaskUpdated: (update) => { this.handleEngineTaskUpdated(update) },
      onConfirmRequest: (req) => { this.handleEngineConfirmRequest(req) },
      onSay: (text) => { this.handleEngineText('say', text) },
      onAnswer: (text) => { this.handleEngineText('answer', text) },
      onLabel: (label) => { this.handleEngineLabel(label) },
      onModeChanged: (caps) => {
        this.executionMode = caps.mode
        this.availableModes = caps.modes
        this.killswitch = caps.killswitch
        this.notify()
      },
      onError: (code, message) => { this.handleEngineError(code, message) },
      onClosed: (reason) => { this.handleEngineClosed(reason) },
    })
  }

  /** Whether a lightweight Tier-2 LLM router is available (overridden in unit tests). */
  protected hasRouterBackend(): boolean {
    return this.ctx.get('llm') !== undefined || this.proxyInfo() !== undefined
  }

  /** Execute one ~0.4s `reasoning: none` Tier-2 routing + chat call (overridden in unit tests). */
  protected async runRouterCompletion(
    messages: readonly { readonly role: 'system' | 'user'; readonly content: string }[],
    signal: AbortSignal,
  ): Promise<string> {
    const proxy = await this.ensureProxyStarted()
    const response = await fetch(`${proxy.v1Url}/chat/completions`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${proxy.token}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        model: 'default',
        stream: false,
        reasoning_effort: 'none',
        max_tokens: 256,
        temperature: 0.1,
        messages,
      }),
      signal,
    })
    const payload: unknown = await response.json()
    if (!response.ok) {
      throw new Error(`Friday router HTTP ${response.status}`)
    }
    return extractCompletionContent(payload)
  }

  private async ensureProxyStarted(): Promise<FridayProxyAddress> {
    if (this.proxyAddress !== undefined) return this.proxyAddress
    this.proxyStartPromise ??= this.proxy.start().then((addr) => {
      this.proxyAddress = addr
      return addr
    })
    return await this.proxyStartPromise
  }

  private hasEngineRuntime(): boolean {
    return resolvePythonExecutable(this.config.pythonBin) !== undefined
      && resolveEngineSrcDir() !== undefined
  }

  private notify(): void {
    for (const wake of this.watchers) wake()
  }

  private clearPendingFragment(): void {
    if (this.pendingFragment === undefined) return
    clearTimeout(this.pendingFragment.timer)
    this.pendingFragment = undefined
  }

  private buildSnapshot(): FridayView {
    const speech = this.ctx.get('speechToText')
    let speechReady = false
    let speechProvider: string | undefined
    if (speech !== undefined) {
      const snap = speech.snapshot()
      const selected = snap.providers.find(p => p.id === snap.selection.providerId)
      const phase = selected?.preparation.phase
      speechReady = selected !== undefined && (phase === 'ready' || phase === 'standby' || phase === 'waking')
      speechProvider = selected?.name
    }

    const now = Date.now()
    const wakeUntil = this.wakeActiveUntil !== undefined && now <= this.wakeActiveUntil
      ? this.wakeActiveUntil
      : undefined
    const pendingText = this.pendingFragment !== undefined && now <= this.pendingFragment.expiresAt
      ? this.pendingFragment.text
      : undefined

    return {
      active: this.active,
      busy: this.activeTask !== undefined || this.routerAbort !== undefined,
      engineLabel: this.engineLabel,
      listeningMode: this.listeningMode,
      executionMode: this.executionMode,
      availableModes: this.availableModes,
      killswitch: this.killswitch,
      engineReady: this.hasEngineRuntime(),
      speechReady,
      ...speechProvider === undefined ? {} : { speechProvider },
      ...this.activeTask?.taskId === undefined ? {} : { activeTaskId: this.activeTask.taskId },
      ...this.pendingConfirm === undefined ? {} : { pendingConfirm: this.pendingConfirm },
      ...wakeUntil === undefined ? {} : { wakeActiveUntil: wakeUntil },
      ...pendingText === undefined ? {} : { pendingFragment: pendingText },
      ...this.lastError === undefined ? {} : { lastError: this.lastError },
      entries: [...this.entries],
    }
  }

  private pushEntry(entry: FridayEntry): void {
    this.entries = [...this.entries, entry]
    if (this.entries.length > this.config.maxEntries) {
      const overflow = this.entries.length - this.config.maxEntries
      let dropped = 0
      this.entries = this.entries.filter((item) => {
        if (dropped < overflow && item.id !== this.activeTask?.entryId) {
          dropped += 1
          return false
        }
        return true
      })
    }
  }

  private updateEntry(id: string, patch: Partial<FridayEntry>): void {
    this.entries = this.entries.map(item => (item.id === id ? { ...item, ...patch, updatedAt: Date.now() } : item))
  }

  private prepareEntryForRetry(id: string): void {
    this.entries = this.entries.map((item) => {
      if (item.id !== id) return item
      const { error: _error, ignoreReason: _reason, reply: _reply, ...base } = item
      return {
        ...base,
        status: 'running',
        mode: this.executionMode,
        notes: [],
        updatedAt: Date.now(),
      }
    })
  }

  /**
   * Return the current read-only Friday companion state snapshot.
   * @returns current UI view snapshot.
   */
  @Remote
  snapshot(): FridayView {
    return this.buildSnapshot()
  }

  /**
   * Stream live Friday state snapshots on every entry, label, mode, or confirmation update.
   * @param signal - abort signal that terminates the watcher stream.
   * @returns async iterable yielding updated state views.
   */
  @Remote({ name: 'watch', mode: 'stream' })
  async *watch(signal: AbortSignal): AsyncIterable<FridayView> {
    const state = { dirty: false }
    let wake: (() => void) | undefined
    const trigger = (): void => {
      state.dirty = true
      const fn = wake
      wake = undefined
      fn?.()
    }
    const isAborted = (): boolean => signal.aborted
    this.watchers.add(trigger)
    signal.addEventListener('abort', trigger, { once: true })

    try {
      yield this.buildSnapshot()
      while (!isAborted()) {
        if (!state.dirty) {
          await new Promise<void>((resolve) => { wake = resolve })
        }
        if (isAborted()) break
        state.dirty = false
        yield this.buildSnapshot()
      }
    } finally {
      this.watchers.delete(trigger)
      signal.removeEventListener('abort', trigger)
    }
  }

  /**
   * Activate Friday mode and start the embedded WebSocket engine in the user's currently selected
   * mode (`drive` by default; never silently resets pre-selected modes).
   * @returns updated active Friday snapshot.
   */
  @Remote
  async start(): Promise<FridayView> {
    if (this.active && this.engine !== undefined) {
      return this.buildSnapshot()
    }
    const engine = await this.ensureEngineStarted()
    void engine
    this.active = true
    this.engineLabel = 'Listening'
    this.lastError = undefined
    this.notify()
    return this.buildSnapshot()
  }

  /**
   * Deactivate Friday companion mode, cancel active tasks, and shut down the embedded WebSocket engine.
   * @returns updated inactive Friday snapshot.
   */
  @Remote
  async stop(): Promise<FridayView> {
    await this.disposeFriday()
    this.notify()
    return this.buildSnapshot()
  }

  /**
   * Switch Friday execution mode (`'drive'`, `'guide'`, or `'dry-run'`).
   * Preserved across subsequent `start()` calls.
   * @param mode - target execution mode.
   * @returns updated Friday snapshot.
   */
  @Remote
  async setMode(mode: FridayExecutionMode): Promise<FridayView> {
    this.executionMode = mode
    this.pendingConfirm = undefined
    if (this.engine !== undefined) {
      if (this.activeTask !== undefined || this.routerAbort !== undefined) {
        await this.cancelActiveTask('已切换模式')
      }
      try {
        const caps = await this.engine.setMode(mode)
        this.executionMode = caps.mode
        this.availableModes = caps.modes
        this.killswitch = caps.killswitch
        this.lastError = undefined
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error)
        this.lastError = reason
        this.notify()
        throw new RemoteError('friday/mode-unavailable', reason, { reason })
      }
    }
    this.notify()
    return this.buildSnapshot()
  }

  /**
   * Switch open-microphone filtering between `'natural'` (intelligent follow-along) and `'wakeword'`.
   * @param mode - target listening filter mode.
   * @returns updated Friday snapshot.
   */
  @Remote
  setListeningMode(mode: FridayListeningMode): FridayView {
    this.listeningMode = mode
    if (mode === 'natural') this.wakeActiveUntil = undefined
    this.notify()
    return this.buildSnapshot()
  }

  /**
   * Interrupt any active Friday routing or screen task immediately.
   * @returns updated Friday snapshot.
   */
  @Remote
  async stopTask(): Promise<FridayView> {
    this.clearPendingFragment()
    await this.cancelActiveTask('已停止当前任务')
    this.notify()
    return this.buildSnapshot()
  }

  /**
   * Answer a pending SafetyGate `confirm.request` modal (`allow` / `deny`) over WebSocket.
   * @param confirmId - identifier of the active confirmation prompt.
   * @param approved - `true` to approve execution, `false` to block it.
   * @returns updated Friday snapshot.
   */
  @Remote
  async replyConfirm(confirmId: string, approved: boolean): Promise<FridayView> {
    if (this.pendingConfirm === undefined || this.pendingConfirm.confirmId !== confirmId || this.engine === undefined) {
      throw new RemoteError('friday/confirm-unavailable', 'No matching SafetyGate confirmation prompt is active', {})
    }
    this.pendingConfirm = undefined
    await this.engine.replyConfirm(confirmId, approved)
    this.notify()
    return this.buildSnapshot()
  }

  /**
   * Transcribe one 16 kHz mono WAV utterance, apply Tier-1 & Tier-2 routing, and execute.
   * @param input - canonical base64 WAV payload and optional language hint.
   * @param signal - request cancellation signal.
   * @returns updated Friday snapshot.
   */
  @Remote
  async submitAudio(input: FridayAudioInput, signal: AbortSignal): Promise<FridayView> {
    signal.throwIfAborted()
    const speech = this.ctx.get('speechToText')
    if (speech === undefined) {
      throw new RemoteError('friday/speech-unavailable', 'Speech-to-text service is unavailable', {})
    }
    const encoded = input.audioBase64
    if (encoded.length > Math.ceil(this.config.maxAudioBytes / 3) * 4) {
      throw new RemoteError('friday/invalid-audio', 'Audio exceeds configured byte limit', {})
    }
    const audio = Buffer.from(encoded, 'base64')
    if (audio.toString('base64') !== encoded || audio.length > this.config.maxAudioBytes) {
      throw new RemoteError('friday/invalid-audio', 'Audio must use canonical base64 within the size limit', {})
    }
    try {
      parseCanonicalWaveDurationSeconds(audio, this.config.maxDurationSeconds)
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error)
      throw new RemoteError('friday/invalid-audio', reason, { reason })
    }

    const sttStart = Date.now()
    let transcriptText: string
    try {
      const spec = speech.resolve({
        audio,
        ...input.language === undefined ? {} : { language: input.language },
      })
      const transcript = await speech.transcribe(spec, signal)
      transcriptText = transcript.text
    } catch (error) {
      signal.throwIfAborted()
      const reason = error instanceof Error ? error.message : String(error)
      this.lastError = reason
      this.notify()
      throw new RemoteError('friday/transcription-failed', reason, { reason })
    }
    const sttMs = Math.max(0, Date.now() - sttStart)

    const cleaned = cleanTranscript(transcriptText)
    if (!cleaned) return this.buildSnapshot()

    return await this.processUtterance(cleaned, 'voice', sttMs, false)
  }

  /**
   * Submit a typed instruction from the Skydive Friday input bar.
   * @param text - user command or chat message.
   * @returns updated Friday snapshot.
   */
  @Remote
  async submitText(text: string): Promise<FridayView> {
    const cleaned = cleanTranscript(text)
    if (!cleaned) return this.buildSnapshot()
    return await this.processUtterance(cleaned, 'text', undefined, true)
  }

  /**
   * Execute a previously held gray-zone utterance in place on 1-click user confirmation.
   * @param entryId - identifier of the held entry.
   * @returns updated Friday snapshot.
   */
  @Remote
  async confirmEntry(entryId: string): Promise<FridayView> {
    const target = this.entries.find(item => item.id === entryId)
    if (target === undefined || target.status !== 'held') {
      return this.buildSnapshot()
    }
    return await this.runEngineEntry(target.commandText, target.rawText, target.source, target.sttMs, entryId)
  }

  /**
   * Dismiss a held gray-zone utterance so it stays hidden in the ignored group.
   * @param entryId - identifier of the held entry.
   * @returns updated Friday snapshot.
   */
  @Remote
  dismissEntry(entryId: string): FridayView {
    const target = this.entries.find(item => item.id === entryId)
    if (target !== undefined && target.status === 'held') {
      this.updateEntry(entryId, { status: 'ignored', ignoreReason: 'dismissed' })
      this.notify()
    }
    return this.buildSnapshot()
  }

  /**
   * Clear finished/ignored/held history entries while preserving any currently running task.
   * @returns updated Friday snapshot.
   */
  @Remote
  clearHistory(): FridayView {
    this.clearPendingFragment()
    this.entries = this.entries.filter(item => item.id === this.activeTask?.entryId)
    this.notify()
    return this.buildSnapshot()
  }

  /** Adapter used by Jarvis native `friday_observe` tool. */
  async observeForTool(signal: AbortSignal): Promise<FridayObserveResult> {
    signal.throwIfAborted()
    const engine = await this.ensureEngineStarted()
    return await engine.observe()
  }

  /** Adapter used by Jarvis native `friday_run_task` tool. */
  async runTaskForTool(
    text: string,
    mode: FridayExecutionMode | undefined,
    waitSeconds: number,
    signal: AbortSignal,
  ): Promise<{ readonly taskId?: number; readonly state: string; readonly notes: readonly string[]; readonly reply: string }> {
    signal.throwIfAborted()
    if (mode !== undefined && mode !== this.executionMode) {
      await this.setMode(mode)
    }
    const view = await this.runEngineEntry(text, text, 'text', undefined)
    const entry = view.entries.at(-1)
    if (entry === undefined) {
      return { state: 'error', notes: [], reply: 'Task could not start' }
    }
    if (entry.status === 'running') {
      await this.waitForEntrySettle(entry.id, Math.round(waitSeconds * 1000), signal)
    }
    const latest = this.entries.find(item => item.id === entry.id) ?? entry
    return {
      ...latest.taskId === undefined ? {} : { taskId: latest.taskId },
      state: latest.status,
      notes: latest.notes,
      reply: latest.reply ?? latest.error ?? latest.status,
    }
  }

  /** Adapter used by Jarvis native `friday_act` tool. */
  async actForTool(
    lines: readonly string[],
    observe: boolean,
    settleMs: number,
    signal: AbortSignal,
  ): Promise<FridayActResult> {
    signal.throwIfAborted()
    const engine = await this.ensureEngineStarted()
    return await engine.act(lines, observe, settleMs)
  }

  /** Adapter used by Jarvis native `friday_stop` tool. */
  async stopForTool(): Promise<{ readonly stopped: boolean }> {
    await this.stopTask()
    return { stopped: true }
  }

  private async ensureEngineStarted(): Promise<FridayEngineClient> {
    if (this.engine !== undefined) return this.engine
    const proxy = await this.ensureProxyStarted()
    const launch = this.resolveLaunchConfig(proxy)
    if (launch === undefined) {
      const msg = 'Friday embedded Python engine or Python runtime is unavailable'
      this.lastError = msg
      this.notify()
      throw new RemoteError('friday/engine-unavailable', msg, {})
    }

    const generation = ++this.engineGeneration
    const engine = this.createEngineClient(launch)
    this.engine = engine
    try {
      const caps = await engine.start(this.executionMode)
      if (this.engineGeneration !== generation) {
        await engine.close()
        throw new RemoteError('friday/start-failed', 'Friday startup superseded by shutdown', { reason: 'superseded' })
      }
      this.executionMode = caps.mode
      this.availableModes = caps.modes
      this.killswitch = caps.killswitch
      this.lastError = undefined
      return engine
    } catch (error) {
      await engine.close()
      if (this.engine === engine) this.engine = undefined
      const reason = error instanceof Error ? error.message : String(error)
      this.lastError = reason
      this.notify()
      throw error instanceof RemoteError ? error : new RemoteError('friday/start-failed', reason, { reason })
    }
  }

  private async processUtterance(
    cleaned: string,
    source: 'voice' | 'text',
    sttMs: number | undefined,
    typed: boolean,
  ): Promise<FridayView> {
    const now = Date.now()

    let combinedRaw = cleaned
    let combinedSttMs = sttMs
    let mergedFromFragment = false
    if (!typed && this.pendingFragment !== undefined && now <= this.pendingFragment.expiresAt) {
      combinedRaw = `${this.pendingFragment.text} ${cleaned}`
      combinedSttMs = this.pendingFragment.sttMs + (sttMs ?? 0)
      mergedFromFragment = true
    }

    const tier1 = precheckUtterance(combinedRaw, this.listeningMode, {
      ...this.wakeActiveUntil === undefined ? {} : { wakeActiveUntil: this.wakeActiveUntil },
      now,
      typed,
    })

    if (tier1.kind === 'empty') {
      return this.buildSnapshot()
    }

    if (tier1.kind === 'stop') {
      this.clearPendingFragment()
      await this.cancelActiveTask('收到停止指令')
      this.pushEntry({
        id: randomUUID(),
        createdAt: now,
        updatedAt: now,
        source,
        rawText: cleaned,
        commandText: cleaned,
        status: 'stopped',
        mode: this.executionMode,
        notes: [],
        reply: '已停止当前操作',
        ...sttMs === undefined ? {} : { sttMs },
      })
      this.notify()
      return this.buildSnapshot()
    }

    this.clearPendingFragment()

    if (tier1.kind === 'ignored') {
      // Ignored filler/unwoken chatter must NEVER open the wake window.
      this.pushEntry({
        id: randomUUID(),
        createdAt: now,
        updatedAt: now,
        source,
        rawText: combinedRaw,
        commandText: tier1.commandText || combinedRaw,
        status: 'ignored',
        ignoreReason: tier1.ignoreReason,
        mode: this.executionMode,
        notes: [],
        ...combinedSttMs === undefined ? {} : { sttMs: combinedSttMs },
      })
      this.notify()
      return this.buildSnapshot()
    }

    if (tier1.kind === 'wake-only') {
      if (this.config.wakeWindowMs > 0) {
        this.wakeActiveUntil = now + this.config.wakeWindowMs
      }
      this.pushEntry({
        id: randomUUID(),
        createdAt: now,
        updatedAt: now,
        source,
        rawText: combinedRaw,
        commandText: '',
        status: 'done',
        route: 'chat',
        instant: true,
        mode: this.executionMode,
        notes: [],
        reply: '我在，请直接说指令',
        ...combinedSttMs === undefined ? {} : { sttMs: combinedSttMs },
        elapsedMs: 0,
      })
      this.notify()
      return this.buildSnapshot()
    }

    const wakeActive = this.wakeActiveUntil !== undefined && now <= this.wakeActiveUntil
    if ((tier1.wokeByName || wakeActive) && this.config.wakeWindowMs > 0) {
      this.wakeActiveUntil = now + this.config.wakeWindowMs
    }

    if (tier1.kind === 'fast-instant') {
      return await this.runEngineEntry(tier1.commandText, combinedRaw, source, combinedSttMs)
    }

    const decision = await this.classifyTier2(tier1.commandText, combinedRaw, {
      wokeByName: tier1.wokeByName,
      fromTyped: typed,
      withinFollowUpWindow: this.lastTurnAt !== undefined && now - this.lastTurnAt <= this.config.wakeWindowMs,
      wakeActive,
    })

    if (decision === undefined) {
      return this.buildSnapshot()
    }

    if (decision.action === 'ignore') {
      this.pushEntry({
        id: randomUUID(),
        createdAt: now,
        updatedAt: now,
        source,
        rawText: combinedRaw,
        commandText: tier1.commandText,
        status: 'ignored',
        ignoreReason: decision.ignoreReason,
        mode: this.executionMode,
        notes: [],
        ...combinedSttMs === undefined ? {} : { sttMs: combinedSttMs },
      })
      this.notify()
      return this.buildSnapshot()
    }

    if (decision.action === 'incomplete' && !mergedFromFragment && this.config.fragmentHoldMs > 0) {
      const expiresAt = now + this.config.fragmentHoldMs
      const fragText = combinedRaw
      const fragCmd = tier1.commandText
      const timer = setTimeout(() => {
        if (this.pendingFragment?.text !== fragText) return
        this.pendingFragment = undefined
        const ts = Date.now()
        this.pushEntry({
          id: randomUUID(),
          createdAt: ts,
          updatedAt: ts,
          source,
          rawText: fragText,
          commandText: fragCmd,
          status: 'held',
          mode: this.executionMode,
          notes: [],
          ...combinedSttMs === undefined ? {} : { sttMs: combinedSttMs },
        })
        this.notify()
      }, this.config.fragmentHoldMs)
      this.pendingFragment = { text: fragText, sttMs: combinedSttMs ?? 0, expiresAt, timer }
      this.notify()
      return this.buildSnapshot()
    }

    if (decision.action === 'held' || decision.action === 'incomplete') {
      this.pushEntry({
        id: randomUUID(),
        createdAt: now,
        updatedAt: now,
        source,
        rawText: combinedRaw,
        commandText: tier1.commandText,
        status: 'held',
        mode: this.executionMode,
        notes: [],
        ...combinedSttMs === undefined ? {} : { sttMs: combinedSttMs },
      })
      this.notify()
      return this.buildSnapshot()
    }

    if (decision.action === 'chat') {
      const elapsedMs = Math.max(0, Date.now() - now)
      this.lastTurnAt = Date.now()
      this.pushEntry({
        id: randomUUID(),
        createdAt: now,
        updatedAt: this.lastTurnAt,
        source,
        rawText: combinedRaw,
        commandText: tier1.commandText,
        status: 'done',
        route: 'chat',
        mode: this.executionMode,
        notes: [],
        reply: decision.reply,
        ...combinedSttMs === undefined ? {} : { sttMs: combinedSttMs },
        elapsedMs,
      })
      this.notify()
      return this.buildSnapshot()
    }

    return await this.runEngineEntry(decision.desktopCommand, combinedRaw, source, combinedSttMs)
  }

  private async classifyTier2(
    commandText: string,
    _rawText: string,
    context: {
      readonly wokeByName: boolean
      readonly fromTyped: boolean
      readonly withinFollowUpWindow: boolean
      readonly wakeActive: boolean
    },
  ): Promise<Tier2RouteDecision | undefined> {
    if (!this.hasRouterBackend()) {
      return fallbackRouteDecision(commandText, context)
    }

    // Interrupt any earlier pending router call on barge-in.
    if (this.routerAbort !== undefined) {
      this.routerAbort.abort()
      this.routerAbort = undefined
    }
    const controller = new AbortController()
    this.routerAbort = controller
    const timeout = setTimeout(() => { controller.abort() }, this.config.routerTimeoutMs)
    this.notify()
    try {
      const recentEntries = this.entries
        .filter(item => item.status === 'done' || item.status === 'error' || item.status === 'stopped')
        .slice(-4)
      const messages = buildRouterMessages({
        commandText,
        wokeByName: context.wokeByName,
        listeningMode: this.listeningMode,
        executionMode: this.executionMode,
        platform: process.platform,
        recentEntries,
      })
      const raw = await this.runRouterCompletion(messages, controller.signal)
      return parseRouterDecision(raw, { ...context, commandText })
    } catch (error) {
      if (controller.signal.aborted && this.routerAbort !== controller) {
        return undefined
      }
      void error
      return fallbackRouteDecision(commandText, context)
    } finally {
      clearTimeout(timeout)
      if (this.routerAbort === controller) this.routerAbort = undefined
      this.notify()
    }
  }

  private async runEngineEntry(
    commandText: string,
    rawText: string,
    source: 'voice' | 'text',
    sttMs: number | undefined,
    existingEntryId?: string,
  ): Promise<FridayView> {
    if (this.activeTask !== undefined && this.activeTask.entryId !== existingEntryId) {
      await this.cancelActiveTask('已被新指令打断')
    }

    const entryId = existingEntryId ?? randomUUID()
    const startedAt = Date.now()
    if (existingEntryId !== undefined) {
      this.prepareEntryForRetry(entryId)
    } else {
      this.pushEntry({
        id: entryId,
        createdAt: startedAt,
        updatedAt: startedAt,
        source,
        rawText,
        commandText,
        status: 'running',
        route: this.executionMode === 'guide' ? 'guide' : 'vision',
        mode: this.executionMode,
        notes: [],
        ...sttMs === undefined ? {} : { sttMs },
      })
    }

    const timeoutTimer = setTimeout(() => {
      if (this.activeTask?.entryId !== entryId) return
      void this.cancelActiveTask('任务执行超时，已停止')
    }, this.config.taskTimeoutMs)

    this.activeTask = {
      entryId,
      startedAt,
      waiters: new Set(),
      timeoutTimer,
    }
    this.lastError = undefined
    this.notify()

    try {
      const engine = await this.ensureEngineStarted()
      await engine.sendText(commandText)
      return this.buildSnapshot()
    } catch (error) {
      this.settleActiveTask('error', error instanceof Error ? error.message : String(error), undefined, [])
      this.notify()
      return this.buildSnapshot()
    }
  }

  private handleEngineLabel(label: string): void {
    this.engineLabel = label
    this.notify()
  }

  private handleEngineText(_kind: 'say' | 'answer', text: string): void {
    if (this.activeTask === undefined) return
    this.activeTask.latestReply = text
    this.updateEntry(this.activeTask.entryId, { reply: text })
    this.notify()
  }

  private handleEngineConfirmRequest(req: FridayConfirmRequest): void {
    this.pendingConfirm = {
      ...req,
      requestedAt: Date.now(),
    }
    this.notify()
  }

  private handleEngineError(_code: string, message: string): void {
    this.lastError = message
    if (this.activeTask !== undefined) {
      this.activeTask.engineError = message
    }
    this.notify()
  }

  private handleEngineClosed(reason: string): void {
    this.engine = undefined
    this.pendingConfirm = undefined
    if (this.activeTask !== undefined) {
      this.settleActiveTask('error', reason, undefined, [])
    }
    if (this.active) {
      this.active = false
      this.engineLabel = 'Idle'
      this.lastError = reason
    }
    this.notify()
  }

  private handleEngineTaskUpdated(update: FridayTaskUpdate): void {
    const tracker = this.activeTask
    if (tracker === undefined) return
    if (tracker.taskId === undefined) {
      tracker.taskId = update.taskId
    } else if (tracker.taskId !== update.taskId) {
      return
    }

    const isInstant = update.notes.some(note => note.startsWith('instant:'))
    const route: FridayRoute = isInstant
      ? 'instant'
      : this.executionMode === 'guide'
        ? 'guide'
        : 'vision'

    this.updateEntry(tracker.entryId, {
      taskId: update.taskId,
      route,
      instant: isInstant,
      notes: update.notes,
    })

    if (!TERMINAL_STATES.has(update.state)) {
      this.notify()
      return
    }

    const rawNote = update.notes.at(-1)?.trim() || tracker.latestReply || tracker.engineError || ''
    if (update.state === 'done' || update.state === 'asked') {
      const reply = formatFridayReply(rawNote || '已完成', this.executionMode)
      this.settleActiveTask('done', reply, undefined, update.notes, route, isInstant, update.taskId)
    } else if (update.state === 'stopped') {
      this.settleActiveTask('stopped', rawNote || '已停止', undefined, update.notes, route, isInstant, update.taskId)
    } else {
      const errText = tracker.engineError || rawNote || update.state
      this.settleActiveTask('error', undefined, errText, update.notes, route, isInstant, update.taskId)
    }
    this.notify()
  }

  private settleTracker(
    tracker: ActiveTaskTracker,
    status: 'done' | 'stopped' | 'error',
    reply: string | undefined,
    error: string | undefined,
    notes: readonly string[],
    route?: FridayRoute,
    instant?: boolean,
    taskId?: number,
  ): void {
    clearTimeout(tracker.timeoutTimer)
    const elapsedMs = Math.max(0, Date.now() - tracker.startedAt)
    if (status === 'done') {
      this.lastTurnAt = Date.now()
    }
    if (error !== undefined) {
      this.lastError = error
    }
    this.updateEntry(tracker.entryId, {
      status,
      elapsedMs,
      ...taskId === undefined ? {} : { taskId },
      ...route === undefined ? {} : { route },
      ...instant === undefined ? {} : { instant },
      ...notes.length === 0 ? {} : { notes },
      ...reply === undefined ? {} : { reply },
      ...error === undefined ? {} : { error },
    })
    for (const wake of tracker.waiters) wake()
    tracker.waiters.clear()
  }

  private settleActiveTask(
    status: 'done' | 'stopped' | 'error',
    reply: string | undefined,
    error: string | undefined,
    notes: readonly string[],
    route?: FridayRoute,
    instant?: boolean,
    taskId?: number,
  ): void {
    const tracker = this.activeTask
    if (tracker === undefined) return
    this.activeTask = undefined
    this.pendingConfirm = undefined
    this.settleTracker(tracker, status, reply, error, notes, route, instant, taskId)
  }

  private waitForEntrySettle(entryId: string, timeoutMs: number, signal: AbortSignal): Promise<void> {
    if (this.activeTask?.entryId !== entryId || signal.aborted) {
      return Promise.resolve()
    }
    return new Promise<void>((resolve) => {
      const tracker = this.activeTask
      if (tracker?.entryId !== entryId) {
        resolve()
        return
      }
      const finish = (): void => {
        clearTimeout(timer)
        signal.removeEventListener('abort', finish)
        tracker.waiters.delete(finish)
        resolve()
      }
      const timer = setTimeout(finish, timeoutMs)
      signal.addEventListener('abort', finish, { once: true })
      tracker.waiters.add(finish)
    })
  }

  private async cancelActiveTask(reason: string): Promise<void> {
    this.routerAbort?.abort()
    this.routerAbort = undefined
    this.pendingConfirm = undefined
    const tracker = this.activeTask
    this.activeTask = undefined
    if (this.engine !== undefined) {
      await this.engine.stopTask()
    }
    if (tracker !== undefined) {
      this.settleTracker(tracker, 'stopped', reason, undefined, [])
    }
  }

  private async disposeFriday(): Promise<void> {
    this.engineGeneration += 1
    this.active = false
    this.engineLabel = 'Idle'
    this.wakeActiveUntil = undefined
    this.pendingConfirm = undefined
    this.clearPendingFragment()
    this.routerAbort?.abort()
    this.routerAbort = undefined
    if (this.activeTask !== undefined) {
      this.settleActiveTask('stopped', '星期五已关闭', undefined, [])
    }
    const engine = this.engine
    this.engine = undefined
    if (engine !== undefined) {
      await engine.stopTask()
      await engine.close()
    }
  }
}

export default FridayService
