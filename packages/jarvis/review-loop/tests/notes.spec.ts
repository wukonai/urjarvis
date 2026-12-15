/** The review note projection's fold over note records and turns, its schemas, and the Orca format of sent notes. */

import { describe, expect, it } from 'vitest'
import { brandString } from '@deepseek-ai/dsh-brand'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import type { MessageId } from '@deepseek-ai/dsh-llm/types'
import { buildSessionHeader, SessionId, SessionLogOffset, SessionSeq } from '@deepseek-ai/dsh-session'
import type { SessionEvent, TurnEndReason } from '@deepseek-ai/dsh-session'
import { formatNote, formatNotes, NOTE_RECORD, reviewNotesProjection } from '../src/notes.ts'
import type { ReviewNotesState } from '../src/notes.ts'
import type { ReviewNoteId } from '../src/types.ts'

let seq = 0

/** A note record event, as the Session log carries it. */
function record(data: unknown): SessionEvent {
  return JSON.parse(JSON.stringify({ type: NOTE_RECORD, ignorable: true, seq: seq++, time: 0, data })) as SessionEvent
}

function message(id: MessageId): SessionEvent {
  const user = { ...createUserMessage({ content: [{ type: 'text', text: 'notes' }], source: { kind: 'user' } }), id }
  return { type: 'user/message', seq: SessionSeq(seq++), time: 0, surfaceOp: 'append', data: user }
}

function turnEnd(reason: TurnEndReason['kind']): SessionEvent {
  return { type: 'turn/end', seq: SessionSeq(seq++), time: 0, data: { turn: 1, reason: { kind: reason } as TurnEndReason } }
}

const A = brandString<ReviewNoteId>('a')
const B = brandString<ReviewNoteId>('b')
const C = brandString<ReviewNoteId>('c')
const M1 = brandString<MessageId>('m1')
const M2 = brandString<MessageId>('m2')

const save = (id: ReviewNoteId, body = `note ${id}`): SessionEvent =>
  record({ action: 'save', note: { id, path: 'src/app.ts', startLine: 2, endLine: 3, body } })

function fold(events: readonly SessionEvent[], from?: ReviewNotesState): ReviewNotesState {
  let state = from ?? reviewNotesProjection.init(buildSessionHeader(SessionId('notes')), SessionLogOffset(0))
  for (const event of events) state = reviewNotesProjection.apply(state, event)
  return state
}

const states = (state: ReviewNotesState): Record<string, string> => Object.fromEntries(state.notes.map(note => [note.id, note.state]))

describe('urjarvisReviewNotes projection', () => {
  it('saves notes open, in order, once per identity', () => {
    const state = fold([save(A), save(B), save(A, 'again')])
    expect(state.notes).toEqual([
      { id: A, path: 'src/app.ts', startLine: 2, endLine: 3, body: 'note a', state: 'open' },
      { id: B, path: 'src/app.ts', startLine: 2, endLine: 3, body: 'note b', state: 'open' },
    ])
    expect(reviewNotesProjection.wire.view(state)).toBe(state.notes)
  })

  it('makes sent notes working when their message starts a turn and handled when the turn completes', () => {
    const sent = fold([save(A), save(B), save(C), record({ action: 'send', ids: [A, B], messageId: M1 })])
    expect(states(sent)).toEqual({ a: 'sent', b: 'sent', c: 'open' })
    expect(sent.carriers).toEqual([{ messageId: M1, ids: [A, B], claimed: false }])
    // Another message and a turn end before the message is taken leave the notes waiting.
    expect(fold([message(M2), turnEnd('completed')], sent)).toEqual(sent)
    const working = fold([message(M1)], sent)
    expect(states(working)).toEqual({ a: 'working', b: 'working', c: 'open' })
    expect(fold([message(M1)], working)).toBe(working)
    const handled = fold([turnEnd('completed')], working)
    expect(states(handled)).toEqual({ a: 'handled', b: 'handled', c: 'open' })
    expect(handled.carriers).toEqual([])
  })

  it.each(['aborted', 'blocked', 'error', 'max-tokens', 'interrupted', 'forked'] as const)('reopens working notes when the turn ends %s', (reason) => {
    const state = fold([save(A), record({ action: 'send', ids: [A], messageId: M1 }), message(M1), turnEnd(reason)])
    expect(states(state)).toEqual({ a: 'open' })
    expect(state.carriers).toEqual([])
  })

  it('sends only open notes and ignores a send without one', () => {
    const handled = fold([save(A), save(B), record({ action: 'handled', ids: [A] })])
    const sent = fold([record({ action: 'send', ids: [A, B, C], messageId: M1 })], handled)
    expect(states(sent)).toEqual({ a: 'handled', b: 'sent' })
    expect(sent.carriers).toEqual([{ messageId: M1, ids: [B], claimed: false }])
    expect(fold([record({ action: 'send', ids: [A, B], messageId: M2 })], sent)).toBe(sent)
  })

  it('detaches marked, reopened, and deleted notes from their message', () => {
    const working = fold([save(A), save(B), save(C), record({ action: 'send', ids: [A, B, C], messageId: M1 }), message(M1)])
    const marked = fold([record({ action: 'handled', ids: [A] })], working)
    expect(states(marked)).toEqual({ a: 'handled', b: 'working', c: 'working' })
    expect(marked.carriers).toEqual([{ messageId: M1, ids: [B, C], claimed: true }])
    const reopened = fold([record({ action: 'reopen', ids: [B] })], marked)
    expect(states(reopened)).toEqual({ a: 'handled', b: 'open', c: 'working' })
    const deleted = fold([record({ action: 'delete', ids: [C] })], reopened)
    expect(states(deleted)).toEqual({ a: 'handled', b: 'open' })
    expect(deleted.carriers).toEqual([])
    // The turn's end now changes no note, and the reopened note stays open.
    expect(fold([turnEnd('completed')], deleted)).toBe(deleted)
  })

  it('keeps the state for changes that change no note', () => {
    const state = fold([save(A), record({ action: 'send', ids: [A], messageId: M1 })])
    const other = fold([save(B), record({ action: 'send', ids: [B], messageId: M2 }), message(M2)], state)
    expect(fold([record({ action: 'handled', ids: [C] })], other)).toBe(other)
    expect(fold([record({ action: 'reopen', ids: [] })], other)).toBe(other)
    expect(fold([record({ action: 'delete', ids: [C] })], other)).toBe(other)
    // Marking a note whose message waits keeps the other message's carrier as it was.
    const marked = fold([record({ action: 'handled', ids: [A] })], other)
    expect(marked.carriers).toEqual([{ messageId: M2, ids: [B], claimed: true }])
    expect(marked.carriers[0]).toBe(other.carriers[1])
    expect(fold([record({ action: 'handled', ids: [A] })], marked)).toBe(marked)
  })

  it('ignores records that fail validation and events it does not fold', () => {
    const state = fold([save(A)])
    for (const data of [
      null,
      { action: 'save', note: { id: B, path: '', startLine: 1, endLine: 1, body: 'x' } },
      { action: 'save', note: { id: B, path: 'a', startLine: 0, endLine: 1, body: 'x' } },
      { action: 'save', note: { id: B, path: 'a', startLine: 1, endLine: 1, body: '' } },
      { action: 'send', ids: [A] },
      { action: 'send', ids: [A], messageId: '' },
      { action: 'rename', ids: [A] },
    ]) expect(reviewNotesProjection.apply(state, record(data))).toBe(state)
    const other = JSON.parse(JSON.stringify({ type: 'plugin:other/note', ignorable: true, seq: 0, time: 0, data: {} })) as SessionEvent
    expect(reviewNotesProjection.apply(state, other)).toBe(state)
    expect(reviewNotesProjection.apply(state, { type: 'turn/start', seq: SessionSeq(seq++), time: 0, data: { turn: 1 } })).toBe(state)
  })

  it('parses its own states and views', () => {
    const state = fold([save(A), save(B), record({ action: 'send', ids: [A], messageId: M1 }), message(M1)])
    expect(reviewNotesProjection.stateSchema.parse(state)).toEqual(state)
    expect(reviewNotesProjection.wire.viewSchema.parse(reviewNotesProjection.wire.view(state))).toEqual(state.notes)
    expect(reviewNotesProjection.stateSchema.safeParse({ ...state, extra: 1 }).success).toBe(false)
    expect(reviewNotesProjection.wire.viewSchema.safeParse([{ ...state.notes[0], state: 'lost' }]).success).toBe(false)
    expect(reviewNotesProjection.wire.summary).toBe(false)
  })
})

describe('formatNote', () => {
  it('writes one line, a range, and the comment quoted with escapes', () => {
    expect(formatNote({ path: 'src/app.ts', startLine: 4, endLine: 4, body: 'Rename this' }))
      .toBe('File: src/app.ts\nLine: 4\nUser comment: "Rename this"')
    expect(formatNote({ path: 'docs/a b.md', startLine: 3, endLine: 7, body: 'Say "why",\r\nnot C:\\how' }))
      .toBe('File: docs/a b.md\nLines: 3-7\nUser comment: "Say \\"why\\",\\r\\nnot C:\\\\how"')
  })

  it('separates notes with a blank line', () => {
    expect(formatNotes([
      { path: 'a.ts', startLine: 1, endLine: 1, body: 'one' },
      { path: 'b.ts', startLine: 2, endLine: 5, body: 'two' },
    ])).toBe('File: a.ts\nLine: 1\nUser comment: "one"\n\nFile: b.ts\nLines: 2-5\nUser comment: "two"')
    expect(formatNotes([])).toBe('')
  })
})
