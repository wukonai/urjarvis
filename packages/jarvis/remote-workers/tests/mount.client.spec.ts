// @vitest-environment jsdom
/** The remote-workers browser registrations: Settings page, sidebar panel, composer quick-dispatch button, store, and operations. */
import { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import { SlotRegistry } from '@deepseek-ai/dsh-client-ui-renderer/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { RemoteResult, TypertRemoteContribution } from '@deepseek-ai/dsh-typert-protocol'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DispatchButton, type DispatchButtonInjected } from '../src/client/DispatchButton.tsx'
import { formatDispatchQuote } from '../src/client/format.ts'
import { NS } from '../src/client/locales.ts'
import { inject, mountRemoteWorkers, REMOTE_WORKERS_PANEL, SECTION_ID } from '../src/client/mount.ts'
import { RemoteWorkersNavCount, RemoteWorkersNavIcon, type RemoteWorkersNavCountInjected } from '../src/client/RemoteWorkersNav.tsx'
import { RemoteWorkersPage } from '../src/client/RemoteWorkersPage.tsx'
import { RemoteWorkersSection, type RemoteWorkersSectionInjected } from '../src/client/RemoteWorkersSection.tsx'
import { SectionIcon } from '../src/client/SectionIcon.tsx'
import { RemoteWorkersStore, remoteWorkersOperations, type RemoteWorkersRemote } from '../src/client/store.ts'
import type {
  CoordinatorId,
  MachineId,
  MachineView,
  RemotePermissionMode,
  RemoteWorkersView,
  WorkerView,
} from '../src/types.ts'

afterEach(() => { vi.restoreAllMocks() })

const REMOTE: TypertRemoteContribution = { package: '@urjarvis/dsh-remote-workers', descriptors: [] }
const OFF: WorkerView = { accepting: false, listening: null, failure: null, name: 'studio', permissionMode: 'workspace-write', coordinators: [] }
const ON: WorkerView = { ...OFF, accepting: true, listening: { port: 1, addresses: ['127.0.0.1:1'] } }
const MACHINE: MachineView = { id: brandString<MachineId>('m1'), name: 'build-box', address: '127.0.0.1:2', pairedAt: 1 }
const SESSION_ID = brandString<SessionId>('session-1')
const ok = <T>(value: T): Promise<RemoteResult<T>> => Promise.resolve({ ok: true, value })
const refused = (code: string): Promise<RemoteResult<never>> => Promise.resolve({ ok: false, error: { code, message: 'English diagnostic' } } as RemoteResult<never>)

/** A stream the test feeds frames to, as `ctx.remote.$stream` returns them. */
function frames() {
  const queue: RemoteWorkersView[] = []
  let wake: (() => void) | undefined
  let ended = false
  return {
    push: (view: RemoteWorkersView) => { queue.push(view); wake?.() },
    fail: () => { ended = true; wake?.() },
    dispose: vi.fn(async () => { ended = true; wake?.(); await Promise.resolve() }),
    async *[Symbol.asyncIterator]() {
      for (;;) {
        const next = queue.shift()
        if (next !== undefined) {
          yield { value: next }
          continue
        }
        if (ended) throw new Error('stream ended')
        await new Promise<void>((resolve) => { wake = resolve })
      }
    },
  }
}

async function bench(options: { mounts?: boolean; allowed?: boolean } = {}) {
  const ctx = new Context()
  await ctx.plugin(SlotRegistry).await()
  ctx.slots.register({
    name: 'root',
    children: {
      'settings.section': { kind: 'list', scope: 'root' },
      'settings.section.icon': { kind: 'list', scope: 'root', inline: true },
      main: { kind: 'keyed', scope: 'root' },
      'sidebar.panellist': { kind: 'list', scope: 'root' },
      'sidebar.panellist.trailing': { kind: 'list', scope: 'root', inline: true },
      'conversation.input.left': { kind: 'list', scope: 'session' },
    },
  } as never, () => null)
  ctx.provide('locale', new LocaleRuntime(ctx))
  const selectPanel = vi.fn()
  ctx.provide('layout', { selectPanel } as never)

  const inputFacade = {
    insertQuote: vi.fn(() => true),
    notify: vi.fn(),
    focus: vi.fn(),
  }
  const conversationService = { input: { for: vi.fn(() => inputFacade) } }
  const sessionScope = { get: vi.fn((key: string) => key === 'conversation' ? conversationService : undefined) }
  const sessions = { scope: vi.fn(() => sessionScope as never) }
  ctx.provide('sessions', sessions as never)

  const namespace = { watch: vi.fn(), setAccepting: vi.fn(() => ok(ON)) }
  const unmount = vi.fn(async () => {})
  const mounted: unknown[] = []
  const stream = frames()
  const opened: AbortSignal[] = []
  ctx.provide('remote', {
    $mount: async (contribution: unknown) => {
      mounted.push(contribution)
      if (options.mounts !== false) ctx.provide('remote.urjarvisRemoteWorkers', namespace as never)
      return await Promise.resolve(unmount)
    },
    $stream: (spec: { open: (signal: AbortSignal) => unknown; ended: () => Error }) => {
      expect(spec.ended().message).toBe('urjarvis remote workers stream ended')
      const controller = new AbortController()
      opened.push(controller.signal)
      spec.open(controller.signal)
      return stream
    },
  } as never)
  // The real service ends each grant with the registering fiber; here the test ends it through `revoke`.
  const grants: (() => void)[] = []
  const remoteAccess = {
    whenAccess: vi.fn((_action: string, callback: () => Iterable<() => unknown>) => {
      const disposers = options.allowed === false ? [] : [...callback()]
      const end = () => { for (const dispose of disposers.reverse()) void dispose() }
      grants.push(end)
      return end
    }),
  }
  ctx.provide('remoteAccess', remoteAccess as never)
  const errors = vi.spyOn(ctx.logger, 'error').mockImplementation(() => {})
  const fiber = ctx.plugin({ inject: [...inject], apply: (plugin: Context) => mountRemoteWorkers(plugin, REMOTE) })
  const revoke = () => { for (const end of grants.splice(0)) end() }
  return {
    ctx, fiber, namespace, unmount, mounted, remoteAccess, stream, opened, errors, revoke,
    selectPanel, sessions, sessionScope, inputFacade,
  }
}

function section(ctx: Context): RemoteWorkersSectionInjected {
  const entry = ctx.slots.entries('settings.section').find(candidate => candidate.component === RemoteWorkersSection)
  return (entry?.inject as () => RemoteWorkersSectionInjected)()
}

describe('mountRemoteWorkers', () => {
  it('registers the Settings page, sidebar panel, and composer dispatch menu, and follows the state stream', async () => {
    const f = await bench()
    await f.fiber
    expect(f.mounted).toEqual([REMOTE])
    expect(f.remoteAccess.whenAccess).toHaveBeenCalledWith('urjarvisRemoteWorkers/watch', expect.any(Function))
    const entry = f.ctx.slots.entries('settings.section').find(candidate => candidate.component === RemoteWorkersSection)
    expect(entry).toMatchObject({ options: { id: SECTION_ID, order: 25 }, locale: NS })
    expect((entry?.options.label as () => string)()).toBe('Other computers')
    expect(f.ctx.slots.entries('settings.section.icon').find(candidate => candidate.component === SectionIcon)?.options)
      .toMatchObject({ id: SECTION_ID })

    const pageEntry = f.ctx.slots.entries('main').find(candidate => candidate.component === RemoteWorkersPage)
    expect(pageEntry).toMatchObject({ options: { key: REMOTE_WORKERS_PANEL }, locale: NS })
    const navEntry = f.ctx.slots.entries('sidebar.panellist').find(candidate => candidate.component === RemoteWorkersNavIcon)
    expect(navEntry).toMatchObject({ options: { id: REMOTE_WORKERS_PANEL, order: 35 }, locale: NS })
    expect((navEntry?.options.label as () => string)()).toBe('Multi-computer dispatch')
    const countEntry = f.ctx.slots.entries('sidebar.panellist.trailing').find(candidate => candidate.component === RemoteWorkersNavCount)
    expect(countEntry).toMatchObject({ options: { id: REMOTE_WORKERS_PANEL }, locale: NS })
    const composerEntry = f.ctx.slots.entries('conversation.input.left').find(candidate => candidate.component === DispatchButton)
    expect(composerEntry).toMatchObject({ options: { id: 'urjarvis-remote-workers-dispatch', order: 10 }, locale: NS })

    const injected = section(f.ctx)
    const pageInjected = (pageEntry?.inject as () => RemoteWorkersSectionInjected)()
    const countInjected = (countEntry?.inject as () => Pick<RemoteWorkersNavCountInjected, keyof RemoteWorkersNavCountInjected>)()
    expect(pageInjected.locale()).toBe(f.ctx.locale.getSnapshot().active)
    expect(injected.locale()).toBe(f.ctx.locale.getSnapshot().active)
    expect(pageInjected.hooks.remoteWorkers).toBe(injected.hooks.remoteWorkers)
    expect(countInjected.hooks.remoteWorkers).toBe(injected.hooks.remoteWorkers)
    expect(f.namespace.watch).toHaveBeenCalledWith(f.opened[0])
    const store = injected.hooks.remoteWorkers
    expect(store.getSnapshot().view).toBeUndefined()
    f.stream.push({ worker: OFF, machines: [MACHINE], pendingApprovals: [] })
    await vi.waitFor(() => { expect(store.getSnapshot().view).toEqual({ worker: OFF, machines: [MACHINE], pendingApprovals: [] }) })

    // An operation's worker side shows at once.
    await injected.operations.setAccepting(true)
    expect(store.getSnapshot().view).toEqual({ worker: ON, machines: [MACHINE], pendingApprovals: [] })

    // Composer entry opens the standalone panel and quotes paired machines.
    const resolveComposer = composerEntry?.inject as NonNullable<NonNullable<typeof composerEntry>['inject']> & ((id: SessionId) => DispatchButtonInjected)
    const composerInjected = resolveComposer(SESSION_ID)
    expect(composerInjected.hooks.remoteWorkers).toBe(store)
    composerInjected.openPanel()
    expect(f.selectPanel).toHaveBeenCalledWith(REMOTE_WORKERS_PANEL)

    composerInjected.dispatch(MACHINE)
    expect(f.sessions.scope).toHaveBeenCalledWith(SESSION_ID)
    expect(f.inputFacade.insertQuote).toHaveBeenCalledWith(
      formatDispatchQuote(MACHINE),
      { label: 'Dispatch to', title: MACHINE.name, detail: MACHINE.address, body: 'Run on build-box in a new worktree' },
    )
    expect(f.inputFacade.focus).toHaveBeenCalledTimes(1)
    expect(f.inputFacade.notify).not.toHaveBeenCalled()

    f.inputFacade.insertQuote.mockReturnValueOnce(false)
    composerInjected.dispatch(MACHINE)
    expect(f.inputFacade.notify).toHaveBeenCalledWith('error', 'Cannot insert a target computer right now. Wait for the current send to finish.')
    expect(f.inputFacade.focus).toHaveBeenCalledTimes(1)

    // Gone session or missing conversation scope is a silent no-op.
    f.sessionScope.get.mockReturnValueOnce(undefined)
    composerInjected.dispatch(MACHINE)
    f.sessions.scope.mockReturnValueOnce(undefined as never)
    composerInjected.dispatch(MACHINE)
    expect(f.inputFacade.insertQuote).toHaveBeenCalledTimes(2)

    f.revoke()
    expect(f.stream.dispose).toHaveBeenCalled()
    expect(store.getSnapshot().view).toBeUndefined()
    expect(f.ctx.slots.entries('main')).toHaveLength(0)
    expect(f.ctx.slots.entries('sidebar.panellist')).toHaveLength(0)
    expect(f.ctx.slots.entries('sidebar.panellist.trailing')).toHaveLength(0)
    expect(f.ctx.slots.entries('conversation.input.left')).toHaveLength(0)
    await f.fiber.dispose()
    expect(f.unmount).toHaveBeenCalled()
  })

  it('stops publishing once access ends, and logs a stream that stopped', async () => {
    const f = await bench()
    await f.fiber
    f.stream.fail()
    await vi.waitFor(() => { expect(f.errors).toHaveBeenCalledWith('urjarvis-remote-workers: state stream stopped', expect.any(Error)) })

    const g = await bench()
    await g.fiber
    const store = section(g.ctx).hooks.remoteWorkers
    g.revoke()
    g.stream.push({ worker: OFF, machines: [], pendingApprovals: [] })
    await Promise.resolve()
    expect(store.getSnapshot().view).toBeUndefined()
  })

  it('registers no sidebar or composer entries without access, and fails to load without the namespace', async () => {
    const denied = await bench({ allowed: false })
    await denied.fiber
    expect(denied.namespace.watch).not.toHaveBeenCalled()
    expect(denied.ctx.slots.entries('main')).toHaveLength(0)
    expect(denied.ctx.slots.entries('sidebar.panellist')).toHaveLength(0)
    expect(denied.ctx.slots.entries('conversation.input.left')).toHaveLength(0)
    const missing = await bench({ mounts: false })
    await expect(missing.fiber).rejects.toThrow('urjarvis-remote-workers: the mounted urjarvisRemoteWorkers namespace is not registered')
  })
})

describe('remoteWorkersOperations', () => {
  function remote(overrides: Partial<RemoteWorkersRemote> = {}): RemoteWorkersRemote {
    return {
      setAccepting: vi.fn(() => ok(ON)),
      setPermissionMode: vi.fn((mode: RemotePermissionMode) => ok({ ...ON, permissionMode: mode })),
      createPairingCode: vi.fn(() => ok({ code: 'c', expiresAt: 1 })),
      revokeComputer: vi.fn(() => ok(OFF)),
      pair: vi.fn(() => ok(MACHINE)),
      checkMachine: vi.fn(() => ok({ kind: 'reachable' as const, name: 'build-box' })),
      removeMachine: vi.fn(() => ok(undefined)),
      decideApproval: vi.fn(() => ok(undefined)),
      ...overrides,
    }
  }

  it('passes calls through and shows a changed worker side before the stream does', async () => {
    const store = new RemoteWorkersStore()
    const listener = vi.fn()
    const unsubscribe = store.subscribe(listener)
    const revokeComputer = vi.fn(() => ok(OFF))
    const pair = vi.fn(() => ok(MACHINE))
    const operations = remoteWorkersOperations(remote({ revokeComputer, pair }), store)
    // Without a state yet there is nothing to update.
    expect(await operations.setAccepting(true)).toEqual({ ok: true, value: ON })
    expect(store.getSnapshot().view).toBeUndefined()
    store.publish({ worker: OFF, machines: [], pendingApprovals: [] })
    expect(await operations.revokeComputer(brandString<CoordinatorId>('c1'))).toEqual({ ok: true, value: OFF })
    expect(revokeComputer).toHaveBeenCalledWith('c1')
    expect(await operations.createPairingCode()).toEqual({ ok: true, value: { code: 'c', expiresAt: 1 } })
    expect(await operations.pair('code', '10.0.0.1:1')).toEqual({ ok: true, value: MACHINE })
    expect(pair).toHaveBeenCalledWith('code', '10.0.0.1:1')
    expect(await operations.checkMachine(MACHINE.id)).toEqual({ ok: true, value: { kind: 'reachable', name: 'build-box' } })
    expect(await operations.removeMachine(MACHINE.id)).toEqual({ ok: true, value: undefined })
    expect(listener).toHaveBeenCalledTimes(2)
    unsubscribe()
    store.publish(undefined)
    expect(listener).toHaveBeenCalledTimes(2)
  })

  it('names each Host failure in copy, and an unknown or unreached one as a lost connection', async () => {
    const store = new RemoteWorkersStore()
    store.publish({ worker: OFF, machines: [], pendingApprovals: [] })
    const operations = remoteWorkersOperations(remote({
      setAccepting: vi.fn(() => refused('urjarvisRemoteWorkers/listen-failed')),
      pair: vi.fn()
        .mockReturnValueOnce(refused('urjarvisRemoteWorkers/invalid-code'))
        .mockReturnValueOnce(refused('urjarvisRemoteWorkers/invalid-address'))
        .mockReturnValueOnce(refused('urjarvisRemoteWorkers/certificate-mismatch'))
        .mockReturnValueOnce(refused('urjarvisRemoteWorkers/unreachable'))
        .mockReturnValueOnce(refused('urjarvisRemoteWorkers/code-used'))
        .mockReturnValueOnce(refused('urjarvisRemoteWorkers/pair-failed'))
        .mockReturnValueOnce(refused('urjarvisRemoteWorkers/owner-only'))
        .mockReturnValueOnce(refused('remote/transport-closed')),
      createPairingCode: vi.fn(() => refused('urjarvisRemoteWorkers/not-accepting')),
      revokeComputer: vi.fn(() => refused('urjarvisRemoteWorkers/unknown-computer')),
      checkMachine: vi.fn(() => refused('urjarvisRemoteWorkers/store-unreadable')),
      removeMachine: vi.fn(() => Promise.reject(new Error('unmounted'))),
    }), store)
    expect(await operations.setAccepting(true)).toEqual({ ok: false, error: 'error.listenFailed' })
    expect(store.getSnapshot().view?.worker).toEqual(OFF)
    const pairings = []
    for (let index = 0; index < 8; index += 1) pairings.push(await operations.pair('x', ''))
    expect(pairings.map(outcome => outcome.ok ? undefined : outcome.error)).toEqual([
      'error.invalidCode', 'error.invalidAddress', 'error.certificateMismatch', 'error.unreachable', 'error.codeUsed', 'error.pairFailed',
      'error.ownerOnly', 'error.network',
    ])
    expect(await operations.createPairingCode()).toEqual({ ok: false, error: 'error.notAccepting' })
    expect(await operations.revokeComputer(brandString<CoordinatorId>('c1'))).toEqual({ ok: false, error: 'error.unknownComputer' })
    expect(await operations.checkMachine(MACHINE.id)).toEqual({ ok: false, error: 'error.storeUnreadable' })
    expect(await operations.removeMachine(MACHINE.id)).toEqual({ ok: false, error: 'error.network' })
  })
})
