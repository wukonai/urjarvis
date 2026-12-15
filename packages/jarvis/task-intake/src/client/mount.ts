/**
 * The task intake's browser registrations: the mounted `urjarvisTaskIntake` namespace, the Issues page with its sidebar
 * row while the user may list issues, and the page's notices, including a failed Linear disconnect.
 */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-api-remote-access/client'
import type {} from '@deepseek-ai/dsh-api-remotes/client'
import type {} from '@deepseek-ai/dsh-api-session-controller/client'
import type {} from '@deepseek-ai/dsh-api-workspace-controller/client'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { MainPanelId } from '@deepseek-ai/dsh-client-ui-layout/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
import type {} from '@deepseek-ai/dsh-client-ui-workspace/client'
import type { TypertRemoteContribution, TypertRemoteNamespaceMap } from '@deepseek-ai/dsh-typert-protocol'
import { createNotices, startAction } from './actions.ts'
import { IssuesNavIcon } from './IssuesNavIcon.tsx'
import { IssuesPage, type IssuesPageInjected } from './IssuesPage.tsx'
import { de, en, es, fr, ja, NS, pt, ru, zh, type TaskIntakeKey } from './locales.ts'
import { TaskIntakeToast } from './TaskIntakeToast.tsx'

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap {
    /** The task intake's Issues page and its notices. */
    'urjarvis.task-intake': TaskIntakeKey
  }
}

declare module '@deepseek-ai/dsh-api-session-controller/client' {
  interface SessionReferenceSourceMap {
    /** The Issues page, while it drafts the first message of a started Session. */
    urjarvisTaskIntake: unknown
  }
}

/** The generated namespace, as this plugin reads it after mounting. */
type MountedTaskIntakeRemote = TypertRemoteNamespaceMap['urjarvisTaskIntake']

/** Main panel and sidebar row id of the Issues page. */
export const ISSUES_PANEL = 'urjarvis-issues' as MainPanelId

/** Required services: slots, copy, the Remote carrier, access, Sessions, Workspaces, and Workspace navigation. */
export const inject = ['slots', 'locale', 'remote', 'remoteAccess', 'sessions', 'workspaces', 'uiWorkspace']

/**
 * Open a URL in a new browsing context without giving it access to this page.
 * @param url - issue or repository web URL.
 */
function openLink(url: string): void {
  window.open(url, '_blank', 'noopener,noreferrer')
}

/**
 * Mount the `urjarvisTaskIntake` namespace and register the Issues page, its sidebar row, and its toast.
 * @param ctx - client root context.
 * @param contribution - the package's generated Remote contribution.
 * @returns the namespace disposer.
 */
export async function mountTaskIntake(ctx: Context, contribution: TypertRemoteContribution): Promise<() => Promise<void>> {
  const unmount = await ctx.remote.$mount(contribution)
  ctx.effect(() => ctx.locale.register(NS, { zh, en, ja, es, fr, de, ru, pt }), 'urjarvis-task-intake: copy')
  const remote = ctx.get('remote.urjarvisTaskIntake') as MountedTaskIntakeRemote | undefined
  if (remote === undefined) throw new Error('urjarvis-task-intake: the mounted urjarvisTaskIntake namespace is not registered')
  const t = ctx.locale.bind(NS)
  const notices = createNotices()
  const start = startAction({
    remote: {
      start: (sessionId, issue) => remote.start(sessionId, issue),
      linearStart: (sessionId, issueId) => remote.linearStart(sessionId, issueId),
    },
    connect: workspaceId => ctx.uiWorkspace.connectWorkspace(workspaceId),
    open: (sessionId, prompt) => ctx.sessions.using(sessionId, { source: 'urjarvisTaskIntake' }, async (reference) => {
      const binding = await reference.ready
      ctx.uiWorkspace.openSession(sessionId)
      const conversation = ctx.get('conversation')
      if (conversation === undefined) throw new Error('the conversation input is not available')
      if (conversation.input.requestDraftInitialization(binding, { prompt, whenDraftExists: 'replace' }) === 'blocked') {
        throw new Error('the Session input is sending a message')
      }
    }),
    notices,
  })
  const disconnectLinear = async (): Promise<void> => {
    const result = await remote.linearDisconnect()
    if (!result.ok) notices.report('error.linearDisconnect', 'failure', { message: result.error.message })
  }
  ctx.effect(() => ctx.remoteAccess.whenAccess('urjarvisTaskIntake/issues', function* () {
    yield ctx.slots.inject('main', () => ctx.slots.register({
      name: 'main',
      key: ISSUES_PANEL,
      locale: NS,
      inject: (): IssuesPageInjected => ({
        hooks: { workspaces: ctx.workspaces.list },
        listIssues: (workspaceId, filter, signal) => remote.issues(workspaceId, filter, signal),
        listLinear: (filter, signal) => remote.linearIssues(filter, signal),
        connectLinear: (apiKey, signal) => remote.linearConnect(apiKey, signal),
        disconnectLinear,
        start,
        openLink,
      }),
    }, IssuesPage))
    yield ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
      name: 'sidebar.panellist',
      id: ISSUES_PANEL,
      order: 30,
      locale: NS,
      label: () => t('panel'),
    }, IssuesNavIcon))
  }), 'urjarvis-task-intake: page')
  ctx.slots.inject('shell.overlay', () => ctx.slots.register({
    name: 'shell.overlay', id: 'urjarvis-task-intake', locale: NS, inject: () => ({ hooks: notices.hooks, dismiss: notices.dismiss }),
  }, TaskIntakeToast))
  return unmount
}
