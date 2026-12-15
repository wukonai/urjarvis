/** Sidebar navigation icon and active worker/approval count badge for the Agent Console. */

import clsx from 'clsx'
import type { ReactNode } from 'react'
import { IconDataOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { ObservableSnapshot } from '@deepseek-ai/dsh-client-store'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
import type { NS } from './locales.ts'
import type { AgentConsoleSnapshot } from './store.ts'
import css from './AgentConsoleNav.module.css'

const MAX_SHOWN = 99

export function AgentConsoleNavIcon({ size }: Pick<PropsRuntime<'sidebar.panellist'>, 'size'>): ReactNode {
  return <IconDataOutlineRegular size={size} />
}

export interface AgentConsoleNavCountInjected {
  readonly hooks: { readonly agentConsole: ObservableSnapshot<AgentConsoleSnapshot> }
}

export type AgentConsoleNavCountProps = Pick<PropsRuntime<'sidebar.panellist.trailing'>, 'wide'>
  & InjectFace<AgentConsoleNavCountInjected>
  & PropsLocale<typeof NS>

export function AgentConsoleNavCount({ useAgentConsole, wide, t }: AgentConsoleNavCountProps): ReactNode {
  const count = useAgentConsole((snapshot) => {
    const view = snapshot.view
    if (view === undefined) return 0
    const activeWorkers = view.workers.filter(w => w.status === 'running' || w.status === 'waiting_input').length
    return activeWorkers + view.questions.length
  })
  if (count === 0) return null
  return (
    <span className={clsx(css.navCount)} data-wide={wide ? '' : undefined}>
      <span aria-hidden="true">{count > MAX_SHOWN ? `${MAX_SHOWN}+` : count}</span>
      <span className={clsx(css.visuallyHidden)}>{t('panel.countAria', { count })}</span>
    </span>
  )
}
