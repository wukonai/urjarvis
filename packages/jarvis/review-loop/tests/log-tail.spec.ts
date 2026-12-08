/** The job log excerpt of the checks message: line selection, the byte limit, and removed control text. */

import { describe, expect, it } from 'vitest'
import { EXCERPT_BYTES, logExcerpt, utf8Tail } from '../src/log-tail.ts'

const lines = (count: number, line: (index: number) => string) => Array.from({ length: count }, (_, index) => line(index))

describe('utf8Tail', () => {
  it('keeps text within the limit and cuts longer text at a whole character', () => {
    expect(utf8Tail('abc', 3)).toBe('abc')
    expect(utf8Tail('abcd', 3)).toBe('bcd')
    expect(utf8Tail('漢字', 4)).toBe('字')
    expect(utf8Tail('漢字', 3)).toBe('字')
    expect(utf8Tail('a😀', 3)).toBe('')
    expect(utf8Tail('a😀', 4)).toBe('😀')
  })
})

describe('logExcerpt', () => {
  it('keeps a short log whole and then its last maxLines lines', () => {
    const log = lines(50, index => `line ${index}`).join('\n')
    expect(logExcerpt(log, 150)).toBe(log)
    expect(logExcerpt(log, 2)).toBe('line 48\nline 49')
  })

  it('keeps the last 200 lines of a long log without earlier errors', () => {
    const log = lines(250, index => `line ${index}`).join('\r')
    expect(logExcerpt(log, 1000).split('\n')).toEqual(lines(200, index => `line ${index + 50}`))
    expect(logExcerpt(log, 150).split('\n')).toEqual(lines(150, index => `line ${index + 100}`))
  })

  it('keeps the 30 newest earlier error lines with their context before the last 100 lines', () => {
    const log = [...lines(100, index => `FAILED ${index}`), ...lines(100, index => `ok ${index}`)].join('\n')
    expect(logExcerpt(log, 1000).split('\n')).toEqual([
      ...lines(30, index => `FAILED ${index + 70}`), '… earlier errors …', ...lines(100, index => `ok ${index}`),
    ])
  })

  it('keeps earlier error context on both sides of an error line, without repeating a line', () => {
    const log = [...lines(10, index => `before ${index}`), 'panic: boom', ...lines(5, index => `after ${index}`), 'exit code 2',
      ...lines(100, index => `ok ${index}`)].join('\n')
    expect(logExcerpt(log, 1000).split('\n').slice(0, 9)).toEqual([
      'before 8', 'before 9', 'panic: boom', 'after 0', 'after 1', 'after 3', 'after 4', 'exit code 2', '… earlier errors …',
    ])
  })

  it('stays within EXCERPT_BYTES, keeping earlier errors before the last lines', () => {
    const wide = 'x'.repeat(300)
    const plain = lines(150, () => wide).join('\n')
    const kept = logExcerpt(plain, 1000)
    expect(Buffer.byteLength(kept)).toBeLessThanOrEqual(EXCERPT_BYTES)
    expect(Buffer.byteLength(kept)).toBeGreaterThan(EXCERPT_BYTES - 301)

    const withError = ['error: early', ...lines(150, () => wide)].join('\n')
    const excerpt = logExcerpt(withError, 1000)
    expect(Buffer.byteLength(excerpt)).toBeLessThanOrEqual(EXCERPT_BYTES)
    expect(excerpt.startsWith(`error: early\n${wide}\n${wide}\n… earlier errors …\n`)).toBe(true)
  })

  it('keeps only the earlier errors when they alone fill EXCERPT_BYTES', () => {
    const log = [...lines(40, index => `error: ${String(index).padStart(2, '0')} ${'e'.repeat(1000)}`), ...lines(100, index => `ok ${index}`)].join('\n')
    const excerpt = logExcerpt(log, 1000)
    expect(Buffer.byteLength(excerpt)).toBeLessThanOrEqual(EXCERPT_BYTES)
    expect(excerpt.endsWith('error: 39 ' + 'e'.repeat(1000) + '\n… earlier errors …')).toBe(true)
    expect(excerpt).not.toContain('ok ')
  })

  it('removes terminal sequences, control characters, and invisible format characters but keeps tabs and joiners', () => {
    expect(logExcerpt('\u001b[1;31mred\u001b[0m\tcell\u0007 a​b c‍d‌e­', 10)).toBe('red\tcell ab c‍d‌e')
  })
})
