/**
 * The outcome of one armed picker as the page returns it. The picker runs in the page's own world, so page code can
 * change what it returns: `readOutcome` keeps only the fields the quote uses, bounds each one, and drops a page
 * address that is not an HTTP(S) URL without query and fragment.
 */
import z from 'zod'

/**
 * Longest kept text of each field in UTF-16 code units. The picker clamps to the same budgets as Orca's, plus room for
 * the ` (truncated)` marker it appends.
 */
export const PAYLOAD_BUDGET = {
  url: 2048,
  title: 520,
  tagName: 64,
  selector: 720,
  text: 220,
  selectedText: 520,
  sourceFile: 520,
  reactComponents: 520,
  accessibleName: 520,
  role: 128,
  reason: 500,
} as const

function bounded(max: number) {
  return z.string().transform(value => value.slice(0, max))
}

function optionalText(max: number) {
  return bounded(max).nullish().transform(value => value === undefined || value === null || value === '' ? null : value)
}

/** The page address without query and fragment, or the empty string for anything that is not HTTP(S). */
function pageUrl(raw: string): string {
  try {
    const url = new URL(raw)
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return ''
    url.search = ''
    url.hash = ''
    return url.toString().slice(0, PAYLOAD_BUDGET.url)
  } catch (error) {
    // An address the URL parser rejects is not shown at all.
    void error
    return ''
  }
}

const payloadSchema = z.object({
  page: z.object({
    sanitizedUrl: z.string().transform(pageUrl),
    title: bounded(PAYLOAD_BUDGET.title),
  }),
  target: z.object({
    tagName: bounded(PAYLOAD_BUDGET.tagName),
    selector: bounded(PAYLOAD_BUDGET.selector),
    sourceFile: optionalText(PAYLOAD_BUDGET.sourceFile),
    reactComponents: optionalText(PAYLOAD_BUDGET.reactComponents),
    selectedText: optionalText(PAYLOAD_BUDGET.selectedText),
    textSnippet: bounded(PAYLOAD_BUDGET.text),
    accessibility: z.object({
      role: optionalText(PAYLOAD_BUDGET.role),
      accessibleName: optionalText(PAYLOAD_BUDGET.accessibleName),
    }),
  }),
})

/** One picked element as the quote uses it. */
export type PickedElement = z.infer<typeof payloadSchema>

const outcomeSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('picked'), additive: z.boolean(), payload: payloadSchema }),
  z.object({ kind: z.literal('cancelled') }),
  z.object({ kind: z.literal('failed'), reason: bounded(PAYLOAD_BUDGET.reason) }),
])

/** How one armed picker ended: an element, with whether the user asked to keep picking, a cancel, or a failure. */
export type PickOutcome = z.infer<typeof outcomeSchema>

/**
 * Accept what the picker script returned.
 * @param value - the script's result.
 * @returns the bounded outcome, or undefined when the value is not one.
 */
export function readOutcome(value: unknown): PickOutcome | undefined {
  const parsed = outcomeSchema.safeParse(value)
  return parsed.success ? parsed.data : undefined
}
