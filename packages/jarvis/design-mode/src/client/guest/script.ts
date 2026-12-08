/**
 * The picker scripts as the browser half sends them to a sidebar browser page. Each evaluates in the page's own world,
 * where page code runs too, so their result is untrusted until `readOutcome` accepts it.
 */
import { COMPOSED_TREE_SCRIPT } from './composed-tree.ts'
import { GRAB_GUEST_CONTENT_SCRIPT } from './content.ts'
import { GRAB_GUEST_ELEMENT_CONTEXT_SCRIPT } from './element-context.ts'
import { GRAB_GUEST_FOUNDATION_SCRIPT } from './foundation.ts'
import { CANCEL_EVENT, GRAB_GUEST_OVERLAY_SCRIPT } from './overlay.ts'
import { GRAB_GUEST_REACT_SCRIPT } from './react.ts'

export { CANCEL_EVENT, HOST_ID } from './overlay.ts'

/**
 * Arms one pick and evaluates to a promise of `{ kind: 'picked', additive, payload }`, `{ kind: 'cancelled' }`, or
 * `{ kind: 'failed', reason }`; it cancels a picker armed earlier in the same page first.
 */
export const PICK_SCRIPT = [
  GRAB_GUEST_FOUNDATION_SCRIPT,
  COMPOSED_TREE_SCRIPT,
  GRAB_GUEST_CONTENT_SCRIPT,
  GRAB_GUEST_ELEMENT_CONTEXT_SCRIPT,
  GRAB_GUEST_REACT_SCRIPT,
  GRAB_GUEST_OVERLAY_SCRIPT,
].join('')

/** Cancels every picker armed in the page. */
export const CANCEL_SCRIPT = `window.dispatchEvent(new CustomEvent(${JSON.stringify(CANCEL_EVENT)}))`
