// @vitest-environment jsdom
/** The task intake's browser registrations: the Remote mount, the page and its sidebar row, the toast, Start, and unload. */
import { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import { SlotRegistry } from '@deepseek-ai/dsh-client-ui-renderer/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { RemoteResult, TypertRemoteContribution } from '@deepseek-ai/dsh-typert-protocol'
import type { WorkspaceId } from '@deepseek-ai/dsh-workspace/types'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { TaskIntakeNotices } from '../src/client/actions.ts'
import { IssuesNavIcon } from '../src/client/IssuesNavIcon.tsx'
import { IssuesPage, type IssuesPageInjected } from '../src/client/IssuesPage.tsx'
import { inject, ISSUES_PANEL, mountTaskIntake } from '../src/client/mount.ts'
import { NS } from '../src/client/locales.ts'
import { TaskIntakeToast } from '../src/client/TaskIntakeToast.tsx'
import type { IssueList, LinearIssueList, LinearOrganization, StartedIssue, StartedLinearIssue } from '../src/types.ts'

afterEach(() => { vi.restoreAllMocks() })

const W = brandString<WorkspaceId>('w1')
const S = brandString<SessionId>('blank')
const REMOTE: TypertRemoteContribution = { package: '@urjarvis/dsh-task-intake', descriptors: [] }
const STARTED: StartedIssue = {
  issue: { number: 12, title: 'Fix login', url: 'https://github.com/acme/widgets/issues/12' },
  branch: 'fix-login', base: null, prompt: 'Complete https://github.com/acme/widgets/issues/12',
}
const ORGANIZATION: LinearOrganization = { name: 'Acme', urlKey: 'acme', url: 'https://linear.app/acme' }
const LINEAR_STARTED: StartedLinearIssue = {
  issue: { identifier: 'ENG-7', title: 'Tidy', url: 'https://linear.app/acme/issue/eng-7' },
  branch: 'eng-7-tidy', base: null, prompt: 'Linked Linear issue: ENG-7\nhttps://linear.app/acme/issue/eng-7',
}

async function bench(options: { mounts?: boolean; conversation?: boolean; blocked?: boolean; disconnect?: RemoteResult<void> } = {}) {
  const ctx = new Context()
  await ctx.plugin(SlotRegistry).await()
  ctx.slots.register({
    name: 'root',
    children: { 'main': { kind: 'keyed', scope: 'root' }, 'sidebar.panellist': { kind: 'list', scope: 'root' }, 'shell.overlay': { kind: 'list', scope: 'root' } },
  } as never, () => null)
  ctx.provide('locale', new LocaleRuntime(ctx))
  const namespace = {
    issues: vi.fn((): Promise<RemoteResult<IssueList>> => Promise.resolve({ ok: true, value: { repository: { host: 'h', owner: 'o', name: 'n', url: 'u' }, issues: [], more: false } })),
    start: vi.fn((): Promise<RemoteResult<StartedIssue>> => Promise.resolve({ ok: true, value: STARTED })),
    linearIssues: vi.fn((): Promise<RemoteResult<LinearIssueList>> =>
      Promise.resolve({ ok: true, value: { organization: ORGANIZATION, issues: [], more: false } })),
    linearConnect: vi.fn((): Promise<RemoteResult<LinearOrganization>> => Promise.resolve({ ok: true, value: ORGANIZATION })),
    linearDisconnect: vi.fn((): Promise<RemoteResult<void>> => Promise.resolve(options.disconnect ?? { ok: true, value: undefined })),
    linearStart: vi.fn((): Promise<RemoteResult<StartedLinearIssue>> => Promise.resolve({ ok: true, value: LINEAR_STARTED })),
  }
  const unmount = vi.fn(async () => {})
  ctx.provide('remote', {
    $mount: async (contribution: unknown) => {
      mounted.push(contribution)
      if (options.mounts !== false) ctx.provide('remote.urjarvisTaskIntake', namespace as never)
      return await Promise.resolve(unmount)
    },
  } as never)
  let allowed = true
  const remoteAccess = {
    whenAccess: vi.fn((_action: string, callback: () => Iterable<() => unknown>) => {
      const disposers = allowed ? [...callback()] : []
      return () => { for (const dispose of disposers.reverse()) void dispose() }
    }),
  }
  ctx.provide('remoteAccess', remoteAccess as never)
  const binding = { id: 'binding' }
  const sessions = {
    using: vi.fn(async (_id: SessionId, _options: { readonly source: string }, operation: (reference: unknown) => Promise<void>) => {
      await operation({ ready: Promise.resolve(binding) })
    }),
  }
  ctx.provide('sessions', sessions as never)
  const list = { getSnapshot: () => ({ phase: 'ready', items: [] }), subscribe: () => () => {} }
  ctx.provide('workspaces', { list } as never)
  const uiWorkspace = { connectWorkspace: vi.fn(async () => await Promise.resolve(S)), openSession: vi.fn() }
  ctx.provide('uiWorkspace', uiWorkspace as never)
  const requestDraftInitialization = vi.fn(() => options.blocked === true ? 'blocked' : 'applied')
  if (options.conversation !== false) ctx.provide('conversation', { input: { requestDraftInitialization } } as never)
  const mounted: unknown[] = []
  const fiber = ctx.plugin({ inject: [...inject], apply: (plugin: Context) => mountTaskIntake(plugin, REMOTE) })
  return {
    ctx, fiber, namespace, unmount, mounted, remoteAccess, sessions, list, uiWorkspace, requestDraftInitialization, binding,
    deny: () => { allowed = false },
  }
}

function page(ctx: Context): IssuesPageInjected & { notices: () => Pick<TaskIntakeNotices, 'hooks'> } {
  const entry = ctx.slots.entries('main').find(candidate => candidate.component === IssuesPage)
  const toast = ctx.slots.entries('shell.overlay').find(candidate => candidate.component === TaskIntakeToast)
  return {
    ...(entry?.inject as () => Pick<IssuesPageInjected, keyof IssuesPageInjected>)(),
    notices: () => (toast?.inject as () => Pick<TaskIntakeNotices, 'hooks'>)(),
  }
}

describe('mountTaskIntake', () => {
  it('registers the page and its sidebar row while the user may list issues, with the copy and the toast', async () => {
    const f = await bench()
    await f.fiber
    expect(f.mounted).toEqual([REMOTE])
    expect(f.remoteAccess.whenAccess).toHaveBeenCalledWith('urjarvisTaskIntake/issues', expect.any(Function))
    expect(f.ctx.slots.entries('main').find(entry => entry.component === IssuesPage)).toMatchObject({ options: { key: ISSUES_PANEL }, locale: NS })
    const row = f.ctx.slots.entries('sidebar.panellist').find(entry => entry.component === IssuesNavIcon)
    expect(row?.options).toMatchObject({ id: ISSUES_PANEL, order: 30 })
    expect((row?.options.label as () => string)()).toBe('Issues')
    expect(f.ctx.locale.bind(NS)('panel')).toBe('Issues')

    const injected = page(f.ctx)
    expect(injected.hooks.workspaces).toBe(f.list)
    const signal = new AbortController().signal
    await injected.listIssues(W, 'assigned', signal)
    expect(f.namespace.issues).toHaveBeenCalledWith(W, 'assigned', signal)
    await injected.listLinear('open', signal)
    expect(f.namespace.linearIssues).toHaveBeenCalledWith('open', signal)
    await injected.connectLinear('lin_api_key', signal)
    expect(f.namespace.linearConnect).toHaveBeenCalledWith('lin_api_key', signal)
    const open = vi.spyOn(window, 'open').mockReturnValue(null)
    injected.openLink('https://github.com/acme/widgets')
    expect(open).toHaveBeenCalledWith('https://github.com/acme/widgets', '_blank', 'noopener,noreferrer')
  })

  it('starts an issue in the Workspace\'s new Session and drafts its first message there', async () => {
    const f = await bench()
    await f.fiber
    const injected = page(f.ctx)
    await injected.start(W, { kind: 'github', number: 12 })
    expect(f.uiWorkspace.connectWorkspace).toHaveBeenCalledWith(W)
    expect(f.namespace.start).toHaveBeenCalledWith(S, 12)
    expect(f.sessions.using).toHaveBeenCalledWith(S, { source: 'urjarvisTaskIntake' }, expect.any(Function))
    expect(f.uiWorkspace.openSession).toHaveBeenCalledWith(S)
    expect(f.requestDraftInitialization).toHaveBeenCalledWith(f.binding, { prompt: STARTED.prompt, whenDraftExists: 'replace' })
    expect(injected.notices().hooks.notice.getSnapshot()).toMatchObject({ key: 'start.done', tone: 'success' })

    await injected.start(W, { kind: 'linear', id: 'lin-7', identifier: 'ENG-7' })
    expect(f.namespace.linearStart).toHaveBeenCalledWith(S, 'lin-7')
    expect(f.requestDraftInitialization).toHaveBeenLastCalledWith(f.binding, { prompt: LINEAR_STARTED.prompt, whenDraftExists: 'replace' })
  })

  it('forgets the Linear key and reports a disconnect the Host refused', async () => {
    const f = await bench()
    await f.fiber
    await page(f.ctx).disconnectLinear()
    expect(f.namespace.linearDisconnect).toHaveBeenCalled()
    expect(page(f.ctx).notices().hooks.notice.getSnapshot()).toBeNull()

    const refused = await bench({ disconnect: { ok: false, error: { code: 'urjarvisTaskIntake/linear-store-unavailable', message: 'read-only store' } } as RemoteResult<void> })
    await refused.fiber
    await page(refused.ctx).disconnectLinear()
    expect(page(refused.ctx).notices().hooks.notice.getSnapshot())
      .toMatchObject({ key: 'error.linearDisconnect', tone: 'failure', params: { message: 'read-only store' } })
  })

  it('reports an input that cannot take the message', async () => {
    const blocked = await bench({ blocked: true })
    await blocked.fiber
    await page(blocked.ctx).start(W, { kind: 'github', number: 12 })
    expect(page(blocked.ctx).notices().hooks.notice.getSnapshot())
      .toMatchObject({ key: 'start.failed', params: { message: 'the Session input is sending a message' } })
    const missing = await bench({ conversation: false })
    await missing.fiber
    await page(missing.ctx).start(W, { kind: 'github', number: 12 })
    expect(page(missing.ctx).notices().hooks.notice.getSnapshot())
      .toMatchObject({ key: 'start.failed', params: { message: 'the conversation input is not available' } })
  })

  it('registers no page for a user who may not list issues, and unmounts the namespace on unload', async () => {
    const f = await bench()
    f.deny()
    await f.fiber
    expect(f.ctx.slots.entries('main')).toEqual([])
    await f.fiber.dispose()
    expect(f.unmount).toHaveBeenCalled()
  })

  it('fails to load when the mounted namespace is missing', async () => {
    const f = await bench({ mounts: false })
    await expect(f.fiber).rejects.toThrow('urjarvis-task-intake: the mounted urjarvisTaskIntake namespace is not registered')
  })
})
