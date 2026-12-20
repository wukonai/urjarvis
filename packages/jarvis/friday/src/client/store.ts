/** Reactive client store and RPC operation wrappers for `@urjarvis/dsh-friday`. */

import type { ObservableSnapshot } from '@deepseek-ai/dsh-client-store'
import type { TypertRemoteNamespaceMap } from '@deepseek-ai/dsh-typert-protocol'
import type {
  FridayExecutionMode,
  FridayListeningMode,
  FridayView,
} from '../types.ts'
import type { MicSnapshot, VadListener } from './vad-listener.ts'

/** Optional Electron desktop Skydive window bridge exposed by preload when running inside desktop app. */
export interface DesktopFridayApi {
  enter(): Promise<void>
  exit(): Promise<void>
  resize(height: number, width?: number): Promise<void>
  yieldFocus?(): Promise<void>
}

/** Combined Host Friday view and local browser microphone capture state. */
export interface FridayClientState {
  readonly view: FridayView | undefined
  readonly mic: MicSnapshot
  readonly rpcError?: string | undefined
  readonly isFloatingSurface: boolean
  readonly hasDesktopShell: boolean
}

type MountedFridayRemote = TypertRemoteNamespaceMap['urjarvisFriday']

/** Observable store combining streamed Host `FridayView` snapshots and local `VadListener` state. */
export class FridayStore implements ObservableSnapshot<FridayClientState> {
  private readonly listeners = new Set<() => void>()
  private snapshot: FridayClientState

  constructor(isFloatingSurface: boolean, hasDesktopShell: boolean) {
    this.snapshot = {
      view: undefined,
      mic: { state: 'off', level: 0, muted: false, deviceId: '' },
      isFloatingSurface,
      hasDesktopShell,
    }
  }

  getSnapshot(): FridayClientState {
    return this.snapshot
  }

  /**
   * Subscribe to store updates.
   * @param listener - callback invoked when snapshot changes.
   * @returns disposer that unsubscribes the listener.
   */
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  /**
   * Publish an updated host view snapshot.
   * @param view - latest service snapshot, or `undefined` when unavailable.
   */
  publishView(view: FridayView | undefined): void {
    this.snapshot = { ...this.snapshot, view }
    for (const listener of this.listeners) listener()
  }

  /**
   * Publish updated local microphone listener state.
   * @param mic - current microphone status snapshot.
   */
  publishMic(mic: MicSnapshot): void {
    this.snapshot = { ...this.snapshot, mic }
    for (const listener of this.listeners) listener()
  }

  /**
   * Publish or clear a client-side RPC failure message so transport/service errors remain visible.
   * @param rpcError - latest RPC error text, or `undefined` to clear.
   */
  publishRpcError(rpcError: string | undefined): void {
    if (this.snapshot.rpcError === rpcError) return
    this.snapshot = { ...this.snapshot, rpcError }
    for (const listener of this.listeners) listener()
  }
}

/** UI action handlers bound by React components (`FridayBrandButton` and `FridayFloatingSurface`). */
export interface FridayOperations {
  enter(): Promise<void>
  exit(): Promise<void>
  setMode(mode: FridayExecutionMode): Promise<void>
  setListeningMode(mode: FridayListeningMode): Promise<void>
  stopTask(): Promise<void>
  replyConfirm(confirmId: string, approved: boolean): Promise<void>
  submitText(text: string): Promise<void>
  confirmEntry(entryId: string): Promise<void>
  dismissEntry(entryId: string): Promise<void>
  clearHistory(): Promise<void>
  toggleMute(): void
  selectDevice(deviceId: string): Promise<void>
  reportFloatingSize(width: number, height: number): void
  yieldFloatingFocus(): void
}

/**
 * Read `window.dshDesktop?.friday` safely without type casts to `unknown`.
 * @returns Electron Friday IPC bridge, or `undefined` in browser/Web contexts.
 */
export function detectDesktopFridayBridge(): DesktopFridayApi | undefined {
  const root: unknown = globalThis
  if (typeof root !== 'object' || root === null) return undefined
  const desktop: unknown = Reflect.get(root, 'dshDesktop')
  if (typeof desktop !== 'object' || desktop === null) return undefined
  const friday: unknown = Reflect.get(desktop, 'friday')
  if (typeof friday !== 'object' || friday === null) return undefined
  const enter: unknown = Reflect.get(friday, 'enter')
  const exit: unknown = Reflect.get(friday, 'exit')
  const resize: unknown = Reflect.get(friday, 'resize')
  if (typeof enter !== 'function' || typeof exit !== 'function' || typeof resize !== 'function') {
    return undefined
  }
  return friday as DesktopFridayApi
}

/**
 * Detect whether the current page is the dedicated Electron Skydive floating Friday window.
 * @returns `true` when `?fridaySurface=floating` is present.
 */
export function detectFloatingSurface(): boolean {
  if (typeof location === 'undefined') return false
  try {
    return new URLSearchParams(location.search).get('fridaySurface') === 'floating'
  } catch {
    return false
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * Build typed UI actions calling `urjarvisFriday` Typert RPCs, `VadListener`, and Desktop window IPC.
 * Every remote RPC clears a stale client error on entry, publishes the resulting view on success,
 * and records a failed result or thrown transport error on the store so the surface can report it.
 * @param remote - mounted Friday Typert client remote.
 * @param store - client store holding UI and microphone state.
 * @param vad - optional local VAD microphone listener.
 * @param desktopBridge - optional Electron Friday window IPC bridge.
 * @param isFloatingSurface - whether this mount runs inside the Electron floating window.
 * @returns bound UI operation callbacks.
 */
export function createFridayOperations(
  remote: MountedFridayRemote,
  store: FridayStore,
  vad: VadListener | undefined,
  desktopBridge: DesktopFridayApi | undefined,
  isFloatingSurface: boolean,
): FridayOperations {
  let activeWidth = 0
  let activeHeight = 0

  /**
   * Run one remote view-returning RPC and settle the shared store state.
   * @param call - RPC invocation returning the latest host view.
   * @returns `true` when the remote reported a successful view.
   */
  const runViewOperation = async (call: () => Promise<Awaited<ReturnType<MountedFridayRemote['start']>>>): Promise<boolean> => {
    store.publishRpcError(undefined)
    try {
      const res = await call()
      if (res.ok) {
        store.publishView(res.value)
        return true
      }
      store.publishRpcError(res.error.message)
      return false
    } catch (error) {
      store.publishRpcError(errorMessage(error))
      return false
    }
  }

  return {
    async enter() {
      const started = await runViewOperation(() => remote.start())
      if (!started) return
      try {
        if (desktopBridge !== undefined && !isFloatingSurface) {
          await desktopBridge.enter()
          return
        }
        if (vad !== undefined) {
          await vad.start()
        }
      } catch (error) {
        store.publishRpcError(errorMessage(error))
        throw error
      }
    },
    async exit() {
      store.publishRpcError(undefined)
      try {
        if (vad !== undefined) {
          await vad.stop()
        }
        const res = await remote.stop()
        if (res.ok) store.publishView(res.value)
        else store.publishRpcError(res.error.message)
        if (desktopBridge !== undefined) {
          await desktopBridge.exit()
        }
      } catch (error) {
        store.publishRpcError(errorMessage(error))
        throw error
      }
    },
    async setMode(mode) {
      await runViewOperation(() => remote.setMode(mode))
    },
    async setListeningMode(mode) {
      await runViewOperation(() => remote.setListeningMode(mode))
    },
    async stopTask() {
      await runViewOperation(() => remote.stopTask())
    },
    async replyConfirm(confirmId, approved) {
      await runViewOperation(() => remote.replyConfirm(confirmId, approved))
    },
    async submitText(text) {
      const trimmed = text.trim()
      if (!trimmed) return
      await runViewOperation(() => remote.submitText(trimmed))
    },
    async confirmEntry(entryId) {
      await runViewOperation(() => remote.confirmEntry(entryId))
    },
    async dismissEntry(entryId) {
      await runViewOperation(() => remote.dismissEntry(entryId))
    },
    async clearHistory() {
      await runViewOperation(() => remote.clearHistory())
    },
    toggleMute() {
      if (vad === undefined) return
      vad.setMuted(!vad.getSnapshot().muted)
    },
    async selectDevice(deviceId) {
      if (vad === undefined) return
      await vad.selectDevice(deviceId)
    },
    reportFloatingSize(width, height) {
      if (desktopBridge === undefined || !isFloatingSurface) return
      const roundedWidth = Math.ceil(width)
      const roundedHeight = Math.ceil(height)
      if (roundedWidth <= 0 || roundedHeight <= 0) return
      if (Math.abs(roundedWidth - activeWidth) < 2 && Math.abs(roundedHeight - activeHeight) < 2) return
      activeWidth = roundedWidth
      activeHeight = roundedHeight
      desktopBridge.resize(roundedHeight, roundedWidth).catch((error: unknown) => {
        store.publishRpcError(errorMessage(error))
      })
    },
    yieldFloatingFocus() {
      if (desktopBridge === undefined || !isFloatingSurface) return
      void desktopBridge.yieldFocus?.().catch((error: unknown) => {
        store.publishRpcError(errorMessage(error))
      })
    },
  }
}
