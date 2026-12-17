/**
 * URJARVIS (贾维斯) bridge to Freefall: starts a loopback OpenAI-compatible
 * model & STT proxy backed by `ctx.llm` / `ctx.speechToText`, discovers the
 * Freefall binary, and registers `freefall mcp` with safe defaults (`background`
 * mode, never `drive` by default) into `ctx.mcpManager` + `ctx.systemPrompt`.
 *
 * @module @urjarvis/dsh-freefall-bridge
 */

import type { Context } from '@deepseek-ai/cordis'
import { Service } from '@deepseek-ai/cordis'
import Schema from '@deepseek-ai/schemastery'
import type {} from '@deepseek-ai/dsh-llm'
import type {} from '@deepseek-ai/dsh-mcp-manager'
import type {} from '@deepseek-ai/dsh-system-prompt'
import { resolveFreefallBinary } from './discovery.ts'
import { FreefallModelProxy, type FreefallProxyAddress } from './model-proxy.ts'

export type { FreefallModelProxyOptions, FreefallProxyAddress } from './model-proxy.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Bidirectional Freefall bridge service (`proxy` + `mcpManager` registration). */
    urjarvisFreefallBridge: FreefallBridgeService
  }
}

const SERVER_NAME = 'freefall'

const GUIDANCE =
  'Tools named `mcp__freefall__*` connect to the Freefall voice-and-screen companion (`freefall_observe`,'
  + ' `freefall_run_task`, `freefall_task_status`, `freefall_tasks`, `freefall_act`, `freefall_decide`,'
  + ' `freefall_stop`, `freefall_set_mode`). Prefer `freefall_observe` to inspect the screen, and'
  + ' `freefall_act` (lines such as `click X Y`, `double X Y`, `scroll X Y DX DY`, `type "text"`, `press "cmd+c"`)'
  + ' or `freefall_run_task` to act; do not call `freefall_point` unless a Dexter pointer lane is configured.'
  + ' Every action runs through Freefall SafetyGate and defaults to `background` (`dry-run` without the'
  + ' desktop app); switch to `drive` via `freefall_set_mode` before real input when local live control'
  + ' (`allowLocalDrive`) or desktop consent is enabled, and call `freefall_stop` (or press Esc twice) to halt.'

/** Safe operational modes permitted for bridge configuration (never `drive` by default). */
export type SafeFreefallMode = 'background' | 'dry-run' | 'guide'

/** Plugin configuration for `@urjarvis/dsh-freefall-bridge`. */
export interface Config {
  /** Enable MCP registration when the `freefall` binary is available. */
  enabled: boolean
  /** Explicit path to the `freefall` CLI binary; empty enables automatic discovery. */
  freefallBin: string
  /** Default Freefall mode passed to the MCP subprocess (`background`, `dry-run`, or `guide`). */
  defaultMode: SafeFreefallMode
  /** Planner spec passed to Freefall (`urjarvis:default` routes back through the URJARVIS proxy). */
  defaultProvider: string
  /** Safety decider spec passed to Freefall (`local` runs offline heuristics). */
  decider: string
  /** Speech-to-text spec passed when configured (e.g. `urjarvis-local:sensevoice`); empty leaves Freefall default. */
  stt: string
  /** Optional ISO 639-1 language hint for Freefall voice & prompt (`zh`, `en`, ...). */
  sttLanguage: string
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
  /** Allow explicit opt-in local live OS execution via `freefall_set_mode(mode="drive")` without the Swift app. Default: `false`. */
  allowLocalDrive: boolean
  /** Extra directories searched during binary auto-discovery. */
  searchDirs: string[]
}

const Config: Schema<Partial<Config>, Config> = Schema.object({
  enabled: Schema.boolean().default(true),
  freefallBin: Schema.string().default(''),
  defaultMode: Schema.union(['background', 'dry-run', 'guide'] as const).default('background'),
  defaultProvider: Schema.string().min(1).default('urjarvis:default'),
  decider: Schema.string().min(1).default('local'),
  stt: Schema.string().default(''),
  sttLanguage: Schema.string().default(''),
  toolLoading: Schema.union(['eager', 'on-demand'] as const).default('on-demand'),
  toolCallTimeoutMs: Schema.number().step(1).min(1),
  proxyHost: Schema.string().min(1).default('127.0.0.1'),
  proxyPort: Schema.number().step(1).min(0).max(65535).default(0),
  maxProxyBodyBytes: Schema.number().step(1).min(1024).default(20 * 1024 * 1024),
  fallbackProvider: Schema.string().min(1),
  fallbackModel: Schema.string().min(1),
  cleanupTransientImages: Schema.boolean().default(true),
  allowLocalDrive: Schema.boolean().default(false),
  searchDirs: Schema.array(Schema.string()).default([]),
})

/** Runtime snapshot describing Freefall bridge readiness. */
export interface FreefallBridgeStatus {
  readonly ready: boolean
  readonly proxyUrl: string | undefined
  readonly binaryPath: string | undefined
  readonly mode: SafeFreefallMode
  readonly reason?: string
}

/**
 * Cordis service owning the loopback {@link FreefallModelProxy} and registering
 * Freefall's stdio MCP server when the `freefall` binary is available.
 */
export class FreefallBridgeService extends Service {
  static inject = ['llm', 'mcpManager', 'systemPrompt']
  static Config = Config

  private readonly proxy: FreefallModelProxy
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
  constructor(ctx: Context, private readonly config: Config = Config({})) {
    super(ctx, 'urjarvisFreefallBridge')
    this.proxy = new FreefallModelProxy(ctx, {
      host: config.proxyHost,
      port: config.proxyPort,
      maxBodyBytes: config.maxProxyBodyBytes,
      cleanupTransientImages: config.cleanupTransientImages,
      ...config.fallbackProvider === undefined ? {} : { fallbackProvider: config.fallbackProvider },
      ...config.fallbackModel === undefined ? {} : { fallbackModel: config.fallbackModel },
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
   * @returns readiness, proxy URL, discovered binary path, mode, and any dormant reason.
   */
  status(): FreefallBridgeStatus {
    return {
      ready: this.mcpDisposer !== undefined,
      proxyUrl: this.proxyAddress?.v1Url,
      binaryPath: this.binaryPath,
      mode: this.config.defaultMode,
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

  private async startBridge(): Promise<void> {
    this.proxyAddress = await this.proxy.start()
    if (!this.config.enabled) {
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

    const env: Record<string, string> = {
      FREEFALL_URJARVIS_BASE_URL: this.proxyAddress.v1Url,
      FREEFALL_URJARVIS_TOKEN: this.proxyAddress.token,
      FREEFALL_PROVIDER: this.config.defaultProvider,
      FREEFALL_DECIDER: this.config.decider,
      FREEFALL_MODE: this.config.defaultMode,
    }
    if (this.config.stt.trim().length > 0) {
      env.FREEFALL_STT = this.config.stt.trim()
    }
    if (this.config.sttLanguage.trim().length > 0) {
      env.FREEFALL_STT_LANGUAGE = this.config.sttLanguage.trim()
    }
    if (this.config.allowLocalDrive) {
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
