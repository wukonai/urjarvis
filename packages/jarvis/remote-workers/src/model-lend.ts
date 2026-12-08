/**
 * The sending side of lending a model. While at least one task runs on a computer, this computer collects that
 * computer's model requests with long requests and runs each on the model the task's parent Session used when it sent
 * the task, through its own model service and credentials; the output goes back in numbered batches. Retries happen on
 * the worker, which sees each failure as the model's.
 */

import { setTimeout as sleep } from 'node:timers/promises'
import type { ModelSelection } from '@deepseek-ai/dsh-agent'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { GenerateOptions, LlmRuntime, ReasoningEffortId, RequestMessage, StreamChunk } from '@deepseek-ai/dsh-llm'
import type { SessionId } from '@deepseek-ai/dsh-session'
import { chunksReply, nextReply } from './model-wire.ts'
import type { ModelRequest } from './model-wire.ts'
import type { SenderSide } from './sender.ts'
import type { MachineId, MachineView } from './types.ts'

/** What lending needs from the plugin's configuration. */
export interface LendOptions {
  /** Longest wait of one collecting request; also the longest pause between two output batches. */
  readonly pollWaitMs: number
  readonly requestTimeoutMs: number
  /** First pause before asking an unreachable computer again; each later pause doubles, up to 30 times it. */
  readonly retryDelayMs: number
  /** Largest model request or output batch, in bytes. */
  readonly maxModelBytes: number
}

/** The models lent to one computer while its tasks run. */
interface Lending {
  tasks: number
  readonly models: Map<string, ModelSelection>
  readonly stop: AbortController
}

/** The longest pause between two collecting requests, as a multiple of the first. */
const MAX_RETRY_FACTOR = 30

/** Lends models to paired computers. */
export class ModelLending {
  private readonly lendings = new Map<MachineId, Lending>()

  /**
   * @param llm - the model service that runs lent requests.
   * @param sender - the paired computers.
   * @param options - limits.
   */
  constructor(private readonly llm: LlmRuntime, private readonly sender: SenderSide, private readonly options: LendOptions) {}

  /**
   * Lend a model to a computer for one task.
   * @param machine - the computer.
   * @param selection - the model, by its route here.
   * @returns the function that ends the loan when the task ends, to call once; the last one stops collecting.
   */
  lend(machine: MachineView, selection: ModelSelection): () => void {
    let lending = this.lendings.get(machine.id)
    if (lending === undefined) {
      lending = { tasks: 0, models: new Map(), stop: new AbortController() }
      this.lendings.set(machine.id, lending)
      void this.collect(machine, lending)
    }
    lending.tasks += 1
    lending.models.set(selection.model, selection)
    const current = lending
    return () => {
      current.tasks -= 1
      if (current.tasks > 0) return
      current.stop.abort(new Error('no task runs there'))
      if (this.lendings.get(machine.id) === current) this.lendings.delete(machine.id)
    }
  }

  /** Stop every loan. */
  dispose(): void {
    for (const lending of this.lendings.values()) lending.stop.abort(new Error('the plugin stopped'))
    this.lendings.clear()
  }

  private async collect(machine: MachineView, lending: Lending): Promise<void> {
    const { pollWaitMs, requestTimeoutMs, retryDelayMs, maxModelBytes } = this.options
    const signal = lending.stop.signal
    let delay = retryDelayMs
    while (!signal.aborted) {
      let ok = false
      try {
        const result = await this.sender.request(machine.id, '/v1/model/next', { waitMs: pollWaitMs }, signal, {
          timeoutMs: pollWaitMs + requestTimeoutMs, maxBodyBytes: maxModelBytes,
        })
        const reply = result.kind === 'ok' ? nextReply.safeParse(result.result) : undefined
        if (reply?.success === true) {
          ok = true
          if (reply.data.call !== null) void this.serve(machine, lending, reply.data.call.id, reply.data.call.request)
        }
      } catch (error) {
        // Unpaired meanwhile: the task notices on its own.
        void error
        return
      }
      if (ok) {
        delay = retryDelayMs
        continue
      }
      try {
        await sleep(delay, undefined, { signal })
      } catch (error) {
        // Stopped while waiting to ask again.
        void error
        return
      }
      delay = Math.min(delay * 2, retryDelayMs * MAX_RETRY_FACTOR)
    }
  }

  private async serve(machine: MachineView, lending: Lending, callId: string, request: ModelRequest): Promise<void> {
    const stop = new AbortController()
    const stopAll = () => { stop.abort(lending.stop.signal.reason) }
    lending.stop.signal.addEventListener('abort', stopAll, { once: true })
    const outbox = new Outbox((chunks, seq, end) => this.post(machine, callId, chunks, seq, end), this.options.pollWaitMs / 2, () => {
      stop.abort(new Error('the computer no longer wants the output'))
    })
    try {
      const selection = lending.models.get(request.model)
      if (selection === undefined) {
        const lent = [...lending.models.keys()].join(', ')
        outbox.push(failure(`This computer lends ${machine.name} only ${lent}, not ${request.model}`, 'MODEL_UNSUPPORTED'))
        return
      }
      for await (const chunk of this.llm.stream(generateOptions(request, selection, stop.signal))) {
        outbox.push(chunk)
      }
    } catch (error) {
      outbox.push(failure(`The model request failed on this computer: ${String(error)}`, 'UNKNOWN'))
    } finally {
      lending.stop.signal.removeEventListener('abort', stopAll)
      outbox.end()
      await outbox.done
    }
  }

  /** Post one batch, repeating it until the computer answers or the worker has given up on the request. */
  private async post(machine: MachineView, callId: string, chunks: readonly StreamChunk[], seq: number, end: boolean): Promise<boolean> {
    const { pollWaitMs, requestTimeoutMs, retryDelayMs, maxModelBytes } = this.options
    const since = Date.now()
    let delay = retryDelayMs
    for (;;) {
      try {
        const result = await this.sender.request(machine.id, '/v1/model/chunks', { callId, seq, chunks, end }, AbortSignal.timeout(requestTimeoutMs), {
          maxBodyBytes: maxModelBytes,
        })
        if (result.kind === 'ok') {
          const reply = chunksReply.safeParse(result.result)
          return reply.success && !reply.data.stop
        }
        if (result.kind === 'failed') return false
      } catch (error) {
        // Unpaired meanwhile.
        void error
        return false
      }
      if (Date.now() - since >= pollWaitMs + requestTimeoutMs) return false
      await sleep(delay)
      delay = Math.min(delay * 2, retryDelayMs * MAX_RETRY_FACTOR)
    }
  }
}

/**
 * The request as this computer runs it: on the lent model's route, with the earlier answers of the worker's route
 * attributed to it, so the route's adapter reads the replay state of its own responses.
 * @param request - the worker's request.
 * @param selection - the lent model.
 * @param signal - cancellation.
 * @returns the request.
 */
export function generateOptions(request: ModelRequest, selection: ModelSelection, signal: AbortSignal): GenerateOptions {
  const messages = request.messages.map((message): RequestMessage => {
    if (message.role !== 'assistant' || message.source.provider !== request.route) return message
    return { ...message, source: { ...message.source, provider: selection.provider } }
  })
  return {
    provider: selection.provider, model: selection.model, messages, signal,
    ...request.reasoningEffort === undefined ? {} : { reasoningEffort: brandString<ReasoningEffortId>(request.reasoningEffort) },
    ...request.system === undefined ? {} : { system: request.system },
    ...request.tools === undefined ? {} : { tools: request.tools },
    ...request.temperature === undefined ? {} : { temperature: request.temperature },
    ...request.maxTokens === undefined ? {} : { maxTokens: request.maxTokens },
    ...request.stop === undefined ? {} : { stop: request.stop },
    ...request.sessionId === undefined ? {} : { sessionId: brandString<SessionId>(request.sessionId) },
  }
}

function failure(message: string, code: string): StreamChunk {
  return { type: 'finish', reason: { kind: 'error', failure: { message, code } } }
}

/**
 * Sends one request's output in order, one batch at a time: what arrives while a batch is in flight goes in the next,
 * and a quiet request still sends an empty batch every heartbeat so the worker knows it runs.
 */
class Outbox {
  /** Settles once the last batch is sent or the computer stopped taking them. */
  readonly done: Promise<void>
  private readonly pending: StreamChunk[] = []
  private closed = false
  private wake: (() => void) | undefined

  /**
   * @param send - posts one batch; resolves false when the computer stopped taking them.
   * @param heartbeatMs - longest pause between two batches.
   * @param stopped - called once when the computer stopped taking batches.
   */
  constructor(
    private readonly send: (chunks: readonly StreamChunk[], seq: number, end: boolean) => Promise<boolean>,
    private readonly heartbeatMs: number,
    private readonly stopped: () => void,
  ) {
    this.done = this.run()
  }

  push(chunk: StreamChunk): void {
    this.pending.push(chunk)
    this.wake?.()
  }

  end(): void {
    this.closed = true
    this.wake?.()
  }

  private async run(): Promise<void> {
    for (let seq = 0; ; seq += 1) {
      if (this.pending.length === 0 && !this.closed) await this.quiet()
      const end = this.closed
      if (!await this.send(this.pending.splice(0), seq, end)) {
        this.stopped()
        return
      }
      if (end) return
    }
  }

  private quiet(): Promise<void> {
    const { promise, resolve } = Promise.withResolvers<void>()
    const timer = setTimeout(() => { this.wake?.() }, this.heartbeatMs)
    this.wake = () => {
      this.wake = undefined
      clearTimeout(timer)
      resolve()
    }
    return promise
  }
}
