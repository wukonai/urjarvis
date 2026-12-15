/** One review note at its lines in the changes view: its lines, its state, its text, and the actions its state allows. */

import { useState } from 'react'
import type { ReactNode } from 'react'
import { Button, Tag } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { TagTone } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-experimental-client-ui-forge/client'
// The Session slot props' `useProjection` hook.
import type {} from '@deepseek-ai/dsh-client-ui-session/client'
import type { ReviewNote, ReviewNoteState } from '../types.ts'
import type { NoteAction, NoteActions } from './note-actions.ts'
import type { NS, ReviewLoopKey } from './locales.ts'
import css from './NoteCard.module.css'

/** The props of the `forge.diff.line.annotation` entry that the card reads. */
export type NoteCardProps =
  Pick<PropsRuntime<'forge.diff.line.annotation'>, 'target' | 'annotation' | 'useProjection'>
  & PropsLocale<typeof NS> & InjectFace<Pick<NoteActions, 'act'>>

/** A state's tag and the actions its card offers, in order. */
interface StateView {
  readonly label: ReviewLoopKey
  readonly tone: TagTone
  readonly actions: readonly NoteAction[]
}

const STATES: Readonly<Record<ReviewNoteState, StateView>> = {
  open: { label: 'note.open', tone: 'neutral', actions: ['send', 'handled', 'delete'] },
  sent: { label: 'note.sent', tone: 'info', actions: ['handled', 'reopen'] },
  working: { label: 'note.working', tone: 'info', actions: ['handled', 'reopen'] },
  handled: { label: 'note.handled', tone: 'success', actions: ['reopen', 'delete'] },
}

const ACTIONS: Readonly<Record<NoteAction, ReviewLoopKey>> = {
  send: 'note.send',
  handled: 'note.markHandled',
  reopen: 'note.reopen',
  delete: 'note.delete',
}

/** Whether two reads show the same note in the same state; a note's place and text never change. */
const sameNote = (a: ReviewNote | undefined, b: ReviewNote | undefined): boolean => a?.id === b?.id && a?.state === b?.state

/**
 * Render one note of the Session's local changes. Delete asks first. A failed action keeps the card and says why.
 * @param props - the view, the annotation, the Session's projections, the note actions, and copy.
 * @returns the card, or nothing once the note is gone.
 */
export function NoteCard({ target, annotation, useProjection, act, t }: NoteCardProps): ReactNode {
  const note = useProjection('urjarvisReviewNotes', notes => notes?.find(item => item.id === annotation.key), sameNote)
  const [running, setRunning] = useState(false)
  const [confirming, setConfirming] = useState(false)
  const [error, setError] = useState<string | null>(null)
  if (note === undefined) return null
  const lines = note.startLine === note.endLine
    ? t('note.line', { line: note.startLine })
    : t('note.lines', { start: note.startLine, end: note.endLine })
  const state = STATES[note.state]
  const run = async (action: NoteAction): Promise<void> => {
    setRunning(true)
    setError(null)
    try {
      const failure = await act(target.sessionId, action, note.id)
      if (failure !== undefined) setError(failure)
      else setConfirming(false)
    } finally {
      setRunning(false)
    }
  }
  return (
    <section className={css.card} data-urjarvis-review-note={note.state} aria-label={t('note.label', { lines })}>
      <div className={css.header}>
        <span className={css.place}>{lines}</span>
        <Tag tone={state.tone}>{t(state.label)}</Tag>
      </div>
      <div className={css.body}>{note.body}</div>
      {error !== null && <div className={css.error} role="alert">{error}</div>}
      {confirming
        ? (
          <div className={css.confirm} role="group" aria-label={t('note.deleteConfirm')}>
            <span className={css.question}>{t('note.deleteConfirm')}</span>
            <Button size="sm" disabled={running} onClick={() => { setConfirming(false) }}>{t('note.cancel')}</Button>
            <Button size="sm" variant="primary" disabled={running} onClick={() => { void run('delete') }}>{t('note.delete')}</Button>
          </div>
        )
        : (
          <div className={css.actions}>
            {state.actions.map(action => (
              <Button key={action} size="sm" disabled={running} onClick={() => {
                if (action === 'delete') setConfirming(true)
                else void run(action)
              }}>{t(ACTIONS[action])}</Button>
            ))}
          </div>
        )}
    </section>
  )
}
