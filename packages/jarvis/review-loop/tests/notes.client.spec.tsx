// @vitest-environment jsdom
/**
 * The review notes in the changes view: the note actions and their copy, the annotation source, the comment form's Save
 * note button, the note card, and the notes tool.
 */
import { useRef, useSyncExternalStore } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import type { HostObservable } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { ChangesTarget } from '@deepseek-ai/dsh-experimental-client-ui-forge/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { RemoteResult } from '@deepseek-ai/dsh-typert-protocol'
import { brandString } from '@deepseek-ai/dsh-brand'
import { makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import { zh } from '../src/client/locales.ts'
import { noteActions, notesSource, NOTES_SOURCE, type NotesRemote } from '../src/client/note-actions.ts'
import { NoteButton } from '../src/client/NoteButton.tsx'
import { NoteCard, type NoteCardProps } from '../src/client/NoteCard.tsx'
import { NotesTools } from '../src/client/NotesTools.tsx'
import type { NotesSent, ReviewNote, ReviewNoteId } from '../src/types.ts'

afterEach(() => { cleanup() })

const t = makeTranslate(zh)
const S1 = brandString<SessionId>('session-1')
const LOCAL: ChangesTarget = { sessionId: S1, source: { kind: 'local' } }
const CHANGE: ChangesTarget = { sessionId: S1, source: { kind: 'change', url: 'https://github.com/octo/demo/pull/7' } }
const A = brandString<ReviewNoteId>('a')
const B = brandString<ReviewNoteId>('b')

const note = (id: ReviewNoteId, state: ReviewNote['state'], lines: readonly [number, number] = [4, 4], path = 'src/app.ts'): ReviewNote =>
  ({ id, path, startLine: lines[0], endLine: lines[1], body: `note ${id}\nsecond line`, state })

function ok<T>(value: T): Promise<RemoteResult<T>> {
  return Promise.resolve({ ok: true, value })
}

function refused(code: string, message = 'host words'): Promise<RemoteResult<never>> {
  return Promise.resolve({ ok: false, error: { code, message, details: {} } } as never)
}

/** A Remote whose calls succeed unless a test replaces their next result. */
function remote() {
  return {
    saveNote: vi.fn<NotesRemote['saveNote']>(() => ok(A)),
    sendNotes: vi.fn<NotesRemote['sendNotes']>(() => ok<NotesSent>({ kind: 'sent', notes: 2 })),
    changeNotes: vi.fn<NotesRemote['changeNotes']>(() => ok(undefined)),
  }
}

/** A changing notes value, as a Session's projection publishes it. */
function store(initial: readonly ReviewNote[] | undefined) {
  let value = initial
  const listeners = new Set<() => void>()
  const observable: HostObservable<readonly ReviewNote[] | undefined> = {
    getSnapshot: () => value,
    subscribe(listener) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
  }
  return {
    observable,
    listeners,
    set(next: readonly ReviewNote[] | undefined) {
      value = next
      act(() => { for (const listener of [...listeners]) listener() })
    },
  }
}

/** A component's `useProjection` over a notes store, which keeps the last selection while `eq` finds it equal. */
function projection(notes: ReturnType<typeof store>): NoteCardProps['useProjection'] {
  type Notes = readonly ReviewNote[] | undefined
  const hook = <S,>(_key: string, select?: (value: Notes) => S, eq?: (a: S, b: S) => boolean): S | Notes => {
    const last = useRef<{ readonly value: S } | null>(null)
    const read = (): S | Notes => {
      const value = notes.observable.getSnapshot()
      if (select === undefined) return value
      const next = select(value)
      if (last.current !== null && eq?.(last.current.value, next) === true) return last.current.value
      last.current = { value: next }
      return next
    }
    return useSyncExternalStore(listener => notes.observable.subscribe(listener), read)
  }
  return hook
}

describe('noteActions', () => {
  it('saves a note, and gives the comment form the failure copy', async () => {
    const calls = remote()
    const actions = noteActions({ remote: calls, notices: { report: vi.fn() }, t })
    const draft = { path: 'src/app.ts', startLine: 2, endLine: 3, body: 'Rename' }
    expect(await actions.save(S1, draft)).toBeUndefined()
    expect(calls.saveNote).toHaveBeenCalledWith(S1, draft)
    for (const [code, text] of [
      ['urjarvisReviewLoop/too-many-notes', '这个会话的批注已达上限，先删掉一些'],
      ['urjarvisReviewLoop/note-missing', '这条批注已经不在了'],
      ['urjarvisReviewLoop/no-agent', '这个会话现在没有可以接收批注的 Agent'],
      ['urjarvisReviewLoop/note-invalid', '批注内容为空或太长'],
      ['remote/unavailable', '批注操作失败：host words'],
    ] as const) {
      calls.saveNote.mockReturnValueOnce(refused(code))
      expect(await actions.save(S1, draft)).toBe(text)
    }
  })

  it('sends one note or changes it, and gives the card the failure copy', async () => {
    const calls = remote()
    const actions = noteActions({ remote: calls, notices: { report: vi.fn() }, t })
    expect(await actions.act(S1, 'send', A)).toBeUndefined()
    expect(calls.sendNotes).toHaveBeenCalledWith(S1, [A])
    for (const change of ['handled', 'reopen', 'delete'] as const) {
      expect(await actions.act(S1, change, B)).toBeUndefined()
      expect(calls.changeNotes).toHaveBeenLastCalledWith(S1, change, [B])
    }
    calls.sendNotes.mockReturnValueOnce(refused('urjarvisReviewLoop/no-agent'))
    expect(await actions.act(S1, 'send', A)).toBe('这个会话现在没有可以接收批注的 Agent')
    calls.changeNotes.mockReturnValueOnce(refused('transport/closed', 'the connection closed'))
    expect(await actions.act(S1, 'delete', A)).toBe('批注操作失败：the connection closed')
  })

  it('sends every open note and clears handled ones, reporting with notices', async () => {
    const calls = remote()
    const report = vi.fn()
    const actions = noteActions({ remote: calls, notices: { report }, t })
    await actions.sendOpen(S1)
    expect(calls.sendNotes).toHaveBeenCalledWith(S1, null)
    expect(report).toHaveBeenLastCalledWith('toast.notesSent', 'success', { count: 2 })
    calls.sendNotes.mockReturnValueOnce(ok<NotesSent>({ kind: 'nothing' }))
    await actions.sendOpen(S1)
    expect(report).toHaveBeenLastCalledWith('toast.noOpenNotes', 'success')
    calls.sendNotes.mockReturnValueOnce(refused('urjarvisReviewLoop/no-agent'))
    await actions.sendOpen(S1)
    expect(report).toHaveBeenLastCalledWith('notes.noAgent', 'failure', {})

    report.mockClear()
    await actions.clear(S1, [A, B])
    expect(calls.changeNotes).toHaveBeenCalledWith(S1, 'delete', [A, B])
    expect(report).not.toHaveBeenCalled()
    calls.changeNotes.mockReturnValueOnce(refused('transport/closed', 'the connection closed'))
    await actions.clear(S1, [A])
    expect(report).toHaveBeenCalledWith('notes.failed', 'failure', { message: 'the connection closed' })
  })
})

describe('notesSource', () => {
  it('shows each note of the local changes on its new-side lines, by path, drawn again when its state changes', () => {
    const notes = store([note(A, 'open', [2, 3]), note(B, 'working', [9, 9]), note(brandString<ReviewNoteId>('c'), 'handled', [1, 1], 'README.md')])
    const notesOf = vi.fn((_sessionId: SessionId) => notes.observable)
    const source = notesSource(notesOf)
    expect(source.id).toBe(NOTES_SOURCE)
    const view = source.observe(LOCAL)
    expect(notesOf).toHaveBeenCalledWith(S1)
    const first = view.getSnapshot()
    expect([...first]).toEqual([
      ['src/app.ts', [
        { key: 'a', place: { side: 'R', startLine: 2, endLine: 3 }, version: 'open' },
        { key: 'b', place: { side: 'R', startLine: 9, endLine: 9 }, version: 'working' },
      ]],
      ['README.md', [{ key: 'c', place: { side: 'R', startLine: 1, endLine: 1 }, version: 'handled' }]],
    ])
    expect(view.getSnapshot()).toBe(first)

    const listener = vi.fn()
    const stop = view.subscribe(listener)
    notes.set([note(A, 'sent', [2, 3])])
    expect(listener).toHaveBeenCalledOnce()
    expect([...view.getSnapshot()]).toEqual([['src/app.ts', [{ key: 'a', place: { side: 'R', startLine: 2, endLine: 3 }, version: 'sent' }]]])
    notes.set(undefined)
    expect(view.getSnapshot().size).toBe(0)
    stop()
    expect(notes.listeners.size).toBe(0)
  })

  it('shows no notes in the view of a change request or of a Session that is not open', () => {
    const notesOf = vi.fn((_sessionId: SessionId): ReturnType<typeof store>['observable'] | undefined => undefined)
    const source = notesSource(notesOf)
    const change = source.observe(CHANGE)
    expect(notesOf).not.toHaveBeenCalled()
    expect(change.getSnapshot().size).toBe(0)
    change.subscribe(vi.fn())()
    expect(source.observe(LOCAL).getSnapshot().size).toBe(0)
    expect(notesOf).toHaveBeenCalledWith(S1)
  })
})

describe('NoteButton', () => {
  const selection = { path: 'src/app.ts', side: 'R', startLine: 3, endLine: 5 } as const

  it('draws nothing for a change request or a comment on removed lines', () => {
    const save = vi.fn()
    const { container, rerender } = render(
      <NoteButton target={CHANGE} selection={selection} empty={false} busy={false} send={vi.fn()} save={save} t={t} />,
    )
    expect(container.innerHTML).toBe('')
    rerender(<NoteButton target={LOCAL} selection={{ ...selection, side: 'L' }} empty={false} busy={false} send={vi.fn()} save={save} t={t} />)
    expect(container.innerHTML).toBe('')
  })

  it('saves the comment through the form, disabled while the comment is empty or a send runs', async () => {
    const save = vi.fn((_sessionId: SessionId, _draft: unknown) => Promise.resolve<string | undefined>('这条批注已经不在了'))
    const send = vi.fn()
    const { rerender } = render(<NoteButton target={LOCAL} selection={selection} empty busy={false} send={send} save={save} t={t} />)
    const button = screen.getByRole('button', { name: '保存批注' }) as HTMLButtonElement
    expect(button.disabled).toBe(true)
    rerender(<NoteButton target={LOCAL} selection={selection} empty={false} busy send={send} save={save} t={t} />)
    expect(button.disabled).toBe(true)
    rerender(<NoteButton target={LOCAL} selection={selection} empty={false} busy={false} send={send} save={save} t={t} />)
    fireEvent.click(button)
    const deliver = send.mock.calls[0]?.[0] as (body: string) => Promise<string | undefined>
    expect(await deliver('Rename this')).toBe('这条批注已经不在了')
    expect(save).toHaveBeenCalledWith(S1, { path: 'src/app.ts', startLine: 3, endLine: 5, body: 'Rename this' })
  })
})

describe('NoteCard', () => {
  function card(notes: ReturnType<typeof store>, act = vi.fn<NoteCardProps['act']>(() => Promise.resolve(undefined)), key: string = A) {
    const annotation = { key, place: { side: 'R', startLine: 4, endLine: 4 }, version: 'open' } as const
    render(<NoteCard target={LOCAL} annotation={annotation} useProjection={projection(notes)} act={act} t={t} />)
    return act
  }
  const buttons = (): (string | null)[] => screen.queryAllByRole('button').map(button => button.textContent)

  it('draws nothing once its note is gone', () => {
    const notes = store([note(B, 'open')])
    card(notes)
    expect(screen.queryByRole('region')).toBeNull()
    notes.set(undefined)
    expect(screen.queryByRole('region')).toBeNull()
  })

  it.each([
    ['open', '未发送', ['发给 Agent', '标记为已处理', '删除']],
    ['sent', '已发送', ['标记为已处理', '重新打开']],
    ['working', '处理中', ['标记为已处理', '重新打开']],
    ['handled', '已处理', ['重新打开', '删除']],
  ] as const)('draws a %s note with its lines, state, text, and actions', (state, tag, actions) => {
    card(store([note(A, state)]))
    const region = screen.getByRole('region', { name: '批注，第 4 行' })
    expect(region.getAttribute('data-urjarvis-review-note')).toBe(state)
    expect(region.textContent).toContain(tag)
    expect(region.textContent).toContain('note a\nsecond line')
    expect(buttons()).toEqual(actions)
  })

  it('draws the card again only when its note changes state', () => {
    const notes = store([note(A, 'open'), note(B, 'open')])
    card(notes)
    const region = screen.getByRole('region')
    notes.set([note(A, 'open')])
    expect(screen.getByRole('region')).toBe(region)
    expect(region.getAttribute('data-urjarvis-review-note')).toBe('open')
    notes.set([note(A, 'sent')])
    expect(region.getAttribute('data-urjarvis-review-note')).toBe('sent')
  })

  it('names a range of lines', () => {
    card(store([note(A, 'open', [3, 5])]))
    expect(screen.getByRole('region', { name: '批注，第 3–5 行' })).toBeTruthy()
  })

  it('runs an action, disabled until it settles, and keeps the card with the failure', async () => {
    const notes = store([note(A, 'open')])
    const release = Promise.withResolvers<string | undefined>()
    const act = card(notes, vi.fn<NoteCardProps['act']>(() => release.promise))
    fireEvent.click(screen.getByRole('button', { name: '发给 Agent' }))
    expect(act).toHaveBeenCalledWith(S1, 'send', A)
    expect(screen.getAllByRole('button').every(button => (button as HTMLButtonElement).disabled)).toBe(true)
    await actAsync(() => { release.resolve('这个会话现在没有可以接收批注的 Agent') })
    expect(screen.getByRole('alert').textContent).toBe('这个会话现在没有可以接收批注的 Agent')
    expect(screen.getAllByRole('button').some(button => (button as HTMLButtonElement).disabled)).toBe(false)

    act.mockImplementation(() => Promise.resolve(undefined))
    fireEvent.click(screen.getByRole('button', { name: '标记为已处理' }))
    await actAsync(() => {})
    expect(act).toHaveBeenLastCalledWith(S1, 'handled', A)
    expect(screen.queryByRole('alert')).toBeNull()
    notes.set([note(A, 'handled')])
    fireEvent.click(screen.getByRole('button', { name: '重新打开' }))
    await actAsync(() => {})
    expect(act).toHaveBeenLastCalledWith(S1, 'reopen', A)
  })

  it('asks before deleting, and keeps the question with a failure', async () => {
    const act = card(store([note(A, 'open')]), vi.fn<NoteCardProps['act']>(() => Promise.resolve('这条批注已经不在了')))
    fireEvent.click(screen.getByRole('button', { name: '删除' }))
    expect(screen.getByRole('group', { name: '删除这条批注？' }).textContent).toContain('删除这条批注？')
    expect(buttons()).toEqual(['取消', '删除'])
    fireEvent.click(screen.getByRole('button', { name: '取消' }))
    expect(screen.queryByRole('group')).toBeNull()
    expect(act).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: '删除' }))
    fireEvent.click(screen.getByRole('button', { name: '删除' }))
    await actAsync(() => {})
    expect(act).toHaveBeenCalledWith(S1, 'delete', A)
    expect(screen.getByRole('alert').textContent).toBe('这条批注已经不在了')
    expect(screen.getByRole('group', { name: '删除这条批注？' })).toBeTruthy()

    act.mockImplementation(() => Promise.resolve(undefined))
    fireEvent.click(screen.getByRole('button', { name: '删除' }))
    await actAsync(() => {})
    expect(screen.queryByRole('group')).toBeNull()
  })
})

/** Run `change` and let the promises it settles propagate into React state. */
async function actAsync(change: () => void): Promise<void> {
  await act(async () => {
    change()
    await Promise.resolve()
  })
}

describe('NotesTools', () => {
  function tools(notes: ReturnType<typeof store>, form: 'bar' | 'menu', target = LOCAL) {
    const sendOpen = vi.fn((_sessionId: SessionId) => Promise.resolve())
    const clear = vi.fn((_sessionId: SessionId, _ids: readonly ReviewNoteId[]) => Promise.resolve())
    const close = vi.fn()
    const view = render(
      <NotesTools target={target} form={form} close={close} useProjection={projection(notes)} sendOpen={sendOpen} clear={clear} t={t} />,
    )
    return { sendOpen, clear, close, view }
  }

  it('draws nothing without notes or for the view of a change request', () => {
    expect(tools(store(undefined), 'bar').view.container.innerHTML).toBe('')
    cleanup()
    expect(tools(store([]), 'menu').view.container.innerHTML).toBe('')
    cleanup()
    expect(tools(store([note(A, 'open')]), 'bar', CHANGE).view.container.innerHTML).toBe('')
  })

  it('stays with both choices disabled while every note waits for a turn', () => {
    const notes = store([note(A, 'sent'), note(B, 'working')])
    tools(notes, 'menu')
    const rows = (): boolean[] => screen.getAllByRole('menuitem')
      .map(row => row.getAttribute('aria-disabled') === 'true' || (row as HTMLButtonElement).disabled)
    expect(screen.getAllByRole('menuitem').map(row => row.textContent)).toEqual(['把未发送的批注发给 Agent（0）', '清除已处理的批注（0）'])
    expect(rows()).toEqual([true, true])
    notes.set([note(A, 'handled'), note(B, 'handled')])
    expect(rows()).toEqual([true, false])
    notes.set([])
    expect(screen.queryByRole('menuitem')).toBeNull()
  })

  it('sends the open notes from the toolbar tool, disabled until the send settles', async () => {
    const release = Promise.withResolvers<undefined>()
    const { sendOpen, close } = tools(store([note(A, 'open'), note(B, 'open'), note(brandString<ReviewNoteId>('c'), 'sent')]), 'bar')
    sendOpen.mockReturnValueOnce(release.promise)
    const button = screen.getByRole('button', { name: '评审批注' }) as HTMLButtonElement
    fireEvent.click(button)
    const rows = screen.getAllByRole('menuitem')
    expect(rows.map(row => row.textContent)).toEqual(['把未发送的批注发给 Agent（2）', '清除已处理的批注（0）'])
    expect(rows.map(row => row.getAttribute('aria-disabled') === 'true' || (row as HTMLButtonElement).disabled)).toEqual([false, true])
    fireEvent.click(screen.getByRole('menuitem', { name: '把未发送的批注发给 Agent（2）' }))
    expect(sendOpen).toHaveBeenCalledWith(S1)
    expect(close).toHaveBeenCalledOnce()
    expect(button.disabled).toBe(true)
    expect(button.getAttribute('aria-busy')).toBe('true')
    await actAsync(() => { release.resolve(undefined) })
    expect(button.disabled).toBe(false)
  })

  it('closes the tool\'s menu on Escape without acting', () => {
    const { sendOpen, clear } = tools(store([note(A, 'open')]), 'bar')
    fireEvent.click(screen.getByRole('button', { name: '评审批注' }))
    fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' })
    expect(screen.queryByRole('menuitem')).toBeNull()
    expect(sendOpen).not.toHaveBeenCalled()
    expect(clear).not.toHaveBeenCalled()
  })

  it('follows the counts as notes change', () => {
    const C = brandString<ReviewNoteId>('c')
    const notes = store([note(A, 'open'), note(B, 'handled')])
    tools(notes, 'menu')
    const labels = (): (string | null)[] => screen.getAllByRole('menuitem').map(row => row.textContent)
    expect(labels()).toEqual(['把未发送的批注发给 Agent（1）', '清除已处理的批注（1）'])
    notes.set([note(A, 'open'), note(B, 'handled'), note(C, 'sent')])
    expect(labels()).toEqual(['把未发送的批注发给 Agent（1）', '清除已处理的批注（1）'])
    notes.set([note(A, 'handled'), note(B, 'handled')])
    expect(labels()).toEqual(['把未发送的批注发给 Agent（0）', '清除已处理的批注（2）'])
    notes.set([note(A, 'handled'), note(C, 'handled')])
    expect(labels()).toEqual(['把未发送的批注发给 Agent（0）', '清除已处理的批注（2）'])
    notes.set([note(B, 'handled'), note(C, 'open')])
    expect(labels()).toEqual(['把未发送的批注发给 Agent（1）', '清除已处理的批注（1）'])
  })

  it('clears the handled notes from the More menu rows', async () => {
    const { clear, sendOpen, close } = tools(store([note(A, 'handled'), note(B, 'open'), note(brandString<ReviewNoteId>('c'), 'handled')]), 'menu')
    expect(screen.getAllByRole('menuitem').map(row => row.textContent)).toEqual(['把未发送的批注发给 Agent（1）', '清除已处理的批注（2）'])
    fireEvent.click(screen.getByRole('menuitem', { name: '清除已处理的批注（2）' }))
    await actAsync(() => {})
    expect(clear).toHaveBeenCalledWith(S1, [A, 'c'])
    expect(sendOpen).not.toHaveBeenCalled()
    expect(close).toHaveBeenCalledOnce()
  })
})
