/** The changes view's notes tool: send every open review note to the agent, or clear the handled ones. */

import { useState } from 'react'
import type { ReactNode } from 'react'
import { IconListPenOutlineRegular, Menu, MenuItemButton, Tooltip } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { MenuItem } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-experimental-client-ui-forge/client'
// The Session slot props' `useProjection` hook.
import type {} from '@deepseek-ai/dsh-client-ui-session/client'
import type { ReviewNote, ReviewNoteId } from '../types.ts'
import type { NoteActions } from './note-actions.ts'
import type { NS } from './locales.ts'
import css from './ToolbarTool.module.css'

/** The props of the `forge.changes.toolbar` entry that the tool reads. */
export type NotesToolsProps =
  Pick<PropsRuntime<'forge.changes.toolbar'>, 'target' | 'form' | 'close' | 'useProjection'>
  & PropsLocale<typeof NS> & InjectFace<Pick<NoteActions, 'sendOpen' | 'clear'>>

/** How many notes the Session has and how many are open, and which are handled. */
interface Counts {
  readonly all: number
  readonly open: number
  readonly handled: readonly ReviewNoteId[]
}

const NONE: Counts = { all: 0, open: 0, handled: [] }

function countsOf(notes: readonly ReviewNote[] | undefined): Counts {
  if (notes === undefined || notes.length === 0) return NONE
  return {
    all: notes.length,
    open: notes.filter(note => note.state === 'open').length,
    handled: notes.flatMap(note => note.state === 'handled' ? [note.id] : []),
  }
}

const sameCounts = (a: Counts, b: Counts): boolean => a.all === b.all && a.open === b.open
  && a.handled.length === b.handled.length && a.handled.every((id, index) => id === b.handled[index])

/**
 * Render the notes tool of a view of the Session's local changes while the Session has notes, sent and working ones
 * included, so the toolbar keeps its layout through a turn: in the toolbar row, a tool whose menu sends the open notes
 * or clears the handled ones; in the More menu, one row each. A choice with no note to act on is disabled, and both
 * are disabled while the tool's request runs.
 * @param props - the view, the form, the Session's projections, the note actions, and copy.
 * @returns the tool or the rows, or nothing without notes or for a view of a change request.
 */
export function NotesTools({ target, form, close, useProjection, sendOpen, clear, t }: NotesToolsProps): ReactNode {
  const [open, setOpen] = useState(false)
  const [running, setRunning] = useState(false)
  const counts = useProjection('urjarvisReviewNotes', countsOf, sameCounts)
  if (target.source.kind !== 'local' || counts.all === 0) return null
  const select = (id: string): void => {
    setOpen(false)
    close()
    setRunning(true)
    const done = id === 'send' ? sendOpen(target.sessionId) : clear(target.sessionId, counts.handled)
    void done.finally(() => { setRunning(false) })
  }
  const choices: { readonly id: string; readonly label: string; readonly disabled: boolean }[] = [
    { id: 'send', label: t('notes.send', { count: counts.open }), disabled: running || counts.open === 0 },
    { id: 'clear', label: t('notes.clear', { count: counts.handled.length }), disabled: running || counts.handled.length === 0 },
  ]
  if (form === 'menu') {
    return choices.map(choice => (
      <MenuItemButton key={choice.id} disabled={choice.disabled} onSelect={() => { select(choice.id) }}>{choice.label}</MenuItemButton>
    ))
  }
  return (
    <Menu
      open={open}
      onClose={() => { setOpen(false) }}
      portal
      align="end"
      anchor={(
        <Tooltip label={t('notes.label')} side="bottom" portal delayMs={500}>
          <button
            type="button"
            className={css.tool}
            aria-label={t('notes.label')}
            aria-haspopup="menu"
            aria-expanded={open}
            aria-busy={running}
            disabled={running}
            onClick={() => { setOpen(!open) }}
          >
            <IconListPenOutlineRegular size={16} />
          </button>
        </Tooltip>
      )}
      items={choices.map((choice): MenuItem => ({ ...choice }))}
      onSelect={select}
    />
  )
}
