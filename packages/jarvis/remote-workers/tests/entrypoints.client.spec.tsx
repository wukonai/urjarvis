// @vitest-environment jsdom
/** Sidebar navigation, standalone page, and composer quick-dispatch button for Multi-computer dispatch. */
import { cleanup, createEvent, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { brandString } from '@deepseek-ai/dsh-brand'
import { makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import { DispatchButton } from '../src/client/DispatchButton.tsx'
import { formatDispatchQuote } from '../src/client/format.ts'
import { zh } from '../src/client/locales.ts'
import { RemoteWorkersNavCount, RemoteWorkersNavIcon } from '../src/client/RemoteWorkersNav.tsx'
import { RemoteWorkersPage } from '../src/client/RemoteWorkersPage.tsx'
import { RemoteWorkersStore, type RemoteWorkersOperations } from '../src/client/store.ts'
import type { MachineId, MachineView, RemoteApprovalView, RemoteWorkersView, WorkerView } from '../src/types.ts'

afterEach(() => { cleanup() })

const t = makeTranslate(zh)
const OFF: WorkerView = { accepting: false, listening: null, failure: null, name: 'studio', permissionMode: 'workspace-write', coordinators: [] }
const MACHINE: MachineView = { id: brandString<MachineId>('m1'), name: 'build-box', address: '192.168.1.30:47615', pairedAt: 1 }
const SECOND: MachineView = { id: brandString<MachineId>('m2'), name: 'nas', address: '100.64.0.9:47615', pairedAt: 2 }

function operations(): RemoteWorkersOperations {
  return {
    setAccepting: vi.fn(),
    setPermissionMode: vi.fn(),
    createPairingCode: vi.fn(),
    revokeComputer: vi.fn(),
    pair: vi.fn(),
    checkMachine: vi.fn(),
    removeMachine: vi.fn(),
    decideApproval: vi.fn(),
  }
}

describe('sidebar navigation and Multi-computer dispatch page', () => {
  it('draws the sidebar icon at the requested size', () => {
    const { container } = render(<RemoteWorkersNavIcon size={16} />)
    expect(container.querySelector('svg')?.getAttribute('width')).toBe('16')
  })

  it('shows the paired computer count only when positive, caps above 99, and adapts to width', () => {
    const store = new RemoteWorkersStore()
    const renderCount = (wide: boolean) => render(
      <RemoteWorkersNavCount useRemoteWorkers={select => select(store.getSnapshot())} wide={wide} t={t} />,
    )

    expect(renderCount(true).container.firstChild).toBeNull()
    cleanup()

    store.publish({ worker: OFF, machines: null, pendingApprovals: [] })
    expect(renderCount(true).container.firstChild).toBeNull()
    cleanup()

    store.publish({ worker: OFF, machines: [], pendingApprovals: [] })
    expect(renderCount(true).container.firstChild).toBeNull()
    cleanup()

    store.publish({ worker: OFF, machines: [MACHINE], pendingApprovals: [] })
    const wide = renderCount(true)
    expect(wide.container.textContent).toContain('1')
    expect((wide.container.firstChild as HTMLElement).getAttribute('data-wide')).toBe('')
    expect(wide.getByText(t('panel.countAria', { count: 1 }))).toBeTruthy()
    cleanup()

    const compact = renderCount(false)
    expect((compact.container.firstChild as HTMLElement).hasAttribute('data-wide')).toBe(false)
    cleanup()

    const hundred = Array.from({ length: 100 }, (_, index) => ({ ...MACHINE, id: brandString<MachineId>(`m${index}`) }))
    store.publish({ worker: OFF, machines: hundred, pendingApprovals: [] })
    expect(renderCount(true).container.textContent).toContain('99+')
  })

  it('renders the Multi-computer dispatch page heading, subtitle, and cards', () => {
    const store = new RemoteWorkersStore()
    store.publish({ worker: OFF, machines: [MACHINE], pendingApprovals: [] })
    render(
      <RemoteWorkersPage
        useRemoteWorkers={select => select(store.getSnapshot())} operations={operations()} locale={() => 'zh-CN'} t={t} />,
    )
    expect(screen.getByRole('heading', { level: 1, name: zh.panel })).toBeTruthy()
    expect(screen.getByText(zh['panel.subtitle'])).toBeTruthy()
    expect(screen.getByText('build-box')).toBeTruthy()
  })
})

describe('composer DispatchButton', () => {
  function mountButton(view: RemoteWorkersView | undefined) {
    const store = new RemoteWorkersStore()
    store.publish(view)
    const dispatch = vi.fn()
    const decideApproval = vi.fn()
    const openPanel = vi.fn()
    render(
      <DispatchButton
        useRemoteWorkers={select => select(store.getSnapshot())}
        dispatch={dispatch}
        decideApproval={decideApproval}
        openPanel={openPanel}
        t={t} />,
    )
    return { dispatch, decideApproval, openPanel }
  }

  it('surfaces pending remote approvals in DispatchButton menu and nav badge', () => {
    const approval: RemoteApprovalView = {
      id: 'apr-2',
      machineId: MACHINE.id,
      machineName: 'build-box',
      taskId: 't-2',
      taskTitle: 'run fastboot',
      toolName: 'bash',
      createdAt: 1,
    }
    const view: RemoteWorkersView = { worker: OFF, machines: [MACHINE], pendingApprovals: [approval] }
    const store = new RemoteWorkersStore()
    store.publish(view)
    render(<RemoteWorkersNavCount useRemoteWorkers={select => select(store.getSnapshot())} wide t={t} />)
    expect(screen.getByText(t('panel.approvalsAria', { count: 1 }))).toBeTruthy()
    cleanup()

    const { decideApproval } = mountButton(view)
    fireEvent.click(screen.getByRole('button', { name: zh['composer.label'] }))
    fireEvent.click(screen.getByRole('menuitem', { name: t('approvals.menuAllow', { tool: 'bash', machine: 'build-box' }) }))
    expect(decideApproval).toHaveBeenCalledWith('apr-2', 'allow')
  })

  it('formats structured target instructions for dispatch_to_computer', () => {
    expect(formatDispatchQuote(MACHINE)).toBe(
      '**Target computer:** build-box (192.168.1.30:47615)\nUse `dispatch_to_computer` with `computer: "build-box"` to run this task on build-box.',
    )
  })

  it('offers to pair a computer when none are paired yet or reading failed', () => {
    const empty = mountButton({ worker: OFF, machines: [], pendingApprovals: [] })
    const trigger = screen.getByRole('button', { name: zh['composer.label'] })
    expect(trigger.getAttribute('aria-expanded')).toBe('false')
    const mouseDown = createEvent.mouseDown(trigger)
    fireEvent(trigger, mouseDown)
    expect(mouseDown.defaultPrevented).toBe(true)

    fireEvent.click(trigger)
    expect(trigger.getAttribute('aria-expanded')).toBe('true')
    expect(screen.getByText(zh['composer.empty'])).toBeTruthy()
    fireEvent.click(screen.getByRole('menuitem', { name: zh['composer.pairNow'] }))
    expect(empty.openPanel).toHaveBeenCalledTimes(1)
    expect(trigger.getAttribute('aria-expanded')).toBe('false')
    cleanup()

    mountButton({ worker: OFF, machines: null, pendingApprovals: [] })
    fireEvent.click(screen.getByRole('button', { name: zh['composer.label'] }))
    expect(screen.getByText(zh['error.storeUnreadable'])).toBeTruthy()
  })

  it('lists paired computers, dispatches one on selection, opens the panel on manage, and closes on Escape', () => {
    const { dispatch, openPanel } = mountButton({ worker: OFF, machines: [MACHINE, SECOND], pendingApprovals: [] })
    const trigger = screen.getByRole('button', { name: zh['composer.label'] })
    expect(trigger.textContent).toContain('2')

    fireEvent.click(trigger)
    expect(screen.getByText(zh['composer.menuHeading'])).toBeTruthy()
    expect(screen.getByText(MACHINE.address)).toBeTruthy()
    expect(screen.getByText(SECOND.address)).toBeTruthy()

    fireEvent.click(screen.getByRole('menuitem', { name: /build-box/ }))
    expect(dispatch).toHaveBeenCalledWith(MACHINE)
    expect(trigger.getAttribute('aria-expanded')).toBe('false')

    fireEvent.click(trigger)
    fireEvent.click(screen.getByRole('menuitem', { name: zh['composer.manage'] }))
    expect(openPanel).toHaveBeenCalledTimes(1)
    expect(trigger.getAttribute('aria-expanded')).toBe('false')

    fireEvent.click(trigger)
    expect(trigger.getAttribute('aria-expanded')).toBe('true')
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(trigger.getAttribute('aria-expanded')).toBe('false')
  })
})
