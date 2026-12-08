/** Values the review loop's Host Remote shares with its browser entries. */

import type { Branded } from '@deepseek-ai/dsh-brand'
import type { MessageId } from '@deepseek-ai/dsh-llm/types'
import type { SessionProjectionSummaryExcluded } from '@deepseek-ai/dsh-session-projection/types'

/** A message for the Session's agent built from a change request, or the absence of anything to hand over. */
export type ReviewLoopMessage =
  | {
    readonly kind: 'message'
    /** Message text, which the button quotes in the Session's input. */
    readonly text: string
    /** Broken checks or unresolved review threads the message covers. */
    readonly items: number
  }
  | { readonly kind: 'nothing' }

/** Which changes a drafted commit takes: the index, or every uncommitted change, untracked files included, when nothing is staged. */
export type CommitDraftScope = 'staged' | 'uncommitted'

/** Model route that wrote a draft: the Session's current model. */
export interface DraftModel {
  /** Provider route. */
  readonly provider: string
  /** Provider-owned model id. */
  readonly model: string
}

/** A drafted commit message, or the absence of changes to commit. */
export type CommitDraft =
  | {
    readonly kind: 'commit'
    /** Changes the commit takes. */
    readonly scope: CommitDraftScope
    /** Subject line, then a blank line and the body when the model wrote one. */
    readonly message: string
    /** Route that wrote the message. */
    readonly model: DraftModel
  }
  | { readonly kind: 'nothing' }

/** Fields of a new change request the model drafts. */
export interface ChangeRequestFields {
  /** Branch the change request merges into. */
  readonly base: string
  /** Title without a trailing period. */
  readonly title: string
  /** Markdown description. */
  readonly body: string
  /** Whether the change request opens as a draft. */
  readonly draft: boolean
}

/** Drafted fields of a new change request for the checked-out branch, or the absence of commits to propose. */
export type ChangeRequestDraft =
  | (ChangeRequestFields & {
    readonly kind: 'change-request'
    /** Checked-out branch, or null when HEAD is detached. */
    readonly branch: string | null
    /** Commits the draft describes. */
    readonly commits: number
    /** Route that wrote the fields. */
    readonly model: DraftModel
  })
  | { readonly kind: 'nothing' }

/** Deployment choices of the review loop's Host Remote. */
export interface Config {
  /** Executable name or absolute host path of the GitHub CLI that reads job logs. */
  ghCommand?: string
  /** Deadline in milliseconds for one job log read. */
  ghTimeoutMs?: number
  /** Largest job log in bytes a read accepts; a larger log is left out of the message. */
  maxLogBytes?: number
  /** Broken checks, counted in check order, whose job logs the checks message includes. */
  maxLogs?: number
  /** Lines of one job log the checks message keeps at most. */
  logLines?: number
  /** Output-token cap of one draft request, reasoning included. */
  draftMaxTokens?: number
  /** Deadline in milliseconds for one draft request. */
  draftTimeoutMs?: number
  /** Most UTF-16 code units of the patch one draft prompt quotes. */
  draftDiffChars?: number
  /** Most review notes one Session keeps; saving another is refused until one is deleted. */
  maxNotes?: number
  /** Most UTF-16 code units of one review note. */
  maxNoteChars?: number
}

/** Identity of one review note, which the Host mints when the note is saved. */
export type ReviewNoteId = Branded<'ReviewNoteId'>

/**
 * Where a review note stands. `open`: not sent, or returned after the turn that took it ended without completing;
 * `sent`: its message waits for a turn; `working`: the turn that took its message runs; `handled`: that turn completed,
 * or the user marked the note handled.
 */
export type ReviewNoteState = 'open' | 'sent' | 'working' | 'handled'

/** The lines and text of a review note, as the user writes it on the new side of a file of the Session's checkout. */
export interface ReviewNoteDraft {
  /** Repository-relative path of the file. */
  readonly path: string
  /** First line, 1-based. */
  readonly startLine: number
  /** Last line, inclusive; equal to `startLine` for one line. */
  readonly endLine: number
  /** The note's text. */
  readonly body: string
}

/** A saved review note of a Session. */
export interface ReviewNote extends ReviewNoteDraft {
  /** Identity of the note. */
  readonly id: ReviewNoteId
  /** Where the note stands. */
  readonly state: ReviewNoteState
}

/** What one review note record does. */
export type ReviewNoteRecord =
  /** Save a new note, which starts `open`. */
  | { readonly action: 'save'; readonly note: ReviewNoteDraft & { readonly id: ReviewNoteId } }
  /** Send the listed open notes to the agent in the user message `messageId`, which is queued right after. */
  | { readonly action: 'send'; readonly ids: readonly ReviewNoteId[]; readonly messageId: MessageId }
  /** Mark the listed notes handled, reopen them, or delete them. */
  | { readonly action: 'handled' | 'reopen' | 'delete'; readonly ids: readonly ReviewNoteId[] }

/** The outcome of sending review notes: how many went to the agent, or the absence of open notes to send. */
export type NotesSent =
  | { readonly kind: 'sent'; readonly notes: number }
  | { readonly kind: 'nothing' }

/** A change the user makes to saved review notes. */
export type ReviewNoteChange = 'handled' | 'reopen' | 'delete'

declare module '@deepseek-ai/dsh-session-projection/types' {
  interface SessionProjectionMap {
    /** The Session's review notes in the order they were saved, which Session summaries leave out. */
    urjarvisReviewNotes: SessionProjectionSummaryExcluded<readonly ReviewNote[]>
  }
}

declare module '@deepseek-ai/dsh-typert-protocol' {
  interface RemoteErrorDetailsMap {
    /** The URL is not a visible binding of the Session that a provider serves. */
    'urjarvisReviewLoop/not-bound': Record<string, never>
    /** The code host did not provide the status, checks, or review threads; the message gives the host's reason. */
    'urjarvisReviewLoop/read-failed': Record<string, never>
    /** The Session has no Agent, or its Agent has no model route, to draft with. */
    'urjarvisReviewLoop/no-model': Record<string, never>
    /** The model request failed or its reply held no usable draft; the message gives the reason. */
    'urjarvisReviewLoop/draft-failed': Record<string, never>
    /** The review note has no text, is longer than `maxNoteChars`, or names no file or no valid lines. */
    'urjarvisReviewLoop/note-invalid': Record<string, never>
    /** The Session keeps `maxNotes` review notes already. */
    'urjarvisReviewLoop/too-many-notes': Record<string, never>
    /** A listed review note does not exist, or no longer does. */
    'urjarvisReviewLoop/note-missing': Record<string, never>
    /** The Session has no Agent to send review notes to. */
    'urjarvisReviewLoop/no-agent': Record<string, never>
  }
}
