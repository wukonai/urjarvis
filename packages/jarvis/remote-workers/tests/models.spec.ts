/**
 * The worker side of borrowing a model on a real model service: a lent model's route, its requests collected and
 * answered in numbered batches, and each way a request fails when the lending computer does not collect it, goes
 * silent, ends early, is unpaired, or the request is stopped.
 */

import { randomUUID } from 'node:crypto'
import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import LlmRuntime, { createUserMessage } from '@deepseek-ai/dsh-llm'
import type { GenerateOptions, MessageId, ReasoningEffortId, RequestMessage, StreamChunk } from '@deepseek-ai/dsh-llm'
import type { SessionId } from '@deepseek-ai/dsh-session'
import { BorrowedModels } from '../src/model-borrow.ts'
import type { BorrowOptions } from '../src/model-borrow.ts'
import { lentModelOf } from '../src/dispatch.ts'
import { generateOptions } from '../src/model-lend.ts'
import { chunksRequest, lentModel as lentModelSchema, modelRequest } from '../src/model-wire.ts'
import type { LentModel, NextReply } from '../src/model-wire.ts'
import type { CoordinatorId } from '../src/types.ts'

const contexts: Context[] = []

afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
})

const signal = new AbortController().signal
const studio = { id: brandString<CoordinatorId>('c-1'), name: 'studio' }
const route = 'remote-computer:c-1'
const high = brandString<ReasoningEffortId>('high')
const lent: LentModel = {
  id: 'm', name: 'Model M', contextWindow: 1_000, defaultMaxTokens: 50,
  reasoning: { efforts: [{ id: high, name: 'High' }], defaultEffort: high },
}
const finish: StreamChunk = { type: 'finish', reason: { kind: 'stop' } }
const text: StreamChunk[] = [
  { type: 'block-start', index: 0, blockType: 'text' },
  { type: 'text-delta', index: 0, text: 'hi' },
]

async function attached(limits: Partial<BorrowOptions> = {}) {
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(LlmRuntime)
  const models = new BorrowedModels({ routePrefix: 'remote-computer:', pickupMs: 5_000, idleMs: 5_000, maxWaitMs: 5_000, ...limits })
  const detach = models.attach(ctx.llm)
  return { ctx, models, detach }
}

const user = createUserMessage({ content: [{ type: 'text', text: 'Hello.' }], source: { kind: 'user' } })

function answer(provider: string): RequestMessage {
  return {
    role: 'assistant', id: brandString<MessageId>(`a-${provider}`), content: [{ type: 'text', text: 'Earlier.' }],
    source: { kind: 'model', provider, model: 'm', replayState: { response: provider } },
  }
}

async function drain(stream: AsyncIterable<StreamChunk>): Promise<StreamChunk[]> {
  const chunks: StreamChunk[] = []
  for await (const chunk of stream) chunks.push(chunk)
  return chunks
}

function next(models: BorrowedModels, waitMs = 5_000, on = signal): Promise<NextReply> {
  return models.handle('/v1/model/next', studio, { waitMs }, on) as Promise<NextReply>
}

function post(models: BorrowedModels, callId: string, seq: number, chunks: readonly StreamChunk[], end: boolean) {
  return models.handle('/v1/model/chunks', studio, { callId, seq, chunks, end }, signal)
}

/** Start a request on the lent route and collect it. */
async function collected(models: BorrowedModels, ctx: Context, options: Partial<GenerateOptions> = {}) {
  const output = drain(ctx.llm.stream({ provider: route, model: 'm', messages: [user], ...options }))
  const reply = await next(models)
  return { output, call: reply.call! }
}

describe('a borrowed model', () => {
  it('serves a lent model on its own route, collected and answered in numbered batches', async () => {
    const { ctx, models, detach } = await attached()
    expect(ctx.llm.listProviders()).toEqual([])
    expect(models.lend(studio, lent)).toBe(route)
    expect(ctx.llm.listProviders()).toEqual([{ id: route, name: 'studio (paired computer)' }])
    expect(await ctx.llm.listModels('remote-computer:c-1')).toEqual([{ provider: route, id: 'm', name: 'Model M', inputModalities: ['text'] }])
    expect(await ctx.llm.resolveModelInfo(route, 'm')).toMatchObject({ context: { contextWindow: 1_000 }, defaultMaxTokens: 50 })
    expect(await ctx.llm.resolveModelInfo(route, 'other')).toEqual({ provider: route, id: 'other', name: 'other', inputModalities: ['text'] })

    // Another computer's route belongs to the same adapter, so only this adapter can drop that route's replay state.
    const laptopRoute = models.lend({ id: brandString<CoordinatorId>('c-2'), name: 'laptop' }, lent)
    const { output, call } = await collected(models, ctx, {
      messages: [user, answer(route), answer(laptopRoute), answer('elsewhere')], system: 's', temperature: 0.5, stop: ['x'],
    })
    expect(call.request).toMatchObject({ route, model: 'm', reasoningEffort: 'high', maxTokens: 50, system: 's', temperature: 0.5, stop: ['x'] })
    const [, own, ...others] = call.request.messages
    expect(own).toMatchObject({ source: { provider: route, replayState: { response: route } } })
    for (const other of others) expect(other).not.toHaveProperty('source.replayState')

    expect(await post(models, call.id, 0, text, false)).toEqual({ stop: false })
    // A repeated batch is dropped; a skipped one is refused.
    expect(await post(models, call.id, 0, text, false)).toEqual({ stop: false })
    expect(() => post(models, call.id, 2, [], false)).toThrow('A batch of model output is missing')
    expect(await post(models, call.id, 1, [{ type: 'block-end', index: 0, block: { type: 'text', text: 'hi' } }, finish], true)).toEqual({ stop: false })
    expect((await output).map(chunk => chunk.type)).toEqual(['block-start', 'text-delta', 'block-end', 'finish'])
    // The request is over, so its computer stops sending.
    expect(await post(models, call.id, 2, [], true)).toEqual({ stop: true })

    detach()
    expect(ctx.llm.listProviders()).toEqual([])
  })

  it('hands a request to a collecting request that waits, and ends a wait with nothing', async () => {
    const { ctx, models } = await attached()
    models.lend(studio, lent)
    expect(await next(models, 1)).toEqual({ call: null })
    const stopped = new AbortController()
    const waiting = next(models, 5_000, stopped.signal)
    stopped.abort()
    expect(await waiting).toEqual({ call: null })

    // The adapter queues a request as soon as it is asked for output, and the next collecting request takes it.
    const direct = models.stream({ provider: route, model: 'm', messages: [user] })[Symbol.asyncIterator]()
    const first = direct.next()
    const queued = await next(models)
    await post(models, queued.call!.id, 0, [finish], true)
    expect(await first).toEqual({ done: false, value: finish })

    const collecting = next(models)
    const output = drain(ctx.llm.stream({ provider: route, model: 'm', messages: [user], sessionId: brandString<SessionId>('s-1') }))
    const { call } = await collecting
    expect(call?.request.sessionId).toBe('s-1')
    await post(models, call!.id, 0, [finish], true)
    expect(await output).toEqual([finish])
  })

  it.each([
    ['is not collected', { pickupMs: 10 }, false, 'did not collect the model request'],
    ['goes silent', { idleMs: 10 }, true, 'Lost contact with studio during the model request'],
  ] as const)('fails a request whose computer %s', async (_case, limits, collect, message) => {
    const { ctx, models } = await attached(limits)
    models.lend(studio, lent)
    const output = drain(ctx.llm.stream({ provider: route, model: 'm', messages: [user] }))
    if (collect) await next(models)
    const [end] = await output
    expect(end).toMatchObject({ type: 'finish', reason: { kind: 'error', failure: { code: 'TRANSPORT' } } })
    expect(JSON.stringify(end)).toContain(message)
  })

  it('fails a request whose output ends without finishing, or whose computer is unpaired', async () => {
    const { ctx, models } = await attached()
    models.lend(studio, lent)
    const early = await collected(models, ctx)
    await post(models, early.call.id, 0, text, true)
    expect((await early.output).at(-1)).toMatchObject({ reason: { kind: 'error', failure: { code: 'STREAM_CLOSED' } } })

    const running = await collected(models, ctx)
    models.forget(brandString<CoordinatorId>('c-unknown'))
    models.forget(studio.id)
    expect((await running.output).at(-1)).toMatchObject({ reason: { kind: 'error', failure: { message: 'studio was unpaired from this computer during the model request' } } })
    expect(ctx.llm.listProviders()).toEqual([])
  })

  it('stops a request that its caller stops, before or while it waits', async () => {
    const { ctx, models } = await attached()
    models.lend(studio, lent)
    const before = new AbortController()
    before.abort()
    expect((await drain(ctx.llm.stream({ provider: route, model: 'm', messages: [user], signal: before.signal }))).at(-1))
      .toMatchObject({ reason: { kind: 'aborted' } })

    const during = new AbortController()
    const output = drain(ctx.llm.stream({ provider: route, model: 'm', messages: [user], signal: during.signal }))
    const { call } = await next(models)
    during.abort()
    expect((await output).at(-1)).toMatchObject({ reason: { kind: 'aborted' } })
    expect(await post(models, call!.id, 0, text, false)).toEqual({ stop: true })
  })

  it('refuses malformed requests and leaves other paths to the tasks', async () => {
    const { models } = await attached()
    expect(() => models.handle('/v1/model/next', studio, { waitMs: -1 }, signal)).toThrow('The model request is malformed')
    expect(() => models.handle('/v1/model/chunks', studio, { callId: 'x' }, signal)).toThrow('The model output is malformed')
    expect(await models.handle('/v1/model/chunks', studio, { callId: randomUUID(), seq: 0, chunks: [], end: true }, signal))
      .toEqual({ stop: true })
    expect(models.handle('/v1/other', studio, {}, signal)).toBeUndefined()
    expect(models.providerInfo('unknown-route')).toEqual({ id: 'unknown-route', name: 'unknown-route' })
    expect(await models.listModels('unknown-route')).toEqual([])
    await expect(drain(models.stream({ provider: 'unknown-route', model: 'm', messages: [] }))).rejects.toMatchObject({ code: 'NO_ADAPTER' })
  })

  it('keeps routes lent before the model service came, and serves them once it does', async () => {
    const ctx = new Context()
    contexts.push(ctx)
    await ctx.plugin(LlmRuntime)
    const models = new BorrowedModels({ routePrefix: 'remote-computer:', pickupMs: 5_000, idleMs: 5_000, maxWaitMs: 5_000 })
    models.lend(studio, lent)
    models.attach(ctx.llm)
    expect(ctx.llm.listProviders()).toEqual([{ id: route, name: 'studio (paired computer)' }])
  })
})

describe('a lent request on the lending computer', () => {
  it('runs on the lent route, with the worker route\'s answers attributed to it', () => {
    const options = generateOptions({
      route, model: 'm', reasoningEffort: 'high', messages: [user, answer(route), answer('elsewhere')], system: 's',
      tools: [{ name: 't', description: 'd', parameters: {} }], temperature: 0.5, maxTokens: 9, stop: ['x'], sessionId: 's-1',
    }, { provider: 'deepseek', model: 'deepseek-chat' }, signal)
    expect(options).toMatchObject({
      provider: 'deepseek', model: 'deepseek-chat', reasoningEffort: 'high', system: 's', temperature: 0.5, maxTokens: 9, stop: ['x'], sessionId: 's-1',
    })
    expect(options.messages[1]).toMatchObject({ source: { provider: 'deepseek', replayState: { response: route } } })
    expect(options.messages[2]).toMatchObject({ source: { provider: 'elsewhere' } })
    expect(generateOptions({ route, model: 'm', messages: [] }, { provider: 'p', model: 'q' }, signal)).toEqual({ provider: 'p', model: 'q', messages: [], signal })
  })
})

describe('the model requests between the two computers', () => {
  it('describes a lent model with what its metadata has', () => {
    expect(lentModelOf({ provider: 'p', model: 'm' }, { provider: 'p', id: 'm', name: 'M' })).toEqual({ id: 'm', name: 'M' })
    expect(lentModelOf({ provider: 'p', model: 'm', reasoningEffort: high }, {
      provider: 'p', id: 'm', name: 'M', context: { contextWindow: 9 }, defaultMaxTokens: 3, reasoning: lent.reasoning!,
    })).toEqual({ ...lent, name: 'M', contextWindow: 9, defaultMaxTokens: 3, reasoningEffort: 'high' })
    expect(lentModelSchema.safeParse(lent).success).toBe(true)
    expect(lentModelSchema.safeParse({ ...lent, reasoning: { efforts: 'none' } }).success).toBe(false)
    expect(lentModelSchema.safeParse({ ...lent, reasoning: [] }).success).toBe(false)
  })

  it.each([
    ['a message that is not an object', { messages: ['hi'] }],
    ['a message without content', { messages: [{ role: 'user' }] }],
    ['a message without a role', { messages: [{ content: [] }] }],
    ['a tool without parameters', { tools: [{ name: 't' }] }],
    ['a tool that is not an object', { tools: [null] }],
    ['a tool without a name', { tools: [{ parameters: {} }] }],
  ])('refuses a model request with %s', (_case, fields) => {
    expect(modelRequest.safeParse({ route, model: 'm', messages: [], ...fields }).success).toBe(false)
  })

  it.each([
    ['a block start without a block type', { type: 'block-start', index: 0, blockType: 1 }],
    ['a block end with a block that is not an object', { type: 'block-end', index: 0, block: 'text' }],
    ['a block end with a block without a type', { type: 'block-end', index: 0, block: {} }],
    ['usage that is not an object', { type: 'usage', usage: 3 }],
    ['a finish without a reason', { type: 'finish', reason: 'stop' }],
    ['a finish reason without a kind', { type: 'finish', reason: {} }],
    ['replay state that is not an object', { type: 'finish', reason: { kind: 'stop' }, replayState: 'x' }],
    ['replay state without a response', { type: 'finish', reason: { kind: 'stop' }, replayState: {} }],
  ])('refuses model output with %s', (_case, chunk) => {
    expect(chunksRequest.safeParse({ callId: randomUUID(), seq: 0, chunks: [chunk], end: false }).success).toBe(false)
  })

  it('accepts every kind of model output', () => {
    const chunks = [
      ...text, { type: 'reasoning-delta', index: 1, text: 'r' }, { type: 'tool-call-delta', index: 2, id: 'call-1', name: 'n', argumentsDelta: '{}' },
      { type: 'block-end', index: 0, block: { type: 'text', text: 'hi' } }, { type: 'usage', usage: { inputTokens: 1 } },
      { type: 'finish', reason: { kind: 'stop' }, replayState: { response: {} } },
    ]
    expect(chunksRequest.parse({ callId: randomUUID(), seq: 0, chunks, end: true }).chunks).toEqual(chunks)
  })
})
