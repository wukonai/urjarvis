/** The composer's quick-dispatch trigger, listing paired target computers or opening Multi-computer dispatch. */

import clsx from 'clsx'
import { useState } from 'react'
import type { ReactNode } from 'react'
import {
  IconChevronDownOutlineRegular,
  IconLinkOutlineRegular,
  Menu,
  type MenuEntry,
  Tooltip,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { InjectFace, PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { ObservableSnapshot } from '@deepseek-ai/dsh-client-store'
import type { MachineView } from '../types.ts'
import type { NS } from './locales.ts'
import type { RemoteWorkersSnapshot } from './store.ts'
import css from './DispatchButton.module.css'

/** Action id in the menu that navigates to the Multi-computer dispatch panel. */
const MANAGE_ACTION_ID = 'manage'

/** Prefix of per-machine menu item ids. */
const MACHINE_PREFIX = 'machine:'

/** Business face injected for the composer quick-dispatch button. */
export interface DispatchButtonInjected {
  /** Reactive remote-workers store bound to `useRemoteWorkers`. */
  readonly hooks: { readonly remoteWorkers: ObservableSnapshot<RemoteWorkersSnapshot> }
  /** Insert a dispatch instruction quote for the chosen computer into this Session's composer. */
  readonly dispatch: (machine: MachineView) => void
  /** Navigate to the standalone Multi-computer dispatch panel. */
  readonly openPanel: () => void
}

/** Full props of the `conversation.input.left` quick-dispatch control. */
export type DispatchButtonProps = PropsLocale<typeof NS> & InjectFace<DispatchButtonInjected>

/**
 * Render the composer quick-dispatch dropdown button beside the input mode controls.
 * @param props - reactive store hook, dispatch/navigation callbacks, and localized copy.
 * @returns the dropdown menu trigger.
 */
export function DispatchButton({ useRemoteWorkers, dispatch, openPanel, t }: DispatchButtonProps): ReactNode {
  const [open, setOpen] = useState(false)
  const machines = useRemoteWorkers(snapshot => snapshot.view?.machines)
  const paired = machines ?? []
  const byId = new Map(paired.map(machine => [`${MACHINE_PREFIX}${machine.id}`, machine]))

  const items: MenuEntry[] = paired.length > 0
    ? [
      { type: 'label', id: 'heading', text: t('composer.menuHeading') },
      ...paired.map(machine => ({
        id: `${MACHINE_PREFIX}${machine.id}`,
        icon: <IconLinkOutlineRegular size={14} />,
        label: (
          <span className={clsx(css.machineItem)}>
            <span className={clsx(css.machineName)}>{machine.name}</span>
            <span className={clsx(css.machineAddress)}>{machine.address}</span>
          </span>
        ),
      })),
      { type: 'separator', id: 'sep' },
      { id: MANAGE_ACTION_ID, label: t('composer.manage') },
    ]
    : [
      { type: 'label', id: 'empty', text: machines === null ? t('error.storeUnreadable') : t('composer.empty') },
      { id: MANAGE_ACTION_ID, label: t('composer.pairNow') },
    ]

  const handleSelect = (id: string): void => {
    setOpen(false)
    const chosen = byId.get(id)
    if (chosen !== undefined) dispatch(chosen)
    else openPanel()
  }

  return (
    <Menu
      open={open}
      side="top"
      align="start"
      portal
      items={items}
      onSelect={handleSelect}
      onClose={() => { setOpen(false) }}
      listClassName={clsx(css.menu)}
      anchor={(
        <Tooltip label={t('composer.tooltip')} side="top" delayMs={500} disabled={open} portal>
          <button
            type="button"
            className={clsx(css.trigger)}
            aria-label={t('composer.label')}
            aria-haspopup="menu"
            aria-expanded={open}
            onMouseDown={(event) => { event.preventDefault() }}
            onClick={() => { setOpen(current => !current) }}
          >
            <span className={clsx(css.triggerIcon)} aria-hidden="true">
              <IconLinkOutlineRegular size={14} />
            </span>
            <span className={clsx(css.triggerLabel)}>{t('composer.label')}</span>
            {machines !== undefined && machines !== null && machines.length > 0 && (
              <span className={clsx(css.count)}>{machines.length}</span>
            )}
            <span className={clsx(css.chevron, open && css.chevronOpen)} aria-hidden="true">
              <IconChevronDownOutlineRegular size={12} />
            </span>
          </button>
        </Tooltip>
      )}
    />
  )
}
