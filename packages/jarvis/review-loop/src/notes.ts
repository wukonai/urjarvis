/**
 * Line review notes of a Session's checkout: the plugin record that saves, sends, resolves, reopens, and deletes them,
 * the `urjarvisReviewNotes` projection that folds those records and the turns that took sent notes into each note's
 * state, and the text of the message that hands notes to the agent, in the format of Orca's
 * `src/shared/file-review/diff-comments-format.ts` (commit 4db0a2f4, MIT, see `LICENSE-ORCA`).
 */

import { z } from 'zod'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { MessageId } from '@deepseek-ai/dsh-llm/types'
import { pluginRecordOf } from '@deepseek-ai/dsh-session-store'
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import type { ProjectionDefinition } from '@deepseek-ai/dsh-session-projection'
import { assertNever } from '@deepseek-ai/dsh-util-values'
import type { ReviewNote, ReviewNoteId, ReviewNoteRecord, ReviewNoteState } from './types.ts'

/** Record type of {@link ReviewNoteRecord}. */
export const NOTE_RECORD = 'plugin:urjarvis-review-loop/note'

declare module '@deepseek-ai/dsh-session/types' {
  interface PluginRecordMap {
    /** A review note saved, sent to the agent, marked handled, reopened, or deleted. */
    'plugin:urjarvis-review-loop/note': ReviewNoteRecord
  }
}

/** A message that carries sent notes, and whether the turn that took it is running. */
interface Carrier {
  /** Identity of the user message. */
  readonly messageId: MessageId
  /** Notes the message carries that are still sent or working. */
  readonly ids: readonly ReviewNoteId[]
  /** Whether a turn took the message; that turn's end settles the notes. */
  readonly claimed: boolean
}

/** Host state of the `urjarvisReviewNotes` projection. */
export interface ReviewNotesState {
  /** Notes in the order they were saved; also the client view, whose reference changes only with a note. */
  readonly notes: readonly ReviewNote[]
  /** Messages whose notes wait for their turn to end. */
  readonly carriers: readonly Carrier[]
}

/** The `urjarvisReviewNotes` projection definition, with its client view. */
type ReviewNotesDefinition = ProjectionDefinition<'urjarvisReviewNotes', ReviewNotesState> & {
  readonly wire: NonNullable<ProjectionDefinition<'urjarvisReviewNotes', ReviewNotesState>['wire']>
}

const EMPTY: ReviewNotesState = Object.freeze({ notes: Object.freeze([]), carriers: Object.freeze([]) })

const noteId = z.string().min(1).transform(value => brandString<ReviewNoteId>(value))
const messageId = z.string().min(1).transform(value => brandString<MessageId>(value))
const line = z.number().int().positive()
const noteFields = { id: noteId, path: z.string().min(1), startLine: line, endLine: line, body: z.string().min(1) }

const recordSchema: z.ZodType<ReviewNoteRecord> = z.discriminatedUnion('action', [
  z.object({ action: z.literal('save'), note: z.object(noteFields) }),
  z.object({ action: z.literal('send'), ids: z.array(noteId), messageId }),
  z.object({ action: z.enum(['handled', 'reopen', 'delete']), ids: z.array(noteId) }),
])

const notesSchema: z.ZodType<readonly ReviewNote[]> = z.array(z.object({
  ...noteFields,
  state: z.enum(['open', 'sent', 'working', 'handled']),
}).strict())

const stateSchema: z.ZodType<ReviewNotesState> = z.object({
  notes: notesSchema,
  carriers: z.array(z.object({ messageId, ids: z.array(noteId), claimed: z.boolean() }).strict()),
}).strict()

/**
 * The `urjarvisReviewNotes` unit. A note record saves a note as `open`; sends the listed open notes, which turn `sent`
 * and wait for the message it names; marks notes `handled`; reopens them as `open`; or deletes them. The
 * `user/message` event of a waiting message makes its notes `working`, and the next `turn/end` closes the turn that took
 * it: `completed` makes them `handled`, any other reason `open` again. Marking, reopening, or deleting a note detaches it
 * from its message. Records that fail validation change nothing. Clients see the notes; Session summaries leave them out.
 */
export const reviewNotesProjection: ReviewNotesDefinition = {
  key: 'urjarvisReviewNotes',
  stateVersion: 1,
  stateSchema,
  init: () => EMPTY,
  apply(state: ReviewNotesState, event: SessionEvent): ReviewNotesState {
    switch (event.type) {
      case 'user/message':
        return claim(state, event.data.id)
      case 'turn/end':
        return settle(state, event.data.reason.kind === 'completed' ? 'handled' : 'open')
      // Every other event type, including plugin records, which sit outside SessionEventMap.
      default:
        return applyRecord(state, event)
    }
  },
  wire: { viewSchema: notesSchema, view: (state: ReviewNotesState) => state.notes, summary: false },
}

/** Make the notes of the waiting message `working` once a turn takes it. */
function claim(state: ReviewNotesState, id: MessageId): ReviewNotesState {
  const carrier = state.carriers.find(entry => entry.messageId === id && !entry.claimed)
  if (carrier === undefined) return state
  return {
    notes: withState(state.notes, carrier.ids, 'working'),
    carriers: state.carriers.map(entry => entry === carrier ? { ...entry, claimed: true } : entry),
  }
}

/** Give the notes of every claimed message the state their turn's end decides. */
function settle(state: ReviewNotesState, outcome: ReviewNoteState): ReviewNotesState {
  const claimed = state.carriers.filter(entry => entry.claimed)
  if (claimed.length === 0) return state
  return {
    notes: withState(state.notes, claimed.flatMap(entry => entry.ids), outcome),
    carriers: state.carriers.filter(entry => !entry.claimed),
  }
}

function applyRecord(state: ReviewNotesState, event: SessionEvent): ReviewNotesState {
  const record = pluginRecordOf(event)
  if (record?.type !== NOTE_RECORD) return state
  const parsed = recordSchema.safeParse(record.data)
  if (!parsed.success) return state
  const data = parsed.data
  switch (data.action) {
    case 'save':
      if (state.notes.some(note => note.id === data.note.id)) return state
      return { ...state, notes: [...state.notes, { ...data.note, state: 'open' }] }
    case 'send': {
      const ids = data.ids.filter(id => state.notes.some(note => note.id === id && note.state === 'open'))
      if (ids.length === 0) return state
      return { notes: withState(state.notes, ids, 'sent'), carriers: [...state.carriers, { messageId: data.messageId, ids, claimed: false }] }
    }
    case 'handled':
      return detach(state, data.ids, notes => withState(notes, data.ids, 'handled'))
    case 'reopen':
      return detach(state, data.ids, notes => withState(notes, data.ids, 'open'))
    case 'delete': {
      const listed = (note: ReviewNote): boolean => data.ids.includes(note.id)
      return detach(state, data.ids, notes => notes.some(listed) ? notes.filter(note => !listed(note)) : notes)
    }
    /* v8 ignore next -- closed ReviewNoteRecord action union exhaustiveness guard */
    default: return assertNever(data, 'ReviewNoteRecord.action')
  }
}

/** Change the notes and take the changed notes off their messages; returns the input state when no note changes. */
function detach(
  state: ReviewNotesState, ids: readonly ReviewNoteId[], change: (notes: readonly ReviewNote[]) => readonly ReviewNote[],
): ReviewNotesState {
  const notes = change(state.notes)
  if (notes === state.notes) return state
  const carriers = state.carriers.flatMap((entry) => {
    const kept = entry.ids.filter(id => !ids.includes(id))
    if (kept.length === entry.ids.length) return [entry]
    return kept.length === 0 ? [] : [{ ...entry, ids: kept }]
  })
  return { notes, carriers }
}

/** Give the listed notes a state; returns the input array when none changes. */
function withState(notes: readonly ReviewNote[], ids: readonly ReviewNoteId[], state: ReviewNoteState): readonly ReviewNote[] {
  if (!notes.some(note => note.state !== state && ids.includes(note.id))) return notes
  return notes.map(note => note.state !== state && ids.includes(note.id) ? { ...note, state } : note)
}

/**
 * One note as Orca writes a diff note for an agent: the file, the line or lines, and the comment quoted with
 * backslashes, double quotes, carriage returns, and line feeds escaped.
 * @param note - the note.
 * @returns the note's lines.
 */
export function formatNote(note: Pick<ReviewNote, 'path' | 'startLine' | 'endLine' | 'body'>): string {
  const escaped = note.body.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\r/g, '\\r').replace(/\n/g, '\\n')
  const location = note.startLine !== note.endLine ? `Lines: ${note.startLine}-${note.endLine}` : `Line: ${note.endLine}`
  return [`File: ${note.path}`, location, `User comment: "${escaped}"`].join('\n')
}

/**
 * The message that hands notes to the agent: each note in Orca's format, separated by a blank line.
 * @param notes - the notes, in the order the message lists them.
 * @returns the message text.
 */
export function formatNotes(notes: readonly Pick<ReviewNote, 'path' | 'startLine' | 'endLine' | 'body'>[]): string {
  return notes.map(formatNote).join('\n\n')
}
