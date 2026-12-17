// @vitest-environment jsdom
/** The Other computers page: accepting, pairing codes, the computers on both sides, and pairing from a code. */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { brandString } from '@deepseek-ai/dsh-brand'
import { makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import { RemoteWorkersSection } from '../src/client/RemoteWorkersSection.tsx'
import { SectionIcon } from '../src/client/SectionIcon.tsx'
import { zh } from '../src/client/locales.ts'
import { RemoteWorkersStore, type Outcome, type RemoteWorkersOperations } from '../src/client/store.ts'
import type {
  CoordinatorId, MachineCheck, MachineId, MachineView, PairingCode, RemoteApprovalView, RemotePermissionMode,
  RemoteWorkersView, WorkerView,
} from '../src/types.ts'

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

const t = makeTranslate(zh)

const PAIRED_AT = Date.UTC(2026, 11, 5)
const OFF: WorkerView = { accepting: false, listening: null, failure: null, name: 'studio', permissionMode: 'workspace-write', coordinators: [] }
const ON: WorkerView = { ...OFF, accepting: true, listening: { port: 47_615, addresses: ['192.168.1.20:47615', '10.0.0.5:47615'] } }
const SENDER = { id: brandString<CoordinatorId>('c1'), name: 'laptop', pairedAt: PAIRED_AT }
const MACHINE: MachineView = { id: brandString<MachineId>('m1'), name: 'build-box', address: '192.168.1.30:47615', pairedAt: PAIRED_AT }
const CODE: PairingCode = { code: 'urjarvis-pair-1.abc', expiresAt: Date.UTC(2026, 11, 5, 8, 10) }

function viewOf(
  partial: { worker: WorkerView; machines: readonly MachineView[] | null; pendingApprovals?: readonly RemoteApprovalView[] },
): RemoteWorkersView {
  return { ...partial, pendingApprovals: partial.pendingApprovals ?? [] }
}

function operations(overrides: Partial<RemoteWorkersOperations> = {}): RemoteWorkersOperations {
  return {
    setAccepting: vi.fn((accepting: boolean) => Promise.resolve({ ok: true as const, value: accepting ? ON : OFF })),
    setPermissionMode: vi.fn(
      (mode: RemotePermissionMode) => Promise.resolve({ ok: true as const, value: { ...OFF, permissionMode: mode } }),
    ),
    createPairingCode: vi.fn(() => Promise.resolve({ ok: true as const, value: CODE })),
    revokeComputer: vi.fn(() => Promise.resolve({ ok: true as const, value: ON })),
    pair: vi.fn(() => Promise.resolve({ ok: true as const, value: MACHINE })),
    checkMachine: vi.fn(() => Promise.resolve({ ok: true as const, value: { kind: 'reachable' as const, name: 'build-box' } })),
    removeMachine: vi.fn(() => Promise.resolve({ ok: true as const, value: undefined })),
    decideApproval: vi.fn(() => Promise.resolve({ ok: true as const, value: undefined })),
    ...overrides,
  }
}

/** Render the page over a store, re-rendering on each change as the framework's hook does. */
function page(
  view: { worker: WorkerView; machines: readonly MachineView[] | null; pendingApprovals?: readonly RemoteApprovalView[] } | undefined,
  ops: RemoteWorkersOperations = operations(),
) {
  const store = new RemoteWorkersStore()
  store.publish(view === undefined ? undefined : viewOf(view))
  const ui = () => (
    <RemoteWorkersSection
      useRemoteWorkers={select => select(store.getSnapshot())} operations={ops} locale={() => 'zh-CN'} t={t} />
  )
  const result = render(ui())
  store.subscribe(() => { result.rerender(ui()) })
  return { store, ops }
}

const targetsCard = () => screen.getByText(zh['targets.title']).closest('div[class]')!.parentElement as HTMLElement

describe('the Other computers page', () => {
  it('shows a spinner until the first state arrives', () => {
    page(undefined)
    expect(screen.getByRole('region', { name: zh.nav }).getAttribute('aria-busy')).toBe('true')
    expect(screen.getByRole('status').textContent).toBe(zh.loading)
  })

  it('leaves accepting off until the user turns it on, then shows the addresses', async () => {
    const { store, ops } = page({ worker: OFF, machines: [] })
    const toggle = screen.getByRole('switch', { name: zh['accept.label'] })
    expect(toggle.getAttribute('aria-checked')).toBe('false')
    expect(screen.getByText(zh['accept.off'])).toBeTruthy()
    expect(screen.queryByRole('button', { name: zh['code.create'] })).toBeNull()
    expect(screen.getByText(zh['senders.empty'])).toBeTruthy()

    fireEvent.click(toggle)
    await waitFor(() => { expect(ops.setAccepting).toHaveBeenCalledWith(true) })
    act(() => { store.publish(viewOf({ worker: ON, machines: [] })) })
    expect(screen.getByRole('switch', { name: zh['accept.label'] }).getAttribute('aria-checked')).toBe('true')
    expect(screen.getByText(t('accept.name', { name: 'studio' }))).toBeTruthy()
    expect(screen.getByText(t('accept.addresses', { addresses: '192.168.1.20:47615, 10.0.0.5:47615' }))).toBeTruthy()
    expect(screen.queryByText(zh['accept.off'])).toBeNull()
  })

  it('reports a listener that cannot start, now or after a restart', async () => {
    const refused = operations({ setAccepting: vi.fn(() => Promise.resolve({ ok: false as const, error: 'error.listenFailed' as const })) })
    page({ worker: OFF, machines: [] }, refused)
    fireEvent.click(screen.getByRole('switch', { name: zh['accept.label'] }))
    expect((await screen.findByRole('alert')).textContent).toBe(zh['error.listenFailed'])
    expect(screen.getByRole('switch', { name: zh['accept.label'] }).getAttribute('aria-checked')).toBe('false')
    cleanup()

    page({ worker: { ...OFF, accepting: true, failure: 'listen EADDRINUSE' }, machines: [] })
    expect(screen.getByRole('alert').textContent).toBe(zh['error.notListening'])
    expect(screen.queryByRole('button', { name: zh['code.create'] })).toBeNull()
  })

  it('shows a pairing code until a computer pairs with it', async () => {
    const fresh: PairingCode = { ...CODE, expiresAt: Date.now() + 600_000 }
    const createPairingCode = vi.fn(() => Promise.resolve({ ok: true as const, value: fresh }))
    const { store } = page({ worker: ON, machines: [] }, operations({ createPairingCode }))
    fireEvent.click(screen.getByRole('button', { name: zh['code.create'] }))
    expect((await screen.findByText(CODE.code)).tagName).toBe('CODE')
    const time = new Intl.DateTimeFormat('zh-CN', { timeStyle: 'short' }).format(fresh.expiresAt)
    expect(screen.getByText(t('code.expires', { time }))).toBeTruthy()
    const writeText = vi.fn(() => Promise.resolve())
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
    fireEvent.click(screen.getByRole('button', { name: zh['code.copy'] }))
    expect(await screen.findByRole('button', { name: zh['code.copied'] })).toBeTruthy()
    expect(writeText).toHaveBeenCalledWith(CODE.code)

    act(() => { store.publish(viewOf({ worker: { ...ON, coordinators: [SENDER] }, machines: [] })) })
    await waitFor(() => { expect(screen.queryByText(CODE.code)).toBeNull() })
    const date = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium' }).format(PAIRED_AT)
    expect(screen.getByText('laptop')).toBeTruthy()
    expect(screen.getByText(t('senders.pairedAt', { date }))).toBeTruthy()
  })

  it('drops a pairing code when it expires or accepting goes off', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    vi.setSystemTime(CODE.expiresAt - 60_000)
    const { store } = page({ worker: ON, machines: [] })
    fireEvent.click(screen.getByRole('button', { name: zh['code.create'] }))
    await act(async () => { await Promise.resolve() })
    expect(screen.getByText(CODE.code)).toBeTruthy()
    act(() => { vi.advanceTimersByTime(60_000) })
    expect(screen.queryByText(CODE.code)).toBeNull()

    vi.setSystemTime(CODE.expiresAt - 60_000)
    fireEvent.click(screen.getByRole('button', { name: zh['code.create'] }))
    await act(async () => { await Promise.resolve() })
    expect(screen.getByText(CODE.code)).toBeTruthy()
    act(() => { store.publish(viewOf({ worker: OFF, machines: [] })) })
    expect(screen.queryByText(CODE.code)).toBeNull()
  })

  it('reports a code it could not make', async () => {
    page({ worker: ON, machines: [] }, operations({
      createPairingCode: vi.fn(() => Promise.resolve({ ok: false as const, error: 'error.notAccepting' as const })),
    }))
    fireEvent.click(screen.getByRole('button', { name: zh['code.create'] }))
    expect((await screen.findByRole('alert')).textContent).toBe(zh['error.notAccepting'])
  })

  it('unpairs a computer that sends tasks here', async () => {
    const { ops } = page({ worker: { ...ON, coordinators: [SENDER] }, machines: [] })
    fireEvent.click(screen.getByRole('button', { name: zh['senders.unpair'] }))
    await waitFor(() => { expect(ops.revokeComputer).toHaveBeenCalledWith(SENDER.id) })
  })

  it('lists the computers this one sends tasks to, checks and removes them', async () => {
    const checks: ((value: { ok: true; value: MachineCheck }) => void)[] = []
    const ops = operations({
      checkMachine: vi.fn(() => new Promise<Outcome<MachineCheck>>((resolve) => { checks.push(resolve) })),
    })
    const other: MachineView = { ...MACHINE, id: brandString<MachineId>('m2'), name: 'nas', address: '100.64.0.9:47615' }
    page({ worker: OFF, machines: [MACHINE, other] }, ops)
    const card = targetsCard()
    expect(within(card).getByText('build-box')).toBeTruthy()
    expect(within(card).getByText('100.64.0.9:47615')).toBeTruthy()
    const [first, second] = within(card).getAllByRole('button', { name: zh['targets.check'] })
    fireEvent.click(first!)
    expect(within(card).getByText(zh['targets.checking'])).toBeTruthy()
    expect(first!.hasAttribute('disabled')).toBe(true)
    act(() => { checks[0]!({ ok: true, value: { kind: 'reachable' as const, name: 'build-box' } }) })
    expect(await within(card).findByText(zh['targets.reachable'])).toBeTruthy()

    fireEvent.click(second!)
    act(() => { checks[1]!({ ok: true, value: { kind: 'unreachable', reason: 'connect ECONNREFUSED' } }) })
    const failed = await within(card).findByText(zh['targets.unreachable'])
    expect(failed.getAttribute('title')).toBe('connect ECONNREFUSED')

    fireEvent.click(within(card).getAllByRole('button', { name: zh['targets.remove'] })[0]!)
    await waitFor(() => { expect(ops.removeMachine).toHaveBeenCalledWith(MACHINE.id) })
  })

  it('reports a check or a removal that failed, and a refused computer', async () => {
    const ops = operations({
      checkMachine: vi.fn()
        .mockResolvedValueOnce({ ok: false, error: 'error.unknownComputer' })
        .mockResolvedValueOnce({ ok: true, value: { kind: 'refused', reason: 'unauthorized' } }),
      removeMachine: vi.fn(() => Promise.resolve({ ok: false as const, error: 'error.network' as const })),
    })
    page({ worker: OFF, machines: [MACHINE] }, ops)
    const card = targetsCard()
    fireEvent.click(within(card).getByRole('button', { name: zh['targets.check'] }))
    expect((await within(card).findByRole('alert')).textContent).toBe(zh['error.unknownComputer'])
    expect(within(card).queryByText(zh['targets.checking'])).toBeNull()
    fireEvent.click(within(card).getByRole('button', { name: zh['targets.check'] }))
    expect(await within(card).findByText(zh['targets.refused'])).toBeTruthy()
    fireEvent.click(within(card).getByRole('button', { name: zh['targets.remove'] }))
    await waitFor(() => { expect(within(card).getByRole('alert').textContent).toBe(zh['error.network']) })
  })

  it('pairs from a pasted code and an optional address, and names a refusal', async () => {
    const ops = operations({
      pair: vi.fn()
        .mockResolvedValueOnce({ ok: false, error: 'error.codeUsed' })
        .mockResolvedValueOnce({ ok: true, value: MACHINE }),
    })
    page({ worker: OFF, machines: [] }, ops)
    expect(screen.getByText(zh['targets.empty'])).toBeTruthy()
    const submit = screen.getByRole('button', { name: zh['pair.submit'] })
    expect(submit.hasAttribute('disabled')).toBe(true)
    fireEvent.change(screen.getByLabelText(zh['pair.code']), { target: { value: '  urjarvis-pair-1.xyz ' } })
    fireEvent.change(screen.getByLabelText(zh['pair.address']), { target: { value: ' 100.64.0.9:47615 ' } })
    expect(screen.getByLabelText(zh['pair.address']).getAttribute('aria-describedby')).toBe(screen.getByText(zh['pair.addressHint']).id)
    fireEvent.click(submit)
    expect((await screen.findByRole('alert')).textContent).toBe(zh['error.codeUsed'])
    expect(ops.pair).toHaveBeenCalledWith('urjarvis-pair-1.xyz', '100.64.0.9:47615')
    expect(screen.getByLabelText<HTMLInputElement>(zh['pair.code']).value).toBe('  urjarvis-pair-1.xyz ')

    fireEvent.click(screen.getByRole('button', { name: zh['pair.submit'] }))
    expect(await screen.findByText(t('pair.done', { name: 'build-box' }))).toBeTruthy()
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.getByLabelText<HTMLInputElement>(zh['pair.code']).value).toBe('')
    expect(screen.getByLabelText<HTMLInputElement>(zh['pair.address']).value).toBe('')
  })

  it('names an unreadable list of paired computers', () => {
    page({ worker: OFF, machines: null })
    expect(within(targetsCard()).getByRole('alert').textContent).toBe(zh['error.storeUnreadable'])
  })

  it('draws the navigation icon at the requested size', () => {
    const { container } = render(<SectionIcon size={16} />)
    expect(container.querySelector('svg')?.getAttribute('width')).toBe('16')
  })

  it('switches the remote task permission mode between workspace-write and full-access', async () => {
    const { store, ops } = page({ worker: OFF, machines: [] })
    const tablist = screen.getByRole('tablist', { name: zh['permission.label'] })
    const fullTab = within(tablist).getByRole('tab', { name: zh['permission.fullAccess'] })
    expect(fullTab.getAttribute('aria-selected')).toBe('false')
    fireEvent.click(fullTab)
    await waitFor(() => { expect(ops.setPermissionMode).toHaveBeenCalledWith('full-access') })
    act(() => { store.publish(viewOf({ worker: { ...OFF, permissionMode: 'full-access' }, machines: [] })) })
    expect(screen.getByRole('note').textContent).toBe(zh['permission.fullAccessWarn'])
  })

  it('renders pending remote approvals and forwards allow/reject clicks', async () => {
    const approval: RemoteApprovalView = {
      id: 'apr-1',
      machineId: MACHINE.id,
      machineName: MACHINE.name,
      taskId: 'task-1',
      taskTitle: 'flash device',
      toolName: 'bash',
      reason: 'Run fastboot outside workspace',
      createdAt: 1,
    }
    const { ops } = page({ worker: OFF, machines: [MACHINE], pendingApprovals: [approval] })
    expect(screen.getByText(zh['approvals.title'])).toBeTruthy()
    expect(screen.getByText('build-box · flash device')).toBeTruthy()
    expect(screen.getByText('Run fastboot outside workspace')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: zh['approvals.allow'] }))
    await waitFor(() => { expect(ops.decideApproval).toHaveBeenCalledWith('apr-1', 'allow') })

    fireEvent.click(screen.getByRole('button', { name: zh['approvals.reject'] }))
    await waitFor(() => { expect(ops.decideApproval).toHaveBeenCalledWith('apr-1', 'reject') })
  })
})
