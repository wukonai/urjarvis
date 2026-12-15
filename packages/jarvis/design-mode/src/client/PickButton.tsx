/** The composer's pick button, which starts and stops picking an element in the sidebar browser. */

import { useSyncExternalStore } from 'react'
import type { ReactNode } from 'react'
import { IconInspectOutlineRegular, Tooltip } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { InjectFace, PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { NS } from './locales.ts'
import css from './PickButton.module.css'

/** The picker as one Session's button sees it. */
export interface PickControl {
  /** @param listener - called after picking starts or stops anywhere. @returns the unsubscriber. */
  readonly subscribe: (listener: () => void) => () => void
  /** @returns whether this Session is picking. */
  readonly picking: () => boolean
  /** Start picking for this Session, or stop when it is picking. */
  readonly toggle: () => void
}

/** The props of the `conversation.input.left` entry that the button reads. */
export type PickButtonProps = PropsLocale<typeof NS> & InjectFace<PickControl>

/**
 * Render the pick button, pressed while the Session is picking.
 * @param props - the Session's picker control and copy.
 * @returns the button.
 */
export function PickButton({ subscribe, picking, toggle, t }: PickButtonProps): ReactNode {
  const pressed = useSyncExternalStore(subscribe, picking)
  const label = pressed ? t('button.stop') : t('button.pick')
  return (
    <Tooltip label={label} side="top" delayMs={500} portal>
      <button
        type="button"
        className={css.pick}
        aria-label={t('button.pick')}
        aria-pressed={pressed}
        onMouseDown={(event) => { event.preventDefault() }}
        onClick={toggle}
      >
        <IconInspectOutlineRegular size={14} />
      </button>
    </Tooltip>
  )
}
