/** The Issues page's actions outside its view: the failure copy, the notice store, and the start action. */

import { describe, expect, it, vi } from 'vitest'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { RemoteFailure, RemoteResult } from '@deepseek-ai/dsh-typert-protocol'
import type { WorkspaceId } from '@deepseek-ai/dsh-workspace/types'
import { createNotices, listFailure, needsLinearKey, startAction, startFailure, taskName } from '../src/client/actions.ts'
import type { StartDeps, StartTarget } from '../src/client/actions.ts'
import type { StartedIssue, StartedLinearIssue } from '../src/types.ts'

const W = brandString<WorkspaceId>('w1')
const S = brandString<SessionId>('blank')
const failure = (code: string, message = 'host words'): RemoteFailure => ({ code, message, details: {} }) as never
const STARTED: StartedIssue = {
  issue: { number: 12, title: 'Fix login', url: 'https://github.com/acme/widgets/issues/12' },
  branch: 'fix-login', base: 'refs/remotes/origin/main', prompt: 'Complete https://github.com/acme/widgets/issues/12',
}
const LINEAR_STARTED: StartedLinearIssue = {
  issue: { identifier: 'ENG-7', title: 'Tidy', url: 'https://linear.app/acme/issue/eng-7' },
  branch: 'octo/eng-7-tidy', base: null, prompt: 'Linked Linear issue: ENG-7\nhttps://linear.app/acme/issue/eng-7',
}
const ISSUE_12: StartTarget = { kind: 'github', number: 12 }
const ENG_7: StartTarget = { kind: 'linear', id: 'lin-7', identifier: 'ENG-7' }

describe('listFailure', () => {
  it.each([
    ['urjarvisTaskIntake/no-checkout', { key: 'error.noCheckout', params: {} }],
    ['urjarvisTaskIntake/no-repository', { key: 'error.noRepository', params: { message: 'host words' } }],
    ['urjarvisTaskIntake/gh-unavailable', { key: 'error.ghUnavailable', params: {} }],
    ['urjarvisTaskIntake/read-failed', { key: 'error.readFailed', params: { message: 'host words' } }],
    ['urjarvisTaskIntake/linear-unauthorized', { key: 'error.linearUnauthorized', params: {} }],
    ['urjarvisTaskIntake/linear-failed', { key: 'error.linearFailed', params: { message: 'host words' } }],
    ['urjarvisTaskIntake/linear-invalid-key', { key: 'error.linearInvalidKey', params: {} }],
    ['urjarvisTaskIntake/linear-store-unavailable', { key: 'error.linearStore', params: { message: 'host words' } }],
    ['gateway/internal', { key: 'error.failed', params: { message: 'host words' } }],
  ])('names %s', (code, copy) => {
    expect(listFailure(failure(code))).toEqual(copy)
  })
})

describe('needsLinearKey', () => {
  it('asks for a key when none is stored or Linear refused it', () => {
    expect(['urjarvisTaskIntake/linear-not-connected', 'urjarvisTaskIntake/linear-unauthorized', 'urjarvisTaskIntake/linear-failed']
      .map(code => needsLinearKey(failure(code)))).toEqual([true, true, false])
  })
})

describe('startFailure', () => {
  it.each([
    ['urjarvisTaskIntake/not-an-issue', { key: 'start.notAnIssue', params: { task: '#7' } }],
    ['urjarvisTaskIntake/branch-taken', { key: 'start.branchTaken', params: { task: '#7' } }],
    ['urjarvisTaskIntake/linear-missing', { key: 'start.linearMissing', params: { task: '#7' } }],
    ['urjarvisTaskIntake/linear-not-connected', { key: 'error.failed', params: { message: 'host words' } }],
    ['urjarvisTaskIntake/linear-unauthorized', { key: 'error.linearUnauthorized', params: {} }],
    ['urjarvisTaskIntake/linear-failed', { key: 'error.linearFailed', params: { message: 'host words' } }],
    ['forgePanel/session-busy', { key: 'start.sessionBusy', params: {} }],
    ['urjarvisTaskIntake/gh-unavailable', { key: 'error.ghUnavailable', params: {} }],
    ['urjarvisTaskIntake/read-failed', { key: 'error.readFailed', params: { message: 'host words' } }],
    ['urjarvisTaskIntake/no-checkout', { key: 'error.noCheckout', params: {} }],
    ['urjarvisTaskIntake/no-repository', { key: 'error.noRepository', params: { message: 'host words' } }],
    ['forgePanel/session-started', { key: 'start.failed', params: { message: 'host words' } }],
  ])('names %s', (code, copy) => {
    expect(startFailure(failure(code), { kind: 'github', number: 7 })).toEqual(copy)
  })

  it('names a Linear issue by its identifier', () => {
    expect(taskName(ENG_7)).toBe('ENG-7')
    expect(startFailure(failure('urjarvisTaskIntake/branch-taken'), ENG_7)).toEqual({ key: 'start.branchTaken', params: { task: 'ENG-7' } })
  })
})

describe('createNotices', () => {
  it('publishes the latest notice to subscribers until one unsubscribes or it is dismissed', () => {
    const notices = createNotices()
    const listener = vi.fn()
    const stop = notices.hooks.notice.subscribe(listener)
    notices.report('start.done', 'success', { task: '#1', branch: 'b' })
    notices.report('start.failed', 'failure')
    expect(notices.hooks.notice.getSnapshot()).toEqual({ key: 'start.failed', params: {}, tone: 'failure', seq: 2 })
    stop()
    notices.dismiss()
    expect(listener).toHaveBeenCalledTimes(2)
    expect(notices.hooks.notice.getSnapshot()).toBeNull()
  })
})

describe('startAction', () => {
  const linearStarted = async (): Promise<RemoteResult<StartedLinearIssue>> => await Promise.resolve({ ok: true, value: LINEAR_STARTED })

  function deps(start: () => Promise<RemoteResult<StartedIssue>>, linearStart = linearStarted) {
    const report = vi.fn()
    const value = {
      remote: { start: vi.fn(start), linearStart: vi.fn(linearStart) },
      connect: vi.fn(async () => await Promise.resolve(S)),
      open: vi.fn(async () => {}),
      notices: { report },
    } satisfies StartDeps
    return value
  }

  it('prepares the Workspace\'s new Session, opens it with the message, and reports the branch', async () => {
    const d = deps(async () => await Promise.resolve({ ok: true, value: STARTED }))
    await startAction(d)(W, ISSUE_12)
    expect(d.connect).toHaveBeenCalledWith(W)
    expect(d.remote.start).toHaveBeenCalledWith(S, 12)
    expect(d.open).toHaveBeenCalledWith(S, STARTED.prompt)
    expect(d.notices.report).toHaveBeenCalledWith('start.done', 'success', { task: '#12', branch: 'fix-login' })
  })

  it('prepares the Session for a Linear issue by its ID and names it by its identifier', async () => {
    const d = deps(async () => await Promise.resolve({ ok: true, value: STARTED }))
    await startAction(d)(W, ENG_7)
    expect(d.remote.start).not.toHaveBeenCalled()
    expect(d.remote.linearStart).toHaveBeenCalledWith(S, 'lin-7')
    expect(d.open).toHaveBeenCalledWith(S, LINEAR_STARTED.prompt)
    expect(d.notices.report).toHaveBeenCalledWith('start.done', 'success', { task: 'ENG-7', branch: 'octo/eng-7-tidy' })
  })

  it('reports a refused start and leaves the Session closed', async () => {
    const d = deps(async () => await Promise.resolve({ ok: false, error: failure('urjarvisTaskIntake/branch-taken') }))
    await startAction(d)(W, ISSUE_12)
    expect(d.open).not.toHaveBeenCalled()
    expect(d.notices.report).toHaveBeenCalledWith('start.branchTaken', 'failure', { task: '#12' })
  })

  it('reports a Session that cannot be created or opened', async () => {
    const d = deps(async () => await Promise.resolve({ ok: true, value: STARTED }))
    d.connect.mockRejectedValueOnce(new Error('no blank'))
    await startAction(d)(W, ISSUE_12)
    expect(d.remote.start).not.toHaveBeenCalled()
    expect(d.notices.report).toHaveBeenLastCalledWith('start.failed', 'failure', { message: 'no blank' })
    d.open.mockRejectedValueOnce('closed')
    await startAction(d)(W, ISSUE_12)
    expect(d.notices.report).toHaveBeenLastCalledWith('start.failed', 'failure', { message: 'closed' })
  })
})
