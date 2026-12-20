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
import type {} from '@deepseek-ai/dsh-credentials'
import { Remote, RemoteError, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import z from '@deepseek-ai/schemastery'
import type {} from '@deepseek-ai/dsh-experimental-speech-to-text'
import { registerJarvisFridayTools, type FridayToolBackend } from './jarvis-tools.ts'
import { FridayModelProxy, readBoundedResponseText, redactSensitive, type FridayProxyAddress, type FridayReasoningEffort, type FridayResolvedRoute } from './model-proxy.ts'
import { resolveEngineSrcDir, resolveNativeClientBinary, resolvePythonExecutable } from './python-runtime.ts'
import { FridaySettingsStore, normalizeCustomBaseUrl, normalizeCustomInstructions, type FridayPersistedSettings } from './settings-store.ts'
import type {
  FridayActResult,
  FridayAudioInput,
  FridayEntry,
  FridayExecutionMode,
  FridayListeningMode,
  FridayModelChoice,
  FridayModelTestResult,
  FridayObserveResult,
  FridayPendingConfirm,
  FridayRoute,
  FridaySettingsSnapshot,
  FridaySettingsUpdate,
  FridaySpeedPreset,
  FridayView,
} from './types.ts'
import {
  buildBystanderFilterMessages,
  buildRouterMessages,
  cleanTranscript,
  FRIDAY_IDENTITY_REPLY,
  fallbackRouteDecision,
  formatFridayReply,
  hasDesktopCommandIntent,
  isIncompleteFragment,
  isSamePendingCommand,
  parseBystanderFilterDecision,
  parseRouterDecision,
  precheckUtterance,
  type Tier2RouteDecision,
} from './utterance-router.ts'
import {
  EmbeddedFreefallWsClient,
  resolveCoordinateSpaceForModel,
  type FridayConfirmRequest,
  type FridayCoordinateSpace,
  type FridayEngineClient,
  type FridayEngineLaunchConfig,
  type FridayEnginePlatform,
  type FridayTaskUpdate,
} from './ws-engine.ts'

export type * from './types.ts'
export type { FridayProxyAddress, FridayReasoningEffort } from './model-proxy.ts'
export type {
  FridayConfirmRequest,
  FridayCoordinateSpace,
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
  /** Max upstream response body bytes admitted by {@link FridayModelProxy}. */
  readonly maxProxyResponseBytes: number
  /** Per-request timeout in milliseconds for the embedded Freefall engine client. */
  readonly engineRequestTimeoutMs: number
  /** Mode/session start timeout in milliseconds for the embedded Freefall engine client. */
  readonly engineStartTimeoutMs: number
  /** Native overlay attach timeout in milliseconds for the embedded Freefall engine client. */
  readonly engineNativeStartTimeoutMs: number
  /** Ready-line startup timeout in milliseconds for the embedded Freefall engine client. */
  readonly engineReadyTimeoutMs: number
  /** Task stop acknowledgement timeout in milliseconds for the embedded Freefall engine client. */
  readonly engineStopTimeoutMs: number
  /** Action/observation timeout in milliseconds for the embedded Freefall engine client. */
  readonly engineActTimeoutMs: number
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
  /** Run an optional blind text-only Tier-2 router before dispatching to Freefall's multimodal brain (`false` by default). */
  readonly useTextRouter: boolean
  /** Run a filter-only Tier-2 bystander check on unwoken natural-listening utterances without rewriting wording. */
  readonly bystanderFilter: boolean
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
  maxProxyResponseBytes: z.number().step(1024).min(1024).max(100 * 1024 * 1024).default(16 * 1024 * 1024),
  engineRequestTimeoutMs: z.number().step(1).min(500).max(300_000).default(20_000),
  engineStartTimeoutMs: z.number().step(1).min(500).max(300_000).default(20_000),
  engineNativeStartTimeoutMs: z.number().step(1).min(500).max(300_000).default(25_000),
  engineReadyTimeoutMs: z.number().step(1).min(500).max(300_000).default(15_000),
  engineStopTimeoutMs: z.number().step(1).min(500).max(300_000).default(5_000),
  engineActTimeoutMs: z.number().step(1).min(500).max(300_000).default(90_000),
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
  routerTimeoutMs: z.number().step(1).min(500).max(30_000).default(10_000),
  useTextRouter: z.boolean().default(false),
  bystanderFilter: z.boolean().default(true),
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
  readonly commandText: string
  readonly startedAt: number
  readonly minTaskId: number
  readonly waiters: Set<() => void>
  readonly timeoutTimer: ReturnType<typeof setTimeout>
  taskId?: number
  confirmedActions: number
  notes: string[]
  latestReply?: string
  engineError?: string
}

function resolvePlatformToken(): FridayEnginePlatform {
  if (process.platform === 'win32') return 'windows'
  if (process.platform === 'linux') return 'linux'
  return 'macos'
}

function speedFromReasoningEffort(effort: FridayReasoningEffort): FridaySpeedPreset {
  if (effort === 'low' || effort === 'medium') return 'balanced'
  if (effort === 'high') return 'deep'
  return 'fast'
}

function speedToReasoningEffort(speed: FridaySpeedPreset): FridayReasoningEffort {
  switch (speed) {
    case 'fast': return 'off'
    case 'balanced': return 'low'
    case 'deep': return 'high'
  }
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
  private readonly settingsStore: FridaySettingsStore
  private readonly watchers = new Set<() => void>()
  private readonly proxy: FridayModelProxy
  private proxyAddress: FridayProxyAddress | undefined
  private proxyStartPromise: Promise<FridayProxyAddress> | undefined
  private settings: FridayPersistedSettings
  private customApiKeyConfigured = false
  private settingsLoaded = false
  private settingsLoadPromise: Promise<void> | undefined
  private followModelLabel = ''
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
  private maxObservedTaskId = 0
  private lastError: string | undefined
  private entries: FridayEntry[] = []

  constructor(ctx: Context, config: Partial<Config> = {}) {
    super(ctx, 'urjarvisFriday')
    this.config = ConfigSchema(config)
    this.settingsStore = new FridaySettingsStore(ctx)
    this.settings = {
      modelSource: 'follow',
      provider: '',
      model: '',
      customBaseUrl: '',
      customModel: '',
      speed: speedFromReasoningEffort(this.config.reasoningEffort),
      customInstructions: '',
      listeningMode: this.config.defaultListeningMode,
      confirmations: this.config.confirmations,
    }
    this.executionMode = this.config.defaultMode
    this.listeningMode = this.settings.listeningMode
    this.proxy = new FridayModelProxy(ctx, {
      host: this.config.proxyHost,
      port: this.config.proxyPort,
      maxBodyBytes: this.config.maxProxyBodyBytes,
      maxResponseBytes: this.config.maxProxyResponseBytes,
      ...this.config.fallbackProvider ? { fallbackProvider: this.config.fallbackProvider } : {},
      ...this.config.fallbackModel ? { fallbackModel: this.config.fallbackModel } : {},
      cleanupTransientImages: this.config.cleanupTransientImages,
      resolveReasoningEffort: () => speedToReasoningEffort(this.settings.speed),
      resolveRoute: () => this.resolveCurrentModelRoute(),
    })
  }

  /** Start the loopback model proxy, register optional Jarvis tools, and manage teardown. */
  protected *[Service.init](): Generator<() => Promise<void>, void, void> {
    void this.ensureSettingsLoaded()
      .then(() => this.refreshFollowModelLabel())
      .catch((error: unknown) => {
        this.ctx.logger.warn('urjarvis-friday: loading persisted settings failed: %o', error)
      })
    const offModelsUpdated = this.ctx.on('llm/models-updated', () => {
      void this.refreshFollowModelLabel()
    })
    if (this.ctx.get('llm') !== undefined || this.ctx.get('speechToText') !== undefined) {
      void this.ensureProxyStarted().catch((error: unknown) => {
        this.lastError = error instanceof Error ? error.message : String(error)
      })
    }
    const disposeTools = this.config.registerJarvisTools
      ? registerJarvisFridayTools(this.ctx, this)
      : () => {}

    yield async () => {
      offModelsUpdated()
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
    const selection = this.ctx.get('agentDefaultModel')?.currentSelection()
    const selectionLabel = selection && selection.provider && selection.model
      ? `${selection.provider}/${selection.model}`
      : ''
    const effectiveModelLabel = this.settings.modelSource === 'custom'
      ? this.settings.customModel
      : this.settings.modelSource === 'provider' && this.settings.provider && this.settings.model
        ? `${this.settings.provider}/${this.settings.model}`
        : (this.followModelLabel || selectionLabel)
    const coordinateSpace = effectiveModelLabel.trim()
      ? resolveCoordinateSpaceForModel(effectiveModelLabel)
      : undefined
    return {
      pythonBin,
      engineSrcDir,
      v1Url: proxy.v1Url,
      token: proxy.token,
      maxEdge: this.config.maxEdge,
      jpegQuality: this.config.jpegQuality,
      reasoningEffort: speedToReasoningEffort(this.settings.speed),
      confirmations: this.settings.confirmations,
      dataDir: resolveStateDir(this.config.dataDir, 'data'),
      runsDir: resolveStateDir(this.config.runsDir, 'runs'),
      platform: resolvePlatformToken(),
      ...coordinateSpace === undefined ? {} : { coordinateSpace },
      ...this.settings.customInstructions ? { customInstructions: this.settings.customInstructions } : {},
      ...nativeClientBin === undefined ? {} : { nativeClientBin },
    }
  }

  /** Create the native WebSocket engine client (overridden in unit tests). */
  protected createEngineClient(launch: FridayEngineLaunchConfig): FridayEngineClient {
    const clientRef: { current: FridayEngineClient | undefined } = { current: undefined }
    const client = new EmbeddedFreefallWsClient(launch, {
      onTaskUpdated: (update) => { this.handleEngineTaskUpdated(update) },
      onActionOk: (taskId, verb) => { this.handleEngineActionOk(taskId, verb) },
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
      onClosed: (reason) => {
        if (clientRef.current === undefined || clientRef.current === client) this.handleEngineClosed(reason)
      },
    }, {
      requestTimeoutMs: this.config.engineRequestTimeoutMs,
      startTimeoutMs: this.config.engineStartTimeoutMs,
      nativeStartTimeoutMs: this.config.engineNativeStartTimeoutMs,
      readyTimeoutMs: this.config.engineReadyTimeoutMs,
      stopTimeoutMs: this.config.engineStopTimeoutMs,
      actTimeoutMs: this.config.engineActTimeoutMs,
    })
    clientRef.current = client
    return client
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
    if (!response.ok) {
      let detail = ''
      try {
        const text = await readBoundedResponseText(response, 16 * 1024, 'Friday router error body exceeds size limit')
        detail = text.trim().slice(0, 200)
      } catch (error) {
        // Error response body may be unreadable or aborted; fall back to status-only error.
        void error
      }
      throw new Error(`Friday router HTTP ${response.status}${detail ? `: ${redactSensitive(detail)}` : ''}`)
    }
    const raw = await readBoundedResponseText(response, 64 * 1024, 'Friday router response exceeds size limit')
    let payload: unknown
    try {
      payload = JSON.parse(raw)
    } catch {
      throw new Error('Friday router returned invalid JSON')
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
      settings: this.buildSettingsSnapshot(),
      entries: [...this.entries],
    }
  }

  private buildSettingsSnapshot(): FridaySettingsSnapshot {
    const selection = this.ctx.get('agentDefaultModel')?.currentSelection()
    const selectionLabel = selection && selection.provider && selection.model
      ? `${selection.provider}/${selection.model}`
      : ''
    const followLabel = this.followModelLabel || selectionLabel
    let effectiveModelLabel = followLabel
    if (this.settings.modelSource === 'custom') {
      effectiveModelLabel = this.settings.customModel || this.settings.customBaseUrl
    } else if (this.settings.modelSource === 'provider' && this.settings.provider && this.settings.model) {
      effectiveModelLabel = `${this.settings.provider}/${this.settings.model}`
    }
    return {
      modelSource: this.settings.modelSource,
      provider: this.settings.provider,
      model: this.settings.model,
      customBaseUrl: this.settings.customBaseUrl,
      customModel: this.settings.customModel,
      customApiKeyConfigured: this.customApiKeyConfigured,
      effectiveModelLabel,
      speed: this.settings.speed,
      customInstructions: this.settings.customInstructions,
      listeningMode: this.listeningMode,
      confirmations: this.settings.confirmations,
    }
  }

  private ensureSettingsLoaded(): Promise<void> {
    if (this.settingsLoaded) return Promise.resolve()
    this.settingsLoadPromise ??= this.settingsStore.load(this.settings)
      .then((loaded) => {
        if (!this.settingsLoaded) {
          this.settings = loaded.settings
          this.listeningMode = loaded.settings.listeningMode
          this.customApiKeyConfigured = loaded.customApiKeyConfigured
          this.settingsLoaded = true
          this.notify()
        }
      })
      .finally(() => {
        this.settingsLoadPromise = undefined
      })
    return this.settingsLoadPromise
  }

  private async refreshFollowModelLabel(): Promise<void> {
    const label = await this.proxy.peekFollowModelLabel()
    if (label !== this.followModelLabel) {
      this.followModelLabel = label
      this.notify()
    }
  }

  private async resolveRouteFromPersisted(
    candidate: FridayPersistedSettings,
    overrideApiKey?: string,
  ): Promise<FridayResolvedRoute> {
    if (candidate.modelSource === 'custom') {
      const apiKey = overrideApiKey !== undefined
        ? overrideApiKey.trim()
        : await this.settingsStore.readCustomApiKey()
      return {
        kind: 'custom',
        baseUrl: candidate.customBaseUrl,
        apiKey,
        model: candidate.customModel,
      }
    }
    if (candidate.modelSource === 'provider' && candidate.provider && candidate.model) {
      return {
        kind: 'provider',
        provider: candidate.provider,
        model: candidate.model,
      }
    }
    return { kind: 'follow' }
  }

  private async resolveCurrentModelRoute(): Promise<FridayResolvedRoute> {
    await this.ensureSettingsLoaded()
    return await this.resolveRouteFromPersisted(this.settings)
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
  async setListeningMode(mode: FridayListeningMode): Promise<FridayView> {
    await this.ensureSettingsLoaded()
    this.listeningMode = mode
    if (mode === 'natural') this.wakeActiveUntil = undefined
    const nextSettings = { ...this.settings, listeningMode: mode }
    // Persist before claiming the in-memory snapshot is saved.
    await this.settingsStore.save({ listeningMode: mode }, nextSettings)
    this.settings = nextSettings
    this.notify()
    return this.buildSnapshot()
  }

  /**
   * Return the current persisted Friday settings snapshot (with secrets redacted to boolean presence).
   * @returns current Friday settings snapshot.
   */
  @Remote
  async getSettings(): Promise<FridaySettingsSnapshot> {
    await this.ensureSettingsLoaded()
    await this.refreshFollowModelLabel()
    return this.buildSettingsSnapshot()
  }

  /**
   * Validate, persist, and immediately apply updated independent Friday model and behavior settings.
   * @param patch - partial settings update to persist and apply live.
   * @returns updated Friday settings snapshot.
   */
  @Remote
  async updateSettings(patch: FridaySettingsUpdate): Promise<FridaySettingsSnapshot> {
    await this.ensureSettingsLoaded()
    const saved = await this.settingsStore.save(patch, this.settings)
    this.settings = saved.settings
    this.customApiKeyConfigured = saved.customApiKeyConfigured
    this.settingsLoaded = true
    this.listeningMode = saved.settings.listeningMode
    if (saved.settings.listeningMode === 'natural') {
      this.wakeActiveUntil = undefined
    }
    if (this.engine !== undefined) {
      if (patch.customInstructions !== undefined) {
        await this.engine.setCustomInstructions?.(saved.settings.customInstructions)
      }
      if (patch.confirmations !== undefined) {
        await this.engine.setConfirmations?.(saved.settings.confirmations)
      }
      if (
        patch.modelSource !== undefined
        || patch.provider !== undefined
        || patch.model !== undefined
        || patch.customModel !== undefined
      ) {
        await this.syncEngineCoordinateSpace()
      }
    }
    await this.refreshFollowModelLabel()
    this.notify()
    return this.buildSettingsSnapshot()
  }

  /**
   * List all eligible URJARVIS Cloud and BYOK models that Friday can independently target.
   * @returns available model choices sorted with `urjarvis` cloud models first.
   */
  @Remote
  async listAvailableModels(): Promise<readonly FridayModelChoice[]> {
    const llm = this.ctx.get('llm')
    if (llm === undefined) return []
    const providers = llm.listProviders()
      .filter(p => p.id !== 'external-agent')
      .sort((a, b) => (a.id === 'urjarvis' ? -1 : b.id === 'urjarvis' ? 1 : a.id.localeCompare(b.id)))
    const out: FridayModelChoice[] = []
    for (const provider of providers) {
      let models: readonly { id: string; name?: string; inputModalities?: readonly string[] }[] = []
      try {
        models = await llm.listModels(provider.id)
      } catch (error) {
        this.ctx.logger.warn('urjarvis-friday: listing models for %s failed: %o', provider.id, error)
        continue
      }
      for (const m of models) {
        out.push({
          provider: provider.id,
          providerName: provider.name || provider.id,
          model: m.id,
          label: m.name || m.id,
          supportsVision: m.inputModalities === undefined ? true : m.inputModalities.includes('image'),
        })
      }
    }
    return out
  }

  /**
   * Run a live single-turn vision probe against either an unsaved draft or persisted Friday route.
   * @param draft - optional unsaved settings overrides from the settings editor.
   * @returns probe status, latency in milliseconds, resolved model, and vision reply or error.
   */
  @Remote
  async testModelConnection(draft?: FridaySettingsUpdate): Promise<FridayModelTestResult> {
    await this.ensureSettingsLoaded()
    let customBaseUrl = this.settings.customBaseUrl
    try {
      if (draft?.customBaseUrl !== undefined) {
        customBaseUrl = normalizeCustomBaseUrl(draft.customBaseUrl)
      }
    } catch (error) {
      return {
        ok: false,
        latencyMs: 0,
        resolvedModel: draft?.customModel?.trim() || '',
        visionSupported: false,
        error: error instanceof Error ? error.message : String(error),
      }
    }
    const merged: FridayPersistedSettings = {
      ...this.settings,
      ...draft?.modelSource === undefined ? {} : { modelSource: draft.modelSource },
      ...draft?.provider === undefined ? {} : { provider: draft.provider.trim() },
      ...draft?.model === undefined ? {} : { model: draft.model.trim() },
      customBaseUrl,
      ...draft?.customModel === undefined ? {} : { customModel: draft.customModel.trim() },
      ...draft?.speed === undefined ? {} : { speed: draft.speed },
      ...draft?.customInstructions === undefined ? {} : { customInstructions: normalizeCustomInstructions(draft.customInstructions) },
    }
    const route = await this.resolveRouteFromPersisted(merged, draft?.customApiKey)
    const effort = speedToReasoningEffort(merged.speed)
    const concreteEffort = effort === 'inherit' ? undefined : effort
    const controller = new AbortController()
    const timer = setTimeout(() => { controller.abort(new Error('Vision connection test timed out')) }, 25_000)
    try {
      return await this.proxy.testRoute(route, concreteEffort, controller.signal)
    } finally {
      clearTimeout(timer)
    }
  }

  /**
   * Clear Friday's in-session follow-up memory, screen overlay cards, and recent feed entries.
   * @returns updated Friday snapshot.
   */
  @Remote
  async resetMemory(): Promise<FridayView> {
    this.clearPendingFragment()
    this.wakeActiveUntil = undefined
    this.entries = this.entries.filter(item => item.id === this.activeTask?.entryId)
    await this.engine?.clearMemory?.()
    await this.engine?.clearOverlay?.()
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
      const reason = 'Speech-to-text service is unavailable'
      this.lastError = reason
      this.notify()
      throw new RemoteError('friday/speech-unavailable', reason, {})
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
      if (this.lastError !== undefined) {
        this.lastError = undefined
        this.notify()
      }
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
    this.lastError = undefined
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

  private async resolveEffectiveCoordinateSpace(): Promise<FridayCoordinateSpace> {
    await this.ensureSettingsLoaded()
    let modelId = ''
    if (this.settings.modelSource === 'custom') {
      modelId = this.settings.customModel
    } else if (this.settings.modelSource === 'provider' && this.settings.provider && this.settings.model) {
      modelId = `${this.settings.provider}/${this.settings.model}`
    } else {
      const followLabel = await this.proxy.peekFollowModelLabel()
      if (followLabel) {
        this.followModelLabel = followLabel
      }
      const selection = this.ctx.get('agentDefaultModel')?.currentSelection()
      const selectionLabel = selection && selection.provider && selection.model
        ? `${selection.provider}/${selection.model}`
        : ''
      modelId = this.followModelLabel || selectionLabel
    }
    return modelId.trim() ? resolveCoordinateSpaceForModel(modelId) : 'auto'
  }

  private async syncEngineCoordinateSpace(): Promise<void> {
    if (this.engine === undefined) return
    const space = await this.resolveEffectiveCoordinateSpace()
    await this.engine.setCoordinateSpace?.(space)
  }

  private async ensureEngineStarted(): Promise<FridayEngineClient> {
    if (this.engine !== undefined) return this.engine
    await this.ensureSettingsLoaded()
    const proxy = await this.ensureProxyStarted()
    await this.refreshFollowModelLabel()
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
      await this.syncEngineCoordinateSpace()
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
      await this.engine?.clearOverlay?.()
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
      return this.recordIgnoredUtterance(now, source, combinedRaw, tier1.commandText || combinedRaw, tier1.ignoreReason, combinedSttMs)
    }

    if (tier1.kind === 'clear-overlay') {
      this.clearPendingFragment()
      await this.engine?.clearOverlay?.()
      return this.buildSnapshot()
    }

    if (tier1.kind === 'wake-only') {
      if (this.config.wakeWindowMs > 0) {
        this.wakeActiveUntil = now + this.config.wakeWindowMs
      }
      const wakeReply = '我在，请直接说指令'
      await this.engine?.showOverlayText?.(wakeReply)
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
        reply: wakeReply,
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

    if (tier1.kind === 'identity') {
      await this.engine?.showOverlayText?.(FRIDAY_IDENTITY_REPLY)
      this.pushEntry({
        id: randomUUID(),
        createdAt: now,
        updatedAt: now,
        source,
        rawText: combinedRaw,
        commandText: tier1.commandText,
        status: 'done',
        route: 'chat',
        instant: true,
        mode: this.executionMode,
        notes: [],
        reply: FRIDAY_IDENTITY_REPLY,
        ...combinedSttMs === undefined ? {} : { sttMs: combinedSttMs },
        elapsedMs: 0,
      })
      this.notify()
      return this.buildSnapshot()
    }

    if (tier1.kind === 'fast-instant') {
      return await this.runEngineEntry(tier1.commandText, combinedRaw, source, combinedSttMs)
    }

    if (!this.config.useTextRouter) {
      const shouldFilterBystander = !typed
        && !tier1.wokeByName
        && !wakeActive
        && this.listeningMode === 'natural'
        && this.config.bystanderFilter
      if (shouldFilterBystander) {
        if (!mergedFromFragment && this.config.fragmentHoldMs > 0 && isIncompleteFragment(tier1.commandText)) {
          return this.holdPendingFragment(now, combinedRaw, tier1.commandText, source, combinedSttMs)
        }
        // Deterministically drop only clearly short non-command noise; longer utterances that lack
        // recognized keywords still reach the Tier-2 bystander filter so explicit commands survive.
        if (!hasDesktopCommandIntent(tier1.commandText) && tier1.commandText.length <= 6) {
          return this.recordIgnoredUtterance(now, source, combinedRaw, tier1.commandText, 'bystander', combinedSttMs)
        }
        const filterDecision = await this.classifyBystanderFilter(tier1.commandText)
        if (filterDecision === undefined) {
          return this.buildSnapshot()
        }
        if (filterDecision === 'ignore') {
          return this.recordIgnoredUtterance(now, source, combinedRaw, tier1.commandText, 'bystander', combinedSttMs)
        }
        if (filterDecision === 'incomplete') {
          return this.handleIncompleteOrHeld(now, source, combinedRaw, tier1.commandText, mergedFromFragment, combinedSttMs)
        }
      } else if (!typed && !mergedFromFragment && this.config.fragmentHoldMs > 0 && isIncompleteFragment(tier1.commandText)) {
        return this.holdPendingFragment(now, combinedRaw, tier1.commandText, source, combinedSttMs)
      }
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
      return this.recordIgnoredUtterance(now, source, combinedRaw, tier1.commandText, decision.ignoreReason, combinedSttMs)
    }

    if (decision.action === 'incomplete' || decision.action === 'held') {
      return this.handleIncompleteOrHeld(
        now,
        source,
        combinedRaw,
        tier1.commandText,
        mergedFromFragment || decision.action === 'held',
        combinedSttMs,
      )
    }

    if (decision.action === 'chat') {
      const elapsedMs = Math.max(0, Date.now() - now)
      this.lastTurnAt = Date.now()
      await this.engine?.showOverlayText?.(decision.reply)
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

  private holdPendingFragment(
    now: number,
    fragText: string,
    fragCmd: string,
    source: 'voice' | 'text',
    sttMs: number | undefined,
  ): FridayView {
    const expiresAt = now + this.config.fragmentHoldMs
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
        ...sttMs === undefined ? {} : { sttMs },
      })
      this.notify()
    }, this.config.fragmentHoldMs)
    this.pendingFragment = { text: fragText, sttMs: sttMs ?? 0, expiresAt, timer }
    this.notify()
    return this.buildSnapshot()
  }

  private recordIgnoredUtterance(
    now: number,
    source: 'voice' | 'text',
    rawText: string,
    commandText: string,
    ignoreReason: 'filler' | 'wakeword' | 'bystander' | 'dismissed',
    sttMs: number | undefined,
  ): FridayView {
    // Ignored filler/bystander chatter must NEVER open the wake window.
    this.pushEntry({
      id: randomUUID(),
      createdAt: now,
      updatedAt: now,
      source,
      rawText,
      commandText,
      status: 'ignored',
      ignoreReason,
      mode: this.executionMode,
      notes: [],
      ...sttMs === undefined ? {} : { sttMs },
    })
    this.notify()
    return this.buildSnapshot()
  }

  private handleIncompleteOrHeld(
    now: number,
    source: 'voice' | 'text',
    rawText: string,
    commandText: string,
    suppressHold: boolean,
    sttMs: number | undefined,
  ): FridayView {
    if (!suppressHold && this.config.fragmentHoldMs > 0) {
      return this.holdPendingFragment(now, rawText, commandText, source, sttMs)
    }
    this.pushEntry({
      id: randomUUID(),
      createdAt: now,
      updatedAt: now,
      source,
      rawText,
      commandText,
      status: 'held',
      mode: this.executionMode,
      notes: [],
      ...sttMs === undefined ? {} : { sttMs },
    })
    this.notify()
    return this.buildSnapshot()
  }

  private async callRouterModel(
    messages: readonly { readonly role: 'system' | 'user'; readonly content: string }[],
  ): Promise<{ readonly kind: 'ok'; readonly raw: string } | { readonly kind: 'superseded' } | { readonly kind: 'error' }> {
    if (this.routerAbort !== undefined) {
      this.routerAbort.abort()
      this.routerAbort = undefined
    }
    const controller = new AbortController()
    this.routerAbort = controller
    const timeout = setTimeout(() => { controller.abort() }, this.config.routerTimeoutMs)
    this.notify()
    try {
      const raw = await this.runRouterCompletion(messages, controller.signal)
      return { kind: 'ok', raw }
    } catch (error) {
      if (controller.signal.aborted && this.routerAbort !== controller) {
        return { kind: 'superseded' }
      }
      this.ctx.logger.warn(
        'urjarvis-friday: tier-2 router call failed: %s',
        error instanceof Error ? error.message : String(error),
      )
      return { kind: 'error' }
    } finally {
      clearTimeout(timeout)
      if (this.routerAbort === controller) this.routerAbort = undefined
      this.notify()
    }
  }

  private async classifyBystanderFilter(
    commandText: string,
  ): Promise<'ignore' | 'incomplete' | 'pass' | undefined> {
    if (!this.hasRouterBackend()) {
      return isIncompleteFragment(commandText) ? 'incomplete' : 'pass'
    }
    const recentEntries = this.entries
      .filter(item => item.status === 'done' || item.status === 'error' || item.status === 'stopped')
      .slice(-4)
    const messages = buildBystanderFilterMessages({
      commandText,
      executionMode: this.executionMode,
      recentEntries,
    })
    const result = await this.callRouterModel(messages)
    if (result.kind === 'superseded') return undefined
    if (result.kind === 'error') {
      if (isIncompleteFragment(commandText)) return 'incomplete'
      return hasDesktopCommandIntent(commandText) ? 'pass' : 'ignore'
    }
    return parseBystanderFilterDecision(result.raw, {
      commandText,
      wokeByName: false,
      fromTyped: false,
    })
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
    const result = await this.callRouterModel(messages)
    if (result.kind === 'superseded') return undefined
    if (result.kind === 'error') return fallbackRouteDecision(commandText, context)
    return parseRouterDecision(result.raw, { ...context, commandText })
  }

  private async runEngineEntry(
    commandText: string,
    rawText: string,
    source: 'voice' | 'text',
    sttMs: number | undefined,
    existingEntryId?: string,
  ): Promise<FridayView> {
    if (
      this.activeTask !== undefined
      && this.activeTask.entryId !== existingEntryId
      && source === 'voice'
      && this.activeTask.confirmedActions === 0
      && Date.now() - this.activeTask.startedAt <= 8000
      && isSamePendingCommand(this.activeTask.commandText, commandText)
    ) {
      return this.buildSnapshot()
    }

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
      void this.engine?.showOverlayText?.('任务执行超时，已停止')
      void this.cancelActiveTask('任务执行超时，已停止')
    }, this.config.taskTimeoutMs)

    this.activeTask = {
      entryId,
      commandText,
      startedAt,
      minTaskId: this.maxObservedTaskId,
      confirmedActions: 0,
      notes: [],
      waiters: new Set(),
      timeoutTimer,
    }
    this.lastError = undefined
    this.notify()

    try {
      const engine = await this.ensureEngineStarted()
      await this.syncEngineCoordinateSpace()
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

  private handleEngineClosed(reason: string, expectedEngine?: FridayEngineClient): void {
    if (expectedEngine !== undefined && this.engine !== expectedEngine) return
    this.engine = undefined
    this.pendingConfirm = undefined
    this.maxObservedTaskId = 0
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

  private handleEngineActionOk(taskId: number | undefined, _verb: string): void {
    const tracker = this.activeTask
    if (tracker === undefined) return
    if (taskId !== undefined) {
      this.maxObservedTaskId = Math.max(this.maxObservedTaskId, taskId)
      if (tracker.taskId === undefined && taskId <= tracker.minTaskId) return
      if (tracker.taskId !== undefined && tracker.taskId !== taskId) return
    }
    tracker.confirmedActions += 1
  }

  private handleEngineTaskUpdated(update: FridayTaskUpdate): void {
    this.maxObservedTaskId = Math.max(this.maxObservedTaskId, update.taskId)
    const tracker = this.activeTask
    if (tracker === undefined) return
    if (tracker.taskId === undefined) {
      if (update.taskId <= tracker.minTaskId) return
      tracker.taskId = update.taskId
    } else if (tracker.taskId !== update.taskId) {
      return
    }
    tracker.notes = [...update.notes]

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
      const superseded = reason === '已被新指令打断'
      if (tracker.latestReply !== undefined) {
        this.settleTracker(tracker, superseded ? 'done' : 'stopped', tracker.latestReply, undefined, tracker.notes)
        return
      }
      if (tracker.confirmedActions > 0) {
        const progressReply = superseded
          ? `已执行 ${tracker.confirmedActions} 步操作（随后切换至新指令）`
          : `${reason}（此前已执行 ${tracker.confirmedActions} 步操作）`
        this.settleTracker(tracker, superseded ? 'done' : 'stopped', progressReply, undefined, tracker.notes)
        return
      }
      this.settleTracker(tracker, 'stopped', reason, undefined, tracker.notes)
    }
  }

  private async disposeFriday(): Promise<void> {
    this.engineGeneration += 1
    this.active = false
    this.engineLabel = 'Idle'
    this.wakeActiveUntil = undefined
    this.pendingConfirm = undefined
    this.maxObservedTaskId = 0
    this.clearPendingFragment()
    this.routerAbort?.abort()
    this.routerAbort = undefined
    if (this.activeTask !== undefined) {
      this.settleActiveTask('stopped', '星期五已关闭', undefined, [])
    }
    const engine = this.engine
    this.engine = undefined
    if (engine !== undefined) {
      await engine.clearOverlay?.()
      await engine.stopTask()
      await engine.close()
    }
  }
}

export default FridayService
