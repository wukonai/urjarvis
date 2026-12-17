/** Native owner-authenticated WebSocket client driving Friday's embedded Freefall Python engine. */

import { spawn, type ChildProcess } from 'node:child_process'
import { createHmac, randomBytes } from 'node:crypto'
import { createInterface } from 'node:readline'
import WebSocket from 'ws'
import type { FridayActResult, FridayExecutionMode, FridayObserveResult } from './types.ts'

/** Normalized platform token expected by Freefall's `session.create.platform` field. */
export type FridayEnginePlatform = 'macos' | 'windows' | 'linux'

/** Launch specification for spawning the embedded `freefall.friday_server` subprocess. */
export interface FridayEngineLaunchConfig {
  readonly pythonBin: string
  readonly engineSrcDir: string
  readonly v1Url: string
  readonly token: string
  readonly maxEdge: number
  readonly jpegQuality: number
  readonly reasoningEffort: string
  readonly confirmations: boolean
  readonly dataDir: string
  readonly runsDir: string
  readonly platform: FridayEnginePlatform
  /** Optional compiled native Freefall desktop client binary (`freefall-client` on macOS). */
  readonly nativeClientBin?: string | undefined
}

/** Snapshot returned after `session.created` or `mode.changed`. */
export interface FridaySessionCapabilities {
  readonly mode: FridayExecutionMode
  readonly modes: readonly FridayExecutionMode[]
  readonly killswitch: string | null
}

/** Task progress update streamed by Freefall `task.updated`. */
export interface FridayTaskUpdate {
  readonly taskId: number
  readonly title: string
  readonly state: string
  readonly notes: readonly string[]
  readonly origin: 'user' | 'model'
}

/** High-risk confirmation request emitted by Freefall `WireGate`. */
export interface FridayConfirmRequest {
  readonly confirmId: string
  readonly cmdId?: string
  readonly summary: string
  readonly countdownSeconds: number
}

/** Real-time event hooks pushed by {@link FridayEngineClient}. */
export interface FridayEngineCallbacks {
  readonly onTaskUpdated?: (update: FridayTaskUpdate) => void
  readonly onConfirmRequest?: (req: FridayConfirmRequest) => void
  readonly onSay?: (text: string) => void
  readonly onAnswer?: (text: string) => void
  readonly onLabel?: (label: string) => void
  readonly onModeChanged?: (caps: FridaySessionCapabilities) => void
  readonly onError?: (code: string, message: string) => void
  readonly onClosed?: (reason: string) => void
}

/** Engine transport interface allowing deterministic unit-test fakes in place of Python + WebSocket. */
export interface FridayEngineClient {
  start(initialMode: FridayExecutionMode): Promise<FridaySessionCapabilities>
  sendText(text: string): Promise<void>
  setMode(mode: FridayExecutionMode): Promise<FridaySessionCapabilities>
  stopTask(): Promise<void>
  replyConfirm(confirmId: string, approved: boolean): Promise<void>
  observe(): Promise<FridayObserveResult>
  act(lines: readonly string[], observe?: boolean, settleMs?: number): Promise<FridayActResult>
  close(): Promise<void>
}

interface PendingWaiter<T> {
  readonly resolve: (value: T) => void
  readonly reject: (reason: Error) => void
  readonly timer: ReturnType<typeof setTimeout>
}

const VALID_MODES = new Set<FridayExecutionMode>(['drive', 'guide', 'dry-run'])

function parseModeList(raw: unknown): readonly FridayExecutionMode[] {
  if (!Array.isArray(raw)) return ['dry-run', 'guide', 'drive']
  const modes: FridayExecutionMode[] = []
  for (const item of raw) {
    if (typeof item === 'string' && VALID_MODES.has(item as FridayExecutionMode)) {
      modes.push(item as FridayExecutionMode)
    }
  }
  return modes.length > 0 ? modes : ['dry-run']
}

function normalizeMode(raw: unknown, fallback: FridayExecutionMode): FridayExecutionMode {
  return typeof raw === 'string' && VALID_MODES.has(raw as FridayExecutionMode)
    ? (raw as FridayExecutionMode)
    : fallback
}

function computeOwnerProof(token: string, role: string, nonce: string): string {
  return createHmac('sha256', token).update(`${role}${nonce}`, 'utf8').digest('hex')
}

function createWaiter<T>(
  timeoutMs: number,
  label: string,
  cleanup: () => void,
): { promise: Promise<T>; resolve: (value: T) => void; reject: (err: Error) => void } {
  let resolveFn!: (value: T) => void
  let rejectFn!: (err: Error) => void
  const promise = new Promise<T>((resolve, reject) => {
    resolveFn = resolve
    rejectFn = reject
  })
  const timer = setTimeout(() => {
    cleanup()
    rejectFn(new Error(`${label} timed out after ${timeoutMs}ms`))
  }, timeoutMs)
  return {
    promise,
    resolve: (value: T) => {
      clearTimeout(timer)
      cleanup()
      resolveFn(value)
    },
    reject: (err: Error) => {
      clearTimeout(timer)
      cleanup()
      rejectFn(err)
    },
  }
}

/**
 * Build the subprocess environment for spawning Friday's embedded `freefall.friday_server`.
 * @param launch - validated Python runtime, proxy, and capture launch configuration.
 * @param ownerToken - per-session HMAC owner authentication secret.
 * @param baseEnv - inherited host environment variables.
 * @returns environment dictionary with `FREEFALL_URJARVIS_TOKEN` and engine settings set.
 */
export function buildEngineSpawnEnv(
  launch: FridayEngineLaunchConfig,
  ownerToken: string,
  baseEnv: NodeJS.ProcessEnv = process.env,
): NodeJS.ProcessEnv {
  const sep = process.platform === 'win32' ? ';' : ':'
  const existingPyPath = baseEnv.PYTHONPATH?.trim()
  const pythonPath = existingPyPath
    ? `${launch.engineSrcDir}${sep}${existingPyPath}`
    : launch.engineSrcDir
  return {
    ...baseEnv,
    PYTHONUNBUFFERED: '1',
    PYTHONPATH: pythonPath,
    FREEFALL_OWNER_TOKEN: ownerToken,
    FREEFALL_PROVIDER: 'urjarvis:default',
    FREEFALL_URJARVIS_BASE_URL: launch.v1Url,
    FREEFALL_URJARVIS_TOKEN: launch.token,
    FREEFALL_MAX_EDGE: String(launch.maxEdge),
    FREEFALL_JPEG_QUALITY: String(launch.jpegQuality),
    FREEFALL_REASONING_EFFORT: launch.reasoningEffort,
    FREEFALL_CONFIRMATIONS: launch.confirmations ? '1' : '0',
    ...launch.dataDir ? { FREEFALL_DATA_DIR: launch.dataDir } : {},
    ...launch.runsDir ? { FREEFALL_RUNS_DIR: launch.runsDir } : {},
  }
}

/**
 * Build CLI arguments for launching the compiled macOS native `freefall-client` with full-screen
 * overlay, flying AI Drop cursor, screen drawing (`draw` / `draw.visible`), and `Esc × 2` input tap.
 * @param wsUrl - loopback `/v1/session` WebSocket URL exposed by `freefall.friday_server`.
 * @param initialMode - starting Freefall execution mode (`drive`, `guide`, or `dry-run`).
 * @param confirmations - whether SafetyGate interactive confirmations are enabled.
 * @returns argument array passed to `freefall-client`.
 */
export function buildNativeClientArgs(
  wsUrl: string,
  initialMode: FridayExecutionMode,
  confirmations: boolean,
): string[] {
  return [
    'connect',
    '--brain',
    wsUrl,
    '--mode',
    initialMode,
    '--drive-consent',
    '--confirmations',
    confirmations ? 'on' : 'off',
    '--overlay',
  ]
}

interface ReadyEndpoints {
  readonly wsUrl: string
  readonly controlUrl: string
}

async function terminateChildProcess(child: ChildProcess | undefined): Promise<void> {
  if (child === undefined || child.exitCode !== null || child.signalCode !== null) return
  child.kill('SIGTERM')
  await new Promise<void>((resolve) => {
    const timer = setTimeout(() => {
      if (child.exitCode === null && child.signalCode === null) {
        child.kill('SIGKILL')
      }
      resolve()
    }, 2500)
    child.once('exit', () => {
      clearTimeout(timer)
      resolve()
    })
  })
}

/**
 * Spawns the embedded MIT Python engine (`freefall.friday_server`) over loopback WebSocket
 * with HMAC owner authentication and streams protocol events directly into `FridayService`.
 * When a native macOS `freefall-client` binary is available, spawns it against `/v1/session`
 * and bridges control over `/v1/control`.
 */
export class EmbeddedFreefallWsClient implements FridayEngineClient {
  private child: ChildProcess | undefined
  private nativeChild: ChildProcess | undefined
  private ws: WebSocket | undefined
  private closed = false
  private currentMode: FridayExecutionMode = 'drive'
  private startWaiter: PendingWaiter<FridaySessionCapabilities> | undefined
  private expectedBrainProof = ''
  private modeWaiters: PendingWaiter<FridaySessionCapabilities>[] = []
  private stopWaiters: PendingWaiter<void>[] = []
  private readonly observeWaiters = new Map<string, PendingWaiter<FridayObserveResult>>()
  private readonly actWaiters = new Map<string, PendingWaiter<FridayActResult>>()

  constructor(
    private readonly launch: FridayEngineLaunchConfig,
    private readonly callbacks: FridayEngineCallbacks = {},
    private readonly requestTimeoutMs = 20_000,
  ) {}

  /** Spawn the Python engine (and native `freefall-client` when available), verify HMAC owner proof, and attach. */
  async start(initialMode: FridayExecutionMode): Promise<FridaySessionCapabilities> {
    if (this.ws !== undefined && this.ws.readyState === WebSocket.OPEN) {
      return { mode: this.currentMode, modes: ['dry-run', 'guide', 'drive'], killswitch: null }
    }
    this.closed = false
    this.currentMode = initialMode
    const ownerToken = randomBytes(32).toString('hex')

    try {
      const child = spawn(
        this.launch.pythonBin,
        ['-u', '-m', 'freefall.friday_server', '--host', '127.0.0.1', '--port', '0'],
        {
          stdio: ['ignore', 'pipe', 'pipe'],
          env: buildEngineSpawnEnv(this.launch, ownerToken, process.env),
        },
      )
      this.child = child

      const stderrLines: string[] = []
      const errRl = createInterface({ input: child.stderr })
      errRl.on('line', (line) => {
        if (stderrLines.length >= 24) stderrLines.shift()
        stderrLines.push(line)
      })

      const ready = await this.waitForReadyEndpoints(child, stderrLines)

      child.once('exit', (code, signal) => {
        const tail = stderrLines.slice(-4).join(' | ')
        const reason = `Friday engine exited (code=${String(code)}, signal=${String(signal)})${tail ? `: ${tail}` : ''}`
        this.notifyUnexpectedClose(reason)
      })

      const nativeBin = this.launch.platform === 'macos' ? this.launch.nativeClientBin : undefined
      const useNativeClient = nativeBin !== undefined
      if (nativeBin !== undefined) {
        const nativeChild = spawn(
          nativeBin,
          buildNativeClientArgs(ready.wsUrl, initialMode, this.launch.confirmations),
          {
            stdio: ['ignore', 'pipe', 'pipe'],
            env: {
              ...process.env,
              FREEFALL_OWNER_TOKEN: ownerToken,
            },
          },
        )
        this.nativeChild = nativeChild

        const nativeLogLines: string[] = []
        const pushNativeLine = (line: string): void => {
          if (nativeLogLines.length >= 24) nativeLogLines.shift()
          nativeLogLines.push(line)
        }
        createInterface({ input: nativeChild.stdout }).on('line', pushNativeLine)
        createInterface({ input: nativeChild.stderr }).on('line', pushNativeLine)

        nativeChild.once('error', (err) => {
          const reason = `Failed to spawn native freefall-client: ${err.message}`
          this.notifyUnexpectedClose(reason)
        })
        nativeChild.once('exit', (code, signal) => {
          const tail = nativeLogLines.slice(-4).join(' | ')
          const reason = `Native freefall-client exited (code=${String(code)}, signal=${String(signal)})${tail ? `: ${tail}` : ''}`
          this.notifyUnexpectedClose(reason)
        })
      }

      const targetUrl = useNativeClient ? ready.controlUrl : ready.wsUrl
      const ws = new WebSocket(targetUrl, { maxPayload: 16 * 1024 * 1024 })
      this.ws = ws

      await new Promise<void>((resolve, reject) => {
        const onOpen = (): void => {
          ws.off('error', onErr)
          resolve()
        }
        const onErr = (err: Error): void => {
          ws.off('open', onOpen)
          reject(err)
        }
        ws.once('open', onOpen)
        ws.once('error', onErr)
      })

      ws.on('message', (data, isBinary) => {
        if (isBinary) return
        const text = typeof data === 'string'
          ? data
          : Array.isArray(data)
            ? Buffer.concat(data).toString('utf8')
            : Buffer.from(data as ArrayBuffer).toString('utf8')
        this.handleMessage(text)
      })
      ws.on('close', (code, reasonBuf) => {
        const reason = reasonBuf.toString('utf8') || `WebSocket closed (${code})`
        this.notifyUnexpectedClose(reason)
      })
      ws.on('error', (err) => {
        this.callbacks.onError?.('ws', err.message)
      })

      const nonce = randomBytes(24).toString('hex')
      const appProof = computeOwnerProof(ownerToken, 'freefall owner app\n', nonce)
      this.expectedBrainProof = computeOwnerProof(ownerToken, 'freefall owner brain\n', nonce)

      const waiter = createWaiter<FridaySessionCapabilities>(
        useNativeClient ? Math.max(this.requestTimeoutMs, 25_000) : this.requestTimeoutMs,
        useNativeClient ? 'control.attach' : 'session.create',
        () => { this.startWaiter = undefined },
      )
      this.startWaiter = {
        resolve: waiter.resolve,
        reject: waiter.reject,
        timer: setTimeout(() => {}, 0),
      }
      clearTimeout(this.startWaiter.timer)

      if (useNativeClient) {
        this.sendEvent('control.attach', {
          owner_nonce: nonce,
          owner_proof: appProof,
        })
      } else {
        this.sendEvent('session.create', {
          modes: ['dry-run', 'guide', 'drive'],
          mode: initialMode,
          drive_consent: true,
          confirmations: this.launch.confirmations,
          capabilities: ['local_io'],
          platform: this.launch.platform,
          owner_nonce: nonce,
          owner_proof: appProof,
        })
      }

      const caps = await waiter.promise
      this.sendEvent('memory.set', { text: 'URJARVIS Friday desktop companion session' })
      return caps
    } catch (error) {
      await this.close()
      throw error
    }
  }

  /** Dispatch one typed or spoken command text to the active Freefall WebSocket session. */
  sendText(text: string): Promise<void> {
    this.sendEvent('input.text.append', { text })
    return Promise.resolve()
  }

  /** Switch execution mode (`drive`, `guide`, or `dry-run`) on the active WebSocket session. */
  async setMode(mode: FridayExecutionMode): Promise<FridaySessionCapabilities> {
    const waiter = createWaiter<FridaySessionCapabilities>(
      this.requestTimeoutMs,
      'mode.set',
      () => {
        this.modeWaiters = this.modeWaiters.filter(item => item.resolve !== waiter.resolve)
      },
    )
    const entry: PendingWaiter<FridaySessionCapabilities> = {
      resolve: waiter.resolve,
      reject: waiter.reject,
      timer: setTimeout(() => {}, 0),
    }
    clearTimeout(entry.timer)
    this.modeWaiters.push(entry)
    this.sendEvent('mode.set', { mode })
    return await waiter.promise
  }

  /** Halt any running planner/instant task immediately over WebSocket. */
  async stopTask(): Promise<void> {
    if (this.ws === undefined || this.ws.readyState !== WebSocket.OPEN) return
    const waiter = createWaiter<void>(
      5000,
      'task.stop',
      () => {
        this.stopWaiters = this.stopWaiters.filter(item => item.resolve !== waiter.resolve)
      },
    )
    const entry: PendingWaiter<void> = {
      resolve: waiter.resolve,
      reject: waiter.reject,
      timer: setTimeout(() => {}, 0),
    }
    clearTimeout(entry.timer)
    this.stopWaiters.push(entry)
    this.sendEvent('task.stop', {})
    try {
      await waiter.promise
    } catch (error) {
      // Do not fail caller teardown if a stop acknowledgement raced with socket close.
      void error
    }
  }

  /** Reply to a pending Freefall `confirm.request` modal prompt. */
  replyConfirm(confirmId: string, approved: boolean): Promise<void> {
    this.sendEvent('confirm.reply', { confirm_id: confirmId, approved })
    return Promise.resolve()
  }

  /** Capture a fresh screen observation frame for Jarvis native `friday_observe`. */
  async observe(): Promise<FridayObserveResult> {
    const requestId = randomBytes(12).toString('hex')
    const waiter = createWaiter<FridayObserveResult>(
      this.requestTimeoutMs,
      'local.observe',
      () => { this.observeWaiters.delete(requestId) },
    )
    const entry: PendingWaiter<FridayObserveResult> = {
      resolve: waiter.resolve,
      reject: waiter.reject,
      timer: setTimeout(() => {}, 0),
    }
    clearTimeout(entry.timer)
    this.observeWaiters.set(requestId, entry)
    this.sendEvent('local.observe', { request_id: requestId })
    return await waiter.promise
  }

  /** Execute explicit desktop command lines through `WireGate` (`local.act`). */
  async act(lines: readonly string[], observe = false, settleMs = 300): Promise<FridayActResult> {
    const requestId = randomBytes(12).toString('hex')
    const waiter = createWaiter<FridayActResult>(
      90_000,
      'local.act',
      () => { this.actWaiters.delete(requestId) },
    )
    const entry: PendingWaiter<FridayActResult> = {
      resolve: waiter.resolve,
      reject: waiter.reject,
      timer: setTimeout(() => {}, 0),
    }
    clearTimeout(entry.timer)
    this.actWaiters.set(requestId, entry)
    this.sendEvent('local.act', { request_id: requestId, lines: [...lines], observe, settle_ms: settleMs })
    return await waiter.promise
  }

  /** Close WebSocket connection and terminate both native client and embedded Python subprocesses cleanly. */
  async close(): Promise<void> {
    if (this.closed) return
    this.closed = true
    this.rejectAll(new Error('Friday engine closed'))
    const ws = this.ws
    this.ws = undefined
    if (ws !== undefined) {
      try {
        ws.close()
      } catch (error) {
        // Ignore already-closed WebSocket teardown errors.
        void error
      }
    }
    const nativeChild = this.nativeChild
    this.nativeChild = undefined
    const child = this.child
    this.child = undefined
    await Promise.all([
      terminateChildProcess(nativeChild),
      terminateChildProcess(child),
    ])
  }

  private waitForReadyEndpoints(child: ChildProcess, stderrLines: readonly string[]): Promise<ReadyEndpoints> {
    return new Promise<ReadyEndpoints>((resolve, reject) => {
      if (child.stdout === null) {
        reject(new Error('Friday engine stdout unavailable'))
        return
      }
      let settled = false
      const timer = setTimeout(() => {
        if (settled) return
        settled = true
        const tail = stderrLines.slice(-4).join(' | ')
        reject(new Error(`Friday engine startup timed out${tail ? `: ${tail}` : ''}`))
      }, 15_000)

      const finish = (fn: () => void): void => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        fn()
      }

      const rl = createInterface({ input: child.stdout })
      rl.on('line', (line) => {
        const trimmed = line.trim()
        if (!trimmed.startsWith('{')) return
        try {
          const parsed = JSON.parse(trimmed) as { ready?: unknown; ws_url?: unknown; control_url?: unknown }
          if (parsed.ready === true && typeof parsed.ws_url === 'string' && parsed.ws_url.startsWith('ws://')) {
            const wsUrl = parsed.ws_url
            const controlUrl = typeof parsed.control_url === 'string' && parsed.control_url.startsWith('ws://')
              ? parsed.control_url
              : wsUrl.replace(/\/v1\/session$/, '/v1/control')
            rl.close()
            finish(() => { resolve({ wsUrl, controlUrl }) })
          }
        } catch (error) {
          // Ignore non-JSON log lines printed before readiness.
          void error
        }
      })

      child.once('error', (err) => {
        finish(() => { reject(new Error(`Failed to spawn Friday Python engine: ${err.message}`)) })
      })
      child.once('exit', (code, signal) => {
        const tail = stderrLines.slice(-4).join(' | ')
        finish(() => {
          reject(new Error(`Friday Python engine exited before ready (code=${String(code)}, signal=${String(signal)})${tail ? `: ${tail}` : ''}`))
        })
      })
    })
  }

  private sendEvent(type: string, data: Record<string, unknown>): void {
    const ws = this.ws
    if (ws === undefined || ws.readyState !== WebSocket.OPEN) {
      throw new Error('Friday engine WebSocket is not connected')
    }
    ws.send(JSON.stringify({ type, data }))
  }

  private notifyUnexpectedClose(reason: string): void {
    this.rejectAll(new Error(reason))
    if (this.closed) return
    this.callbacks.onClosed?.(reason)
    void this.close()
  }

  private rejectAll(err: Error): void {
    if (this.startWaiter !== undefined) {
      const waiter = this.startWaiter
      this.startWaiter = undefined
      waiter.reject(err)
    }
    for (const item of this.modeWaiters) item.reject(err)
    this.modeWaiters = []
    for (const item of this.stopWaiters) item.reject(err)
    this.stopWaiters = []
    for (const item of this.observeWaiters.values()) item.reject(err)
    this.observeWaiters.clear()
    for (const item of this.actWaiters.values()) item.reject(err)
    this.actWaiters.clear()
  }

  private handleMessage(raw: string): void {
    let parsed: { type?: unknown; data?: unknown }
    try {
      parsed = JSON.parse(raw) as { type?: unknown; data?: unknown }
    } catch {
      return
    }
    const type = typeof parsed.type === 'string' ? parsed.type : ''
    const d = typeof parsed.data === 'object' && parsed.data !== null
      ? (parsed.data as Record<string, unknown>)
      : {}

    switch (type) {
      case 'session.created': {
        const proof = typeof d.owner_proof === 'string' ? d.owner_proof : ''
        if (proof !== this.expectedBrainProof) {
          this.startWaiter?.reject(new Error('Friday engine failed owner HMAC verification'))
          this.startWaiter = undefined
          return
        }
        const caps: FridaySessionCapabilities = {
          mode: normalizeMode(d.mode, this.currentMode),
          modes: parseModeList(d.modes),
          killswitch: typeof d.killswitch === 'string' ? d.killswitch : null,
        }
        this.currentMode = caps.mode
        this.startWaiter?.resolve(caps)
        this.startWaiter = undefined
        break
      }
      case 'mode.changed': {
        const caps: FridaySessionCapabilities = {
          mode: normalizeMode(d.mode, this.currentMode),
          modes: parseModeList(d.modes),
          killswitch: typeof d.killswitch === 'string' ? d.killswitch : null,
        }
        this.currentMode = caps.mode
        const first = this.modeWaiters.shift()
        first?.resolve(caps)
        this.callbacks.onModeChanged?.(caps)
        break
      }
      case 'task.stopped': {
        const waiter = this.stopWaiters.shift()
        waiter?.resolve()
        break
      }
      case 'task.updated': {
        const taskId = typeof d.task_id === 'number' ? d.task_id : 0
        const title = typeof d.title === 'string' ? d.title : ''
        const state = typeof d.state === 'string' ? d.state : 'active'
        const notes = Array.isArray(d.notes) ? d.notes.filter((n): n is string => typeof n === 'string') : []
        const origin = d.origin === 'model' ? 'model' : 'user'
        this.callbacks.onTaskUpdated?.({ taskId, title, state, notes, origin })
        break
      }
      case 'confirm.request': {
        const confirmId = typeof d.confirm_id === 'string' ? d.confirm_id : ''
        const summary = typeof d.summary === 'string' ? d.summary : 'Confirm action'
        const countdownSeconds = typeof d.countdown_s === 'number' ? d.countdown_s : 60
        const cmdId = typeof d.cmd_id === 'string' ? d.cmd_id : undefined
        this.callbacks.onConfirmRequest?.({
          confirmId,
          ...cmdId === undefined ? {} : { cmdId },
          summary,
          countdownSeconds,
        })
        break
      }
      case 'say': {
        if (typeof d.text === 'string' && d.text.trim()) {
          this.callbacks.onSay?.(d.text.trim())
        }
        break
      }
      case 'answer': {
        if (typeof d.text === 'string' && d.text.trim()) {
          this.callbacks.onAnswer?.(d.text.trim())
        }
        break
      }
      case 'computer.label.updated': {
        if (typeof d.label === 'string') {
          this.callbacks.onLabel?.(d.label)
        }
        break
      }
      case 'error': {
        const code = typeof d.code === 'string' ? d.code : 'error'
        const message = typeof d.message === 'string' ? d.message : 'Engine error'
        this.callbacks.onError?.(code, message)
        break
      }
      case 'local.observe.result': {
        const requestId = typeof d.request_id === 'string' ? d.request_id : ''
        const waiter = this.observeWaiters.get(requestId)
        if (!waiter) break
        this.observeWaiters.delete(requestId)
        if (d.ok !== true || typeof d.result !== 'object' || d.result === null) {
          waiter.reject(new Error(typeof d.error === 'string' ? d.error : 'local.observe failed'))
          break
        }
        const r = d.result as Record<string, unknown>
        waiter.resolve({
          jpegBase64: typeof r.jpeg === 'string' ? r.jpeg : '',
          seq: typeof r.seq === 'number' ? r.seq : 0,
          width: typeof r.width === 'number' ? r.width : 0,
          height: typeof r.height === 'number' ? r.height : 0,
          mode: normalizeMode(r.mode, this.currentMode),
          modes: parseModeList(r.modes),
          killswitch: typeof r.killswitch === 'string' ? r.killswitch : null,
        })
        break
      }
      case 'local.act.result': {
        const requestId = typeof d.request_id === 'string' ? d.request_id : ''
        const waiter = this.actWaiters.get(requestId)
        if (!waiter) break
        this.actWaiters.delete(requestId)
        if (d.ok !== true) {
          waiter.reject(new Error(typeof d.error === 'string' ? d.error : 'local.act failed'))
          break
        }
        const rawRes = d.result
        if (Array.isArray(rawRes)) {
          waiter.resolve({
            results: rawRes.map(item => (typeof item === 'string' ? item : JSON.stringify(item))),
          })
          break
        }
        if (typeof rawRes === 'object' && rawRes !== null) {
          const obj = rawRes as Record<string, unknown>
          const results = Array.isArray(obj.results)
            ? obj.results.map(item => (typeof item === 'string' ? item : JSON.stringify(item)))
            : []
          const hasObs = typeof obj.jpeg === 'string'
          waiter.resolve({
            results,
            ...typeof obj.changed === 'boolean' ? { changed: obj.changed } : {},
            ...hasObs ? {
              observation: {
                jpegBase64: obj.jpeg as string,
                seq: typeof obj.seq === 'number' ? obj.seq : 0,
                width: typeof obj.width === 'number' ? obj.width : 0,
                height: typeof obj.height === 'number' ? obj.height : 0,
                mode: normalizeMode(obj.mode, this.currentMode),
                modes: parseModeList(obj.modes),
                killswitch: typeof obj.killswitch === 'string' ? obj.killswitch : null,
              },
            } : {},
          })
          break
        }
        waiter.resolve({ results: [] })
        break
      }
      default:
        break
    }
  }
}
