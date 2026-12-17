/**
 * URJARVIS (贾维斯) bridge to Freefall: starts a loopback OpenAI-compatible
 * model & STT proxy backed by `ctx.llm` / `ctx.speechToText`, discovers the
 * Freefall binary, and registers `freefall mcp` with safe defaults (`background`
 * mode, never `drive` by default) into `ctx.mcpManager` + `ctx.systemPrompt`.
 *
 * @module @urjarvis/dsh-freefall-bridge
 */

import { Service, type Context, type Volatile } from '@deepseek-ai/cordis'
import Schema from '@deepseek-ai/schemastery'
import type {} from '@deepseek-ai/cordis-plugin-loader'
import type {} from '@deepseek-ai/dsh-llm'
import type {} from '@deepseek-ai/dsh-mcp-manager'
import type {} from '@deepseek-ai/dsh-settings'
import type {} from '@deepseek-ai/dsh-system-prompt'
import { resolveFreefallBinary } from './discovery.ts'
import { FreefallModelProxy, type FreefallProxyAddress, type FreefallReasoningEffort } from './model-proxy.ts'

export type { FreefallModelProxyOptions, FreefallProxyAddress, FreefallReasoningEffort } from './model-proxy.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Bidirectional Freefall bridge service (`proxy` + `mcpManager` registration). */
    urjarvisFreefallBridge: FreefallBridgeService
  }
}

const SERVER_NAME = 'freefall'
const DEFAULT_MAX_EDGE = 1024
const DEFAULT_JPEG_QUALITY = 60

const GUIDANCE =
  'Tools named `mcp__freefall__*` connect to the Freefall desktop companion (`freefall_observe`,'
  + ' `freefall_run_task`, `freefall_task_status`, `freefall_tasks`, `freefall_act`, `freefall_decide`,'
  + ' `freefall_stop`, `freefall_set_mode`). Route requests to minimize round-trips and context images:'
  + ' use `freefall_run_task` with `wait_s` (e.g. `5`–`15`) for simple instant commands (scroll, page,'
  + ' open app, tabs, zoom, press, type) and multi-step visual tasks so screenshots stay inside Freefall;'
  + ' use `freefall_observe` to inspect the screen, and `freefall_act` (with `observe: true` when you need'
  + ' visual confirmation) for targeted pixel actions; skip `freefall_point` unless a Dexter pointer lane'
  + ' is configured. Actions default to `dry-run` (`background` with desktop app) through SafetyGate;'
  + ' switch to `drive` via `freefall_set_mode` before real input (calling `freefall_set_mode("drive")`'
  + ' alongside `freefall_observe` in the same turn when live input is enabled avoids an extra round-trip),'
  + ' and call `freefall_stop` (or press Esc twice) to halt.'

/** Safe operational modes permitted for bridge configuration (never `drive` by default). */
export type SafeFreefallMode = 'background' | 'dry-run' | 'guide'

/** Input configuration accepted for `@urjarvis/dsh-freefall-bridge`. */
export interface ConfigInput {
  /** Enable MCP registration when the `freefall` binary is available. */
  enabled?: boolean
  /** Explicit path to the `freefall` CLI binary; empty enables automatic discovery. */
  freefallBin?: string
  /** Default Freefall mode passed to the MCP subprocess (`background`, `dry-run`, or `guide`). */
  defaultMode?: SafeFreefallMode
  /** Planner spec passed to Freefall (`urjarvis:default` routes back through the URJARVIS proxy). */
  defaultProvider?: string
  /** Safety decider spec passed to Freefall (`local` runs offline heuristics). */
  decider?: string
  /** Speech-to-text spec passed when configured (e.g. `urjarvis-local:sensevoice`); empty leaves Freefall default. */
  stt?: string
  /** Optional ISO 639-1 language hint for Freefall voice & prompt (`zh`, `en`, ...). */
  sttLanguage?: string
  /** Max captured long edge in pixels sent to Freefall (`320`–`2560`, default `1024`). */
  maxEdge?: number
  /** JPEG compression quality for captured frames (`20`–`95`, default `60`). */
  jpegQuality?: number
  /** Tool loading mode in `ctx.mcpManager` (`on-demand` by default). */
  toolLoading?: 'eager' | 'on-demand'
  /** Optional per-call timeout in milliseconds. */
  toolCallTimeoutMs?: number
  /** Loopback bind host for the model proxy (`127.0.0.1` by default). */
  proxyHost?: string
  /** Loopback port for the model proxy (`0` selects an ephemeral port). */
  proxyPort?: number
  /** Maximum HTTP request body size accepted by the model proxy, in bytes. */
  maxProxyBodyBytes?: number
  /** Optional fallback provider when `agentDefaultModel` is unset. */
  fallbackProvider?: string
  /** Optional fallback model id when `agentDefaultModel` is unset. */
  fallbackModel?: string
  /** Remove proxy-admitted transient screenshot attachments once each request finishes. Default: `true`. */
  cleanupTransientImages?: boolean
  /** Allow explicit opt-in local live OS execution via `freefall_set_mode(mode="drive")` without the Swift app. Default: `false`. */
  allowLocalDrive?: boolean
  /** Reasoning effort for Freefall control turns (`'off'` by default, or `'inherit'` to keep provider default). */
  reasoningEffort?: FreefallReasoningEffort
  /** Extra directories searched during binary auto-discovery. */
  searchDirs?: string[]
}

/** Validated runtime configuration owned by {@link FreefallBridgeService}. */
export interface Config {
  /** Live-updatable toggle controlling MCP server registration. */
  enabled: Volatile<boolean>
  /** Explicit path to the `freefall` CLI binary; empty enables automatic discovery. */
  freefallBin: string
  /** Live-updatable default Freefall mode passed to the MCP subprocess (`background`, `dry-run`, or `guide`). */
  defaultMode: Volatile<SafeFreefallMode>
  /** Planner spec passed to Freefall (`urjarvis:default` routes back through the URJARVIS proxy). */
  defaultProvider: string
  /** Safety decider spec passed to Freefall (`local` runs offline heuristics). */
  decider: string
  /** Speech-to-text spec passed when configured (e.g. `urjarvis-local:sensevoice`); empty leaves Freefall default. */
  stt: string
  /** Live-updatable ISO 639-1 language hint for Freefall voice & prompt (`zh`, `en`, ...). */
  sttLanguage: Volatile<string>
  /** Live-updatable max captured long edge in pixels (`320`–`2560`, default `1024`). */
  maxEdge: Volatile<number>
  /** Live-updatable JPEG compression quality for captured frames (`20`–`95`, default `60`). */
  jpegQuality: Volatile<number>
  /** Tool loading mode in `ctx.mcpManager` (`on-demand` by default). */
  toolLoading: 'eager' | 'on-demand'
  /** Optional per-call timeout in milliseconds. */
  toolCallTimeoutMs?: number
  /** Loopback bind host for the model proxy (`127.0.0.1` by default). */
  proxyHost: string
  /** Loopback port for the model proxy (`0` selects an ephemeral port). */
  proxyPort: number
  /** Maximum HTTP request body size accepted by the model proxy, in bytes. */
  maxProxyBodyBytes: number
  /** Optional fallback provider when `agentDefaultModel` is unset. */
  fallbackProvider?: string
  /** Optional fallback model id when `agentDefaultModel` is unset. */
  fallbackModel?: string
  /** Remove proxy-admitted transient screenshot attachments once each request finishes. Default: `true`. */
  cleanupTransientImages: boolean
  /** Live-updatable opt-in allowing `freefall_set_mode(mode="drive")` without the Swift app. Default: `false`. */
  allowLocalDrive: Volatile<boolean>
  /** Live-updatable reasoning effort for Freefall control turns (`'off'` by default). */
  reasoningEffort: Volatile<FreefallReasoningEffort>
  /** Extra directories searched during binary auto-discovery. */
  searchDirs: string[]
}

/** Live-configurable fields persisted through {@link FreefallBridgeService.configure}. */
export type FreefallBridgePatch = Partial<
  Pick<ConfigInput, 'enabled' | 'defaultMode' | 'sttLanguage' | 'maxEdge' | 'jpegQuality' | 'allowLocalDrive' | 'reasoningEffort'>
>

const ConfigSchema: Schema<ConfigInput, Config> = Schema.object({
  enabled: Schema.boolean().default(true).volatile(),
  freefallBin: Schema.string().default(''),
  defaultMode: Schema.union(['background', 'dry-run', 'guide'] as const).default('background').volatile(),
  defaultProvider: Schema.string().min(1).default('urjarvis:default'),
  decider: Schema.string().min(1).default('local'),
  stt: Schema.string().default(''),
  sttLanguage: Schema.string().default('').volatile(),
  maxEdge: Schema.number().step(1).min(320).max(2560).default(DEFAULT_MAX_EDGE).volatile(),
  jpegQuality: Schema.number().step(1).min(20).max(95).default(DEFAULT_JPEG_QUALITY).volatile(),
  toolLoading: Schema.union(['eager', 'on-demand'] as const).default('on-demand'),
  toolCallTimeoutMs: Schema.number().step(1).min(1),
  proxyHost: Schema.string().min(1).default('127.0.0.1'),
  proxyPort: Schema.number().step(1).min(0).max(65535).default(0),
  maxProxyBodyBytes: Schema.number().step(1).min(1024).default(20 * 1024 * 1024),
  fallbackProvider: Schema.string().min(1),
  fallbackModel: Schema.string().min(1),
  cleanupTransientImages: Schema.boolean().default(true),
  allowLocalDrive: Schema.boolean().default(false).volatile(),
  reasoningEffort: Schema.union(['off', 'minimal', 'low', 'medium', 'high', 'inherit'] as const).default('off').volatile(),
  searchDirs: Schema.array(Schema.string()).default([]),
})

/** Runtime snapshot describing Freefall bridge readiness. */
export interface FreefallBridgeStatus {
  readonly ready: boolean
  readonly enabled: boolean
  readonly proxyUrl: string | undefined
  readonly binaryPath: string | undefined
  readonly mode: SafeFreefallMode
  readonly allowLocalDrive: boolean
  readonly reasoningEffort: FreefallReasoningEffort
  readonly maxEdge: number
  readonly jpegQuality: number
  readonly reason?: string
}

/**
 * Cordis service owning the loopback {@link FreefallModelProxy} and registering
 * Freefall's stdio MCP server when the `freefall` binary is available.
 */
export class FreefallBridgeService extends Service {
  static inject = ['llm', 'mcpManager', 'systemPrompt']
  static Config: Schema<ConfigInput, Config> = ConfigSchema

  private readonly proxy: FreefallModelProxy
  private readonly entryId: string | undefined
  private proxyAddress: FreefallProxyAddress | undefined
  private binaryPath: string | undefined
  private reason: string | undefined
  private mcpDisposer: (() => void) | undefined
  private promptDisposer: (() => void) | undefined

  /**
   * Construct the bridge service and prepare its loopback proxy instance.
   * @param ctx - Cordis context providing `llm`, `mcpManager`, and `systemPrompt`.
   * @param config - validated plugin configuration.
   */
  constructor(ctx: Context, private readonly config: Config = ConfigSchema({})) {
    super(ctx, 'urjarvisFreefallBridge')
    this.entryId = ctx.fiber.entry?.options.id
    this.proxy = new FreefallModelProxy(ctx, {
      host: config.proxyHost,
      port: config.proxyPort,
      maxBodyBytes: config.maxProxyBodyBytes,
      cleanupTransientImages: config.cleanupTransientImages,
      resolveReasoningEffort: () => config.reasoningEffort.get(),
      ...config.fallbackProvider === undefined ? {} : { fallbackProvider: config.fallbackProvider },
      ...config.fallbackModel === undefined ? {} : { fallbackModel: config.fallbackModel },
    })
    ctx.on('loader/volatile-update', () => {
      this.syncMcpRegistration()
    })
  }

  protected async [Service.init](): Promise<void> {
    this.ctx.effect(() => () => this.stopBridge(), 'freefall-bridge: lifecycle')
    try {
      await this.startBridge()
    } catch (error) {
      await this.stopBridge()
      throw error
    }
  }

  /**
   * Return the current bridge status without exposing secrets.
   * @returns readiness, volatile tuning settings, proxy URL, discovered binary path, mode, and any dormant reason.
   */
  status(): FreefallBridgeStatus {
    return {
      ready: this.mcpDisposer !== undefined,
      enabled: this.config.enabled.get(),
      proxyUrl: this.proxyAddress?.v1Url,
      binaryPath: this.binaryPath,
      mode: this.config.defaultMode.get(),
      allowLocalDrive: this.config.allowLocalDrive.get(),
      reasoningEffort: this.config.reasoningEffort.get(),
      maxEdge: this.config.maxEdge.get(),
      jpegQuality: this.config.jpegQuality.get(),
      ...this.reason === undefined ? {} : { reason: this.reason },
    }
  }

  /**
   * Return the bound loopback proxy address when running.
   * @returns proxy address and bearer token while running, or `undefined` once stopped.
   */
  proxyInfo(): FreefallProxyAddress | undefined {
    return this.proxyAddress
  }

  /**
   * Persist live-updatable Freefall bridge settings into the active profile entry without restarting the loopback proxy.
   * @param patch - subset of volatile configuration fields to persist.
   * @returns settles after `ctx.settings.update()` persists and applies the volatile update.
   */
  async configure(patch: FreefallBridgePatch): Promise<void> {
    const settings = this.ctx.get('settings')
    const entry = this.entryId
    if (settings === undefined || entry === undefined) {
      throw new Error('Freefall bridge settings persistence requires the settings service and a profile entry')
    }
    const update: FreefallBridgePatch = {
      ...patch.enabled === undefined ? {} : { enabled: patch.enabled },
      ...patch.defaultMode === undefined ? {} : { defaultMode: patch.defaultMode },
      ...patch.sttLanguage === undefined ? {} : { sttLanguage: patch.sttLanguage },
      ...patch.maxEdge === undefined ? {} : { maxEdge: patch.maxEdge },
      ...patch.jpegQuality === undefined ? {} : { jpegQuality: patch.jpegQuality },
      ...patch.allowLocalDrive === undefined ? {} : { allowLocalDrive: patch.allowLocalDrive },
      ...patch.reasoningEffort === undefined ? {} : { reasoningEffort: patch.reasoningEffort },
    }
    await settings.update(entry, update)
  }

  private async startBridge(): Promise<void> {
    this.proxyAddress = await this.proxy.start()
    this.syncMcpRegistration()
  }

  private syncMcpRegistration(): void {
    const proxyAddress = this.proxyAddress
    if (proxyAddress === undefined) return

    this.promptDisposer?.()
    this.promptDisposer = undefined
    this.mcpDisposer?.()
    this.mcpDisposer = undefined

    const enabled = this.config.enabled.get()
    if (!enabled) {
      this.reason = 'disabled by config'
      return
    }
    const binary = resolveFreefallBinary(this.config.freefallBin, process.env, this.config.searchDirs)
    this.binaryPath = binary
    if (binary === undefined) {
      this.reason = 'freefall binary not found'
      this.ctx.logger.warn(
        'freefall-bridge: freefall binary not found; MCP tools not registered. Set freefallBin or FREEFALL_BIN.',
      )
      return
    }

    const defaultMode = this.config.defaultMode.get()
    const sttLanguage = this.config.sttLanguage.get().trim()
    const maxEdge = this.config.maxEdge.get()
    const jpegQuality = this.config.jpegQuality.get()
    const allowLocalDrive = this.config.allowLocalDrive.get()
    const reasoningEffort = this.config.reasoningEffort.get()

    const env: Record<string, string> = {
      FREEFALL_URJARVIS_BASE_URL: proxyAddress.v1Url,
      FREEFALL_URJARVIS_TOKEN: proxyAddress.token,
      FREEFALL_PROVIDER: this.config.defaultProvider,
      FREEFALL_DECIDER: this.config.decider,
      FREEFALL_MODE: defaultMode,
      FREEFALL_MAX_EDGE: String(maxEdge),
      FREEFALL_JPEG_QUALITY: String(jpegQuality),
    }
    if (reasoningEffort === 'off') {
      env.FREEFALL_REASONING_EFFORT = 'none'
    } else if (reasoningEffort !== 'inherit') {
      env.FREEFALL_REASONING_EFFORT = reasoningEffort
    }
    if (this.config.stt.trim().length > 0) {
      env.FREEFALL_STT = this.config.stt.trim()
    }
    if (sttLanguage.length > 0) {
      env.FREEFALL_STT_LANGUAGE = sttLanguage
    }
    if (allowLocalDrive) {
      env.FREEFALL_LOCAL_LIVE = '1'
    }

    this.mcpDisposer = this.ctx.mcpManager.register(SERVER_NAME, {
      transport: 'stdio',
      command: binary,
      args: ['mcp'],
      env,
      toolLoading: this.config.toolLoading,
      ...this.config.toolCallTimeoutMs === undefined ? {} : { toolCallTimeoutMs: this.config.toolCallTimeoutMs },
    })
    this.promptDisposer = this.ctx.systemPrompt.section({
      name: SERVER_NAME,
      order: this.ctx.systemPrompt.getSectionOrder('MCP_SERVERS'),
      text: GUIDANCE,
    })
    this.reason = undefined
  }

  private async stopBridge(): Promise<void> {
    this.promptDisposer?.()
    this.promptDisposer = undefined
    this.mcpDisposer?.()
    this.mcpDisposer = undefined
    await this.proxy.stop()
    this.proxyAddress = undefined
  }
}

export default FreefallBridgeService
