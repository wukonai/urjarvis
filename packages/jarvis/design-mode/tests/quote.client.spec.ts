/** What a picked element becomes in the composer, and which page results the picker accepts. */
import { describe, expect, it } from 'vitest'
import { elementLabel, inlineCode, inlineText, quoteSummary, quoteText } from '../src/client/format.ts'
import { PAYLOAD_BUDGET, readOutcome } from '../src/client/payload.ts'
import type { PickedElement } from '../src/client/payload.ts'

function raw(target: Record<string, unknown> = {}, page: Record<string, unknown> = {}) {
  return {
    page: { sanitizedUrl: 'https://shop.test/pricing?ref=x#plans', title: 'Pricing', viewportWidth: 800, ...page },
    target: {
      tagName: 'button',
      selector: 'main > button.cta',
      sourceFile: 'src/Pricing.tsx:42:7',
      reactComponents: '<App> <Pricing>',
      selectedText: '',
      textSnippet: 'Start   trial\nnow',
      htmlSnippet: '<button data-token="secret">',
      accessibility: { role: 'button', accessibleName: 'Start trial', ariaLabel: null },
      ...target,
    },
  }
}

function element(target: Record<string, unknown> = {}, page: Record<string, unknown> = {}): PickedElement {
  const outcome = readOutcome({ kind: 'picked', additive: false, payload: raw(target, page) })
  if (outcome?.kind !== 'picked') throw new Error('fixture is not a picked outcome')
  return outcome.payload
}

describe('readOutcome', () => {
  it('keeps the fields the quote uses, strips the query and fragment, and turns empty text into null', () => {
    expect(readOutcome({ kind: 'picked', additive: true, payload: raw() })).toEqual({
      kind: 'picked',
      additive: true,
      payload: {
        page: { sanitizedUrl: 'https://shop.test/pricing', title: 'Pricing' },
        target: {
          tagName: 'button', selector: 'main > button.cta', sourceFile: 'src/Pricing.tsx:42:7', reactComponents: '<App> <Pricing>',
          selectedText: null, textSnippet: 'Start   trial\nnow', accessibility: { role: 'button', accessibleName: 'Start trial' },
        },
      },
    })
  })

  it('drops page addresses that are not HTTP(S) and bounds every text field', () => {
    expect(element({}, { sanitizedUrl: 'javascript:alert(1)' }).page.sanitizedUrl).toBe('')
    expect(element({}, { sanitizedUrl: 'not a url' }).page.sanitizedUrl).toBe('')
    expect(element({}, { sanitizedUrl: 'http://localhost:5173/' }).page.sanitizedUrl).toBe('http://localhost:5173/')
    const long = element({ selector: 'x'.repeat(5000), sourceFile: undefined, accessibility: { role: '', accessibleName: null } })
    expect(long.target.selector).toHaveLength(PAYLOAD_BUDGET.selector)
    expect(long.target.sourceFile).toBeNull()
    expect(long.target.accessibility).toEqual({ role: null, accessibleName: null })
    expect(element({}, { sanitizedUrl: `https://a.test/${'p'.repeat(3000)}` }).page.sanitizedUrl).toHaveLength(PAYLOAD_BUDGET.url)
    expect(readOutcome({ kind: 'failed', reason: 'r'.repeat(900) })).toEqual({ kind: 'failed', reason: 'r'.repeat(PAYLOAD_BUDGET.reason) })
  })

  it('accepts a cancel and rejects values that are not an outcome', () => {
    expect(readOutcome({ kind: 'cancelled' })).toEqual({ kind: 'cancelled' })
    expect(readOutcome(undefined)).toBeUndefined()
    expect(readOutcome({ kind: 'picked', additive: false, payload: { page: {}, target: {} } })).toBeUndefined()
    expect(readOutcome({ kind: 'other' })).toBeUndefined()
  })
})

describe('inlineText', () => {
  it('collapses whitespace runs to one space and trims the ends', () => {
    expect(inlineText('  a \n\t b 　c  ')).toBe('a b c')
    expect(inlineText(' ﻿')).toBe('')
  })

  it('stops at the length without splitting a surrogate pair or ending in a space', () => {
    expect(inlineText('abcdef', 3)).toBe('abc')
    expect(inlineText('ab 😀', 5)).toBe('ab 😀')
    expect(inlineText('ab 😀', 4)).toBe('ab')
    expect(inlineText('ab cd', 3)).toBe('ab')
  })
})

describe('inlineCode', () => {
  it('fences with one more backtick than the longest run, padding a backtick at either end', () => {
    expect(inlineCode('a > b')).toBe('`a > b`')
    expect(inlineCode('a``b')).toBe('```a``b```')
    expect(inlineCode('`a')).toBe('`` `a ``')
    expect(inlineCode('a`')).toBe('`` a` ``')
  })
})

describe('the quote', () => {
  it('labels the element by its components, tag, and accessible name, else its text, else its tag', () => {
    expect(elementLabel(element())).toBe('<App> <Pricing> button "Start trial"')
    expect(elementLabel(element({ reactComponents: null, accessibility: { role: null, accessibleName: null } })))
      .toBe('button "Start trial now"')
    expect(elementLabel(element({ reactComponents: null, textSnippet: 'w'.repeat(80), accessibility: {} })))
      .toBe(`button "${'w'.repeat(60)}"`)
    expect(elementLabel(element({ reactComponents: null, textSnippet: '', accessibility: {} }))).toBe('button')
  })

  it('writes one line per field, preferring the selected text', () => {
    expect(quoteText(element())).toBe([
      '**Browser element:** <App> <Pricing> button "Start trial"',
      '**URL:** https://shop.test/pricing',
      '**Selector:** `main > button.cta`',
      '**Source:** src/Pricing.tsx:42:7',
      '**Text:** "Start trial now"',
    ].join('\n'))
    expect(quoteText(element({ selectedText: 'trial', sourceFile: null }, { sanitizedUrl: 'file:///x' }))).toBe([
      '**Browser element:** <App> <Pricing> button "Start trial"',
      '**Selector:** `main > button.cta`',
      '**Selected text:** "trial"',
    ].join('\n'))
    expect(quoteText(element({ textSnippet: '' }))).not.toContain('**Text:**')
  })

  it('summarizes with the page address, or the title without one', () => {
    expect(quoteSummary(element(), 'Page element')).toEqual({
      label: 'Page element', title: 'https://shop.test/pricing', detail: 'main > button.cta', body: '<App> <Pricing> button "Start trial"',
    })
    expect(quoteSummary(element({}, { sanitizedUrl: '', title: ' Pricing \n page ' }), 'Page element').title).toBe('Pricing page')
  })
})
