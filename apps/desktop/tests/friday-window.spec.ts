import { describe, expect, it, vi } from 'vitest'

const createdWindows: Array<{
  options: Record<string, unknown>
  shown: boolean
  focused: boolean
  bounds: { x: number; y: number; width: number; height: number }
  contentProtected: boolean
  alwaysOnTop: boolean
  level: string | undefined
  allWorkspaces: boolean
  loadedUrl: string | undefined
  destroyed: boolean
  handlers: Record<string, ((...args: unknown[]) => void)[]>
}> = []

vi.mock('electron', () => {
  class FakeBrowserWindow {
    readonly webContents = {
      id: 99,
      setWindowOpenHandler: vi.fn(),
    }

    private readonly state: (typeof createdWindows)[number]

    constructor(options: Record<string, unknown>) {
      this.state = {
        options,
        shown: false,
        focused: false,
        bounds: {
          x: Number(options.x ?? 0),
          y: Number(options.y ?? 0),
          width: Number(options.width ?? 384),
          height: Number(options.height ?? 108),
        },
        contentProtected: false,
        alwaysOnTop: false,
        level: undefined,
        allWorkspaces: false,
        loadedUrl: undefined,
        destroyed: false,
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
    async loadURL(url: string) { this.state.loadedUrl = url }
    show() { this.state.shown = true }
    hide() { this.state.shown = false }
    focus() { this.state.focused = true }
    getBounds() { return { ...this.state.bounds } }
    setBounds(next: { x: number; y: number; width: number; height: number }) {
      this.state.bounds = { ...next }
    }

    on(event: string, listener: (...args: unknown[]) => void) {
      this.state.handlers[event] ??= []
      this.state.handlers[event].push(listener)
    }

    destroy() { this.state.destroyed = true }
  }

  return {
    BrowserWindow: FakeBrowserWindow,
    screen: {
      getPrimaryDisplay: () => ({ workArea: { x: 0, y: 25, width: 1440, height: 875 } }),
      getDisplayMatching: () => ({ workArea: { x: 0, y: 25, width: 1440, height: 875 } }),
    },
    shell: { openExternal: vi.fn() },
  }
})

import {
  createFridayWindowController,
  FRIDAY_WINDOW_DEFAULT_HEIGHT,
  FRIDAY_WINDOW_MAX_HEIGHT,
  FRIDAY_WINDOW_MIN_HEIGHT,
  FRIDAY_WINDOW_WIDTH,
} from '../src/friday-window.ts'

describe('friday-window', () => {
  it('hides mainWindow, creates an always-on-top capture-protected HUD at top-center, resizes downward, and restores on exit', async () => {
    createdWindows.length = 0
    const main = {
      isDestroyed: () => false,
      show: vi.fn(),
      focus: vi.fn(),
    }
    const hideMainWindow = vi.fn()

    const controller = createFridayWindowController({
      appPreload: '/tmp/preload-app.cjs',
      applicationUrl: 'dsh-app://app/',
      getMainWindow: () => main as never,
      hideMainWindow,
      isQuitting: () => false,
    })

    await controller.enter()
    expect(hideMainWindow).toHaveBeenCalledWith(main)
    expect(createdWindows).toHaveLength(1)
    const hud = createdWindows[0]!
    expect(hud.contentProtected).toBe(true)
    expect(hud.alwaysOnTop).toBe(true)
    expect(hud.level).toBe('floating')
    expect(hud.allWorkspaces).toBe(true)
    expect(hud.options.hasShadow).toBe(false)
    expect(hud.options.vibrancy).toBeUndefined()
    expect(hud.loadedUrl).toBe('dsh-app://app/?fridaySurface=floating')
    expect(hud.shown).toBe(true)
    expect(hud.bounds).toEqual({
      x: 528,
      y: 37,
      width: FRIDAY_WINDOW_WIDTH,
      height: FRIDAY_WINDOW_DEFAULT_HEIGHT,
    })

    const initialTop = hud.bounds.y
    controller.resize(220)
    expect(hud.bounds.height).toBe(220)
    expect(hud.bounds.y).toBe(initialTop)

    controller.resize(9999)
    expect(hud.bounds.height).toBe(FRIDAY_WINDOW_MAX_HEIGHT)
    expect(hud.bounds.y).toBe(initialTop)
    controller.resize(10)
    expect(hud.bounds.height).toBe(FRIDAY_WINDOW_MIN_HEIGHT)
    expect(hud.bounds.y).toBe(initialTop)

    await controller.exit()
    expect(hud.shown).toBe(false)
    expect(main.show).toHaveBeenCalledOnce()
    expect(main.focus).toHaveBeenCalledOnce()

    controller.dispose()
    expect(hud.destroyed).toBe(true)
  })
})
