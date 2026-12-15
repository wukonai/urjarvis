/**
 * The changes view's review notes: save a line comment as a note, send notes to the Session's agent, mark them handled,
 * reopen or delete them, and the line annotations that show each note of the Session's local changes.
 */

import type { HostObservable, Translate } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { ChangesTarget, ForgeAnnotationSource, ForgeLineAnnotation } from '@deepseek-ai/dsh-experimental-client-ui-forge/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { RemoteFailure, RemoteResult } from '@deepseek-ai/dsh-typert-protocol'
import type { NotesSent, ReviewNote, ReviewNoteChange, ReviewNoteDraft, ReviewNoteId } from '../types.ts'
import type { ReviewLoopNotices } from './actions.ts'
import type { ReviewLoopKey } from './locales.ts'

/** Identity of the annotation source, also the key of its `forge.diff.line.annotation` entry. */
export const NOTES_SOURCE = 'urjarvis-review-notes'

/** The `urjarvisReviewLoop` Remote methods the notes call. */
export interface NotesRemote {
  /** Save a line comment of the Session's checkout as an open note. */
  readonly saveNote: (sessionId: SessionId, draft: ReviewNoteDraft) => Promise<RemoteResult<ReviewNoteId>>
  /** Send the listed notes, or every note when `ids` is null, that are open to the Session's agent as one message. */
  readonly sendNotes: (sessionId: SessionId, ids: readonly ReviewNoteId[] | null) => Promise<RemoteResult<NotesSent>>
  /** Mark the listed notes handled, reopen them, or delete them. */
  readonly changeNotes: (sessionId: SessionId, change: ReviewNoteChange, ids: readonly ReviewNoteId[]) => Promise<RemoteResult<void>>
}

/** What a note's card does to it: send it, or change it. */
export type NoteAction = 'send' | ReviewNoteChange

/** Services the notes use. */
export interface NotesDeps {
  /** The Host Remote. */
  readonly remote: NotesRemote
  /** The notes of a Session as its projection publishes them, or undefined while the Session is not open. */
  readonly notesOf: (sessionId: SessionId) => HostObservable<readonly ReviewNote[] | undefined> | undefined
  /** The notice store. */
  readonly notices: Pick<ReviewLoopNotices, 'report'>
  /** Copy of the review loop. */
  readonly t: Translate<ReviewLoopKey>
}

/** The note actions the comment form button, the note cards, and the toolbar inject. */
export interface NoteActions {
  /**
   * Save a line comment as a note.
   * @returns undefined once saved, or the failure's text for the comment form.
   */
  readonly save: (sessionId: SessionId, draft: ReviewNoteDraft) => Promise<string | undefined>
  /**
   * Send one note, mark it handled, reopen it, or delete it.
   * @returns undefined once done, or the failure's text for the note's card.
   */
  readonly act: (sessionId: SessionId, action: NoteAction, id: ReviewNoteId) => Promise<string | undefined>
  /** Send every open note of a Session to its agent and report the outcome with a notice. Settles once reported. */
  readonly sendOpen: (sessionId: SessionId) => Promise<void>
  /** Delete the listed handled notes and report a failure with a notice. Settles once reported. */
  readonly clear: (sessionId: SessionId, ids: readonly ReviewNoteId[]) => Promise<void>
}

const FAILURES: Partial<Record<string, ReviewLoopKey>> = {
  'urjarvisReviewLoop/note-invalid': 'notes.invalid',
  'urjarvisReviewLoop/too-many-notes': 'notes.tooMany',
  'urjarvisReviewLoop/note-missing': 'notes.missing',
  'urjarvisReviewLoop/no-agent': 'notes.noAgent',
}

/**
 * Create the note actions.
 * @param deps - the Host Remote, the notice store, and copy.
 * @returns the actions.
 */
export function noteActions(deps: Pick<NotesDeps, 'remote' | 'notices' | 't'>): NoteActions {
  const { remote, notices, t } = deps
  const text = (error: RemoteFailure): string => {
    const { key, params } = failureOf(error)
    return t(key, params)
  }
  const report = (error: RemoteFailure): void => {
    const { key, params } = failureOf(error)
    notices.report(key, 'failure', params)
  }
  return {
    async save(sessionId, draft) {
      const result = await remote.saveNote(sessionId, draft)
      return result.ok ? undefined : text(result.error)
    },
    async act(sessionId, action, id) {
      const result = action === 'send' ? await remote.sendNotes(sessionId, [id]) : await remote.changeNotes(sessionId, action, [id])
      return result.ok ? undefined : text(result.error)
    },
    async sendOpen(sessionId) {
      const result = await remote.sendNotes(sessionId, null)
      if (!result.ok) report(result.error)
      else if (result.value.kind === 'nothing') notices.report('toast.noOpenNotes', 'success')
      else notices.report('toast.notesSent', 'success', { count: result.value.notes })
    },
    async clear(sessionId, ids) {
      const result = await remote.changeNotes(sessionId, 'delete', ids)
      if (!result.ok) report(result.error)
    },
  }
}

/** The copy of a failed note request: the code's own text, or the Host's message. */
function failureOf(error: RemoteFailure): { readonly key: ReviewLoopKey; readonly params: Readonly<Record<string, string>> } {
  const key = FAILURES[error.code]
  return key === undefined ? { key: 'notes.failed', params: { message: error.message } } : { key, params: {} }
}

/** Annotations by path, as a source reports them. */
type NoteAnnotations = ReadonlyMap<string, readonly ForgeLineAnnotation[]>

const NO_ANNOTATIONS: NoteAnnotations = new Map()

const NO_NOTES: HostObservable<NoteAnnotations> = { getSnapshot: () => NO_ANNOTATIONS, subscribe: () => () => {} }

/** Each note on its new-side lines, keyed by its identity, drawn again when its state changes. */
function annotationsOf(notes: readonly ReviewNote[]): NoteAnnotations {
  const byPath = new Map<string, ForgeLineAnnotation[]>()
  for (const note of notes) {
    const list = byPath.get(note.path) ?? []
    list.push({ key: note.id, place: { side: 'R', startLine: note.startLine, endLine: note.endLine }, version: note.state })
    byPath.set(note.path, list)
  }
  return byPath
}

/**
 * The annotation source of review notes. A view of a Session's local changes shows the Session's notes, read when the
 * view starts observing; a view of a change request shows none.
 * @param notesOf - the notes of a Session, or undefined while the Session is not open.
 * @returns the source.
 */
export function notesSource(notesOf: NotesDeps['notesOf']): ForgeAnnotationSource {
  return {
    id: NOTES_SOURCE,
    observe(target: ChangesTarget): HostObservable<NoteAnnotations> {
      const notes = target.source.kind === 'local' ? notesOf(target.sessionId) : undefined
      if (notes === undefined) return NO_NOTES
      let read: readonly ReviewNote[] | undefined
      let annotations = NO_ANNOTATIONS
      return {
        getSnapshot() {
          const current = notes.getSnapshot()
          if (current !== read) {
            read = current
            annotations = current === undefined ? NO_ANNOTATIONS : annotationsOf(current)
          }
          return annotations
        },
        subscribe: listener => notes.subscribe(listener),
      }
    },
  }
}
