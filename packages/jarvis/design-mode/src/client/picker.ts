/**
 * Picking in the Desktop sidebar browser. One picker runs at a time for one Session: it arms the picker script in the
 * visible browser page, turns each picked element into a composer quote, and stops on a plain pick, Escape, a second
 * press of the button, a failure, or when the page navigates or its guest goes away.
 */
import type { QuoteSummary } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { quoteSummary, quoteText } from './format.ts'
import { CANCEL_SCRIPT, PICK_SCRIPT } from './guest/script.ts'
import { readOutcome } from './payload.ts'
import type { PickOutcome } from './payload.ts'
import type { DesignModeKey } from './locales.ts'

/** The Electron `<webview>` methods the picker uses. */
export interface BrowserFrame {
  /**
   * Run a script in the guest page's main world.
   * @param code - script source; a returned promise is awaited.
   * @param userGesture - whether the page sees the call as user activation.
   * @returns the script's value, structured-cloned.
   */
  executeJavaScript(code: string, userGesture?: boolean): Promise<unknown>
  /** Move keyboard focus into the guest page, so Escape reaches the picker. */
  focus(): void
  /** @param type - guest event. @param listener - handler. */
  addEventListener(type: string, listener: () => void): void
  /** @param type - guest event. @param listener - handler. */
  removeEventListener(type: string, listener: () => void): void
}

/** Guest events after which the armed picker's page is gone: a committed navigation, a destroyed or crashed guest. */
export const ENDING_EVENTS = ['did-navigate', 'destroyed', 'render-process-gone'] as const

/** Selector of the sidebar browser's Electron guest element, set by `@deepseek-ai/dsh-client-ui-sidebar-browser`. */
export const BROWSER_FRAME_SELECTOR = 'webview[data-sidebar-browser-frame="webview"]'

/**
 * Narrow an element to a browser frame by the methods the picker calls.
 * @param element - candidate element.
 * @returns whether it is an Electron guest element.
 */
export function isBrowserFrame(element: Element): element is Element & BrowserFrame {
  return 'executeJavaScript' in element && typeof element.executeJavaScript === 'function'
}

/**
 * Find the browser page the user sees in the active sidebar tab. Hidden tabs stay mounted on Desktop without layout
 * boxes, so only a frame with client rectangles counts.
 * @param root - document to search.
 * @param tabId - id of the active right-sidebar tab.
 * @returns the frame, or undefined when the active tab shows no browser page.
 */
export function visibleBrowserFrame(root: ParentNode, tabId: string): BrowserFrame | undefined {
  for (const tab of root.querySelectorAll<HTMLElement>('[data-sidebar-right-tab]')) {
    if (tab.dataset.sidebarRightTab !== tabId) continue
    const frame = tab.querySelector(BROWSER_FRAME_SELECTOR)
    if (frame !== null && frame.getClientRects().length > 0 && isBrowserFrame(frame)) return frame
  }
  return undefined
}

/** The Session composer operations the picker uses. */
export interface PickerInput {
  /** @param text - quote text. @param summary - composer display. @returns whether the composer took it. */
  insertQuote(text: string, summary: QuoteSummary): boolean
  /** @param level - severity. @param text - notice body. */
  notify(level: 'info' | 'error', text: string): void
  /** Return the keyboard to the composer. */
  focus(): void
}

/** What the picker reads from its surroundings. */
export interface PickerDeps {
  /** @param sessionId - the Session whose button was pressed. @returns its visible browser page, if any. */
  readonly frame: (sessionId: SessionId) => BrowserFrame | undefined
  /** @param sessionId - the picking Session. @returns its composer, or undefined once the Session is gone. */
  readonly input: (sessionId: SessionId) => PickerInput | undefined
  /** @param key - copy key. @param params - interpolations. @returns localized text. */
  readonly t: (key: DesignModeKey, params?: Record<string, string>) => string
}

/** The running picker and its controls. */
export interface Picker {
  /** @param listener - called after the picking Session changes. @returns the unsubscriber. */
  subscribe(listener: () => void): () => void
  /** @returns the Session that is picking, or null. */
  getSnapshot(): SessionId | null
  /**
   * Start picking for a Session, or stop when that Session is already picking. Starting stops another Session's
   * picker first.
   * @param sessionId - the Session whose button was pressed.
   */
  toggle(sessionId: SessionId): void
  /** Stop picking and release the page. */
  dispose(): void
}

interface Run {
  readonly sessionId: SessionId
  readonly frame: BrowserFrame
  readonly abort: AbortController
}

/**
 * Arm the picker once and wait for its outcome, the page going away, or the abort.
 * @param frame - guest page.
 * @param signal - the run's abort.
 * @returns the outcome, `unreadable` for a value that is not one, or undefined when the page went away or the run
 * stopped first. A stop settles the race before any later page result, so a result belongs to a running picker.
 */
async function armOnce(frame: BrowserFrame, signal: AbortSignal): Promise<PickOutcome | 'unreadable' | undefined> {
  const ended = Promise.withResolvers<undefined>()
  const end = (): void => { ended.resolve(undefined) }
  for (const type of ENDING_EVENTS) frame.addEventListener(type, end)
  signal.addEventListener('abort', end, { once: true })
  try {
    const picked = frame.executeJavaScript(PICK_SCRIPT, false).then(value => readOutcome(value) ?? 'unreadable')
    return await Promise.race([picked, ended.promise])
  } finally {
    for (const type of ENDING_EVENTS) frame.removeEventListener(type, end)
    signal.removeEventListener('abort', end)
  }
}

/**
 * Create the picker.
 * @param deps - frame lookup, composer lookup, and copy.
 * @returns the picker.
 */
export function createPicker(deps: PickerDeps): Picker {
  const listeners = new Set<() => void>()
  let current: Run | undefined
  const publish = (): void => {
    for (const listener of listeners) listener()
  }
  const notify = (sessionId: SessionId, level: 'info' | 'error', key: DesignModeKey, params?: Record<string, string>): void => {
    deps.input(sessionId)?.notify(level, deps.t(key, params))
  }

  const stop = (run: Run): void => {
    if (current !== run) return
    current = undefined
    run.abort.abort()
    publish()
    // The page may already be gone; its picker went with it.
    run.frame.executeJavaScript(CANCEL_SCRIPT, false).catch((error: unknown) => { void error })
  }

  const loop = async (run: Run): Promise<void> => {
    for (;;) {
      let outcome: PickOutcome | 'unreadable' | undefined
      try {
        outcome = await armOnce(run.frame, run.abort.signal)
      } catch (error) {
        // A stop resolves the race first, so a refusal that wins it belongs to the running picker.
        notify(run.sessionId, 'error', 'notice.startFailed', { reason: String(error) })
        return
      }
      if (outcome === undefined) return
      if (outcome === 'unreadable') {
        notify(run.sessionId, 'error', 'notice.unreadable')
        return
      }
      switch (outcome.kind) {
        case 'cancelled': return
        case 'failed':
          notify(run.sessionId, 'error', 'notice.failed', { reason: outcome.reason })
          return
        case 'picked': {
          const input = deps.input(run.sessionId)
          if (input === undefined) return
          const element = outcome.payload
          if (!input.insertQuote(quoteText(element), quoteSummary(element, deps.t('quote.label')))) {
            input.notify('error', deps.t('notice.notAdded'))
            return
          }
          if (outcome.additive) break
          input.focus()
          return
        }
      }
    }
  }

  const start = (sessionId: SessionId): void => {
    const frame = deps.frame(sessionId)
    if (frame === undefined) {
      notify(sessionId, 'info', 'notice.noPage')
      return
    }
    const run: Run = { sessionId, frame, abort: new AbortController() }
    current = run
    publish()
    frame.focus()
    void loop(run).finally(() => { stop(run) })
  }

  return {
    subscribe(listener) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    getSnapshot: () => current?.sessionId ?? null,
    toggle(sessionId) {
      const running = current
      if (running !== undefined) stop(running)
      if (running?.sessionId !== sessionId) start(sessionId)
    },
    dispose() {
      if (current !== undefined) stop(current)
      listeners.clear()
    },
  }
}
