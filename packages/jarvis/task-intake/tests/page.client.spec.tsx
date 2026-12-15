// @vitest-environment jsdom
/** The Issues page: the Workspace picker, the filter, the list states, the rows' actions, and the toast. */
import { useSyncExternalStore } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import type { WorkspaceSnapshot } from '@deepseek-ai/dsh-api-workspace-controller/client'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { HostObservable, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import { makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import type { RemoteResult } from '@deepseek-ai/dsh-typert-protocol'
import type { WorkspaceId } from '@deepseek-ai/dsh-workspace/types'
import { createNotices } from '../src/client/actions.ts'
import { IssuesNavIcon } from '../src/client/IssuesNavIcon.tsx'
import { IssuesPage, type IssuesPageInjected } from '../src/client/IssuesPage.tsx'
import { zh } from '../src/client/locales.ts'
import { TaskIntakeToast } from '../src/client/TaskIntakeToast.tsx'
import type { IssueFilter, IssueList, LinearIssue, LinearIssueList, LinearOrganization, TaskIssue } from '../src/types.ts'

afterEach(() => { cleanup() })

const t = makeTranslate(zh)
const OLD = brandString<WorkspaceId>('old')
const NEW = brandString<WorkspaceId>('new')
const REPOSITORY = { host: 'github.com', owner: 'acme', name: 'widgets', url: 'https://github.com/acme/widgets' }

const view = (workspaceId: WorkspaceId, title: string, updatedAt: string) =>
  ({ workspaceId, title, path: `/src/${title}`, sessionIds: [], createdAt: updatedAt, updatedAt })

const issue = (number: number, title: string, extra: Partial<TaskIssue> = {}): TaskIssue => ({
  number, title, url: `https://github.com/acme/widgets/issues/${number}`, author: 'octo', labels: ['bug'], assignees: [],
  updatedAt: '2026-12-01T00:00:00Z', ...extra,
})

function observable<T>(value: T): HostObservable<T> & { set(next: T): void } {
  const listeners = new Set<() => void>()
  return {
    getSnapshot: () => value,
    subscribe(listener) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    set(next) {
      value = next
      for (const listener of [...listeners]) listener()
    },
  }
}

function hook<T>(source: HostObservable<T>) {
  const subscribe = (listener: () => void): (() => void) => source.subscribe(listener)
  const read = (): T => source.getSnapshot()
  return <R,>(selector: (value: T) => R): R => selector(useSyncExternalStore(subscribe, read))
}

/** A list read the test settles. */
interface PendingRead<T = IssueList> {
  readonly workspaceId: WorkspaceId
  readonly filter: IssueFilter
  readonly signal: AbortSignal
  settle(result: RemoteResult<T>): Promise<void>
}

/** A Linear connect the test settles. */
interface PendingConnect {
  readonly apiKey: string
  readonly signal: AbortSignal
  settle(result: RemoteResult<LinearOrganization>): Promise<void>
}

function pending<T>(): { promise: Promise<T>; settle: (value: T) => Promise<void> } {
  let resolve = (_value: T): void => {}
  const promise = new Promise<T>((done) => { resolve = done })
  return { promise, settle: async (value) => { await act(async () => { resolve(value); await Promise.resolve() }) } }
}

function page(snapshot: WorkspaceSnapshot) {
  const workspaces = observable(snapshot)
  const reads: PendingRead[] = []
  const listIssues = vi.fn<IssuesPageInjected['listIssues']>((workspaceId, filter, signal) => new Promise((resolve) => {
    const settle = async (result: RemoteResult<IssueList>): Promise<void> => {
      await act(async () => { resolve(result); await Promise.resolve() })
    }
    reads.push({ workspaceId, filter, signal, settle })
  }))
  const linearReads: PendingRead<LinearIssueList>[] = []
  const listLinear = vi.fn<IssuesPageInjected['listLinear']>((filter, signal) => {
    const read = pending<RemoteResult<LinearIssueList>>()
    linearReads.push({ workspaceId: NEW, filter, signal, settle: read.settle })
    return read.promise
  })
  const connects: PendingConnect[] = []
  const connectLinear = vi.fn<IssuesPageInjected['connectLinear']>((apiKey, signal) => {
    const connect = pending<RemoteResult<LinearOrganization>>()
    connects.push({ apiKey, signal, settle: connect.settle })
    return connect.promise
  })
  const disconnect = pending<undefined>()
  const disconnectLinear = vi.fn<IssuesPageInjected['disconnectLinear']>(() => disconnect.promise)
  let finish = (): void => {}
  const start = vi.fn<IssuesPageInjected['start']>(() => new Promise((resolve) => { finish = resolve }))
  const openLink = vi.fn()
  render(<IssuesPage useWorkspaces={hook(workspaces)} listIssues={listIssues} listLinear={listLinear}
    connectLinear={connectLinear} disconnectLinear={disconnectLinear} start={start} openLink={openLink} t={t} />)
  const finishStart = async (): Promise<void> => {
    await act(async () => { finish(); await Promise.resolve() })
  }
  const finishDisconnect = async (): Promise<void> => { await disconnect.settle(undefined) }
  return { workspaces, reads, linearReads, connects, listIssues, disconnectLinear, start, openLink, finishStart, finishDisconnect }
}

const READY: WorkspaceSnapshot = {
  phase: 'ready', items: [view(OLD, 'old', '2026-01-01T00:00:00Z'), view(NEW, 'widgets', '2026-12-01T00:00:00Z')],
} as never

const list = (issues: readonly TaskIssue[], more = false): RemoteResult<IssueList> =>
  ({ ok: true, value: { repository: REPOSITORY, issues, more } })

const ORGANIZATION: LinearOrganization = { name: 'Acme', urlKey: 'acme', url: 'https://linear.app/acme' }

const linearIssue = (identifier: string, title: string, extra: Partial<LinearIssue> = {}): LinearIssue => ({
  id: `id-${identifier}`, identifier, title, url: `https://linear.app/acme/issue/${identifier.toLowerCase()}`, state: 'Todo',
  assignee: 'Octo', labels: ['Bug'], updatedAt: '2026-12-01T00:00:00Z', ...extra,
})

const linearList = (issues: readonly LinearIssue[], more = false): RemoteResult<LinearIssueList> =>
  ({ ok: true, value: { organization: ORGANIZATION, issues, more } })

const failed = (code: string, message = 'x') => ({ ok: false, error: { code, message, details: {} } }) as never

describe('IssuesPage', () => {
  it('asks for a Workspace when none exists', () => {
    const p = page({ phase: 'ready', items: [] } as never)
    expect(screen.getByText(zh['list.noWorkspace'])).toBeTruthy()
    expect(p.listIssues).not.toHaveBeenCalled()
  })

  it('lists the open issues of the most recent Workspace, with labels, authors, and the repository link', async () => {
    const p = page(READY)
    expect(screen.getByRole('status', { name: zh['list.loading'] })).toBeTruthy()
    expect(p.reads[0]).toMatchObject({ workspaceId: NEW, filter: 'open' })
    await p.reads[0]!.settle(list([issue(12, 'Fix login'), issue(9, 'Docs', { author: null, labels: [] })], true))

    const rows = within(screen.getByRole('list', { name: zh['list.label'] })).getAllByRole('listitem')
    expect(rows.map(row => row.textContent)).toEqual(['#12Fix loginbugocto 创建开工', '#9Docs开工'])
    expect(screen.getByText('只显示最新的 2 个议题')).toBeTruthy()
    fireEvent.click(screen.getByRole('link', { name: 'acme/widgets' }))
    expect(p.openLink).toHaveBeenLastCalledWith('https://github.com/acme/widgets')
    fireEvent.click(within(rows[0]!).getByRole('button', { name: zh['row.open'] }))
    expect(p.openLink).toHaveBeenLastCalledWith('https://github.com/acme/widgets/issues/12')
  })

  it('starts one issue at a time and frees the buttons when the start settles', async () => {
    const p = page(READY)
    await p.reads[0]!.settle(list([issue(12, 'Fix login'), issue(9, 'Docs')]))
    const [first, second] = screen.getAllByRole('button', { name: zh['row.start'] })
    fireEvent.click(first!)
    expect(p.start).toHaveBeenCalledWith(NEW, { kind: 'github', number: 12 })
    expect(screen.getAllByRole('listitem').map(row => within(row).getAllByRole('button').at(-1)!.hasAttribute('disabled'))).toEqual([true, true])
    expect(screen.getAllByRole('listitem')[0]!.querySelector('[aria-busy="true"]')).not.toBeNull()
    await p.finishStart()
    expect((second as HTMLButtonElement).disabled).toBe(false)
  })

  it('reads again for another filter or Workspace, cancelling the read it replaces, and keeps rows across a refresh', async () => {
    const p = page(READY)
    await p.reads[0]!.settle(list([issue(12, 'Fix login')]))
    fireEvent.click(screen.getByRole('button', { name: zh['filter.assigned'] }))
    expect(p.reads[1]).toMatchObject({ workspaceId: NEW, filter: 'assigned' })
    expect(screen.queryByRole('list')).toBeNull()
    await p.reads[1]!.settle(list([]))
    expect(screen.getByText(zh['list.emptyAssigned'])).toBeTruthy()

    const picker = screen.getByRole('button', { name: `${zh['workspace.label']}: widgets` })
    fireEvent.click(picker)
    fireEvent.keyDown(await screen.findByRole('menuitem', { name: /old/ }), { key: 'Escape' })
    expect(picker.getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(picker)
    fireEvent.click(await screen.findByRole('menuitem', { name: /old/ }))
    expect(p.reads[2]).toMatchObject({ workspaceId: OLD, filter: 'assigned' })
    fireEvent.click(screen.getByRole('button', { name: zh['filter.open'] }))
    expect(p.reads[2]!.signal.aborted).toBe(true)
    await p.reads[2]!.settle(list([issue(1, 'Stale')]))
    expect(screen.queryByText('Stale')).toBeNull()
    await p.reads[3]!.settle(list([issue(3, 'Old one')]))

    fireEvent.click(screen.getByRole('button', { name: zh.refresh }))
    expect(p.reads[4]).toMatchObject({ workspaceId: OLD, filter: 'open' })
    expect(screen.getByText('Old one')).toBeTruthy()
    await p.reads[4]!.settle(list([]))
    expect(screen.getByText(zh['list.empty'])).toBeTruthy()
  })

  it('shows a failed first read in place with Retry, and a failed refresh beside the rows it keeps', async () => {
    const p = page(READY)
    await p.reads[0]!.settle({ ok: false, error: { code: 'urjarvisTaskIntake/gh-unavailable', message: 'x', details: {} } } as never)
    expect(screen.getByRole('alert').textContent).toBe(zh['error.ghUnavailable'])
    fireEvent.click(screen.getByRole('button', { name: zh.retry }))
    await p.reads[1]!.settle(list([issue(12, 'Fix login')]))
    fireEvent.click(screen.getByRole('button', { name: zh.refresh }))
    await p.reads[2]!.settle({ ok: false, error: { code: 'urjarvisTaskIntake/read-failed', message: 'HTTP 502', details: {} } } as never)
    expect(screen.getByRole('alert').textContent).toBe('GitHub 没有返回议题：HTTP 502')
    expect(screen.getByText('Fix login')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: zh.retry }))
    expect(p.reads).toHaveLength(4)
  })

  it('waits for the Workspace list, then reads once it is ready', async () => {
    const p = page({ phase: 'loading', items: [] } as never)
    expect(screen.queryByText(zh['list.noWorkspace'])).toBeNull()
    act(() => { p.workspaces.set(READY) })
    expect(p.reads[0]).toMatchObject({ workspaceId: NEW })
  })
})

describe('IssuesPage with Linear', () => {
  async function linear() {
    const p = page(READY)
    await p.reads[0]!.settle(list([issue(12, 'Fix login')]))
    fireEvent.click(screen.getByRole('button', { name: zh['source.linear'] }))
    return p
  }

  it('lists the open Linear issues with state, assignee, and the organization link, and starts one by its ID', async () => {
    const p = await linear()
    expect(p.linearReads[0]).toMatchObject({ filter: 'open' })
    expect(screen.queryByText('Fix login')).toBeNull()
    await p.linearReads[0]!.settle(linearList([linearIssue('ENG-7', 'Tidy'), linearIssue('ENG-3', 'Docs', { state: '', assignee: null, labels: [] })], true))

    const rows = within(screen.getByRole('list', { name: zh['linear.list.label'] })).getAllByRole('listitem')
    expect(rows.map(row => row.textContent)).toEqual(['ENG-7TidyBugTodo负责人 Octo开工', 'ENG-3Docs开工'])
    expect(screen.getByText('只显示最近更新的 2 个任务')).toBeTruthy()
    fireEvent.click(screen.getByRole('link', { name: 'Acme' }))
    expect(p.openLink).toHaveBeenLastCalledWith('https://linear.app/acme')
    fireEvent.click(within(rows[0]!).getByRole('button', { name: zh['row.start'] }))
    expect(p.start).toHaveBeenCalledWith(NEW, { kind: 'linear', id: 'id-ENG-7', identifier: 'ENG-7' })

    fireEvent.click(screen.getByRole('button', { name: zh['filter.assigned'] }))
    expect(p.linearReads[1]).toMatchObject({ filter: 'assigned' })
    await p.linearReads[1]!.settle(linearList([]))
    expect(screen.getByText(zh['linear.list.emptyAssigned'])).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: zh['filter.open'] }))
    await p.linearReads[2]!.settle(linearList([]))
    expect(screen.getByText(zh['linear.list.empty'])).toBeTruthy()
  })

  it('asks for an API key when none is stored, keeps it until Linear accepts it, then reads the list', async () => {
    const p = await linear()
    await p.linearReads[0]!.settle(failed('urjarvisTaskIntake/linear-not-connected'))
    expect(screen.getByRole('heading', { name: zh['linear.connect.title'] })).toBeTruthy()
    expect(screen.queryByRole('group', { name: zh['filter.label'] })).toBeNull()
    expect(screen.queryByRole('alert')).toBeNull()
    const submit = screen.getByRole('button', { name: zh['linear.connect.submit'] })
    expect((submit as HTMLButtonElement).disabled).toBe(true)
    fireEvent.click(screen.getByRole('link', { name: zh['linear.connect.create'] }))
    expect(p.openLink).toHaveBeenLastCalledWith('https://linear.app/settings/account/security')

    const field = screen.getByLabelText(zh['linear.connect.field'])
    expect(field.getAttribute('type')).toBe('password')
    fireEvent.change(field, { target: { value: 'lin_api_bad' } })
    fireEvent.click(submit)
    expect(p.connects[0]!.apiKey).toBe('lin_api_bad')
    expect((field as HTMLInputElement).disabled).toBe(true)
    await p.connects[0]!.settle(failed('urjarvisTaskIntake/linear-unauthorized'))
    expect(screen.getByRole('alert').textContent).toBe(zh['error.linearUnauthorized'])
    expect((field as HTMLInputElement).value).toBe('lin_api_bad')

    fireEvent.change(field, { target: { value: 'lin_api_good' } })
    fireEvent.submit(field.closest('form')!)
    expect(screen.queryByRole('alert')).toBeNull()
    await p.connects[1]!.settle({ ok: true, value: ORGANIZATION })
    expect(p.linearReads[1]).toMatchObject({ filter: 'open' })
    await p.linearReads[1]!.settle(linearList([linearIssue('ENG-7', 'Tidy')]))
    expect(screen.getByText('Tidy')).toBeTruthy()
  })

  it('shows why a stored key stopped working above the connect form', async () => {
    const p = await linear()
    await p.linearReads[0]!.settle(failed('urjarvisTaskIntake/linear-unauthorized'))
    expect(screen.getByRole('alert').textContent).toBe(zh['error.linearUnauthorized'])
    expect(screen.getByLabelText(zh['linear.connect.field'])).toBeTruthy()
  })

  it('drops a connect that settles after the form is gone', async () => {
    const p = await linear()
    await p.linearReads[0]!.settle(failed('urjarvisTaskIntake/linear-not-connected'))
    fireEvent.change(screen.getByLabelText(zh['linear.connect.field']), { target: { value: 'lin_api_key' } })
    fireEvent.click(screen.getByRole('button', { name: zh['linear.connect.submit'] }))
    fireEvent.click(screen.getByRole('button', { name: zh['source.github'] }))
    expect(p.connects[0]!.signal.aborted).toBe(true)
    await p.connects[0]!.settle({ ok: true, value: ORGANIZATION })
    expect(p.linearReads).toHaveLength(1)
  })

  it('shows other Linear failures in place with Retry', async () => {
    const p = await linear()
    await p.linearReads[0]!.settle(failed('urjarvisTaskIntake/linear-failed', 'HTTP 502'))
    expect(screen.getByRole('alert').textContent).toBe('Linear 没有返回任务：HTTP 502')
    expect(screen.queryByLabelText(zh['linear.connect.field'])).toBeNull()
  })

  it('disconnects, then reads again and asks for a key', async () => {
    const p = await linear()
    await p.linearReads[0]!.settle(linearList([linearIssue('ENG-7', 'Tidy')]))
    const disconnect = screen.getByRole('button', { name: zh['linear.disconnect'] })
    fireEvent.click(disconnect)
    expect(p.disconnectLinear).toHaveBeenCalled()
    expect((disconnect as HTMLButtonElement).disabled).toBe(true)
    await p.finishDisconnect()
    expect(p.linearReads).toHaveLength(2)
    await p.linearReads[1]!.settle(failed('urjarvisTaskIntake/linear-not-connected'))
    expect(screen.getByLabelText(zh['linear.connect.field'])).toBeTruthy()
  })
})

describe('TaskIntakeToast and IssuesNavIcon', () => {
  it('renders the current notice by tone and nothing without one', () => {
    const notices = createNotices()
    const { container } = render(<TaskIntakeToast useNotice={hook(notices.hooks.notice)} dismiss={notices.dismiss} t={t} />)
    expect(container.textContent).toBe('')
    act(() => { notices.report('start.done', 'success', { task: '#12', branch: 'fix-login' }) })
    expect(screen.getByText('#12 已准备好，发送消息后会在新分支 fix-login 上开工')).toBeTruthy()
    act(() => { notices.report('start.failed', 'failure', { message: 'no' }) })
    expect(screen.getByText('没能开工：no')).toBeTruthy()
    cleanup()
    const owner = { size: 16, active: false }
    expect(render(<IssuesNavIcon {...owner as PropsRuntime<'sidebar.panellist'>} />).container.querySelector('svg')?.getAttribute('width')).toBe('16')
  })
})
