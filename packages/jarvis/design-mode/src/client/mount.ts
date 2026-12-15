/** Registration of the composer's pick button and its copy. */
import type { Context } from '@deepseek-ai/cordis'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-session/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar-right/client'
import { createPicker, visibleBrowserFrame } from './picker.ts'
import type { Picker, PickerInput } from './picker.ts'
import { PickButton } from './PickButton.tsx'
import type { PickControl } from './PickButton.tsx'
import { de, en, es, fr, ja, NS, pt, ru, zh } from './locales.ts'
import type { DesignModeKey } from './locales.ts'

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap {
    /** Design mode's pick button, quotes, and notices. */
    'urjarvis.design-mode': DesignModeKey
  }
}

/** Required services: the slot registry, copy, Session scopes, and the right sidebar. */
export const inject = ['slots', 'locale', 'sessions', 'sidebarRight']

/**
 * Whether the page runs in the Desktop app with its sidebar browser bridge, the only browser whose pages the picker can
 * reach.
 * @param scope - global object of the page.
 * @returns whether the Desktop browser bridge is present.
 */
export function hasDesktopBrowser(scope: object): boolean {
  const carrier = (scope as { dshDesktop?: { readonly protocolVersion?: number; readonly browser?: object } }).dshDesktop
  return carrier?.protocolVersion === 1 && carrier.browser !== undefined
}

/**
 * Create the picker and register the pick button on every Session's composer.
 * @param ctx - client root context with the injected services.
 * @param root - document holding the sidebar.
 * @returns the picker, disposed with the context.
 */
export function mountDesignMode(ctx: Context, root: Document): Picker {
  ctx.effect(() => ctx.locale.register(NS, { zh, en, ja, es, fr, de, ru, pt }), 'urjarvis-design-mode: copy')
  const input = (sessionId: SessionId): PickerInput | undefined => {
    const scope = ctx.sessions.scope(sessionId)
    const conversation = scope?.get('conversation')
    if (scope === undefined || conversation === undefined) return undefined
    const session = conversation.input.for(scope)
    return {
      insertQuote: (text, summary) => session.insertQuote(text, summary),
      notify: (level, text) => { session.notify(level, text) },
      focus: () => { session.focus() },
    }
  }
  const picker = createPicker({
    frame: (sessionId) => {
      const tab = ctx.sidebarRight.active()
      if (tab === undefined || ctx.sidebarRight.mounted.getSnapshot() !== sessionId) return undefined
      return visibleBrowserFrame(root, tab.id)
    },
    input,
    t: ctx.locale.bind(NS),
  })
  ctx.effect(() => () => { picker.dispose() }, 'urjarvis-design-mode: picker')
  ctx.slots.inject('conversation.input.left', () => ctx.slots.register({
    name: 'conversation.input.left',
    id: 'urjarvis-design-mode-pick',
    locale: NS,
    inject: (sessionId: SessionId): PickControl => ({
      subscribe: listener => picker.subscribe(listener),
      picking: () => picker.getSnapshot() === sessionId,
      toggle: () => { picker.toggle(sessionId) },
    }),
  }, PickButton))
  return picker
}
