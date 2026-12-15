/**
 * The changes view's draft actions: ask the Host for a commit message or a change request drafted by the Session's
 * model, write it with an instruction into the Session's empty input as editable text, and report the outcome.
 */

import type { HostObservable, Translate } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { RemoteResult } from '@deepseek-ai/dsh-typert-protocol'
import type { ChangeRequestDraft, CommitDraft } from '../types.ts'
import type { ReviewLoopNotices } from './actions.ts'
import type { ReviewLoopKey } from './locales.ts'

/** What a draft action writes: a commit message or a new change request. */
export type DraftChoice = 'commit' | 'change-request'

/** The `urjarvisReviewLoop` Remote methods the draft actions call. */
export interface DraftRemote {
  /** Draft a commit message for the Session's checkout. */
  readonly commitDraft: (sessionId: SessionId) => Promise<RemoteResult<CommitDraft>>
  /** Draft a new change request for the Session's checked-out branch. */
  readonly changeRequestDraft: (sessionId: SessionId) => Promise<RemoteResult<ChangeRequestDraft>>
}

/** The main input of one Session, as a draft action fills it. */
export interface DraftInput {
  /** Whether the input holds no text and accepts edits now. */
  readonly ready: () => boolean
  /** Replace the empty draft with editable text and focus the input. */
  readonly fill: (text: string) => void
}

/** Services the draft actions use. */
export interface DraftDeps {
  /** The Host Remote. */
  readonly remote: DraftRemote
  /** The main input of a Session, or undefined when the Session or its conversation is not open. */
  readonly input: (sessionId: SessionId) => DraftInput | undefined
  /**
   * Copy text to the clipboard.
   * @returns whether the clipboard took it.
   */
  readonly copy: (text: string) => Promise<boolean>
  /** The notice store. */
  readonly notices: Pick<ReviewLoopNotices, 'report'>
  /** Copy of the review loop. */
  readonly t: Translate<ReviewLoopKey>
}

/** The draft actions the changes view's button injects. */
export interface DraftRunner {
  /** Run one draft action for a Session; a Session's second request while one runs is ignored. Settles once reported. */
  readonly run: (choice: DraftChoice, sessionId: SessionId) => Promise<void>
  /** Sessions with a draft request running; the button binds it as `usePending`. */
  readonly hooks: { readonly pending: HostObservable<ReadonlySet<SessionId>> }
}

const FAILURES: Partial<Record<string, ReviewLoopKey>> = {
  'urjarvisReviewLoop/no-model': 'toast.noModel',
  'forgePanel/not-a-checkout': 'toast.notCheckout',
  'forgePanel/no-fork-point': 'toast.noForkPoint',
  'forgePanel/diff-too-large': 'toast.diffTooLarge',
}

/**
 * The text a drafted commit message goes into the input as: what to commit, then the message.
 * @param draft - the drafted message and the changes it covers.
 * @param t - copy of the review loop.
 * @returns the input text.
 */
export function commitDraftText(draft: Extract<CommitDraft, { kind: 'commit' }>, t: Translate<ReviewLoopKey>): string {
  return `${t(draft.scope === 'staged' ? 'draft.commitStaged' : 'draft.commitAll')}\n\n${draft.message}`
}

/**
 * The text a drafted change request goes into the input as: what to push and create, the base, the draft state, the
 * title, then the description.
 * @param draft - the drafted fields and the branch.
 * @param t - copy of the review loop.
 * @returns the input text.
 */
export function changeRequestDraftText(draft: Extract<ChangeRequestDraft, { kind: 'change-request' }>, t: Translate<ReviewLoopKey>): string {
  return [
    draft.branch === null ? t('draft.changeRequestDetached') : t('draft.changeRequestBranch', { branch: draft.branch }),
    '',
    t('draft.base', { base: draft.base }),
    t(draft.draft ? 'draft.asDraft' : 'draft.ready'),
    t('draft.title', { title: draft.title }),
    t('draft.body'),
    '',
    draft.body,
  ].join('\n')
}

/**
 * Create the draft runner. A draft goes into the Session's input only while the input is empty, so it never replaces
 * what the user wrote; the user reads, edits, and sends it, and nothing reaches the agent before that. When the user
 * typed into the input while the model drafted, the draft goes to the clipboard instead.
 * @param deps - the Host Remote, the input, the clipboard, the notices, and copy.
 * @returns the runner.
 */
export function draftRunner(deps: DraftDeps): DraftRunner {
  const { remote, input, copy, notices, t } = deps
  let pending: ReadonlySet<SessionId> = new Set()
  const listeners = new Set<() => void>()
  const publish = (next: ReadonlySet<SessionId>): void => {
    pending = next
    for (const listener of [...listeners]) listener()
  }
  const draftOnce = async (choice: DraftChoice, sessionId: SessionId): Promise<void> => {
    const result = choice === 'commit' ? await remote.commitDraft(sessionId) : await remote.changeRequestDraft(sessionId)
    if (!result.ok) {
      const key = FAILURES[result.error.code]
      if (key === undefined) notices.report('toast.draftFailed', 'failure', { message: result.error.message })
      else notices.report(key, 'failure')
      return
    }
    const draft = result.value
    if (draft.kind === 'nothing') {
      notices.report(choice === 'commit' ? 'toast.nothingToCommit' : 'toast.noCommits', 'success')
      return
    }
    const text = draft.kind === 'commit' ? commitDraftText(draft, t) : changeRequestDraftText(draft, t)
    const field = input(sessionId)
    if (field?.ready() === true) {
      field.fill(text)
      notices.report(draft.kind === 'commit' ? 'toast.commitDrafted' : 'toast.changeRequestDrafted', 'success', { model: draft.model.model })
      return
    }
    notices.report(await copy(text) ? 'toast.draftCopied' : 'toast.inputNotEmpty', 'failure')
  }
  return {
    async run(choice, sessionId) {
      if (pending.has(sessionId)) return
      if (input(sessionId)?.ready() !== true) {
        notices.report('toast.inputNotEmpty', 'failure')
        return
      }
      publish(new Set([...pending, sessionId]))
      try {
        await draftOnce(choice, sessionId)
      } finally {
        publish(new Set([...pending].filter(id => id !== sessionId)))
      }
    },
    hooks: {
      pending: {
        getSnapshot: () => pending,
        subscribe(listener) {
          listeners.add(listener)
          return () => { listeners.delete(listener) }
        },
      },
    },
  }
}
