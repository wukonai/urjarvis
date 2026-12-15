/**
 * The `urjarvisReviewLoop` note methods through the real Loader composition of `composition.ts` with the agent loop: a
 * real Agent takes sent notes as one user message in Orca's format, and its turns move the notes through their states.
 */

import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { brandString } from '@deepseek-ai/dsh-brand'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import type { GenerateOptions } from '@deepseek-ai/dsh-llm'
import { pluginRecordOf } from '@deepseek-ai/dsh-session-store'
import type { Session, SessionEvent, SessionId } from '@deepseek-ai/dsh-session'
import type { ReviewNote, ReviewNoteDraft, ReviewNoteId, ReviewNoteRecord } from '../src/types.ts'
import { compose, createTestSession, SCRIPTED, ScriptedModel, textReply } from './composition.ts'
import type { ScriptedReply } from './composition.ts'

let context: Context | undefined
let root: string | undefined

afterEach(async () => {
  await context?.fiber.dispose()
  context = undefined
  if (root !== undefined) await rm(root, { recursive: true, force: true })
  root = undefined
})

/** What one spec drives. */
interface Bench {
  readonly ctx: Context
  readonly model: ScriptedModel
  readonly agent: Agent
  readonly session: Session
  /** The Session's note records and user messages in log order. */
  readonly log: ({ readonly record: ReviewNoteRecord } | { readonly message: string })[]
}

/**
 * Boot the composition with the agent loop and an Agent on the scripted route.
 * @param config - extra `config` lines of the review loop.
 */
async function bench(config: readonly string[] = []): Promise<Bench> {
  root = await realpath(await mkdtemp(join(tmpdir(), 'urjarvis-review-loop-notes-')))
  const model = new ScriptedModel()
  const ctx = context = await compose({ root, providers: [], model, config, agentLoop: true })
  const agent = await ctx.agentLoop.create(brandString<SessionId>('notes'), { provider: SCRIPTED, model: 'reviewer' }, { cwd: root })
  const log: Bench['log'][number][] = []
  ctx.on('session/event', (target: Session, event: SessionEvent) => {
    if (target !== agent.session) return
    const record = pluginRecordOf(event)
    if (record?.type === 'plugin:urjarvis-review-loop/note') log.push({ record: record.data as ReviewNoteRecord })
    if (event.type === 'user/message') log.push({ message: event.data.id })
  })
  return { ctx, model, agent, session: agent.session, log }
}

const signal = () => new AbortController().signal

async function failure(operation: Promise<unknown>): Promise<{ code: string; message: string }> {
  try {
    await operation
  } catch (error) {
    return error as { code: string; message: string }
  }
  throw new Error('the operation fulfilled')
}

/** The Session's notes as clients see them. */
function notesOf(ctx: Context, session: Session): readonly ReviewNote[] {
  return ctx.sessionProjections.getProjections(session, ['urjarvisReviewNotes']).values.urjarvisReviewNotes as readonly ReviewNote[]
}

function statesOf(ctx: Context, session: Session): readonly string[] {
  return notesOf(ctx, session).map(note => `${note.body}:${note.state}`)
}

/** The text of the last message of a request that a user sent, which the loop follows with its session reminder. */
function lastUserText(request: GenerateOptions | undefined): string {
  const user = request?.messages.filter(message => message.role === 'user' && message.source?.kind === 'user').at(-1)
  if (user?.role !== 'user') return ''
  expect(user.content).toHaveLength(1)
  const [block] = user.content
  return block?.type === 'text' ? block.text : ''
}

/** A reply that streams `text` once released, or ends with the request's abort reason. */
function gated(text: string): { readonly reply: ScriptedReply; readonly started: Promise<void>; readonly release: () => void } {
  let release = (): void => {}
  let start = (): void => {}
  const released = new Promise<void>((resolve) => { release = resolve })
  const started = new Promise<void>((resolve) => { start = resolve })
  return {
    started,
    release: () => { release() },
    reply: async function* (options) {
      start()
      const { signal: requestSignal } = options
      await Promise.race([released, new Promise<void>((resolve) => { requestSignal?.addEventListener('abort', () => { resolve() }, { once: true }) })])
      requestSignal?.throwIfAborted()
      yield* textReply(text)(options)
    },
  }
}

const note = (body: string, startLine = 4, endLine = startLine): ReviewNoteDraft => ({ path: 'src/app.ts', startLine, endLine, body })

describe('saveNote through real Loader composition', () => {
  it('records the note and shows it open', async () => {
    const { ctx, session, log } = await bench()
    const id = await ctx.urjarvisReviewLoop.saveNote(session, note('Rename this', 3, 5), signal())
    expect(notesOf(ctx, session)).toEqual([{ id, path: 'src/app.ts', startLine: 3, endLine: 5, body: 'Rename this', state: 'open' }])
    expect(log).toEqual([{ record: { action: 'save', note: { id, path: 'src/app.ts', startLine: 3, endLine: 5, body: 'Rename this' } } }])
    expect(await ctx.urjarvisReviewLoop.saveNote(session, note('Again'), signal())).not.toBe(id)
  })

  it('refuses notes without text, too long, or without valid lines, and notes past the limit', async () => {
    const { ctx, session, log } = await bench(['maxNotes: 2', 'maxNoteChars: 10'])
    for (const draft of [
      note(' \n '), note('x'.repeat(11)), { ...note('ok'), path: '' }, note('ok', 0, 1), note('ok', 5, 4), note('ok', 1.5, 2),
      note('ok', 1, Number.MAX_SAFE_INTEGER + 1),
    ]) {
      expect(await failure(ctx.urjarvisReviewLoop.saveNote(session, draft, signal()))).toMatchObject({ code: 'urjarvisReviewLoop/note-invalid' })
    }
    await ctx.urjarvisReviewLoop.saveNote(session, note('x'.repeat(10)), signal())
    await ctx.urjarvisReviewLoop.saveNote(session, note('second'), signal())
    expect(await failure(ctx.urjarvisReviewLoop.saveNote(session, note('third'), signal()))).toEqual(expect.objectContaining({
      code: 'urjarvisReviewLoop/too-many-notes', message: 'The Session keeps 2 notes already',
    }))
    expect(log).toHaveLength(2)
  })
})

describe('sendNotes through real Loader composition', () => {
  it('hands the open notes to the agent as one message in Orca format and marks them handled when the turn completes', async () => {
    const { ctx, model, agent, session, log } = await bench()
    const first = await ctx.urjarvisReviewLoop.saveNote(session, note('Use "const"\nhere'), signal())
    const second = await ctx.urjarvisReviewLoop.saveNote(session, { path: 'README.md', startLine: 2, endLine: 6, body: 'Shorten' }, signal())
    model.replies.push(textReply('Done.'))
    expect(await ctx.urjarvisReviewLoop.sendNotes(session, null, signal())).toEqual({ kind: 'sent', notes: 2 })
    await agent.whenIdle()
    expect(model.requests).toHaveLength(1)
    expect(lastUserText(model.requests[0])).toBe(
      'File: src/app.ts\nLine: 4\nUser comment: "Use \\"const\\"\\nhere"\n\nFile: README.md\nLines: 2-6\nUser comment: "Shorten"',
    )
    expect(statesOf(ctx, session)).toEqual(['Use "const"\nhere:handled', 'Shorten:handled'])
    // The send record names the message before the turn that takes it starts.
    const send = log[2]
    const messageId = send !== undefined && 'record' in send && send.record.action === 'send' ? send.record.messageId : undefined
    expect(send).toEqual({ record: { action: 'send', ids: [first, second], messageId } })
    expect(messageId).toMatch(/\S/)
    expect(log[3]).toEqual({ message: messageId })
    expect(await ctx.urjarvisReviewLoop.sendNotes(session, null, signal())).toEqual({ kind: 'nothing' })
    expect(model.requests).toHaveLength(1)
  })

  it('keeps notes sent while the agent works, working during their turn, and open again when that turn is cancelled', async () => {
    const { ctx, model, agent, session } = await bench()
    await ctx.urjarvisReviewLoop.saveNote(session, note('Check this'), signal())
    const busy = gated('Busy.')
    const notesTurn = gated('Never.')
    model.replies.push(busy.reply, notesTurn.reply)
    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'Start.' }], source: { kind: 'user' } }))
    await busy.started
    await ctx.urjarvisReviewLoop.sendNotes(session, null, signal())
    expect(statesOf(ctx, session)).toEqual(['Check this:sent'])
    busy.release()
    await notesTurn.started
    expect(statesOf(ctx, session)).toEqual(['Check this:working'])
    agent.cancel({ kind: 'user' })
    await agent.whenIdle()
    expect(statesOf(ctx, session)).toEqual(['Check this:open'])
  })

  it('sends only the listed notes that are open', async () => {
    const { ctx, model, agent, session } = await bench()
    const first = await ctx.urjarvisReviewLoop.saveNote(session, note('First'), signal())
    const second = await ctx.urjarvisReviewLoop.saveNote(session, note('Second', 8), signal())
    const third = await ctx.urjarvisReviewLoop.saveNote(session, note('Third'), signal())
    await ctx.urjarvisReviewLoop.changeNotes(session, 'handled', [third], signal())
    model.replies.push(textReply('Done.'))
    expect(await ctx.urjarvisReviewLoop.sendNotes(session, [second, third], signal())).toEqual({ kind: 'sent', notes: 1 })
    await agent.whenIdle()
    expect(lastUserText(model.requests[0])).toBe('File: src/app.ts\nLine: 8\nUser comment: "Second"')
    expect(statesOf(ctx, session)).toEqual(['First:open', 'Second:handled', 'Third:handled'])
    expect(await ctx.urjarvisReviewLoop.sendNotes(session, [third], signal())).toEqual({ kind: 'nothing' })
    expect(await failure(ctx.urjarvisReviewLoop.sendNotes(session, [first, brandString<ReviewNoteId>('gone')], signal())))
      .toMatchObject({ code: 'urjarvisReviewLoop/note-missing' })
  })

  it('refuses to send without an agent and leaves the notes open', async () => {
    const { ctx } = await bench()
    const session = await createTestSession(ctx, root)
    await ctx.urjarvisReviewLoop.saveNote(session, note('Alone'), signal())
    expect(await failure(ctx.urjarvisReviewLoop.sendNotes(session, null, signal()))).toMatchObject({ code: 'urjarvisReviewLoop/no-agent' })
    expect(statesOf(ctx, session)).toEqual(['Alone:open'])
  })
})

describe('changeNotes through real Loader composition', () => {
  it('marks notes handled, reopens them, deletes them, and refuses unknown ones', async () => {
    const { ctx, session, log } = await bench()
    const first = await ctx.urjarvisReviewLoop.saveNote(session, note('First'), signal())
    const second = await ctx.urjarvisReviewLoop.saveNote(session, note('Second'), signal())
    await ctx.urjarvisReviewLoop.changeNotes(session, 'handled', [first, second], signal())
    expect(statesOf(ctx, session)).toEqual(['First:handled', 'Second:handled'])
    await ctx.urjarvisReviewLoop.changeNotes(session, 'reopen', [second], signal())
    expect(statesOf(ctx, session)).toEqual(['First:handled', 'Second:open'])
    await ctx.urjarvisReviewLoop.changeNotes(session, 'delete', [first], signal())
    expect(statesOf(ctx, session)).toEqual(['Second:open'])
    expect(await failure(ctx.urjarvisReviewLoop.changeNotes(session, 'delete', [first], signal()))).toEqual(expect.objectContaining({
      code: 'urjarvisReviewLoop/note-missing', message: 'A note does not exist any more',
    }))
    expect(log.slice(2)).toEqual([
      { record: { action: 'handled', ids: [first, second] } },
      { record: { action: 'reopen', ids: [second] } },
      { record: { action: 'delete', ids: [first] } },
    ])
  })

  it('stops each method when its caller cancels', async () => {
    const { ctx, session, log } = await bench()
    const cancelled = AbortSignal.abort(new Error('stopped'))
    for (const operation of [
      ctx.urjarvisReviewLoop.saveNote(session, note('x'), cancelled),
      ctx.urjarvisReviewLoop.sendNotes(session, null, cancelled),
      ctx.urjarvisReviewLoop.changeNotes(session, 'delete', [], cancelled),
    ]) expect(await failure(operation)).toMatchObject({ message: 'stopped' })
    expect(log).toEqual([])
  })
})
