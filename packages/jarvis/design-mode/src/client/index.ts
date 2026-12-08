/**
 * Browser half of design mode: a composer button that lets the user pick an element in the Desktop sidebar browser's
 * page and adds it to the message as a quote with its selector, source location, and text. The user's comment is the
 * text they type after it. The Web app's sidebar browser shows pages in a cross-origin frame the picker can't reach,
 * so the button appears in the Desktop app only.
 */
import type { Context } from '@deepseek-ai/cordis'
import { hasDesktopBrowser, mountDesignMode } from './mount.ts'

export { hasDesktopBrowser, inject, mountDesignMode } from './mount.ts'
export { BROWSER_FRAME_SELECTOR, createPicker, ENDING_EVENTS, isBrowserFrame, visibleBrowserFrame } from './picker.ts'
export type { BrowserFrame, Picker, PickerDeps, PickerInput } from './picker.ts'
export { PickButton } from './PickButton.tsx'
export type { PickButtonProps, PickControl } from './PickButton.tsx'
export { elementLabel, inlineCode, inlineText, INLINE_TEXT_MAX_LENGTH, quoteSummary, quoteText } from './format.ts'
export { PAYLOAD_BUDGET, readOutcome } from './payload.ts'
export type { PickedElement, PickOutcome } from './payload.ts'
export { CANCEL_EVENT, CANCEL_SCRIPT, HOST_ID, PICK_SCRIPT } from './guest/script.ts'
export { de, en, es, fr, ja, NS, pt, ru, zh } from './locales.ts'
export type { DesignModeKey } from './locales.ts'

/**
 * Register the pick button in the Desktop app.
 * @param ctx - client root context.
 */
export function apply(ctx: Context): void {
  if (hasDesktopBrowser(globalThis)) mountDesignMode(ctx, document)
}
