// @vitest-environment jsdom
/** The review loop's browser registrations: the Remote mount, its slot entries, the input text they write, and unload. */
import { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import { SlotRegistry } from '@deepseek-ai/dsh-client-ui-renderer/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { RemoteResult, TypertRemoteContribution } from '@deepseek-ai/dsh-typert-protocol'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ReviewLoopNotices, ReviewLoopRun } from '../src/client/actions.ts'
import { CardActions } from '../src/client/CardActions.tsx'
import { inject, mountReviewLoop } from '../src/client/mount.ts'
import { NS } from '../src/client/locales.ts'
import { ReviewLoopToast } from '../src/client/ReviewLoopToast.tsx'
import type { DraftRunner } from '../src/client/draft-actions.ts'
import { DraftTools } from '../src/client/DraftTools.tsx'
import { NOTES_SOURCE, type NoteActions } from '../src/client/note-actions.ts'
import { NoteButton } from '../src/client/NoteButton.tsx'
import { NoteCard } from '../src/client/NoteCard.tsx'
import { NotesTools } from '../src/client/NotesTools.tsx'
import type { ForgeAnnotationSource } from '@deepseek-ai/dsh-experimental-client-ui-forge/client'
import type { ChangeRequestDraft, CommitDraft, NotesSent, ReviewLoopMessage, ReviewNote, ReviewNoteId } from '../src/types.ts'

afterEach(() => { vi.restoreAllMocks() })

const S1 = brandString<SessionId>('s1')
const URL = 'https://github.com/octo/demo/pull/7'
const REMOTE: TypertRemoteContribution = { package: '@urjarvis/dsh-review-loop', descriptors: [] }
const NOTE = brandString<ReviewNoteId>('note-1')
const COMMIT: CommitDraft = { kind: 'commit', scope: 'staged', message: 'Add the parser', model: { provider: 'deepseek', model: 'deepseek-v4' } }

async function bench(options: { mounts?: boolean; forge?: boolean } = {}) {
  const ctx = new Context()
  await ctx.plugin(SlotRegistry).await()
  ctx.slots.register({
    name: 'root',
    children: {
      'forge.change-request.card.actions': { kind: 'list', scope: 'session' },
      'forge.changes.toolbar': { kind: 'list', scope: 'session' },
      'forge.diff.comment.actions': { kind: 'list', scope: 'session' },
      'forge.diff.line.annotation': { kind: 'keyed', scope: 'session' },
      'shell.overlay': { kind: 'list', scope: 'root' },
    },
  } as never, () => null)
  ctx.provide('locale', new LocaleRuntime(ctx))
  const message = (text: string): Promise<RemoteResult<ReviewLoopMessage>> =>
    Promise.resolve({ ok: true, value: { kind: 'message', text, items: 2 } })
  const namespace = {
    checksMessage: vi.fn(() => message('checks text')),
    threadsMessage: vi.fn(() => message('threads text')),
    commitDraft: vi.fn((): Promise<RemoteResult<CommitDraft>> => Promise.resolve({ ok: true, value: COMMIT })),
    changeRequestDraft: vi.fn((): Promise<RemoteResult<ChangeRequestDraft>> => Promise.resolve({ ok: true, value: { kind: 'nothing' } })),
    saveNote: vi.fn((): Promise<RemoteResult<ReviewNoteId>> => Promise.resolve({ ok: true, value: NOTE })),
    sendNotes: vi.fn((): Promise<RemoteResult<NotesSent>> => Promise.resolve({ ok: true, value: { kind: 'sent', notes: 1 } })),
    changeNotes: vi.fn((): Promise<RemoteResult<void>> => Promise.resolve({ ok: true, value: undefined })),
  }
  const unmount = vi.fn(async () => {})
  const mounted: unknown[] = []
  ctx.provide('remote', {
    $mount: async (contribution: unknown) => {
      mounted.push(contribution)
      if (options.mounts !== false) ctx.provide('remote.urjarvisReviewLoop', namespace as never)
      return unmount
    },
  } as never)
  const scope = ctx.plugin(() => {}).ctx
  const notes = { getSnapshot: (): readonly ReviewNote[] | undefined => [], subscribe: () => () => {} }
  const faceOf = vi.fn((_key: string) => notes)
  const binding = vi.fn((_id: SessionId): unknown => ({ session: { projections: { faceOf } } }))
  const sessions = { scope: vi.fn<(id: SessionId) => Context | undefined>(() => scope), binding }
  ctx.provide('sessions', sessions as never)
  const sources: ForgeAnnotationSource[] = []
  const withdraw = vi.fn()
  const forgeChanges = {
    registerAnnotations: vi.fn((source: ForgeAnnotationSource) => {
      sources.push(source)
      return withdraw
    }),
  }
  if (options.forge !== false) ctx.provide('forgeChanges', forgeChanges as never)
  const fiber = ctx.plugin({ inject: [...inject], apply: (plugin: Context) => mountReviewLoop(plugin, REMOTE) })
  return { ctx, fiber, namespace, unmount, mounted, scope, sessions, forgeChanges, sources, withdraw, faceOf, notes }
}

/** The injected props of this plugin's entries. */
function injected(ctx: Context) {
  const card = ctx.slots.entries('forge.change-request.card.actions').find(entry => entry.component === CardActions)
  const overlay = ctx.slots.entries('shell.overlay').find(entry => entry.component === ReviewLoopToast)
  const toolbar = ctx.slots.entries('forge.changes.toolbar').find(entry => entry.component === DraftTools)
  const { run } = (card?.inject as () => { run: ReviewLoopRun })()
  const drafts = (toolbar?.inject as () => Pick<DraftRunner, 'run' | 'hooks'>)()
  const { hooks } = (overlay?.inject as () => Pick<ReviewLoopNotices, 'hooks' | 'dismiss'>)()
  return { card, overlay, toolbar, run, drafts, notice: () => hooks.notice.getSnapshot() }
}

/** A conversation input in `scope` whose quote insertion returns `accepts` and whose draft is `draft`. */
function input(scope: Context, accepts = true, draft = '') {
  const insertQuote = vi.fn(() => accepts)
  const focus = vi.fn()
  const setDraft = vi.fn()
  const canInsertReferences = vi.fn(() => true)
  const resolve = vi.fn(() => ({ insertQuote, focus, setDraft, canInsertReferences, state: { getSnapshot: () => ({ draft }) } }))
  // Only the input methods this plugin calls are supplied by the Session fixture.
  vi.spyOn(scope, 'get').mockImplementation(name => name === 'conversation' ? { input: { for: resolve } } as never : undefined)
  return { insertQuote, focus, setDraft, canInsertReferences, resolve }
}

describe('review loop browser plugin', () => {
  it('mounts its namespace and registers the card button, the draft button, and the toast until unload', async () => {
    const b = await bench()
    await b.fiber.await()
    expect(inject).toEqual(['slots', 'locale', 'remote', 'sessions'])
    expect(b.mounted).toEqual([REMOTE])
    const { card, overlay, toolbar } = injected(b.ctx)
    expect(card).toMatchObject({ options: { id: 'urjarvis-review-loop', order: 100 }, locale: NS })
    expect(toolbar).toMatchObject({ options: { id: 'urjarvis-review-loop-drafts', order: 100 }, locale: NS })
    expect(overlay).toMatchObject({ options: { id: 'urjarvis-review-loop' }, locale: NS })

    await b.fiber.dispose()
    expect(b.ctx.slots.entries('forge.change-request.card.actions')).toEqual([])
    expect(b.ctx.slots.entries('forge.changes.toolbar')).toEqual([])
    expect(b.ctx.slots.entries('shell.overlay')).toEqual([])
    expect(b.unmount).toHaveBeenCalledOnce()
  })

  it('quotes the Host message in the Session input, focuses it, and reports it', async () => {
    const b = await bench()
    await b.fiber.await()
    const { run, notice } = injected(b.ctx)
    const field = input(b.scope)
    const t = b.ctx.locale.bind(NS)

    await run('checks', { sessionId: S1, url: URL })
    expect(b.namespace.checksMessage).toHaveBeenCalledWith(S1, URL)
    expect(b.sessions.scope).toHaveBeenCalledWith(S1)
    expect(field.resolve).toHaveBeenCalledWith(b.scope)
    expect(field.insertQuote).toHaveBeenCalledWith('checks text', {
      label: t('quote.checks'), title: URL, detail: t('quote.checksDetail', { count: 2 }), body: '',
    })
    expect(field.focus).toHaveBeenCalledOnce()
    expect(notice()?.key).toBe('toast.checksAdded')

    await run('threads', { sessionId: S1, url: URL })
    expect(b.namespace.threadsMessage).toHaveBeenCalledWith(S1, URL)
    expect(field.insertQuote).toHaveBeenLastCalledWith('threads text', expect.objectContaining({ label: t('quote.threads') }))
    expect(notice()?.key).toBe('toast.threadsAdded')
    await b.fiber.dispose()
  })

  it('reports a busy input when the Session, its conversation, or the input refuses the quote', async () => {
    const b = await bench()
    await b.fiber.await()
    const { run, notice } = injected(b.ctx)

    b.sessions.scope.mockReturnValueOnce(undefined)
    await run('checks', { sessionId: S1, url: URL })
    expect(notice()?.key).toBe('toast.inputBusy')

    vi.spyOn(b.scope, 'get').mockReturnValue(undefined)
    await run('checks', { sessionId: S1, url: URL })
    expect(notice()?.key).toBe('toast.inputBusy')

    const field = input(b.scope, false)
    await run('threads', { sessionId: S1, url: URL })
    expect(field.insertQuote).toHaveBeenCalledOnce()
    expect(field.focus).not.toHaveBeenCalled()
    expect(notice()?.key).toBe('toast.inputBusy')
    await b.fiber.dispose()
  })

  it('writes a draft into the Session\'s empty input and focuses it', async () => {
    const b = await bench()
    await b.fiber.await()
    const { drafts, notice } = injected(b.ctx)
    const field = input(b.scope)
    const t = b.ctx.locale.bind(NS)

    await drafts.run('commit', S1)
    expect(b.namespace.commitDraft).toHaveBeenCalledWith(S1)
    expect(field.canInsertReferences).toHaveBeenCalled()
    expect(field.setDraft).toHaveBeenCalledWith(`${t('draft.commitStaged')}\n\nAdd the parser`)
    expect(field.focus).toHaveBeenCalledOnce()
    expect(notice()).toMatchObject({ key: 'toast.commitDrafted', params: { model: 'deepseek-v4' } })

    await drafts.run('change-request', S1)
    expect(b.namespace.changeRequestDraft).toHaveBeenCalledWith(S1)
    expect(notice()?.key).toBe('toast.noCommits')
    await b.fiber.dispose()
  })

  it('asks for no draft while the input holds text, accepts no edits, or is not open', async () => {
    const b = await bench()
    await b.fiber.await()
    const { drafts, notice } = injected(b.ctx)

    input(b.scope, true, 'my words')
    await drafts.run('commit', S1)
    const locked = input(b.scope)
    locked.canInsertReferences.mockReturnValue(false)
    await drafts.run('commit', S1)
    vi.spyOn(b.scope, 'get').mockReturnValue(undefined)
    await drafts.run('commit', S1)
    b.sessions.scope.mockReturnValueOnce(undefined)
    await drafts.run('commit', S1)
    expect(b.namespace.commitDraft).not.toHaveBeenCalled()
    expect(locked.setDraft).not.toHaveBeenCalled()
    expect(notice()?.key).toBe('toast.inputNotEmpty')
    await b.fiber.dispose()
  })

  it('copies a draft to the clipboard when the input filled while the model drafted', async () => {
    const b = await bench()
    await b.fiber.await()
    const { drafts, notice } = injected(b.ctx)
    const writeText = vi.fn((_text: string) => Promise.resolve())
    vi.stubGlobal('navigator', { clipboard: { writeText } })
    try {
      const field = input(b.scope)
      b.namespace.commitDraft.mockImplementationOnce(async () => {
        field.canInsertReferences.mockReturnValue(false)
        return { ok: true, value: COMMIT }
      })
      await drafts.run('commit', S1)
      expect(writeText).toHaveBeenCalledWith(`${b.ctx.locale.bind(NS)('draft.commitStaged')}\n\nAdd the parser`)
      expect(notice()?.key).toBe('toast.draftCopied')

      input(b.scope)
      writeText.mockRejectedValueOnce(new Error('the document is not focused'))
      b.namespace.commitDraft.mockImplementationOnce(async () => {
        vi.spyOn(b.scope, 'get').mockReturnValue(undefined)
        return { ok: true, value: COMMIT }
      })
      await drafts.run('commit', S1)
      expect(notice()?.key).toBe('toast.inputNotEmpty')
    } finally {
      vi.unstubAllGlobals()
    }
    await b.fiber.dispose()
  })

  it('registers the review notes: the Save note button, the note cards, the notes tool, and the annotation source', async () => {
    const b = await bench()
    await b.fiber.await()
    const button = b.ctx.slots.entries('forge.diff.comment.actions').find(entry => entry.component === NoteButton)
    const card = b.ctx.slots.entries('forge.diff.line.annotation').find(entry => entry.component === NoteCard)
    const tool = b.ctx.slots.entries('forge.changes.toolbar').find(entry => entry.component === NotesTools)
    expect(button).toMatchObject({ options: { id: 'urjarvis-review-loop', order: 100 }, locale: NS })
    expect(card).toMatchObject({ options: { key: NOTES_SOURCE }, locale: NS })
    expect(tool).toMatchObject({ options: { id: 'urjarvis-review-loop-notes', order: 101 }, locale: NS })
    expect(b.sources.map(source => source.id)).toEqual([NOTES_SOURCE])

    // The source reads the Session's notes projection.
    const view = b.sources[0]?.observe({ sessionId: S1, source: { kind: 'local' } })
    expect(view?.getSnapshot().size).toBe(0)
    expect(b.sessions.binding).toHaveBeenCalledWith(S1)
    expect(b.faceOf).toHaveBeenCalledWith('urjarvisReviewNotes')
    b.sessions.binding.mockReturnValueOnce(undefined)
    expect(b.sources[0]?.observe({ sessionId: S1, source: { kind: 'local' } }).getSnapshot().size).toBe(0)

    // Each entry's actions call the mounted namespace.
    const { save } = (button?.inject as () => Pick<NoteActions, 'save'>)()
    const { act } = (card?.inject as () => Pick<NoteActions, 'act'>)()
    const { sendOpen, clear } = (tool?.inject as () => Pick<NoteActions, 'sendOpen' | 'clear'>)()
    const draft = { path: 'src/app.ts', startLine: 1, endLine: 2, body: 'Rename' }
    expect(await save(S1, draft)).toBeUndefined()
    expect(b.namespace.saveNote).toHaveBeenCalledWith(S1, draft)
    expect(await act(S1, 'send', NOTE)).toBeUndefined()
    expect(b.namespace.sendNotes).toHaveBeenCalledWith(S1, [NOTE])
    expect(await act(S1, 'handled', NOTE)).toBeUndefined()
    expect(b.namespace.changeNotes).toHaveBeenCalledWith(S1, 'handled', [NOTE])
    await sendOpen(S1)
    expect(b.namespace.sendNotes).toHaveBeenLastCalledWith(S1, null)
    await clear(S1, [NOTE])
    expect(b.namespace.changeNotes).toHaveBeenLastCalledWith(S1, 'delete', [NOTE])
    const overlay = b.ctx.slots.entries('shell.overlay').find(entry => entry.component === ReviewLoopToast)
    expect((overlay?.inject as () => Pick<ReviewLoopNotices, 'hooks'>)().hooks.notice.getSnapshot())
      .toMatchObject({ key: 'toast.notesSent', params: { count: 1 } })

    await b.fiber.dispose()
    expect(b.withdraw).toHaveBeenCalledOnce()
    expect(b.ctx.slots.entries('forge.diff.comment.actions')).toEqual([])
    expect(b.ctx.slots.entries('forge.diff.line.annotation')).toEqual([])
    expect(b.ctx.slots.entries('forge.changes.toolbar')).toEqual([])
  })

  it('registers the annotation source only once the forge panel provides the changes view', async () => {
    const b = await bench({ forge: false })
    await b.fiber.await()
    expect(b.forgeChanges.registerAnnotations).not.toHaveBeenCalled()
    b.ctx.provide('forgeChanges', b.forgeChanges as never)
    await b.ctx.fiber.await()
    await vi.waitFor(() => { expect(b.sources.map(source => source.id)).toEqual([NOTES_SOURCE]) })
    await b.fiber.dispose()
    expect(b.withdraw).toHaveBeenCalledOnce()
  })

  it('fails to load when the mount does not register its namespace', async () => {
    const b = await bench({ mounts: false })
    await expect(b.fiber.await()).rejects.toThrow('the mounted urjarvisReviewLoop namespace is not registered')
    expect(b.ctx.slots.entries('forge.change-request.card.actions')).toEqual([])
    expect(b.ctx.slots.entries('forge.changes.toolbar')).toEqual([])
  })
})
