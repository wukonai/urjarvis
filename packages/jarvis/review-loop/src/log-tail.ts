/**
 * The excerpt of a failed job's log that the checks message carries. The selection follows Orca's
 * `src/shared/source-control/checks/logs/check-job-log-tail-slice.ts` and the line limit of
 * `src/shared/source-control/checks/pr-checks-fix-prompt.ts` at commit 4db0a2f4 (MIT, Copyright (c) 2026 Lovecast Inc.,
 * see LICENSE-ORCA): the last lines of the log, preceded by error lines from earlier in it with their context, without
 * terminal control sequences, at most {@link EXCERPT_BYTES} UTF-8 bytes.
 */

import { stripVTControlCharacters } from 'node:util'

/** Lines kept from the end of the log before earlier error lines are added. */
const RECENT_LINES = 100
/** Lines kept from the end of a log in which no earlier line matches {@link ERROR_LINE}. */
const PLAIN_LINES = 200
/** Lines of context kept on each side of an earlier error line. */
const ERROR_CONTEXT_LINES = 2
/** Earlier error lines and their context kept at most, the newest first. */
const MAX_EARLIER_LINES = 30
/** Line between the earlier error lines and the last lines of the log. */
const EARLIER_SEPARATOR = '… earlier errors …'
/** UTF-8 bytes an excerpt keeps at most. */
export const EXCERPT_BYTES = 16 * 1024

/** A line that reports an error in common CI tools' output. */
const ERROR_LINE = /(?:##\[error\]|::error::|::error\b|\berror:|FAILED|exit code|ENOENT|EACCES|panic:|AssertionError)/iu
/** Control characters other than tab and line feed, and invisible format characters other than ZWNJ and ZWJ. */
const INVISIBLE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]|[^\P{Cf}‌‍]/gu

/**
 * The last `maxBytes` UTF-8 bytes of `text`, starting at a whole character.
 * @param text - text to cut.
 * @param maxBytes - bytes to keep at most.
 * @returns `text`, or its tail.
 */
export function utf8Tail(text: string, maxBytes: number): string {
  const bytes = Buffer.from(text, 'utf8')
  if (bytes.length <= maxBytes) return text
  const tail = bytes.subarray(bytes.length - maxBytes)
  // Continuation bytes have the form 10xxxxxx; the tail starts at the next character.
  const first = tail.findIndex(byte => (byte & 0xc0) !== 0x80)
  return first === -1 ? '' : tail.subarray(first).toString('utf8')
}

function clean(text: string): string {
  return stripVTControlCharacters(text).replace(INVISIBLE, '')
}

/** Indexes of the earlier error lines and their context, at most {@link MAX_EARLIER_LINES}. */
function earlierErrorLines(lines: readonly string[], recentStart: number): ReadonlySet<number> {
  const errors = lines.slice(0, recentStart).map(line => ERROR_LINE.test(clean(line)))
  const kept = new Set<number>()
  for (let index = recentStart - 1; index >= 0; index -= 1) {
    if (errors[index] !== true) continue
    const last = Math.min(recentStart - 1, index + ERROR_CONTEXT_LINES)
    for (let context = last; context >= Math.max(0, index - ERROR_CONTEXT_LINES); context -= 1) {
      kept.add(context)
      if (kept.size === MAX_EARLIER_LINES) return kept
    }
  }
  return kept
}

/**
 * Select the part of a job log that explains its failure.
 * @param log - complete log text.
 * @param maxLines - lines the excerpt keeps at most, counted from its end.
 * @returns the excerpt with LF line ends; empty for an empty log.
 */
export function logExcerpt(log: string, maxLines: number): string {
  const lines = log.split(/\r\n|\r|\n/u)
  const recentStart = Math.max(0, lines.length - RECENT_LINES)
  const earlier = earlierErrorLines(lines, recentStart)
  let excerpt: string
  if (earlier.size === 0) {
    excerpt = utf8Tail(lines.slice(-PLAIN_LINES).join('\n'), EXCERPT_BYTES)
  } else {
    // The earlier error lines stay even when the last lines alone exceed the byte limit.
    const prefix = utf8Tail([...lines.filter((_line, index) => earlier.has(index)), EARLIER_SEPARATOR].join('\n'), EXCERPT_BYTES)
    const budget = EXCERPT_BYTES - Buffer.byteLength(prefix, 'utf8') - 1
    excerpt = budget <= 0 ? prefix : `${prefix}\n${utf8Tail(lines.slice(recentStart).join('\n'), budget)}`
  }
  return clean(excerpt).split('\n').slice(-maxLines).join('\n')
}
