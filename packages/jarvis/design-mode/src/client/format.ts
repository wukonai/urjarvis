/**
 * The quote a picked element becomes in the composer. The text follows the fields Orca's `browser-annotation-output.ts`
 * (commit 4db0a2f4, MIT, see `LICENSE-ORCA`) sends for one element without page details: the element label, the page
 * URL, the selector, the source location, and the selected or visible text. The user's comment is the text they type
 * after the quote.
 */
import type { QuoteSummary } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { PickedElement } from './payload.ts'

/** Longest inline text kept from page content, as in Orca. */
export const INLINE_TEXT_MAX_LENGTH = 2048

function isInlineWhitespace(code: number): boolean {
  return code === 0x20 || (code >= 0x09 && code <= 0x0d) || code === 0xa0 || code === 0x1680
    || (code >= 0x2000 && code <= 0x200a) || code === 0x2028 || code === 0x2029 || code === 0x202f
    || code === 0x205f || code === 0x3000 || code === 0xfeff
}

/**
 * Collapse every whitespace run, line breaks included, to one space and bound the length without splitting a
 * surrogate pair.
 * @param content - page text.
 * @param maxLength - longest result.
 * @returns one line of text.
 */
export function inlineText(content: string, maxLength = INLINE_TEXT_MAX_LENGTH): string {
  let normalized = ''
  let pendingSpace = false
  for (let index = 0; index < content.length && normalized.length < maxLength;) {
    const code = content.charCodeAt(index)
    if (isInlineWhitespace(code)) {
      pendingSpace = normalized.length > 0
      index += 1
      continue
    }
    const char = String.fromCodePoint(content.codePointAt(index) as number)
    const space = pendingSpace ? 1 : 0
    if (normalized.length + space + char.length > maxLength) break
    if (pendingSpace) normalized += ' '
    pendingSpace = false
    normalized += char
    index += char.length
  }
  return normalized
}

function longestBacktickRun(content: string): number {
  let longest = 0
  let run = 0
  for (let index = 0; index < content.length; index += 1) {
    run = content.charCodeAt(index) === 96 ? run + 1 : 0
    if (run > longest) longest = run
  }
  return longest
}

/**
 * Markdown inline code that holds any text: the fence is one backtick longer than the longest run inside.
 * @param content - code text.
 * @returns the code span.
 */
export function inlineCode(content: string): string {
  const marker = '`'.repeat(longestBacktickRun(content) + 1)
  const padding = content.startsWith('`') || content.endsWith('`') ? ' ' : ''
  return `${marker}${padding}${content}${padding}${marker}`
}

/**
 * The element as Orca labels it: React component names, the tag, and the accessible name or the first 60 characters
 * of its text.
 * @param element - the picked element.
 * @returns the label, such as `<Pricing> button "Start trial"`.
 */
export function elementLabel(element: PickedElement): string {
  const { tagName, accessibility, textSnippet, reactComponents } = element.target
  const name = accessibility.accessibleName === null
    ? textSnippet === '' ? null : inlineText(textSnippet).slice(0, 60)
    : inlineText(accessibility.accessibleName)
  const base = name === null ? tagName : `${tagName} "${name}"`
  return reactComponents === null ? base : `${inlineText(reactComponents)} ${base}`
}

/**
 * The quote text the model reads, one Markdown line per field.
 * @param element - the picked element.
 * @returns the text.
 */
export function quoteText(element: PickedElement): string {
  const { target, page } = element
  const lines = [`**Browser element:** ${elementLabel(element)}`]
  if (page.sanitizedUrl !== '') lines.push(`**URL:** ${page.sanitizedUrl}`)
  lines.push(`**Selector:** ${inlineCode(inlineText(target.selector))}`)
  if (target.sourceFile !== null) lines.push(`**Source:** ${inlineText(target.sourceFile)}`)
  if (target.selectedText !== null) lines.push(`**Selected text:** "${inlineText(target.selectedText)}"`)
  else if (target.textSnippet !== '') lines.push(`**Text:** "${inlineText(target.textSnippet)}"`)
  return lines.join('\n')
}

/**
 * The composer's compact form of the quote: the label, the page, the selector, and the element.
 * @param element - the picked element.
 * @param label - localized name of the quote kind.
 * @returns the summary.
 */
export function quoteSummary(element: PickedElement, label: string): QuoteSummary {
  const title = element.page.sanitizedUrl === '' ? inlineText(element.page.title, 200) : element.page.sanitizedUrl
  return { label, title, detail: inlineText(element.target.selector, 200), body: elementLabel(element) }
}
