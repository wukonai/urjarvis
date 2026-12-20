/** Frameless, always-on-top, capture-protected, independent floating Skydive window for Friday mode. */

import { BrowserWindow, screen, shell, type WebContents } from 'electron'

/** Default compact width of the floating Friday HUD window in DIPs. */
export const FRIDAY_WINDOW_DEFAULT_WIDTH = 196
/** Minimum allowed width of the floating Friday HUD window in DIPs. */
export const FRIDAY_WINDOW_MIN_WIDTH = 168
/** Maximum allowed width of the floating Skydive Friday HUD window in DIPs. */
export const FRIDAY_WINDOW_WIDTH = 396
/** Minimum allowed height of the floating Friday HUD window in DIPs. */
export const FRIDAY_WINDOW_MIN_HEIGHT = 96
/** Default height of the compact floating Friday HUD window in DIPs. */
export const FRIDAY_WINDOW_DEFAULT_HEIGHT = 116
/** Maximum allowed height of the expanded Friday HUD drawer in DIPs. */
export const FRIDAY_WINDOW_MAX_HEIGHT = 380
const MARGIN = 12

/** Lifecycle and sizing controller for Desktop's floating Friday companion window. */
export interface FridayWindowController {
  /** Show the independent always-on-top floating Friday window without disturbing Jarvis. */
  enter(): Promise<void>
  /** Hide the floating Friday window without disturbing Jarvis. */
  exit(): Promise<void>
  /** Adjust the floating window size, keeping its top edge anchored and horizontal center stable. */
  resize(height: number, width?: number): void
  /** Release keyboard focus from the floating panel back to the previously active macOS application. */
  yieldFocus(): void
  /** Return the floating window's current `WebContents` if created and alive. */
  webContents(): WebContents | undefined
  /** Destroy the floating window during application shutdown. */
  dispose(): void
}

/** Options required to construct {@link createFridayWindowController}. */
export interface FridayWindowOptions {
  readonly appPreload: string
  readonly applicationUrl: string
  readonly isQuitting: () => boolean
}

function clampHeight(rawHeight: number): number {
  if (!Number.isFinite(rawHeight)) return FRIDAY_WINDOW_DEFAULT_HEIGHT
  return Math.max(FRIDAY_WINDOW_MIN_HEIGHT, Math.min(FRIDAY_WINDOW_MAX_HEIGHT, Math.round(rawHeight)))
}

function clampWidth(rawWidth: number | undefined): number {
  if (rawWidth === undefined || !Number.isFinite(rawWidth)) return FRIDAY_WINDOW_DEFAULT_WIDTH
  return Math.max(FRIDAY_WINDOW_MIN_WIDTH, Math.min(FRIDAY_WINDOW_WIDTH, Math.round(rawWidth)))
}

function floatingUrl(applicationUrl: string): string {
  const url = new URL(applicationUrl)
  url.searchParams.set('fridaySurface', 'floating')
  return url.href
}

function navigateExternal(url: string): void {
  let destination: URL
  try {
    destination = new URL(url)
  } catch (error) {
    // Malformed destinations are dropped rather than forwarded to the operating system.
    void error
    return
  }
  if (destination.protocol === 'http:' || destination.protocol === 'https:') void shell.openExternal(url)
}

function isAllowedNavigation(destinationUrl: string, applicationUrl: string, currentUrl: string): boolean {
  try {
    const destination = new URL(destinationUrl)
    const application = new URL(applicationUrl)
    // Only the application's own dsh-app origin, or the same HTTP origin as the already-loaded page.
    if (destination.protocol === application.protocol && destination.hostname === application.hostname) return true
    if (destination.protocol !== 'http:' && destination.protocol !== 'https:') return false
    if (currentUrl === '') return false
    const current = new URL(currentUrl)
    return destination.protocol === current.protocol && destination.origin === current.origin
  } catch {
    return false
  }
}

/**
 * Create a lazy Electron window controller managing Desktop's independent always-on-top Friday HUD
 * (`?fridaySurface=floating`). Showing, hiding, or closing it never hides or steals Jarvis's main window.
 * @param options - preload path, app URL, and shutdown guard.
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
    const width = FRIDAY_WINDOW_DEFAULT_WIDTH
    const height = FRIDAY_WINDOW_DEFAULT_HEIGHT
    const x = workArea.x + Math.round((workArea.width - width) / 2)
    const y = workArea.y + MARGIN

    const win = new BrowserWindow({
      width,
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
          type: 'panel',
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

    // Friday's floating HUD is a capture-protected surface: its content must be excluded from
    // screen capture and recording just like the contract in packages/jarvis/friday/README.md.
    win.setContentProtection(true)
    win.setAlwaysOnTop(true, 'floating')
    win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })
    win.webContents.setWindowOpenHandler(({ url }) => {
      navigateExternal(url)
      return { action: 'deny' }
    })
    const currentUrl = (): string => {
      const contents = win.webContents as { getURL?: () => string }
      return typeof contents.getURL === 'function' ? contents.getURL() : ''
    }
    win.webContents.on('will-navigate', (event, url) => {
      if (isAllowedNavigation(url, options.applicationUrl, currentUrl())) return
      event.preventDefault()
      navigateExternal(url)
    })
    win.webContents.on('will-redirect', (event, url) => {
      if (!isAllowedNavigation(url, options.applicationUrl, currentUrl())) event.preventDefault()
    })

    const discardWindow = (): void => {
      if (window === win) {
        window = undefined
        loading = undefined
      }
      if (!win.isDestroyed()) win.destroy()
    }
    win.webContents.on('did-fail-load', (_event, code, _description, _url, isMainFrame) => {
      // ERR_ABORTED is reported when a navigation is superseded or cancelled; a failed main document
      // leaves no usable HUD, so the next enter() recreates it.
      if (isMainFrame && code !== -3) discardWindow()
    })
    win.webContents.on('render-process-gone', () => { discardWindow() })

    win.on('close', (event) => {
      if (options.isQuitting()) return
      event.preventDefault()
      win.hide()
    })
    win.on('closed', () => {
      if (window === win) {
        window = undefined
        loading = undefined
      }
    })

    window = win
    loading = win.loadURL(floatingUrl(options.applicationUrl)).catch((error: unknown) => {
      if (window === win) {
        window = undefined
        loading = undefined
      }
      if (!win.isDestroyed()) win.destroy()
      throw error
    })
    return { win, loadPromise: loading }
  }

  return {
    async enter() {
      if (options.isQuitting()) return
      const { win, loadPromise } = createOrGetWindow()
      await loadPromise
      if (options.isQuitting() || win.isDestroyed()) return
      win.setAlwaysOnTop(true, 'floating')
      win.showInactive()
    },

    exit() {
      if (window !== undefined && !window.isDestroyed()) {
        window.hide()
      }
      return Promise.resolve()
    },

    resize(height: number, width?: number) {
      if (window === undefined || window.isDestroyed()) return
      const bounds = window.getBounds()
      const workArea = screen.getDisplayMatching(bounds).workArea
      const maxFittingHeight = Math.max(FRIDAY_WINDOW_MIN_HEIGHT, workArea.y + workArea.height - bounds.y - MARGIN)
      const nextHeight = Math.min(clampHeight(height), maxFittingHeight)
      const maxFittingWidth = Math.max(FRIDAY_WINDOW_MIN_WIDTH, workArea.width - MARGIN * 2)
      const nextWidth = width === undefined ? bounds.width : Math.min(clampWidth(width), maxFittingWidth)
      const centerX = bounds.x + bounds.width / 2
      const maxX = Math.max(workArea.x + MARGIN, workArea.x + workArea.width - nextWidth - MARGIN)
      const nextX = Math.max(workArea.x + MARGIN, Math.min(maxX, Math.round(centerX - nextWidth / 2)))
      if (bounds.height === nextHeight && bounds.width === nextWidth && bounds.x === nextX) return
      window.setBounds({
        x: nextX,
        y: bounds.y,
        width: nextWidth,
        height: nextHeight,
      })
    },

    yieldFocus() {
      if (window === undefined || window.isDestroyed()) return
      const wasFocused = window.isFocused()
      window.blur()
      if (process.platform === 'darwin' && window.isVisible() && wasFocused) {
        window.hide()
        window.showInactive()
      }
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
