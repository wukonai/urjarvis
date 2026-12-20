import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

interface FakeWebContents extends EventEmitter {
  readonly id: number
  readonly mainFrame: { url: string }
  readonly setWindowOpenHandler: ReturnType<typeof vi.fn>
  getURL(): string
}

interface FakeWindowState {
  options: Record<string, unknown>
  shown: boolean
  shownInactive: boolean
  focused: boolean
  bounds: { x: number; y: number; width: number; height: number }
  contentProtected: boolean
  alwaysOnTop: boolean
  level: string | undefined
  allWorkspaces: boolean
  loadedUrl: string | undefined
  destroyed: boolean
  webContents: FakeWebContents
  handlers: Record<string, ((...args: unknown[]) => void)[]>
}

const electron = vi.hoisted(() => ({
  windows: [] as FakeWindowState[],
  loadURL: vi.fn<(url: string) => Promise<void>>(async () => {}),
  openExternal: vi.fn<(url: string) => Promise<void>>(async () => {}),
}))

vi.mock('electron', () => {
  const createdWindows = electron.windows
  const openExternal = electron.openExternal
  class FakeBrowserWindow {
    private readonly state: FakeWindowState
    readonly webContents: FakeWebContents

    constructor(options: Record<string, unknown>) {
      const bounds = {
        x: Number(options.x ?? 0),
        y: Number(options.y ?? 0),
        width: Number(options.width ?? 196),
        height: Number(options.height ?? 112),
      }
      const webContents = Object.assign(new EventEmitter(), {
        id: 99,
        mainFrame: { url: '' },
        setWindowOpenHandler: vi.fn(),
        getURL: () => this.state.loadedUrl ?? '',
      }) as FakeWebContents
      this.webContents = webContents
      this.state = {
        options,
        shown: false,
        shownInactive: false,
        focused: false,
        bounds,
        contentProtected: false,
        alwaysOnTop: false,
        level: undefined,
        allWorkspaces: false,
        loadedUrl: undefined,
        destroyed: false,
        webContents,
        handlers: {},
      }
      createdWindows.push(this.state)
    }

    isDestroyed() { return this.state.destroyed }
    setContentProtection(val: boolean) { this.state.contentProtected = val }
    setAlwaysOnTop(val: boolean, level?: string) {
      this.state.alwaysOnTop = val
      this.state.level = level
    }

    setVisibleOnAllWorkspaces(val: boolean) { this.state.allWorkspaces = val }
    async loadURL(url: string) {
      this.state.loadedUrl = url
      this.state.webContents.mainFrame.url = url
      await electron.loadURL(url)
      if (this.state.destroyed) throw new Error('window destroyed while loading')
    }

    show() { this.state.shown = true }
    showInactive() {
      this.state.shown = true
      this.state.shownInactive = true
    }

    hide() { this.state.shown = false }
    focus() { this.state.focused = true }
    blur() { this.state.focused = false }
    isFocused() { return this.state.focused }
    isVisible() { return this.state.shown }
    getBounds() { return { ...this.state.bounds } }
    setBounds(next: { x: number; y: number; width: number; height: number }) {
      this.state.bounds = { ...next }
    }

    on(event: string, listener: (...args: unknown[]) => void) {
      this.state.handlers[event] ??= []
      this.state.handlers[event].push(listener)
    }

    destroy() {
      this.state.destroyed = true
      for (const listener of this.state.handlers.closed ?? []) listener()
    }
  }

  return {
    BrowserWindow: FakeBrowserWindow,
    screen: {
      getPrimaryDisplay: () => ({ workArea: { x: 0, y: 25, width: 1440, height: 875 } }),
      getDisplayMatching: () => ({ workArea: { x: 0, y: 25, width: 1440, height: 875 } }),
    },
    shell: { openExternal },
  }
})

import {
  createFridayWindowController,
  FRIDAY_WINDOW_DEFAULT_HEIGHT,
  FRIDAY_WINDOW_DEFAULT_WIDTH,
  FRIDAY_WINDOW_MAX_HEIGHT,
  FRIDAY_WINDOW_MIN_HEIGHT,
  FRIDAY_WINDOW_MIN_WIDTH,
  FRIDAY_WINDOW_WIDTH,
} from '../src/friday-window.ts'

beforeEach(() => {
  electron.windows.length = 0
  electron.loadURL.mockReset().mockResolvedValue(undefined)
  electron.openExternal.mockReset().mockResolvedValue(undefined)
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('friday-window', () => {
  it('opens an independent always-on-top capture-protected HUD at top-center without hiding Jarvis, resizes symmetrically, and hides cleanly on exit', async () => {
    const controller = createFridayWindowController({
      appPreload: '/tmp/preload-app.cjs',
      applicationUrl: 'dsh-app://app/',
      isQuitting: () => false,
    })

    await controller.enter()
    expect(electron.windows).toHaveLength(1)
    const hud = electron.windows[0]!
    // packages/jarvis/friday/README.md promises a capture-protected floating bar.
    expect(hud.contentProtected).toBe(true)
    expect(hud.alwaysOnTop).toBe(true)
    expect(hud.level).toBe('floating')
    expect(hud.allWorkspaces).toBe(true)
    expect(hud.options.hasShadow).toBe(false)
    expect(hud.options.vibrancy).toBeUndefined()
    expect(hud.loadedUrl).toBe('dsh-app://app/?fridaySurface=floating')
    expect(hud.shown).toBe(true)
    expect(hud.shownInactive).toBe(true)
    expect(hud.focused).toBe(false)
    expect(hud.bounds).toEqual({
      x: Math.round((1440 - FRIDAY_WINDOW_DEFAULT_WIDTH) / 2),
      y: 37,
      width: FRIDAY_WINDOW_DEFAULT_WIDTH,
      height: FRIDAY_WINDOW_DEFAULT_HEIGHT,
    })

    const initialTop = hud.bounds.y
    const initialCenter = hud.bounds.x + hud.bounds.width / 2
    controller.resize(220, 328)
    expect(hud.bounds.height).toBe(220)
    expect(hud.bounds.width).toBe(328)
    expect(hud.bounds.y).toBe(initialTop)
    expect(hud.bounds.x + hud.bounds.width / 2).toBe(initialCenter)

    controller.resize(9999, 9999)
    expect(hud.bounds.height).toBe(FRIDAY_WINDOW_MAX_HEIGHT)
    expect(hud.bounds.width).toBe(FRIDAY_WINDOW_WIDTH)
    expect(hud.bounds.y).toBe(initialTop)
    controller.resize(10, 50)
    expect(hud.bounds.height).toBe(FRIDAY_WINDOW_MIN_HEIGHT)
    expect(hud.bounds.width).toBe(FRIDAY_WINDOW_MIN_WIDTH)
    expect(hud.bounds.y).toBe(initialTop)

    await controller.exit()
    expect(hud.shown).toBe(false)

    controller.dispose()
    expect(hud.destroyed).toBe(true)
  })

  it('blocks external and cross-origin navigation while allowing the application surface', async () => {
    const controller = createFridayWindowController({
      appPreload: '/tmp/preload-app.cjs',
      applicationUrl: 'dsh-app://app/',
      isQuitting: () => false,
    })
    await controller.enter()
    const hud = electron.windows[0]!

    const evil = { preventDefault: vi.fn() }
    hud.webContents.emit('will-navigate', evil, 'https://evil.example/')
    expect(evil.preventDefault).toHaveBeenCalledOnce()
    expect(electron.openExternal).toHaveBeenCalledWith('https://evil.example/')

    electron.openExternal.mockClear()
    const redirect = { preventDefault: vi.fn() }
    hud.webContents.emit('will-redirect', redirect, 'https://evil.example/redirect')
    expect(redirect.preventDefault).toHaveBeenCalledOnce()
    expect(electron.openExternal).not.toHaveBeenCalled()

    const internal = { preventDefault: vi.fn() }
    hud.webContents.emit('will-navigate', internal, 'dsh-app://app/session/task-1')
    expect(internal.preventDefault).not.toHaveBeenCalled()
    expect(electron.openExternal).not.toHaveBeenCalled()
  })

  it('recreates the HUD on the next enter after the main frame fails to load', async () => {
    const controller = createFridayWindowController({
      appPreload: '/tmp/preload-app.cjs',
      applicationUrl: 'dsh-app://app/',
      isQuitting: () => false,
    })
    await controller.enter()
    const first = electron.windows[0]!
    first.webContents.emit('did-fail-load', {}, -2, 'failed', 'dsh-app://app/?fridaySurface=floating', true)
    expect(first.destroyed).toBe(true)
    expect(controller.webContents()).toBeUndefined()

    await controller.enter()
    expect(electron.windows).toHaveLength(2)
    const second = electron.windows[1]!
    expect(second.destroyed).toBe(false)
    expect(second.shown).toBe(true)
    expect(controller.webContents()).toBe(second.webContents)
  })

  it('discards a failed initial load so the following enter recovers with a fresh window', async () => {
    electron.loadURL.mockRejectedValueOnce(new Error('ERR_FAILED'))
    const controller = createFridayWindowController({
      appPreload: '/tmp/preload-app.cjs',
      applicationUrl: 'dsh-app://app/',
      isQuitting: () => false,
    })
    await expect(controller.enter()).rejects.toThrow('ERR_FAILED')
    expect(electron.windows).toHaveLength(1)
    expect(electron.windows[0]!.destroyed).toBe(true)
    expect(controller.webContents()).toBeUndefined()

    await controller.enter()
    expect(electron.windows).toHaveLength(2)
    expect(electron.windows[1]!.shown).toBe(true)
  })

  it('recreates the HUD after the renderer process exits', async () => {
    const controller = createFridayWindowController({
      appPreload: '/tmp/preload-app.cjs',
      applicationUrl: 'dsh-app://app/',
      isQuitting: () => false,
    })
    await controller.enter()
    const first = electron.windows[0]!
    first.webContents.emit('render-process-gone', {}, { reason: 'crashed' })
    expect(first.destroyed).toBe(true)

    await controller.enter()
    expect(electron.windows).toHaveLength(2)
    expect(electron.windows[1]!.shown).toBe(true)
  })
})
