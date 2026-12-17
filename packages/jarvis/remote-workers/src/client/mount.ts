/**
 * Cross-computer dispatch browser registrations: the mounted `urjarvisRemoteWorkers` namespace, its `watch` stream while
 * accessible, the top-level Multi-computer dispatch sidebar panel and composer quick-dispatch button, and the Other
 * computers page in Settings.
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
import type { MachineView, RemoteWorkersView } from '../types.ts'
import { DispatchButton, type DispatchButtonInjected } from './DispatchButton.tsx'
import { formatDispatchQuote } from './format.ts'
import { de, en, es, fr, ja, NS, pt, ru, zh, type RemoteWorkersKey } from './locales.ts'
import { RemoteWorkersNavCount, RemoteWorkersNavIcon, type RemoteWorkersNavCountInjected } from './RemoteWorkersNav.tsx'
import { RemoteWorkersPage } from './RemoteWorkersPage.tsx'
import { RemoteWorkersSection, type RemoteWorkersSectionInjected } from './RemoteWorkersSection.tsx'
import { SectionIcon } from './SectionIcon.tsx'
import { RemoteWorkersStore, remoteWorkersOperations } from './store.ts'

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap {
    /** The Multi-computer dispatch panel, composer button, and Settings page. */
    'urjarvis.remoteWorkers': RemoteWorkersKey
  }
}

/** Settings section id of the Other computers page. */
export const SECTION_ID = 'remote-computers'

/** Main panel and sidebar navigation id of Multi-computer dispatch. */
export const REMOTE_WORKERS_PANEL = 'urjarvis-remote-workers' as MainPanelId

/** The generated namespace, as this plugin reads it after mounting. */
type MountedRemoteWorkersRemote = TypertRemoteNamespaceMap['urjarvisRemoteWorkers']

/** Required services: slots, copy, Remote carrier and access, panel layout, and Session scopes. */
export const inject = ['slots', 'locale', 'remote', 'remoteAccess', 'layout', 'sessions']

function insertDispatchQuote(
  ctx: Context,
  sessionId: SessionId,
  machine: MachineView,
  t: (key: RemoteWorkersKey, params?: Record<string, string | number>) => string,
): void {
  const scope = ctx.sessions.scope(sessionId)
  const conversation = scope?.get('conversation')
  if (scope === undefined || conversation === undefined) return
  const input = conversation.input.for(scope)
  const inserted = input.insertQuote(formatDispatchQuote(machine), {
    label: t('composer.quoteLabel'),
    title: machine.name,
    detail: machine.address,
    body: t('composer.quoteBody', { name: machine.name }),
  })
  if (!inserted) {
    input.notify('error', t('composer.insertBlocked'))
    return
  }
  input.focus()
}

/**
 * Mount the namespace, follow its state, and register the Settings page, sidebar panel, and composer quick-dispatch button.
 * @param ctx - client root context.
 * @param contribution - the generated `urjarvisRemoteWorkers` Remote contribution.
 * @returns the namespace disposer.
 * @throws {Error} when mounting registered no `urjarvisRemoteWorkers` namespace.
 */
export async function mountRemoteWorkers(ctx: Context, contribution: TypertRemoteContribution): Promise<() => Promise<void>> {
  const unmount = await ctx.remote.$mount(contribution)
  ctx.effect(() => ctx.locale.register(NS, { zh, en, ja, es, fr, de, ru, pt }), 'urjarvis-remote-workers: copy')
  const remote = ctx.get('remote.urjarvisRemoteWorkers') as MountedRemoteWorkersRemote | undefined
  if (remote === undefined) throw new Error('urjarvis-remote-workers: the mounted urjarvisRemoteWorkers namespace is not registered')
  const store = new RemoteWorkersStore()
  const operations = remoteWorkersOperations(remote, store)
  const t = ctx.locale.bind(NS)
  const locale = () => ctx.locale.getSnapshot().active

  ctx.remoteAccess.whenAccess('urjarvisRemoteWorkers/watch', function* () {
    const stream = ctx.remote.$stream<RemoteWorkersView>({
      name: 'urjarvis remote workers', open: signal => remote.watch(signal), ended: () => new Error('urjarvis remote workers stream ended'),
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
    })().catch((error: unknown) => { ctx.logger.error('urjarvis-remote-workers: state stream stopped', error) })
    yield ctx.slots.inject('main', () => ctx.slots.register({
      name: 'main',
      key: REMOTE_WORKERS_PANEL,
      locale: NS,
      inject: (): RemoteWorkersSectionInjected => ({ operations, locale, hooks: { remoteWorkers: store } }),
    }, RemoteWorkersPage))
    yield ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
      name: 'sidebar.panellist',
      id: REMOTE_WORKERS_PANEL,
      order: 35,
      locale: NS,
      label: () => t('panel'),
    }, RemoteWorkersNavIcon))
    yield ctx.slots.inject('sidebar.panellist.trailing', () => ctx.slots.register({
      name: 'sidebar.panellist.trailing',
      id: REMOTE_WORKERS_PANEL,
      locale: NS,
      inject: (): RemoteWorkersNavCountInjected => ({ hooks: { remoteWorkers: store } }),
    }, RemoteWorkersNavCount))
    yield ctx.slots.inject('conversation.input.left', () => ctx.slots.register({
      name: 'conversation.input.left',
      id: 'urjarvis-remote-workers-dispatch',
      order: 10,
      locale: NS,
      inject: (sessionId: SessionId): DispatchButtonInjected => ({
        hooks: { remoteWorkers: store },
        dispatch: (machine) => { insertDispatchQuote(ctx, sessionId, machine, t) },
        decideApproval: (id, decision) => operations.decideApproval(id, decision),
        openPanel: () => { ctx.layout.selectPanel(REMOTE_WORKERS_PANEL) },
      }),
    }, DispatchButton))
  })

  ctx.slots.inject('settings.section', () => ctx.slots.register({
    name: 'settings.section', id: SECTION_ID, order: 25, label: () => t('nav'), locale: NS,
    inject: (): RemoteWorkersSectionInjected => ({ operations, locale, hooks: { remoteWorkers: store } }),
  }, RemoteWorkersSection))
  ctx.slots.inject('settings.section.icon', () => ctx.slots.register({ name: 'settings.section.icon', id: SECTION_ID }, SectionIcon))

  return unmount
}
