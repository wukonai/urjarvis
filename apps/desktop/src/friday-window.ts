/** Frameless, always-on-top, capture-protected floating Skydive window for Friday mode. */

import { BrowserWindow, screen, shell, type WebContents } from 'electron'

/** Width of the floating Skydive Friday HUD window in DIPs. */
export const FRIDAY_WINDOW_WIDTH = 384
/** Minimum allowed height of the floating Friday HUD window in DIPs. */
export const FRIDAY_WINDOW_MIN_HEIGHT = 96
/** Default height of the compact floating Friday HUD window in DIPs. */
export const FRIDAY_WINDOW_DEFAULT_HEIGHT = 108
/** Maximum allowed height of the expanded Friday HUD drawer in DIPs. */
export const FRIDAY_WINDOW_MAX_HEIGHT = 320
const MARGIN = 12

/** Lifecycle and sizing controller for Desktop's floating Friday companion window. */
export interface FridayWindowController {
  /** Enter Friday Skydive mode: hide the main Jarvis window and show/focus the floating window. */
  enter(): Promise<void>
  /** Exit Friday Skydive mode: hide the floating window and restore/focus the main Jarvis window. */
  exit(): Promise<void>
  /** Adjust the floating window height while keeping its bottom edge anchored. */
  resize(height: number): void
  /** Return the floating window's current `WebContents` if created and alive. */
  webContents(): WebContents | undefined
  /** Destroy the floating window during application shutdown. */
  dispose(): void
}

/** Options required to construct {@link createFridayWindowController}. */
export interface FridayWindowOptions {
  readonly appPreload: string
  readonly applicationUrl: string
  readonly getMainWindow: () => BrowserWindow | undefined
  readonly hideMainWindow: (window: BrowserWindow) => void
  readonly isQuitting: () => boolean
}

function clampHeight(rawHeight: number): number {
  if (!Number.isFinite(rawHeight)) return FRIDAY_WINDOW_DEFAULT_HEIGHT
  return Math.max(FRIDAY_WINDOW_MIN_HEIGHT, Math.min(FRIDAY_WINDOW_MAX_HEIGHT, Math.round(rawHeight)))
}

function floatingUrl(applicationUrl: string): string {
  const url = new URL(applicationUrl)
  url.searchParams.set('fridaySurface', 'floating')
  return url.href
}

/**
 * Create a lazy Electron window controller managing Desktop's Skydive morph between `mainWindow`
 * and the always-on-top, capture-protected Friday HUD (`?fridaySurface=floating`).
 * @param options - preload path, app URL, main window accessors, and shutdown guard.
 * @returns floating Friday window controller.
 */
export function createFridayWindowController(options: FridayWindowOptions): FridayWindowController {
  let window: BrowserWindow | undefined
  let loading: Promise<void> | undefined

  const createOrGetWindow = (): { win: BrowserWindow; loadPromise: Promise<void> } => {
    if (window !== undefined && !window.isDestroyed()) {
      return { win: window, loadPromise: loading ?? Promise.resolve() }
    }
    const workArea = screen.getPrimaryDisplay().workArea
    const height = FRIDAY_WINDOW_DEFAULT_HEIGHT
    const x = workArea.x + Math.round((workArea.width - FRIDAY_WINDOW_WIDTH) / 2)
    const y = workArea.y + MARGIN

    const win = new BrowserWindow({
      width: FRIDAY_WINDOW_WIDTH,
      height,
      x,
      y,
      frame: false,
      transparent: true,
      resizable: false,
      minimizable: false,
      maximizable: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      hasShadow: false,
      show: false,
      backgroundColor: '#00000000',
      ...(process.platform === 'darwin'
        ? {
          acceptFirstMouse: true,
        }
        : {}),
      webPreferences: {
        preload: options.appPreload,
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
        webSecurity: true,
        devTools: true,
      },
    })

    win.setContentProtection(true)
    win.setAlwaysOnTop(true, 'floating')
    win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })
    win.webContents.setWindowOpenHandler(({ url }) => {
      if (['http:', 'https:'].includes(new URL(url).protocol)) void shell.openExternal(url)
      return { action: 'deny' }
    })

    win.on('close', (event) => {
      if (options.isQuitting()) return
      event.preventDefault()
      win.hide()
      const main = options.getMainWindow()
      if (main !== undefined && !main.isDestroyed()) {
        main.show()
        main.focus()
      }
    })
    win.on('closed', () => {
      if (window === win) {
        window = undefined
        loading = undefined
      }
    })

    window = win
    loading = win.loadURL(floatingUrl(options.applicationUrl))
    return { win, loadPromise: loading }
  }

  return {
    async enter() {
      if (options.isQuitting()) return
      const { win, loadPromise } = createOrGetWindow()
      const main = options.getMainWindow()
      if (main !== undefined && !main.isDestroyed()) {
        options.hideMainWindow(main)
      }
      await loadPromise
      if (options.isQuitting() || win.isDestroyed()) return
      win.setAlwaysOnTop(true, 'floating')
      win.show()
      win.focus()
    },

    exit() {
      if (window !== undefined && !window.isDestroyed()) {
        window.hide()
      }
      const main = options.getMainWindow()
      if (!options.isQuitting() && main !== undefined && !main.isDestroyed()) {
        main.show()
        main.focus()
      }
      return Promise.resolve()
    },

    resize(height: number) {
      if (window === undefined || window.isDestroyed()) return
      const bounds = window.getBounds()
      const workArea = screen.getDisplayMatching(bounds).workArea
      const maxFittingHeight = Math.max(FRIDAY_WINDOW_MIN_HEIGHT, workArea.y + workArea.height - bounds.y - MARGIN)
      const nextHeight = Math.min(clampHeight(height), maxFittingHeight)
      if (bounds.height === nextHeight) return
      window.setBounds({
        x: bounds.x,
        y: bounds.y,
        width: bounds.width,
        height: nextHeight,
      })
    },

    webContents() {
      return window !== undefined && !window.isDestroyed() ? window.webContents : undefined
    },

    dispose() {
      if (window !== undefined && !window.isDestroyed()) {
        window.destroy()
      }
      window = undefined
      loading = undefined
    },
  }
}
