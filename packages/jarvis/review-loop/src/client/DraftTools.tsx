/** The changes view's draft button: a toolbar tool with a menu, or rows of the toolbar's More menu. */

import { useState } from 'react'
import type { ReactNode } from 'react'
import { IconSparkleRegular, Menu, MenuItemButton, Tooltip } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { MenuItem } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-experimental-client-ui-forge/client'
import type { DraftChoice, DraftRunner } from './draft-actions.ts'
import type { NS, ReviewLoopKey } from './locales.ts'
import css from './ToolbarTool.module.css'

/** The menu's choices in order. */
const CHOICES: readonly { readonly choice: DraftChoice; readonly label: ReviewLoopKey }[] = [
  { choice: 'commit', label: 'draft.commit' },
  { choice: 'change-request', label: 'draft.changeRequest' },
]

/** The props of the `forge.changes.toolbar` entry that the button reads. */
export type DraftToolsProps =
  Pick<PropsRuntime<'forge.changes.toolbar'>, 'target' | 'form' | 'close'> & PropsLocale<typeof NS> & InjectFace<DraftRunner>

/**
 * Render the draft choices for a view of the Session's local changes: in the toolbar row, a tool whose menu lists them;
 * in the More menu, one row each. The choices are disabled while a draft request of the Session runs.
 * @param props - the view, the form, the runner, and copy.
 * @returns the tool or the rows, or nothing for a view of a change request.
 */
export function DraftTools({ target, form, close, run, usePending, t }: DraftToolsProps): ReactNode {
  const [open, setOpen] = useState(false)
  const busy = usePending(pending => pending.has(target.sessionId))
  if (target.source.kind !== 'local') return null
  const select = (id: string): void => {
    setOpen(false)
    close()
    for (const { choice } of CHOICES) {
      if (choice === id) void run(choice, target.sessionId)
    }
  }
  if (form === 'menu') {
    // The More menu draws the hairline above its plugin rows, and its own rows carry no icons.
    return CHOICES.map(({ choice, label }) => (
      <MenuItemButton key={choice} disabled={busy} onSelect={() => { select(choice) }}>{t(label)}</MenuItemButton>
    ))
  }
  const items: MenuItem[] = CHOICES.map(({ choice, label }) => ({ id: choice, label: t(label) }))
  return (
    <Menu
      open={open}
      onClose={() => { setOpen(false) }}
      portal
      align="end"
      anchor={(
        <Tooltip label={t('draft.label')} side="bottom" portal delayMs={500}>
          <button
            type="button"
            className={css.tool}
            aria-label={t('draft.label')}
            aria-haspopup="menu"
            aria-expanded={open}
            aria-busy={busy}
            disabled={busy}
            onClick={() => { setOpen(!open) }}
          >
            <IconSparkleRegular size={16} />
          </button>
        </Tooltip>
      )}
      items={items}
      onSelect={select}
    />
  )
}
