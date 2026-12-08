// @vitest-environment jsdom
/** The changes view's draft button, the draft actions it runs, the input text they write, and their notices. */
import { useSyncExternalStore } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { RemoteResult } from '@deepseek-ai/dsh-typert-protocol'
import { brandString } from '@deepseek-ai/dsh-brand'
import { makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import { changeRequestDraftText, commitDraftText, draftRunner, type DraftInput, type DraftRemote, type DraftRunner } from '../src/client/draft-actions.ts'
import { DraftTools } from '../src/client/DraftTools.tsx'
import { zh } from '../src/client/locales.ts'
import type { ChangeRequestDraft, CommitDraft } from '../src/types.ts'

afterEach(() => { cleanup() })

const t = makeTranslate(zh)
const S1 = brandString<SessionId>('session-1')
const S2 = brandString<SessionId>('session-2')
const MODEL = { provider: 'deepseek', model: 'deepseek-v4' }
const COMMIT: CommitDraft = { kind: 'commit', scope: 'staged', message: 'Add the parser\n\nParse once.', model: MODEL }
const CHANGE_REQUEST: ChangeRequestDraft = {
  kind: 'change-request', base: 'origin/main', title: 'Add the parser', body: '## Problem\nNo parser.', draft: false, branch: 'feature',
  commits: 2, model: MODEL,
}

function ok<T>(value: T): Promise<RemoteResult<T>> {
  return Promise.resolve({ ok: true, value })
}

function refused(code: string, message: string): Promise<RemoteResult<never>> {
  return Promise.resolve({ ok: false, error: { code, message, details: {} } } as never)
}

/** A draft runner over an input that is empty until a test types into it. */
function setup(remote: Partial<DraftRemote> = {}, options: { copies?: boolean; open?: boolean } = {}) {
  let draft = ''
  const fill = vi.fn((text: string) => { draft = text })
  const field: DraftInput = { ready: () => draft.trim() === '', fill }
  const input = vi.fn((_sessionId: SessionId) => options.open === false ? undefined : field)
  const copy = vi.fn((_text: string) => Promise.resolve(options.copies !== false))
  const report = vi.fn()
  const runner = draftRunner({
    remote: { commitDraft: () => ok(COMMIT), changeRequestDraft: () => ok(CHANGE_REQUEST), ...remote },
    input, copy, notices: { report }, t,
  })
  return { runner, fill, input, copy, report, type: (text: string) => { draft = text } }
}

describe('draft input text', () => {
  it('writes a commit message after what to commit', () => {
    expect(commitDraftText(COMMIT, t)).toBe('用下面的提交说明提交已暂存的变更，不要暂存别的改动：\n\nAdd the parser\n\nParse once.')
    expect(commitDraftText({ ...COMMIT, scope: 'uncommitted' }, t))
      .toBe('暂存全部未提交的变更（包括未跟踪的文件），再用下面的提交说明提交：\n\nAdd the parser\n\nParse once.')
  })

  it('writes a change request after what to push, with its base, draft state, and title', () => {
    expect(changeRequestDraftText(CHANGE_REQUEST, t)).toBe([
      '推送分支 feature，然后用下面的内容创建变更请求：', '', '目标分支：origin/main', '直接创建为待评审（不是草稿）', '标题：Add the parser', '描述：', '',
      '## Problem\nNo parser.',
    ].join('\n'))
    expect(changeRequestDraftText({ ...CHANGE_REQUEST, branch: null, draft: true }, t).split('\n').slice(0, 4)).toEqual([
      '当前不在任何分支上：先为当前提交建一个分支并推送，然后用下面的内容创建变更请求：', '', '目标分支：origin/main', '创建为草稿',
    ])
  })
})

describe('draftRunner', () => {
  it('writes a commit draft into the empty input and names the model that drafted it', async () => {
    const commitDraft = vi.fn(() => ok(COMMIT))
    const { runner, fill, input, report } = setup({ commitDraft })
    await runner.run('commit', S1)
    expect(commitDraft).toHaveBeenCalledWith(S1)
    expect(input).toHaveBeenCalledWith(S1)
    expect(fill).toHaveBeenCalledWith(commitDraftText(COMMIT, t))
    expect(report).toHaveBeenCalledWith('toast.commitDrafted', 'success', { model: 'deepseek-v4' })
  })

  it('writes a change request draft into the empty input', async () => {
    const changeRequestDraft = vi.fn(() => ok(CHANGE_REQUEST))
    const { runner, fill, report } = setup({ changeRequestDraft })
    await runner.run('change-request', S1)
    expect(changeRequestDraft).toHaveBeenCalledWith(S1)
    expect(fill).toHaveBeenCalledWith(changeRequestDraftText(CHANGE_REQUEST, t))
    expect(report).toHaveBeenCalledWith('toast.changeRequestDrafted', 'success', { model: 'deepseek-v4' })
  })

  it('reports nothing to draft without touching the input', async () => {
    const { runner, fill, report } = setup({ commitDraft: () => ok({ kind: 'nothing' }), changeRequestDraft: () => ok({ kind: 'nothing' }) })
    await runner.run('commit', S1)
    await runner.run('change-request', S1)
    expect(fill).not.toHaveBeenCalled()
    expect(report.mock.calls).toEqual([['toast.nothingToCommit', 'success'], ['toast.noCommits', 'success']])
  })

  it.each([
    ['urjarvisReviewLoop/no-model', 'toast.noModel'],
    ['forgePanel/not-a-checkout', 'toast.notCheckout'],
    ['forgePanel/no-fork-point', 'toast.noForkPoint'],
    ['forgePanel/diff-too-large', 'toast.diffTooLarge'],
  ])('reports %s as %s', async (code, key) => {
    const { runner, fill, report } = setup({ commitDraft: () => refused(code, 'refused') })
    await runner.run('commit', S1)
    expect(fill).not.toHaveBeenCalled()
    expect(report).toHaveBeenCalledWith(key, 'failure')
  })

  it('reports any other failure with its reason', async () => {
    const { runner, report } = setup({ changeRequestDraft: () => refused('urjarvisReviewLoop/draft-failed', 'The model did not finish within 120000 ms') })
    await runner.run('change-request', S1)
    expect(report).toHaveBeenCalledWith('toast.draftFailed', 'failure', { message: 'The model did not finish within 120000 ms' })
  })

  it('asks for no draft while the input holds text or the conversation is not open', async () => {
    const commitDraft = vi.fn(() => ok(COMMIT))
    const typed = setup({ commitDraft })
    typed.type('my own words')
    await typed.runner.run('commit', S1)
    const closed = setup({ commitDraft }, { open: false })
    await closed.runner.run('commit', S1)
    expect(commitDraft).not.toHaveBeenCalled()
    expect(typed.report).toHaveBeenCalledWith('toast.inputNotEmpty', 'failure')
    expect(closed.report).toHaveBeenCalledWith('toast.inputNotEmpty', 'failure')
  })

  it('copies the draft when the user typed while the model drafted, and says when the clipboard refuses it', async () => {
    const release = Promise.withResolvers<RemoteResult<CommitDraft>>()
    const copied = setup({ commitDraft: () => release.promise })
    const running = copied.runner.run('commit', S1)
    copied.type('typed meanwhile')
    release.resolve({ ok: true, value: COMMIT })
    await running
    expect(copied.fill).not.toHaveBeenCalled()
    expect(copied.copy).toHaveBeenCalledWith(commitDraftText(COMMIT, t))
    expect(copied.report).toHaveBeenCalledWith('toast.draftCopied', 'failure')

    const refusing = setup({}, { copies: false })
    refusing.input.mockReturnValueOnce({ ready: () => true, fill: vi.fn() }).mockReturnValueOnce(undefined)
    await refusing.runner.run('change-request', S1)
    expect(refusing.copy).toHaveBeenCalledWith(changeRequestDraftText(CHANGE_REQUEST, t))
    expect(refusing.report).toHaveBeenCalledWith('toast.inputNotEmpty', 'failure')
  })

  it('publishes the Sessions with a request running and ignores a second request of one of them', async () => {
    const release = Promise.withResolvers<RemoteResult<CommitDraft>>()
    const commitDraft = vi.fn((_sessionId: SessionId) => release.promise)
    const { runner } = setup({ commitDraft })
    const { pending } = runner.hooks
    const seen: SessionId[][] = []
    const stop = pending.subscribe(() => { seen.push([...pending.getSnapshot()]) })

    const first = runner.run('commit', S1)
    const second = runner.run('commit', S2)
    await runner.run('change-request', S1)
    expect(commitDraft.mock.calls).toEqual([[S1], [S2]])
    expect([...pending.getSnapshot()]).toEqual([S1, S2])
    release.resolve({ ok: true, value: { kind: 'nothing' } })
    await Promise.all([first, second])
    expect(pending.getSnapshot().size).toBe(0)
    stop()
    await runner.run('commit', S1)
    expect(seen).toEqual([[S1], [S1, S2], [S2], []])
  })

  it('clears a Session\'s request when the Remote call fails to settle', async () => {
    const { runner } = setup({ commitDraft: () => Promise.reject(new Error('the connection closed')) })
    await expect(runner.run('commit', S1)).rejects.toThrow('the connection closed')
    expect(runner.hooks.pending.getSnapshot().size).toBe(0)
  })
})

/** The button's `usePending` over a runner's pending Sessions. */
function pendingHook(runner: Pick<DraftRunner, 'hooks'>) {
  const { pending } = runner.hooks
  const subscribe = (listener: () => void): (() => void) => pending.subscribe(listener)
  const snapshot = (): ReadonlySet<SessionId> => pending.getSnapshot()
  return <T,>(select: (sessions: ReadonlySet<SessionId>) => T): T => select(useSyncExternalStore(subscribe, snapshot))
}

/** A runner whose requests settle when the test releases them. */
function heldRunner() {
  const release = Promise.withResolvers<RemoteResult<CommitDraft>>()
  const { runner } = setup({ commitDraft: () => release.promise, changeRequestDraft: () => release.promise as never })
  const run = vi.fn(runner.run)
  return { runner, run, release }
}

describe('DraftTools', () => {
  it('draws nothing for the view of a change request', () => {
    const { runner, run } = heldRunner()
    const { container } = render(
      <DraftTools target={{ sessionId: S1, source: { kind: 'change', url: 'https://github.com/octo/demo/pull/7' } }} form="bar" close={vi.fn()} run={run} usePending={pendingHook(runner)} t={t} />,
    )
    expect(container.innerHTML).toBe('')
  })

  it('offers both drafts from the toolbar tool and runs the chosen one, disabled until it settles', async () => {
    const { runner, run, release } = heldRunner()
    const close = vi.fn()
    render(<DraftTools target={{ sessionId: S1, source: { kind: 'local' } }} form="bar" close={close} run={run} usePending={pendingHook(runner)} t={t} />)
    const button = screen.getByRole('button', { name: '用当前模型起草' })
    expect(button.getAttribute('aria-haspopup')).toBe('menu')
    expect(button.getAttribute('aria-expanded')).toBe('false')

    fireEvent.click(button)
    expect(button.getAttribute('aria-expanded')).toBe('true')
    expect(screen.getAllByRole('menuitem').map(item => item.textContent)).toEqual(['起草提交说明', '起草变更请求'])
    fireEvent.click(screen.getByRole('menuitem', { name: '起草提交说明' }))

    expect(run).toHaveBeenCalledWith('commit', S1)
    expect(close).toHaveBeenCalledOnce()
    expect(screen.queryByRole('menuitem')).toBeNull()
    expect((button as HTMLButtonElement).disabled).toBe(true)
    expect(button.getAttribute('aria-busy')).toBe('true')
    await act(async () => { release.resolve({ ok: true, value: { kind: 'nothing' } }); await run.mock.results[0]?.value })
    expect((button as HTMLButtonElement).disabled).toBe(false)
    expect(button.getAttribute('aria-busy')).toBe('false')
  })

  it('closes the tool\'s menu on Escape without drafting', () => {
    const { runner, run } = heldRunner()
    render(<DraftTools target={{ sessionId: S1, source: { kind: 'local' } }} form="bar" close={vi.fn()} run={run} usePending={pendingHook(runner)} t={t} />)
    const button = screen.getByRole('button', { name: '用当前模型起草' })
    fireEvent.click(button)
    fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' })
    expect(screen.queryByRole('menuitem')).toBeNull()
    expect(run).not.toHaveBeenCalled()
  })

  it('draws one More menu row per draft, which closes the menu and drafts, disabled while one runs', async () => {
    const { runner, run, release } = heldRunner()
    const close = vi.fn()
    render(<DraftTools target={{ sessionId: S1, source: { kind: 'local' } }} form="menu" close={close} run={run} usePending={pendingHook(runner)} t={t} />)
    const rows = screen.getAllByRole('menuitem')
    expect(rows.map(row => row.textContent)).toEqual(['起草提交说明', '起草变更请求'])
    expect(rows.every(row => row.querySelector('svg') === null)).toBe(true)

    fireEvent.click(screen.getByRole('menuitem', { name: '起草变更请求' }))
    expect(close).toHaveBeenCalledOnce()
    expect(run).toHaveBeenCalledWith('change-request', S1)
    expect(screen.getAllByRole('menuitem').every(row => (row as HTMLButtonElement).disabled)).toBe(true)
    await act(async () => { release.resolve({ ok: true, value: { kind: 'nothing' } }); await run.mock.results[0]?.value })
    expect(screen.getAllByRole('menuitem').some(row => (row as HTMLButtonElement).disabled)).toBe(false)
  })
})
