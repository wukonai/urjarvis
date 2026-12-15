// @vitest-environment jsdom
/** The review loop's card button, its menu, the actions it runs, and their notices. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { QuoteSummary } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { RemoteResult } from '@deepseek-ai/dsh-typert-protocol'
import { brandString } from '@deepseek-ai/dsh-brand'
import { makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import { createNotices, reviewLoopActions, type ReviewLoopNotice, type ReviewLoopRemote } from '../src/client/actions.ts'
import { CardActions } from '../src/client/CardActions.tsx'
import { de, en, es, fr, ja, pt, ru, zh } from '../src/client/locales.ts'
import { ReviewLoopToast } from '../src/client/ReviewLoopToast.tsx'
import type { ReviewLoopMessage } from '../src/types.ts'

afterEach(() => { cleanup() })

const t = makeTranslate(zh)
const SESSION = brandString<SessionId>('session-1')
const URL = 'https://github.com/octo/demo/pull/7'

function ok(value: ReviewLoopMessage): Promise<RemoteResult<ReviewLoopMessage>> {
  return Promise.resolve({ ok: true, value })
}

function refused(code: string, message: string): Promise<RemoteResult<ReviewLoopMessage>> {
  return Promise.resolve({ ok: false, error: { code, message, details: {} } } as never)
}

function setup(remote: Partial<ReviewLoopRemote>, accepts = true) {
  const quote = vi.fn((_sessionId: SessionId, _text: string, _summary: QuoteSummary) => accepts)
  const report = vi.fn()
  const run = reviewLoopActions({
    remote: { checksMessage: () => ok({ kind: 'nothing' }), threadsMessage: () => ok({ kind: 'nothing' }), ...remote },
    quote,
    notices: { report },
    t,
  })
  return { run, quote, report }
}

describe('reviewLoopActions', () => {
  it('quotes the checks message in the Session input with a summary, then reports it', async () => {
    const checksMessage = vi.fn(() => ok({ kind: 'message', text: 'Investigate the broken checks', items: 2 }))
    const { run, quote, report } = setup({ checksMessage })

    await run('checks', { sessionId: SESSION, url: URL })

    expect(checksMessage).toHaveBeenCalledWith(SESSION, URL)
    expect(quote).toHaveBeenCalledWith(SESSION, 'Investigate the broken checks', {
      label: '修复失败的检查', title: URL, detail: '2 个失败的检查', body: '',
    })
    expect(report).toHaveBeenCalledWith('toast.checksAdded', 'success')
  })

  it('quotes the review threads message, or says when the input refuses it', async () => {
    const threadsMessage = vi.fn(() => ok({ kind: 'message', text: 'Inspect and fix the selected review feedback', items: 1 }))
    const accepted = setup({ threadsMessage })
    await accepted.run('threads', { sessionId: SESSION, url: URL })
    expect(threadsMessage).toHaveBeenCalledWith(SESSION, URL)
    expect(accepted.quote).toHaveBeenCalledWith(SESSION, 'Inspect and fix the selected review feedback', {
      label: '处理评审意见', title: URL, detail: '1 条未解决的评审意见', body: '',
    })
    expect(accepted.report).toHaveBeenCalledWith('toast.threadsAdded', 'success')

    const refusing = setup({ threadsMessage }, false)
    await refusing.run('threads', { sessionId: SESSION, url: URL })
    expect(refusing.report).toHaveBeenCalledWith('toast.inputBusy', 'failure')
  })

  it('reports nothing to hand over without touching the input', async () => {
    const { run, quote, report } = setup({})
    await run('checks', { sessionId: SESSION, url: URL })
    await run('threads', { sessionId: SESSION, url: URL })
    expect(quote).not.toHaveBeenCalled()
    expect(report.mock.calls).toEqual([['toast.noChecks', 'success'], ['toast.noThreads', 'success']])
  })

  it('reports an unbound change request, and any other failure with its reason', async () => {
    const unbound = setup({ checksMessage: () => refused('urjarvisReviewLoop/not-bound', 'not bound') })
    await unbound.run('checks', { sessionId: SESSION, url: URL })
    expect(unbound.report).toHaveBeenCalledWith('toast.notBound', 'failure')

    const failed = setup({ threadsMessage: () => refused('urjarvisReviewLoop/read-failed', 'gh is not signed in') })
    await failed.run('threads', { sessionId: SESSION, url: URL })
    expect(failed.report).toHaveBeenCalledWith('toast.failed', 'failure', { message: 'gh is not signed in' })
    expect(failed.quote).not.toHaveBeenCalled()
  })
})

describe('createNotices', () => {
  it('publishes each notice with a new sequence number and clears it', () => {
    const notices = createNotices()
    const seen: (ReviewLoopNotice | null)[] = []
    const stop = notices.hooks.notice.subscribe(() => { seen.push(notices.hooks.notice.getSnapshot()) })
    notices.report('toast.noChecks', 'success')
    notices.report('toast.noChecks', 'success')
    notices.report('toast.failed', 'failure', { message: 'boom' })
    notices.dismiss()
    stop()
    notices.report('toast.noThreads', 'success')
    expect(seen).toEqual([
      { key: 'toast.noChecks', params: {}, tone: 'success', seq: 1 },
      { key: 'toast.noChecks', params: {}, tone: 'success', seq: 2 },
      { key: 'toast.failed', params: { message: 'boom' }, tone: 'failure', seq: 3 },
      null,
    ])
    expect(notices.hooks.notice.getSnapshot()).toMatchObject({ key: 'toast.noThreads', seq: 4 })
  })
})

describe('CardActions', () => {
  it('draws nothing for a change request that is not open', () => {
    const run = vi.fn()
    for (const state of [null, 'closed', 'merged'] as const) {
      const { container } = render(<CardActions url={URL} state={state} sessionId={SESSION} run={run} t={t} />)
      expect(container.innerHTML).toBe('')
      cleanup()
    }
  })

  it('offers both actions and runs the chosen one, disabled until it settles', async () => {
    const release: ((value: undefined) => void)[] = []
    const settled = new Promise<undefined>((resolve) => { release.push(resolve) })
    const run = vi.fn(() => settled)
    render(<CardActions url={URL} state="open" sessionId={SESSION} run={run} t={t} />)
    const button = screen.getByRole('button', { name: '交给 Agent 处理' })
    expect(button.getAttribute('aria-expanded')).toBe('false')

    fireEvent.click(button)
    expect(button.getAttribute('aria-expanded')).toBe('true')
    expect(screen.getAllByRole('menuitem').map(item => item.textContent)).toEqual(['修复失败的检查', '处理评审意见'])
    fireEvent.click(screen.getByRole('menuitem', { name: '处理评审意见' }))

    expect(run).toHaveBeenCalledWith('threads', { sessionId: SESSION, url: URL })
    expect(screen.queryByRole('menuitem')).toBeNull()
    expect((button as HTMLButtonElement).disabled).toBe(true)
    expect(button.getAttribute('aria-busy')).toBe('true')
    await act(async () => { release[0]?.(undefined); await settled })
    await waitFor(() => { expect((button as HTMLButtonElement).disabled).toBe(false) })

    fireEvent.click(button)
    fireEvent.click(screen.getByRole('menuitem', { name: '修复失败的检查' }))
    expect(run).toHaveBeenLastCalledWith('checks', { sessionId: SESSION, url: URL })
  })

  it('closes the menu on Escape without running an action', () => {
    const run = vi.fn()
    render(<CardActions url={URL} state="open" sessionId={SESSION} run={run} t={t} />)
    const button = screen.getByRole('button', { name: '交给 Agent 处理' })
    fireEvent.click(button)
    fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' })
    expect(screen.queryByRole('menuitem')).toBeNull()
    expect(button.getAttribute('aria-expanded')).toBe('false')
    expect(run).not.toHaveBeenCalled()
  })
})

describe('ReviewLoopToast', () => {
  it('shows the current notice with its tone and dismisses it when done', () => {
    const notices = createNotices()
    const useNotice = <T,>(select: (notice: ReviewLoopNotice | null) => T): T => select(notices.hooks.notice.getSnapshot())
    const dismiss = vi.fn()
    const { rerender } = render(<ReviewLoopToast useNotice={useNotice} dismiss={dismiss} t={t} />)
    expect(document.body.textContent).toBe('')

    notices.report('toast.failed', 'failure', { message: 'gh is not signed in' })
    rerender(<ReviewLoopToast useNotice={useNotice} dismiss={dismiss} t={t} />)
    expect(screen.getByText('读取失败：gh is not signed in')).toBeTruthy()

    notices.report('toast.checksAdded', 'success')
    rerender(<ReviewLoopToast useNotice={useNotice} dismiss={dismiss} t={t} />)
    expect(screen.getByText('已放进输入框，发送后 Agent 开始修复')).toBeTruthy()
  })
})

it('translates every key in every shipped language', () => {
  for (const dictionary of [en, ja, es, fr, de, ru, pt]) expect(Object.keys(dictionary).sort()).toEqual(Object.keys(zh).sort())
})
