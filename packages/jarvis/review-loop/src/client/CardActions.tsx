/** The review loop's icon button on a change request card and its menu. */

import { useState } from 'react'
import type { ReactNode } from 'react'
import { IconSparkleRegular, Menu, Tooltip } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { MenuItem } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-experimental-client-ui-forge/client'
import type { ReviewLoopKind, ReviewLoopRun } from './actions.ts'
import type { NS, ReviewLoopKey } from './locales.ts'
import css from './CardActions.module.css'

/** The menu's choices in order. */
const CHOICES: readonly { readonly kind: ReviewLoopKind; readonly label: ReviewLoopKey }[] = [
  { kind: 'checks', label: 'menu.checks' },
  { kind: 'threads', label: 'menu.threads' },
]

/** What the client entry injects into the button. */
export interface CardActionsInjected {
  /** Run one card action. */
  readonly run: ReviewLoopRun
}

/** Full props of the `forge.change-request.card.actions` entry. */
export type CardActionsProps =
  // The owner's `ref` prop never arrives: React 18 takes a `ref` in JSX props as the element's ref.
  Pick<PropsRuntime<'forge.change-request.card.actions'>, 'url' | 'state' | 'sessionId'>
  & PropsLocale<typeof NS> & InjectFace<CardActionsInjected>

/**
 * Render the button that hands an open change request's broken checks or unresolved review threads to the agent. The
 * button is disabled while an action runs.
 * @param props - the card's change request, the Session, the runner, and copy.
 * @returns the button with its menu, or nothing for a change request that is not open, including one whose status no
 * provider has read.
 */
export function CardActions({ url, state, sessionId, run, t }: CardActionsProps): ReactNode {
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  if (state !== 'open') return null
  const items: MenuItem[] = CHOICES.map(choice => ({ id: choice.kind, label: t(choice.label) }))
  const select = (id: string): void => {
    setOpen(false)
    for (const { kind } of CHOICES) {
      if (kind !== id) continue
      setBusy(true)
      void run(kind, { sessionId, url }).finally(() => { setBusy(false) })
    }
  }
  return (
    <Menu
      open={open}
      onClose={() => { setOpen(false) }}
      portal
      align="end"
      anchor={(
        <Tooltip label={t('button.label')} side="bottom" portal delayMs={500}>
          <button
            type="button"
            className={css.trigger}
            aria-label={t('button.label')}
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
