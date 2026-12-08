// @vitest-environment jsdom
/** The pick button's registration on the composer, its Desktop-only gate, and the button itself. */
import { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import { makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import { SlotRegistry } from '@deepseek-ai/dsh-client-ui-renderer/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { apply } from '../src/client/index.ts'
import { CANCEL_SCRIPT, PICK_SCRIPT } from '../src/client/guest/script.ts'
import { en, NS } from '../src/client/locales.ts'
import { hasDesktopBrowser, inject, mountDesignMode } from '../src/client/mount.ts'
import { PickButton } from '../src/client/PickButton.tsx'
import type { PickControl } from '../src/client/PickButton.tsx'
import { apply as applyHost } from '../src/index.ts'

const A = brandString<SessionId>('a')
const B = brandString<SessionId>('b')

afterEach(() => {
  cleanup()
  document.body.replaceChildren()
  Reflect.deleteProperty(globalThis, 'dshDesktop')
})

/** A sidebar tab body holding a laid-out browser page. */
function browserTab(tabId: string, pick: Promise<unknown> = new Promise(() => {})) {
  const tab = document.createElement('div')
  tab.dataset.sidebarRightTab = tabId
  const frame = Object.assign(document.createElement('webview'), {
    executeJavaScript: vi.fn((code: string) => code === CANCEL_SCRIPT ? Promise.resolve(undefined) : pick),
    getClientRects: () => [new DOMRect(0, 0, 10, 10)],
  })
  frame.dataset.sidebarBrowserFrame = 'webview'
  tab.append(frame)
  document.body.append(tab)
  return frame
}

async function bench(options: { mount?: (ctx: Context) => void } = {}) {
  const ctx = new Context()
  await ctx.plugin(SlotRegistry).await()
  ctx.slots.register({ name: 'root', children: { 'conversation.input.left': { kind: 'list', scope: 'session' } } } as never, () => null)
  ctx.provide('locale', new LocaleRuntime(ctx))
  const sessionInput = { insertQuote: vi.fn(() => true), notify: vi.fn(), focus: vi.fn() }
  const scopes = new Map<SessionId, { get: (name: string) => unknown }>([
    [A, { get: name => name === 'conversation' ? { input: { for: () => sessionInput } } : undefined }],
    [B, { get: () => undefined }],
  ])
  ctx.provide('sessions', { scope: (id: SessionId) => scopes.get(id) } as never)
  let active: { id: string } | undefined
  let mounted: SessionId | undefined = A
  ctx.provide('sidebarRight', { active: () => active, mounted: { getSnapshot: () => mounted } } as never)
  const fiber = ctx.plugin({ inject: [...inject], apply: options.mount ?? ((plugin: Context) => { mountDesignMode(plugin, document) }) })
  await fiber
  const control = (sessionId: SessionId): PickControl | undefined => {
    const entry = ctx.slots.entries('conversation.input.left').find(candidate => candidate.component === PickButton)
    return (entry?.inject as ((id: SessionId) => PickControl) | undefined)?.(sessionId)
  }
  return {
    ctx, fiber, sessionInput, control,
    show: (id: string | undefined) => { active = id === undefined ? undefined : { id } },
    mount: (id: SessionId | undefined) => { mounted = id },
  }
}

describe('mountDesignMode', () => {
  it('registers the pick button on every composer with its copy', async () => {
    const f = await bench()
    const entry = f.ctx.slots.entries('conversation.input.left').find(candidate => candidate.component === PickButton)
    expect(entry).toMatchObject({ locale: NS, options: { id: 'urjarvis-design-mode-pick' } })
    expect(f.ctx.locale.bind(NS)('button.pick')).toBe(en['button.pick'])
  })

  it('picks in the active tab\'s browser page of the Session the sidebar shows', async () => {
    const f = await bench()
    let pick = (_value: unknown): void => {}
    const frame = browserTab('tab-1', new Promise((resolve) => { pick = resolve }))
    const a = f.control(A)
    const changed = vi.fn()
    a?.subscribe(changed)
    a?.toggle()
    expect(f.sessionInput.notify).toHaveBeenLastCalledWith('info', en['notice.noPage'])

    f.show('tab-1')
    f.mount(B)
    a?.toggle()
    expect(f.sessionInput.notify).toHaveBeenCalledTimes(2)

    f.mount(A)
    a?.toggle()
    expect(frame.executeJavaScript).toHaveBeenCalledWith(PICK_SCRIPT, false)
    expect(a?.picking()).toBe(true)
    expect(f.control(B)?.picking()).toBe(false)
    expect(changed).toHaveBeenCalledTimes(1)

    pick({ kind: 'picked', additive: false, payload: {
      page: { sanitizedUrl: 'https://shop.test/', title: 'Shop' },
      target: { tagName: 'a', selector: 'a', textSnippet: 'Home', accessibility: {} },
    } })
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(f.sessionInput.insertQuote).toHaveBeenCalledWith(expect.stringContaining('**Selector:** `a`'), expect.objectContaining({ body: 'a "Home"' }))
    expect(f.sessionInput.focus).toHaveBeenCalledTimes(1)
    expect(a?.picking()).toBe(false)
  })

  it('leaves a Session without a composer alone', async () => {
    const f = await bench()
    f.control(B)?.toggle()
    f.control(brandString<SessionId>('gone'))?.toggle()
    expect(f.sessionInput.notify).not.toHaveBeenCalled()
  })

  it('stops picking and removes the button when unloaded', async () => {
    const f = await bench()
    const frame = browserTab('tab-1')
    f.show('tab-1')
    f.control(A)?.toggle()
    await f.fiber.dispose()
    expect(frame.executeJavaScript).toHaveBeenLastCalledWith(CANCEL_SCRIPT, false)
    expect(f.ctx.slots.entries('conversation.input.left')).toEqual([])
  })
})

describe('apply', () => {
  it('registers the button only where the Desktop browser bridge is present', async () => {
    const web = await bench({ mount: apply })
    expect(web.ctx.slots.entries('conversation.input.left')).toEqual([])
    Object.assign(globalThis, { dshDesktop: { protocolVersion: 1, browser: {} } })
    const desktop = await bench({ mount: apply })
    expect(desktop.ctx.slots.entries('conversation.input.left')).toHaveLength(1)
    applyHost()
  })

  it('reads the bridge of the supported protocol version only', () => {
    expect(hasDesktopBrowser({})).toBe(false)
    expect(hasDesktopBrowser({ dshDesktop: { protocolVersion: 1 } })).toBe(false)
    expect(hasDesktopBrowser({ dshDesktop: { protocolVersion: 2, browser: {} } })).toBe(false)
    expect(hasDesktopBrowser({ dshDesktop: { protocolVersion: 1, browser: {} } })).toBe(true)
  })
})

describe('PickButton', () => {
  it('toggles picking, shows the pressed state, and keeps the composer focused on press', () => {
    let picking = false
    const listeners = new Set<() => void>()
    const toggle = vi.fn(() => {
      picking = !picking
      for (const listener of listeners) listener()
    })
    const subscribe = (listener: () => void) => {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    }
    const t = makeTranslate(en)
    render(<PickButton subscribe={subscribe} picking={() => picking} toggle={toggle} t={t} />)
    const button = screen.getByRole('button', { name: en['button.pick'] })
    expect(button.getAttribute('aria-pressed')).toBe('false')
    expect(fireEvent.mouseDown(button)).toBe(false)
    act(() => { fireEvent.click(button) })
    expect(toggle).toHaveBeenCalledTimes(1)
    expect(button.getAttribute('aria-pressed')).toBe('true')
    act(() => { fireEvent.click(button) })
    expect(button.getAttribute('aria-pressed')).toBe('false')
  })
})
