/** The line comment form's Save note button, which keeps the comment as a review note of the Session's checkout. */

import type { ReactNode } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-experimental-client-ui-forge/client'
import type { NoteActions } from './note-actions.ts'
import type { NS } from './locales.ts'

/** The props of the `forge.diff.comment.actions` entry that the button reads. */
export type NoteButtonProps =
  Pick<PropsRuntime<'forge.diff.comment.actions'>, 'target' | 'selection' | 'empty' | 'busy' | 'send'>
  & PropsLocale<typeof NS> & InjectFace<Pick<NoteActions, 'save'>>

/**
 * Render Save note for a comment on the new side of the Session's local changes. The form closes once the note is
 * saved and keeps the text with the failure otherwise.
 * @param props - the view, the selected lines, the form's state, the form's send, the save action, and copy.
 * @returns the button, or nothing for a view of a change request or a comment on removed lines.
 */
export function NoteButton({ target, selection, empty, busy, send, save, t }: NoteButtonProps): ReactNode {
  if (target.source.kind !== 'local' || selection.side !== 'R') return null
  const { path, startLine, endLine } = selection
  return (
    <Button size="sm" disabled={empty || busy} onClick={() => {
      send(body => save(target.sessionId, { path, startLine, endLine, body }))
    }}>{t('note.save')}</Button>
  )
}
