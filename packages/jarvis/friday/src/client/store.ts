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
  resize(height: number): Promise<void>
}

/** Combined Host Friday view and local browser microphone capture state. */
export interface FridayClientState {
  readonly view: FridayView | undefined
  readonly mic: MicSnapshot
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
  reportFloatingHeight(height: number): void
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

/**
 * Build typed UI actions calling `urjarvisFriday` Typert RPCs, `VadListener`, and Desktop window IPC.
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
  let activeHeight = 0
  return {
    async enter() {
      if (desktopBridge !== undefined && !isFloatingSurface) {
        await desktopBridge.enter()
        return
      }
      const res = await remote.start()
      if (res.ok) store.publishView(res.value)
      if (vad !== undefined) {
        await vad.start()
      }
    },
    async exit() {
      if (vad !== undefined) {
        await vad.stop()
      }
      const res = await remote.stop()
      if (res.ok) store.publishView(res.value)
      if (desktopBridge !== undefined && isFloatingSurface) {
        await desktopBridge.exit()
      }
    },
    async setMode(mode) {
      const res = await remote.setMode(mode)
      if (res.ok) store.publishView(res.value)
    },
    async setListeningMode(mode) {
      const res = await remote.setListeningMode(mode)
      if (res.ok) store.publishView(res.value)
    },
    async stopTask() {
      const res = await remote.stopTask()
      if (res.ok) store.publishView(res.value)
    },
    async replyConfirm(confirmId, approved) {
      const res = await remote.replyConfirm(confirmId, approved)
      if (res.ok) store.publishView(res.value)
    },
    async submitText(text) {
      const trimmed = text.trim()
      if (!trimmed) return
      const res = await remote.submitText(trimmed)
      if (res.ok) store.publishView(res.value)
    },
    async confirmEntry(entryId) {
      const res = await remote.confirmEntry(entryId)
      if (res.ok) store.publishView(res.value)
    },
    async dismissEntry(entryId) {
      const res = await remote.dismissEntry(entryId)
      if (res.ok) store.publishView(res.value)
    },
    async clearHistory() {
      const res = await remote.clearHistory()
      if (res.ok) store.publishView(res.value)
    },
    toggleMute() {
      if (vad === undefined) return
      vad.setMuted(!vad.getSnapshot().muted)
    },
    async selectDevice(deviceId) {
      if (vad === undefined) return
      await vad.selectDevice(deviceId)
    },
    reportFloatingHeight(height) {
      if (desktopBridge === undefined || !isFloatingSurface) return
      const rounded = Math.ceil(height)
      if (rounded <= 0 || Math.abs(rounded - activeHeight) < 2) return
      activeHeight = rounded
      void desktopBridge.resize(rounded)
    },
  }
}
