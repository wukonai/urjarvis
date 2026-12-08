/**
 * The worker side of borrowing a model: a model adapter with one route per computer that lent this one a model with
 * a task. A request on such a route waits in a queue until that computer collects it with `/v1/model/next`, which it
 * does only while one of its tasks runs here; its output then arrives in numbered batches through `/v1/model/chunks`.
 * The routes declare text input only, so images reach the lending computer as text placeholders.
 */

import { randomUUID } from 'node:crypto'
import { LlmAdapter, LlmError } from '@deepseek-ai/dsh-llm'
import type {
  AdapterRegistrationHandle, GenerateOptions, LlmModelInfo, LlmProviderInfo, LlmResolvedModelInfo, LlmRuntime, RequestMessage, StreamChunk,
} from '@deepseek-ai/dsh-llm'
import { chunksRequest, nextRequest } from './model-wire.ts'
import type { LentModel, ModelRequest, NextReply } from './model-wire.ts'
import type { CoordinatorId } from './types.ts'
import { WireError } from './wire.ts'
import type { Requester } from './worker-tasks.ts'

/** What borrowing needs from the plugin's configuration. */
export interface BorrowOptions {
  /** Prefix of a route; the lending computer's ID follows it. */
  readonly routePrefix: string
  /** Longest a request waits for its lending computer to collect it, in milliseconds. */
  readonly pickupMs: number
  /** Longest silence of the lending computer while it runs a request, in milliseconds. */
  readonly idleMs: number
  /** Longest hold of one collecting request, in milliseconds. */
  readonly maxWaitMs: number
}

/** A model request between its start and its end. */
interface Call {
  readonly id: string
  readonly request: ModelRequest
  collected: boolean
  /** The adapter no longer wants the output. */
  stopped: boolean
  /** The last batch arrived. */
  ended: boolean
  /** Number of the next expected batch. */
  seq: number
  readonly chunks: StreamChunk[]
  wake: (() => void) | undefined
}

/** A computer that lent this one a model. */
interface Lender {
  name: string
  readonly route: string
  readonly models: Map<string, LentModel>
  readonly queue: Call[]
  readonly collectors: Set<(call: Call) => void>
  readonly calls: Map<string, Call>
}

/** Borrowed models of one worker. */
export class BorrowedModels extends LlmAdapter {
  private readonly lenders = new Map<CoordinatorId, Lender>()
  private llm: LlmRuntime | undefined
  private registration: AdapterRegistrationHandle | undefined

  /** @param options - route prefix and time limits. */
  constructor(private readonly options: BorrowOptions) {
    super()
  }

  /**
   * Serve the routes through a model service until the returned function runs.
   * @param llm - the model service of the plugin's context.
   * @returns the function that withdraws the routes.
   */
  attach(llm: LlmRuntime): () => void {
    this.llm = llm
    this.sync()
    return () => {
      this.registration?.()
      this.registration = undefined
      this.llm = undefined
    }
  }

  /**
   * Record the model a computer lends with a task.
   * @param requester - the lending computer.
   * @param model - the model.
   * @returns the route that reaches the model.
   */
  lend(requester: Requester, model: LentModel): string {
    const lender = this.lender(requester)
    lender.models.set(model.id, model)
    this.sync()
    return lender.route
  }

  /**
   * Forget an unpaired computer: its route goes, and its requests fail.
   * @param id - the computer.
   */
  forget(id: CoordinatorId): void {
    const lender = this.lenders.get(id)
    if (lender === undefined) return
    this.lenders.delete(id)
    for (const call of [...lender.queue, ...lender.calls.values()]) {
      call.stopped = true
      call.wake?.()
    }
    this.sync()
  }

  /**
   * Serve one borrowing request.
   * @param path - request path.
   * @param requester - the lending computer.
   * @param body - parsed JSON body.
   * @param signal - ends when the lending computer stops waiting.
   * @returns the reply, or undefined when the path is not a borrowing request.
   */
  handle(path: string, requester: Requester, body: unknown, signal: AbortSignal): Promise<unknown> | undefined {
    switch (path) {
      case '/v1/model/next': {
        const parsed = nextRequest.safeParse(body)
        if (!parsed.success) throw new WireError('bad-request', 'The model request is malformed')
        return this.next(this.lender(requester), Math.min(parsed.data.waitMs, this.options.maxWaitMs), signal)
      }
      case '/v1/model/chunks': {
        const parsed = chunksRequest.safeParse(body)
        if (!parsed.success) throw new WireError('bad-request', 'The model output is malformed')
        const { callId, seq, chunks, end } = parsed.data
        const call = this.lenders.get(requester.id)?.calls.get(callId)
        if (call === undefined || call.stopped) return Promise.resolve({ stop: true })
        // A repeated batch whose reply was lost.
        if (seq < call.seq) return Promise.resolve({ stop: false })
        if (seq > call.seq) throw new WireError('bad-request', 'A batch of model output is missing')
        call.seq += 1
        call.chunks.push(...chunks)
        call.ended = end
        call.wake?.()
        return Promise.resolve({ stop: false })
      }
      default: return undefined
    }
  }

  override providerInfo(provider: string): LlmProviderInfo {
    const lender = this.byRoute(provider)
    return { id: provider, name: lender === undefined ? provider : `${lender.name} (paired computer)` }
  }

  override listModels(provider: string): Promise<readonly LlmModelInfo[]> {
    const models = [...this.byRoute(provider)?.models.values() ?? []]
    return Promise.resolve(models.map(model => ({ provider, id: model.id, name: model.name, inputModalities: ['text'] })))
  }

  override resolveModel(provider: string, model: string): Promise<LlmResolvedModelInfo> {
    const lent = this.byRoute(provider)?.models.get(model)
    return Promise.resolve({
      provider, id: model, name: lent?.name ?? model, inputModalities: ['text'],
      ...lent?.contextWindow === undefined ? {} : { context: { contextWindow: lent.contextWindow } },
      ...lent?.defaultMaxTokens === undefined ? {} : { defaultMaxTokens: lent.defaultMaxTokens },
      ...lent?.reasoning === undefined ? {} : { reasoning: lent.reasoning },
    })
  }

  override async * stream(options: GenerateOptions): AsyncGenerator<StreamChunk> {
    const lender = this.byRoute(options.provider)
    if (lender === undefined) throw new LlmError(`No paired computer lends this computer the model of ${options.provider}`, 'NO_ADAPTER')
    const call: Call = {
      id: randomUUID(), request: requestOf(options), collected: false, stopped: false, ended: false, seq: 0, chunks: [], wake: undefined,
    }
    const [collector] = lender.collectors
    if (collector === undefined) lender.queue.push(call)
    else collector(call)
    try {
      for (;;) {
        const chunk = call.chunks.shift()
        if (chunk !== undefined) {
          yield chunk
          if (chunk.type === 'finish') return
          continue
        }
        if (call.stopped) throw new LlmError(`${lender.name} was unpaired from this computer during the model request`, 'TRANSPORT')
        if (call.ended) throw new LlmError(`${lender.name} ended the model output without finishing it`, 'STREAM_CLOSED')
        const collected = call.collected
        if (!await wakeOf(call, collected ? this.options.idleMs : this.options.pickupMs, options.signal)) {
          throw new LlmError(collected
            ? `Lost contact with ${lender.name} during the model request`
            : `${lender.name} did not collect the model request; it lends its model only while one of its tasks runs on this computer, so pick another model to continue here`,
          'TRANSPORT')
        }
      }
    } finally {
      call.stopped = true
      const queued = lender.queue.indexOf(call)
      if (queued >= 0) lender.queue.splice(queued, 1)
      lender.calls.delete(call.id)
    }
  }

  private next(lender: Lender, waitMs: number, signal: AbortSignal): Promise<NextReply> {
    const collect = (call: Call): NextReply => {
      call.collected = true
      lender.calls.set(call.id, call)
      call.wake?.()
      return { call: { id: call.id, request: call.request } }
    }
    const queued = lender.queue.shift()
    if (queued !== undefined) return Promise.resolve(collect(queued))
    const { promise, resolve } = Promise.withResolvers<NextReply>()
    const done = (reply: NextReply) => {
      lender.collectors.delete(collector)
      clearTimeout(timer)
      signal.removeEventListener('abort', aborted)
      resolve(reply)
    }
    const collector = (call: Call) => { done(collect(call)) }
    const aborted = () => { done({ call: null }) }
    const timer = setTimeout(aborted, waitMs)
    signal.addEventListener('abort', aborted, { once: true })
    lender.collectors.add(collector)
    return promise
  }

  private lender(requester: Requester): Lender {
    let lender = this.lenders.get(requester.id)
    if (lender === undefined) {
      lender = {
        name: requester.name, route: `${this.options.routePrefix}${requester.id}`, models: new Map(), queue: [], collectors: new Set(), calls: new Map(),
      }
      this.lenders.set(requester.id, lender)
    }
    lender.name = requester.name
    return lender
  }

  private byRoute(route: string): Lender | undefined {
    for (const lender of this.lenders.values()) if (lender.route === route) return lender
    return undefined
  }

  private sync(): void {
    const llm = this.llm
    if (llm === undefined) return
    const routes = [...this.lenders.values()].filter(lender => lender.models.size > 0).map(lender => lender.route)
    if (this.registration !== undefined) this.registration.replace(routes)
    else if (routes.length > 0) this.registration = llm.registerAdapter(routes, this)
  }
}

/**
 * The request a lending computer runs. Replay state of other routes goes, because only the lending computer's adapter
 * can read the state its own responses carry.
 * @param options - the request on a borrowed route.
 * @returns the request without its route and cancellation.
 */
function requestOf(options: GenerateOptions): ModelRequest {
  const messages = options.messages.map((message): RequestMessage => {
    if (message.role !== 'assistant' || message.source.replayState === undefined || message.source.provider === options.provider) return message
    return { ...message, source: { kind: 'model' as const, provider: message.source.provider, model: message.source.model } }
  })
  return {
    route: options.provider, model: options.model, messages,
    ...options.reasoningEffort === undefined ? {} : { reasoningEffort: options.reasoningEffort },
    ...options.system === undefined ? {} : { system: options.system },
    ...options.tools === undefined ? {} : { tools: options.tools },
    ...options.temperature === undefined ? {} : { temperature: options.temperature },
    ...options.maxTokens === undefined ? {} : { maxTokens: options.maxTokens },
    ...options.stop === undefined ? {} : { stop: options.stop },
    ...options.sessionId === undefined ? {} : { sessionId: options.sessionId },
  }
}

/**
 * Wait until a request has news.
 * @param call - the request.
 * @param limitMs - longest wait.
 * @param signal - the request's cancellation.
 * @returns true when news came, false when the limit passed first.
 * @throws `ABORTED` when the request is stopped.
 */
function wakeOf(call: Call, limitMs: number, signal: AbortSignal | undefined): Promise<boolean> {
  const { promise, resolve, reject } = Promise.withResolvers<boolean>()
  const done = () => {
    call.wake = undefined
    clearTimeout(timer)
    signal?.removeEventListener('abort', aborted)
  }
  const aborted = () => {
    done()
    reject(new LlmError('The model request was stopped', 'ABORTED'))
  }
  const timer = setTimeout(() => {
    done()
    resolve(false)
  }, limitMs)
  call.wake = () => {
    done()
    resolve(true)
  }
  if (signal?.aborted === true) aborted()
  else signal?.addEventListener('abort', aborted, { once: true })
  return promise
}
