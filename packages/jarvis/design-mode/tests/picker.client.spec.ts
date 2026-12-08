// @vitest-environment jsdom
/** Picking in the sidebar browser: finding the visible page, arming the picker, quoting picks, and stopping. */
import { brandString } from '@deepseek-ai/dsh-brand'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { CANCEL_SCRIPT, PICK_SCRIPT } from '../src/client/guest/script.ts'
import { en } from '../src/client/locales.ts'
import type { DesignModeKey } from '../src/client/locales.ts'
import { BROWSER_FRAME_SELECTOR, createPicker, isBrowserFrame, visibleBrowserFrame } from '../src/client/picker.ts'
import type { BrowserFrame, PickerInput } from '../src/client/picker.ts'

const A = brandString<SessionId>('a')
const B = brandString<SessionId>('b')

afterEach(() => { document.body.replaceChildren() })

const PAYLOAD = {
  page: { sanitizedUrl: 'https://shop.test/', title: 'Shop' },
  target: {
    tagName: 'button', selector: 'button.cta', sourceFile: null, reactComponents: null, selectedText: null,
    textSnippet: 'Buy', accessibility: { role: 'button', accessibleName: 'Buy now' },
  },
}

/** A webview stand-in whose armed picks the test settles. */
class FakeFrame implements BrowserFrame {
  readonly listeners = new Map<string, Set<() => void>>()
  readonly armed: Array<{ resolve: (value: unknown) => void; reject: (error: unknown) => void }> = []
  readonly scripts: string[] = []
  focused = 0
  cancelFails = false

  executeJavaScript(code: string): Promise<unknown> {
    this.scripts.push(code)
    if (code === CANCEL_SCRIPT) return this.cancelFails ? Promise.reject(new Error('gone')) : Promise.resolve(undefined)
    return new Promise((resolve, reject) => { this.armed.push({ resolve, reject }) })
  }

  focus(): void { this.focused += 1 }

  addEventListener(type: string, listener: () => void): void {
    const set = this.listeners.get(type) ?? new Set()
    set.add(listener)
    this.listeners.set(type, set)
  }

  removeEventListener(type: string, listener: () => void): void { this.listeners.get(type)?.delete(listener) }

  emit(type: string): void { for (const listener of this.listeners.get(type) ?? []) listener() }

  listening(): number { return [...this.listeners.values()].reduce((sum, set) => sum + set.size, 0) }

  settle(value: unknown): void { this.armed.at(-1)?.resolve(value) }
}

const flush = async (): Promise<void> => { await new Promise(resolve => setTimeout(resolve, 0)) }

function bench(options: { frame?: FakeFrame | undefined; input?: boolean; accepts?: boolean } = {}) {
  const frame = 'frame' in options ? options.frame : new FakeFrame()
  const input = {
    insertQuote: vi.fn<PickerInput['insertQuote']>(() => options.accepts !== false),
    notify: vi.fn<PickerInput['notify']>(),
    focus: vi.fn<PickerInput['focus']>(),
  }
  const t = (key: DesignModeKey, params?: Record<string, string>): string =>
    en[key].replace(/\{(\w+)\}/g, (_match, name: string) => params?.[name] ?? '')
  const picker = createPicker({ frame: () => frame, input: () => options.input === false ? undefined : input, t })
  const changes = vi.fn()
  picker.subscribe(changes)
  return { frame: frame as FakeFrame, input, picker, changes }
}

describe('visibleBrowserFrame', () => {
  function webview(tabId: string, visible: boolean, frame = true): Element {
    const tab = document.createElement('div')
    tab.dataset.sidebarRightTab = tabId
    const element = document.createElement('webview')
    element.dataset.sidebarBrowserFrame = 'webview'
    if (frame) Object.assign(element, { executeJavaScript: () => Promise.resolve(undefined) })
    Object.assign(element, { getClientRects: () => (visible ? [new DOMRect(0, 0, 10, 10)] : []) })
    tab.append(element)
    document.body.append(tab)
    return element
  }

  it('finds the laid-out browser page of the active tab only', () => {
    webview('t1', false)
    const shown = webview('t1', true)
    webview('t2', true)
    expect(visibleBrowserFrame(document, 't1')).toBe(shown)
    expect(document.querySelectorAll(BROWSER_FRAME_SELECTOR)).toHaveLength(3)
  })

  it('finds nothing for a hidden page, a tab without a page, or an element without the guest API', () => {
    webview('t1', false)
    webview('t3', true, false)
    const plain = document.createElement('div')
    plain.dataset.sidebarRightTab = 't4'
    document.body.append(plain)
    expect(visibleBrowserFrame(document, 't1')).toBeUndefined()
    expect(visibleBrowserFrame(document, 't3')).toBeUndefined()
    expect(visibleBrowserFrame(document, 't4')).toBeUndefined()
    expect(visibleBrowserFrame(document, 'missing"]')).toBeUndefined()
    expect(isBrowserFrame(document.createElement('webview'))).toBe(false)
  })
})

describe('createPicker', () => {
  it('asks the user to open a page when the sidebar shows none', () => {
    const { input, picker, changes } = bench({ frame: undefined })
    picker.toggle(A)
    expect(input.notify).toHaveBeenCalledWith('info', en['notice.noPage'])
    expect(picker.getSnapshot()).toBeNull()
    expect(changes).not.toHaveBeenCalled()
  })

  it('arms the picker in the page, quotes a plain pick, returns the keyboard to the composer, and stops', async () => {
    const { frame, input, picker, changes } = bench()
    picker.toggle(A)
    expect(picker.getSnapshot()).toBe(A)
    expect(changes).toHaveBeenCalledTimes(1)
    expect(frame.scripts).toEqual([PICK_SCRIPT])
    expect(frame.focused).toBe(1)
    frame.settle({ kind: 'picked', additive: false, payload: PAYLOAD })
    await flush()
    expect(input.insertQuote).toHaveBeenCalledWith(expect.stringContaining('**Browser element:** button "Buy now"'), {
      label: en['quote.label'], title: 'https://shop.test/', detail: 'button.cta', body: 'button "Buy now"',
    })
    expect(input.focus).toHaveBeenCalledTimes(1)
    expect(picker.getSnapshot()).toBeNull()
    expect(changes).toHaveBeenCalledTimes(2)
    expect(frame.listening()).toBe(0)
  })

  it('keeps picking after a pick with a modifier key', async () => {
    const { frame, input, picker } = bench()
    picker.toggle(A)
    frame.settle({ kind: 'picked', additive: true, payload: PAYLOAD })
    await flush()
    expect(input.insertQuote).toHaveBeenCalledTimes(1)
    expect(input.focus).not.toHaveBeenCalled()
    expect(frame.armed).toHaveLength(2)
    expect(picker.getSnapshot()).toBe(A)
    frame.settle({ kind: 'cancelled' })
    await flush()
    expect(picker.getSnapshot()).toBeNull()
    expect(input.notify).not.toHaveBeenCalled()
  })

  it('reports a failed pick, an unreadable result, and a script the page refused', async () => {
    const { frame, input, picker } = bench()
    picker.toggle(A)
    frame.settle({ kind: 'failed', reason: 'boom' })
    await flush()
    expect(input.notify).toHaveBeenLastCalledWith('error', 'Can\'t read this element: boom')
    picker.toggle(A)
    frame.settle({ kind: 'picked' })
    await flush()
    expect(input.notify).toHaveBeenLastCalledWith('error', en['notice.unreadable'])
    picker.toggle(A)
    frame.armed.at(-1)?.reject(new Error('blocked'))
    await flush()
    expect(input.notify).toHaveBeenLastCalledWith('error', 'Can\'t pick on this page: Error: blocked')
    expect(picker.getSnapshot()).toBeNull()
  })

  it('says so when the composer does not take the quote, and drops a pick whose Session is gone', async () => {
    const refused = bench({ accepts: false })
    refused.picker.toggle(A)
    refused.frame.settle({ kind: 'picked', additive: true, payload: PAYLOAD })
    await flush()
    expect(refused.input.notify).toHaveBeenCalledWith('error', en['notice.notAdded'])
    expect(refused.picker.getSnapshot()).toBeNull()

    const gone = bench({ input: false })
    gone.picker.toggle(A)
    gone.frame.settle({ kind: 'picked', additive: false, payload: PAYLOAD })
    await flush()
    expect(gone.input.insertQuote).not.toHaveBeenCalled()
    expect(gone.picker.getSnapshot()).toBeNull()
  })

  it.each(['did-navigate', 'destroyed', 'render-process-gone'])('stops when the page sends %s', async (type) => {
    const { frame, input, picker } = bench()
    picker.toggle(A)
    frame.emit(type)
    await flush()
    expect(picker.getSnapshot()).toBeNull()
    expect(frame.listening()).toBe(0)
    frame.settle({ kind: 'picked', additive: false, payload: PAYLOAD })
    await flush()
    expect(input.insertQuote).not.toHaveBeenCalled()
  })

  it('stops on a second press and cancels the armed picker in the page', async () => {
    const { frame, input, picker } = bench()
    picker.toggle(A)
    picker.toggle(A)
    expect(picker.getSnapshot()).toBeNull()
    expect(frame.scripts).toEqual([PICK_SCRIPT, CANCEL_SCRIPT])
    frame.armed[0]?.reject(new Error('late'))
    await flush()
    expect(input.notify).not.toHaveBeenCalled()
    expect(frame.armed).toHaveLength(1)
  })

  it('moves picking to another Session, and ignores a page that is already gone when it stops', async () => {
    const { frame, picker } = bench()
    frame.cancelFails = true
    picker.toggle(A)
    picker.toggle(B)
    expect(picker.getSnapshot()).toBe(B)
    expect(frame.scripts).toEqual([PICK_SCRIPT, CANCEL_SCRIPT, PICK_SCRIPT])
    await flush()
    expect(picker.getSnapshot()).toBe(B)
  })

  it('stops and forgets its listeners when disposed', async () => {
    const { frame, picker, changes } = bench()
    const removed = vi.fn()
    picker.subscribe(removed)()
    picker.toggle(A)
    picker.dispose()
    expect(picker.getSnapshot()).toBeNull()
    expect(frame.scripts.at(-1)).toBe(CANCEL_SCRIPT)
    picker.dispose()
    await flush()
    expect(changes).toHaveBeenCalledTimes(2)
    expect(removed).not.toHaveBeenCalled()
  })
})
