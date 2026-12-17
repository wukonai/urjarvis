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
import type { MachineView, RemoteApprovalDecision } from '../types.ts'
import type { NS } from './locales.ts'
import type { RemoteWorkersSnapshot } from './store.ts'
import css from './DispatchButton.module.css'

/** Action id in the menu that navigates to the Multi-computer dispatch panel. */
const MANAGE_ACTION_ID = 'manage'

/** Prefix of per-machine menu item ids. */
const MACHINE_PREFIX = 'machine:'

/** Prefix of pending remote approval allow/reject menu item ids. */
const APPROVAL_ALLOW_PREFIX = 'approval-allow:'
const APPROVAL_REJECT_PREFIX = 'approval-reject:'

/** Business face injected for the composer quick-dispatch button. */
export interface DispatchButtonInjected {
  /** Reactive remote-workers store bound to `useRemoteWorkers`. */
  readonly hooks: { readonly remoteWorkers: ObservableSnapshot<RemoteWorkersSnapshot> }
  /** Insert a dispatch instruction quote for the chosen computer into this Session's composer. */
  readonly dispatch: (machine: MachineView) => void
  /** Resolve a pending remote approval forwarded from a paired worker computer. */
  readonly decideApproval?: (id: string, decision: RemoteApprovalDecision) => Promise<unknown> | void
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
export function DispatchButton({ useRemoteWorkers, dispatch, decideApproval, openPanel, t }: DispatchButtonProps): ReactNode {
  const [open, setOpen] = useState(false)
  const machines = useRemoteWorkers(snapshot => snapshot.view?.machines)
  const pendingApprovals = useRemoteWorkers(snapshot => snapshot.view?.pendingApprovals ?? [])
  const paired = machines ?? []
  const byId = new Map(paired.map(machine => [`${MACHINE_PREFIX}${machine.id}`, machine]))

  const approvalEntries: MenuEntry[] = pendingApprovals.length > 0 && decideApproval !== undefined
    ? [
      { type: 'label', id: 'approvals-heading', text: t('approvals.title') },
      ...pendingApprovals.flatMap(item => [
        {
          id: `${APPROVAL_ALLOW_PREFIX}${item.id}`,
          label: t('approvals.menuAllow', { tool: item.toolName, machine: item.machineName }),
        },
        {
          id: `${APPROVAL_REJECT_PREFIX}${item.id}`,
          label: t('approvals.menuReject', { tool: item.toolName, machine: item.machineName }),
        },
      ]),
      { type: 'separator', id: 'approvals-sep' },
    ]
    : []

  const machineEntries: MenuEntry[] = paired.length > 0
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

  const items: MenuEntry[] = [...approvalEntries, ...machineEntries]

  const handleSelect = (id: string): void => {
    setOpen(false)
    if (id.startsWith(APPROVAL_ALLOW_PREFIX)) {
      void decideApproval?.(id.slice(APPROVAL_ALLOW_PREFIX.length), 'allow')
      return
    }
    if (id.startsWith(APPROVAL_REJECT_PREFIX)) {
      void decideApproval?.(id.slice(APPROVAL_REJECT_PREFIX.length), 'reject')
      return
    }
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
            className={clsx(css.trigger, pendingApprovals.length > 0 && css.triggerPending)}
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
            {pendingApprovals.length > 0
              ? <span className={clsx(css.count, css.approvalCount)}>{pendingApprovals.length}</span>
              : machines !== undefined && machines !== null && machines.length > 0 && (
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
