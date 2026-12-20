/**
 * Composer quick engine switcher (`conversation.input.left`):
 * lets users switch a session between any locally detected external agent coordinator
 * (`external-agent/<id>`) and built-in/BYOK models in one click — zero login required.
 */

import clsx from 'clsx'
import { useCallback, useMemo, useState } from 'react'
import type { ReactNode } from 'react'
import {
  IconChevronDownOutlineRegular,
  IconDataOutlineRegular,
  Menu,
  type MenuEntry,
  Tooltip,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { InjectFace, PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { ObservableSnapshot } from '@deepseek-ai/dsh-client-store'
import type { ConsoleAgentView } from '../types.ts'
import type { NS } from './locales.ts'
import { protocolLabelKey } from './protocol-label.ts'
import type { AgentConsoleSnapshot } from './store.ts'
import css from './EngineSwitchButton.module.css'

const AGENT_PREFIX = 'agent:'
const OPEN_CONSOLE_ID = 'open-console'

export interface EngineSwitchButtonInjected {
  readonly hooks: { readonly agentConsole: ObservableSnapshot<AgentConsoleSnapshot> }
  /** Switch the active session to the selected external agent (`provider: 'external-agent', model: agent.id`). */
  readonly selectExternalAgent: (agent: ConsoleAgentView) => Promise<void>
  /** Open the unified Agent Console sidebar panel. */
  readonly openConsole: () => void
}

export type EngineSwitchButtonProps = PropsLocale<typeof NS> & InjectFace<EngineSwitchButtonInjected>

export function EngineSwitchButton({
  useAgentConsole,
  selectExternalAgent,
  openConsole,
  t,
}: EngineSwitchButtonProps): ReactNode {
  const [open, setOpen] = useState(false)
  const agents = useAgentConsole(snapshot => snapshot.view?.agents ?? [])
  const readyAgents = useMemo(() => agents.filter(a => a.available), [agents])
  const byId = useMemo(() => new Map(readyAgents.map(agent => [`${AGENT_PREFIX}${agent.id}`, agent])), [readyAgents])

  const items: MenuEntry[] = readyAgents.length > 0
    ? [
      { type: 'label', id: 'heading', text: t('switcher.externalHeading') },
      ...readyAgents.map(agent => ({
        id: `${AGENT_PREFIX}${agent.id}`,
        icon: <IconDataOutlineRegular size={14} />,
        label: (
          <span className={clsx(css.agentItem)}>
            <span className={clsx(css.agentName)}>{agent.name}</span>
            <span className={clsx(css.agentMeta)}>{t(protocolLabelKey(agent.protocol))}</span>
          </span>
        ),
      })),
      { type: 'separator', id: 'sep' },
      { id: OPEN_CONSOLE_ID, label: t('switcher.openConsole') },
    ]
    : [
      { type: 'label', id: 'empty', text: t('switcher.empty') },
      { id: OPEN_CONSOLE_ID, label: t('switcher.openConsole') },
    ]

  const handleSelect = useCallback((id: string): void => {
    setOpen(false)
    const chosen = byId.get(id)
    if (chosen !== undefined) {
      void selectExternalAgent(chosen)
      return
    }
    openConsole()
  }, [byId, openConsole, selectExternalAgent])

  const handleClose = useCallback((): void => {
    setOpen(false)
  }, [])

  return (
    <Menu
      open={open}
      side="top"
      align="start"
      portal
      items={items}
      onSelect={handleSelect}
      onClose={handleClose}
      listClassName={clsx(css.menu)}
      anchor={(
        <Tooltip label={t('switcher.tooltip')} side="top" delayMs={500} disabled={open} portal>
          <button
            type="button"
            className={clsx(css.trigger)}
            aria-label={t('switcher.label')}
            aria-haspopup="menu"
            aria-expanded={open}
            onMouseDown={(event) => { event.preventDefault() }}
            onClick={() => { setOpen(current => !current) }}
          >
            <span className={clsx(css.triggerIcon)} aria-hidden="true">
              <IconDataOutlineRegular size={14} />
            </span>
            <span className={clsx(css.triggerLabel)}>{t('switcher.label')}</span>
            {readyAgents.length > 0 && (
              <span className={clsx(css.count)}>{readyAgents.length}</span>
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
