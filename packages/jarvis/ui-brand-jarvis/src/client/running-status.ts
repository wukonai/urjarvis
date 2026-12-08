/**
 * The chat's running status (ui-chat `RunningStatus`) leads its thinking text with DeepSeek's animated whale
 * tail (`RunningWhaleTail`). The URJARVIS edition shows the text alone. ui-chat draws the icon inline, with no
 * slot to fill, so one style rule hides it. The Client build names CSS module classes `[hash]_[local]`
 * (packages/client/tsdown.client.ts), so the rendered class keeps upstream's local name `runningIcon`; tests
 * check both facts against upstream source.
 */

/** Hides the whale icon inside the running status and nothing else. */
export const RUNNING_WHALE_RULE = '[data-chat-running] [class*="_runningIcon"] { display: none; }'

/**
 * Add the rule to the document.
 * @param document - Document that renders the chat.
 * @returns Removes the rule again.
 */
export function hideRunningWhale(document: Document): () => void {
  const style = document.createElement('style')
  style.dataset.urjarvisBrand = 'running-status'
  style.textContent = RUNNING_WHALE_RULE
  document.head.append(style)
  return () => { style.remove() }
}
