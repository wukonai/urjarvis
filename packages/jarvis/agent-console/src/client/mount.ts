/**
 * Browser registrations for the unified Agent Console:
 * - Mounts the `urjarvisAgentConsole` Typert Remote namespace and subscribes to `watch`.
 * - Registers the sidebar navigation item + trailing active badge + main panel (`urjarvis-agent-console`).
 * - Registers the composer quick engine switcher (`conversation.input.left`) so users can switch
 *   one-click between local external agent coordinators (`external-agent/<id>`) and built-in models.
 */

import type { Context } from '@deepseek-ai/cordis'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { TypertRemoteContribution, TypertRemoteNamespaceMap } from '@deepseek-ai/dsh-typert-protocol'
import type {} from '@deepseek-ai/dsh-api-remote-access/client'
import type {} from '@deepseek-ai/dsh-api-remotes/client'
import type {} from '@deepseek-ai/dsh-api-session-controller/client'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { MainPanelId } from '@deepseek-ai/dsh-client-ui-layout/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-session/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
import type { AgentConsoleView, ConsoleAgentView } from '../types.ts'
import { AgentConsoleNavCount, AgentConsoleNavIcon, type AgentConsoleNavCountInjected } from './AgentConsoleNav.tsx'
import { AgentConsolePage, type AgentConsolePageInjected } from './AgentConsolePage.tsx'
import { EngineSwitchButton, type EngineSwitchButtonInjected } from './EngineSwitchButton.tsx'
import { de, en, es, fr, ja, NS, pt, ru, zh, type AgentConsoleKey } from './locales.ts'
import { AgentConsoleStore, agentConsoleOperations } from './store.ts'

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap {
    /** Unified Agent Console sidebar panel and composer engine switcher. */
    'urjarvis.agentConsole': AgentConsoleKey
  }
}

/** Main panel and sidebar navigation id for the Agent Console. */
export const AGENT_CONSOLE_PANEL = 'urjarvis-agent-console' as MainPanelId

/** Generated Typert namespace after mounting. */
type MountedAgentConsoleRemote = TypertRemoteNamespaceMap['urjarvisAgentConsole']

/** Required client services. */
export const inject = ['slots', 'locale', 'remote', 'remoteAccess', 'layout', 'sessions']

async function switchSessionToExternalAgent(
  ctx: Context,
  sessionId: SessionId,
  agent: ConsoleAgentView,
  t: (key: AgentConsoleKey, params?: Record<string, string | number>) => string,
): Promise<void> {
  const sessionRemote = ctx.get('remote.session') as TypertRemoteNamespaceMap['session'] | undefined
  const scope = ctx.sessions.scope(sessionId)
  const conversation = scope?.get('conversation')
  const input = scope !== undefined && conversation !== undefined ? conversation.input.for(scope) : undefined

  if (sessionRemote === undefined) {
    input?.notify('error', t('switcher.switchFailed'))
    return
  }

  try {
    const res = await sessionRemote.selectModel({
      sessionId,
      provider: 'external-agent',
      model: agent.id,
    })
    if (res.ok) {
      input?.notify('info', t('switcher.switched', { name: agent.name }))
    } else {
      input?.notify('error', t('switcher.switchFailed'))
    }
  } catch {
    input?.notify('error', t('switcher.switchFailed'))
  }
}

/**
 * Mount the `urjarvisAgentConsole` Remote, follow its live stream, and register the sidebar panel
 * and composer engine switcher.
 * @param ctx - Cordis client context providing slots, locale, remote, and access services.
 * @param contribution - generated remote contribution for `urjarvisAgentConsole`.
 * @returns disposer that tears down the mounted remote registrations.
 */
export async function mountAgentConsole(
  ctx: Context,
  contribution: TypertRemoteContribution,
): Promise<() => Promise<void>> {
  const unmount = await ctx.remote.$mount(contribution)
  ctx.effect(() => ctx.locale.register(NS, { zh, en, ja, es, fr, de, ru, pt }), 'urjarvis-agent-console: copy')
  const remote = ctx.get('remote.urjarvisAgentConsole') as MountedAgentConsoleRemote | undefined
  if (remote === undefined) {
    throw new Error('urjarvis-agent-console: the mounted urjarvisAgentConsole namespace is not registered')
  }

  const store = new AgentConsoleStore()
  const operations = agentConsoleOperations(remote, store)
  const t = ctx.locale.bind(NS)

  ctx.remoteAccess.whenAccess('urjarvisAgentConsole/watch', function* () {
    const stream = ctx.remote.$stream<AgentConsoleView>({
      name: 'urjarvis agent console',
      open: signal => remote.watch(signal),
      ended: () => new Error('urjarvis agent console stream ended'),
    })
    const grant = { ended: false }
    yield () => {
      grant.ended = true
      store.publish(undefined)
      return stream.dispose()
    }
    void (async () => {
      for await (const frame of stream) {
        if (grant.ended) return
        store.publish(frame.value)
      }
    })().catch((error: unknown) => {
      ctx.logger.error('urjarvis-agent-console: state stream stopped', error)
    })

    yield ctx.slots.inject('main', () => ctx.slots.register({
      name: 'main',
      key: AGENT_CONSOLE_PANEL,
      locale: NS,
      inject: (): AgentConsolePageInjected => ({ operations, hooks: { agentConsole: store } }),
    }, AgentConsolePage))

    yield ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
      name: 'sidebar.panellist',
      id: AGENT_CONSOLE_PANEL,
      order: 34,
      locale: NS,
      label: () => t('panel'),
    }, AgentConsoleNavIcon))

    yield ctx.slots.inject('sidebar.panellist.trailing', () => ctx.slots.register({
      name: 'sidebar.panellist.trailing',
      id: AGENT_CONSOLE_PANEL,
      locale: NS,
      inject: (): AgentConsoleNavCountInjected => ({ hooks: { agentConsole: store } }),
    }, AgentConsoleNavCount))

    yield ctx.slots.inject('conversation.input.left', () => ctx.slots.register({
      name: 'conversation.input.left',
      id: 'urjarvis-agent-console-engine-switch',
      order: 9,
      locale: NS,
      inject: (sessionId: SessionId): EngineSwitchButtonInjected => ({
        hooks: { agentConsole: store },
        selectExternalAgent: agent => switchSessionToExternalAgent(ctx, sessionId, agent, t),
        openConsole: () => { ctx.layout.selectPanel(AGENT_CONSOLE_PANEL) },
      }),
    }, EngineSwitchButton))
  })

  return unmount
}
