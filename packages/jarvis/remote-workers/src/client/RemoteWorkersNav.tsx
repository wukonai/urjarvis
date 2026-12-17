/** Sidebar navigation icon and trailing paired-computer count for the Multi-computer dispatch panel. */

import clsx from 'clsx'
import type { ReactNode } from 'react'
import { IconLinkOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { ObservableSnapshot } from '@deepseek-ai/dsh-client-store'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
import type { NS } from './locales.ts'
import type { RemoteWorkersSnapshot } from './store.ts'
import css from './RemoteWorkersNav.module.css'

/** Largest paired-computer count displayed verbatim before showing `99+`. */
const MAX_SHOWN = 99

/**
 * Render the link glyph at the size requested by the sidebar row; the sidebar owns the row's label.
 * @param props - the sidebar's icon runtime props.
 * @returns the decorative glyph.
 */
export function RemoteWorkersNavIcon({ size }: Pick<PropsRuntime<'sidebar.panellist'>, 'size'>): ReactNode {
  return <IconLinkOutlineRegular size={size} />
}

/** Business face injected for the sidebar row's trailing count. */
export interface RemoteWorkersNavCountInjected {
  /** Reactive remote-workers store bound to `useRemoteWorkers`. */
  readonly hooks: { readonly remoteWorkers: ObservableSnapshot<RemoteWorkersSnapshot> }
}

/** Full props of the sidebar row's trailing paired-computer count. */
export type RemoteWorkersNavCountProps = Pick<PropsRuntime<'sidebar.panellist.trailing'>, 'wide'> & InjectFace<RemoteWorkersNavCountInjected> & PropsLocale<typeof NS>

/**
 * Render the count of paired target computers on the sidebar navigation row, or nothing at zero.
 * @param props - reactive store hook, sidebar width mode, and localized copy.
 * @returns the count indicator, or null.
 */
export function RemoteWorkersNavCount({ useRemoteWorkers, wide, t }: RemoteWorkersNavCountProps): ReactNode {
  const count = useRemoteWorkers(snapshot => snapshot.view?.machines?.length ?? 0)
  const approvals = useRemoteWorkers(snapshot => snapshot.view?.pendingApprovals.length ?? 0)
  if (approvals > 0) {
    return (
      <span className={clsx(css.navCount, css.navApproval)} data-wide={wide ? '' : undefined}>
        <span aria-hidden="true">{approvals > MAX_SHOWN ? `${MAX_SHOWN}+` : approvals}</span>
        <span className={clsx(css.visuallyHidden)}>{t('panel.approvalsAria', { count: approvals })}</span>
      </span>
    )
  }
  if (count === 0) return null
  return (
    <span className={clsx(css.navCount)} data-wide={wide ? '' : undefined}>
      <span aria-hidden="true">{count > MAX_SHOWN ? `${MAX_SHOWN}+` : count}</span>
      <span className={clsx(css.visuallyHidden)}>{t('panel.countAria', { count })}</span>
    </span>
  )
}
