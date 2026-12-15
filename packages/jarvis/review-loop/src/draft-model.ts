/**
 * One draft request to the Session's current model: the prompt goes out as a single one-request user input, after a
 * log-only plugin record of the exact request, and the reply's text comes back for the draft readers.
 */

import type { Context } from '@deepseek-ai/cordis'
import type { ModelSelection } from '@deepseek-ai/dsh-agent'
import { BlockAssembler } from '@deepseek-ai/dsh-llm'
import type { FinishReason, GenerateOptions, ReasoningEffortId, RequestUserInput } from '@deepseek-ai/dsh-llm'
import { appendPluginRecord } from '@deepseek-ai/dsh-session-store'
import type { Session } from '@deepseek-ai/dsh-session'
import { deadline, timeoutOf } from '@deepseek-ai/dsh-timeout'
import { RemoteError } from '@deepseek-ai/dsh-typert-protocol'

declare module '@deepseek-ai/dsh-llm/types' {
  interface LlmRequestPurposeMap {
    'urjarvis-review-loop-draft': true
  }
}

/** What a draft request writes: a commit message or the fields of a new change request. */
export type DraftKind = 'commit' | 'change-request'

/** Log-only record of one draft request, written before the request is sent. */
export interface DraftRequestRecord {
  /** What the request drafts. */
  readonly draft: DraftKind
  /** Exact route of the request. */
  readonly route: { readonly provider: string; readonly model: string }
  /** Exact messages of the request: the prompt as one user input. */
  readonly messages: readonly RequestUserInput[]
  /** Output-token cap of the request. */
  readonly maxTokens: number
  /** Reasoning effort of the request, when it sets one. */
  readonly reasoningEffort?: ReasoningEffortId
}

/** Record type of {@link DraftRequestRecord}. */
export const DRAFT_REQUEST_RECORD = 'plugin:urjarvis-review-loop/draft-request'

declare module '@deepseek-ai/dsh-session/types' {
  interface PluginRecordMap {
    /** Log-only record of one review loop draft request to the Session's current model, written before it is sent. */
    'plugin:urjarvis-review-loop/draft-request': DraftRequestRecord
  }
}

/** Timeout reason code of a draft request. */
const DRAFT_TIMEOUT_CODE = 'URJARVIS_REVIEW_LOOP_DRAFT_TIMEOUT'

/** Limits of one draft request. */
export interface DraftLimits {
  /** Output-token cap, reasoning included. */
  readonly maxTokens: number
  /** Deadline in milliseconds from preparation to the end of the reply. */
  readonly timeoutMs: number
}

/** The request a draft sends. */
export interface DraftRequest {
  /** What the request drafts. */
  readonly draft: DraftKind
  /** The model's route and reasoning effort, as the Session's Agent would use them next. */
  readonly selection: Readonly<ModelSelection>
  /** The prompt. */
  readonly prompt: string
  /** Limits of the request. */
  readonly limits: DraftLimits
}

/** The reply's text, for a reply that ended; a reply cut at the token cap or failed carries no draft. */
function replyText(assembler: BlockAssembler, finish: FinishReason, maxTokens: number): string {
  switch (finish.kind) {
    case 'stop':
    case 'tool-calls':
      return assembler.blocks().flatMap(block => block.type === 'text' ? [block.text] : []).join('')
    case 'max-tokens':
      throw new RemoteError('urjarvisReviewLoop/draft-failed', `The model's reply exceeded the cap of ${maxTokens} output tokens`, {})
    case 'error':
    case 'aborted':
      throw new RemoteError('urjarvisReviewLoop/draft-failed', finish.failure.message, {})
    /* v8 ignore next 3 -- FinishReasonMap is merge-extensible; an adapter's own reason carries no draft text. */
    default:
      throw new RemoteError('urjarvisReviewLoop/draft-failed', 'The model stopped for a reason this draft cannot use', {})
  }
}

/**
 * Send a draft prompt to the Session's current model and read the text of its reply. The plugin record of the exact
 * request is appended to the Session's log once the route is prepared, before the request is sent.
 * @param ctx - context with the LLM runtime.
 * @param session - Session whose model drafts and whose log records the request.
 * @param request - what to draft, the route, the prompt, and the limits.
 * @param signal - request cancellation.
 * @returns the reply's text blocks, joined.
 * @throws `signal.reason` when the caller cancels; `urjarvisReviewLoop/draft-failed` when the route cannot be prepared,
 * the request fails or passes `timeoutMs`, or the reply stops at `maxTokens`.
 */
export async function draftWithModel(ctx: Context, session: Session, request: DraftRequest, signal: AbortSignal): Promise<string> {
  const { selection, limits } = request
  const messages: RequestUserInput[] = [{ role: 'user', content: [{ type: 'text', text: request.prompt }] }]
  using limit = deadline(signal, limits.timeoutMs, DRAFT_TIMEOUT_CODE)
  try {
    const call = await ctx.llm.prepareCall({ ...selection, maxTokens: limits.maxTokens }, limit.signal)
    const options: GenerateOptions = {
      ...call.config, messages, sessionId: session.id, purpose: 'urjarvis-review-loop-draft', signal: limit.signal,
    }
    appendPluginRecord(session, DRAFT_REQUEST_RECORD, {
      draft: request.draft,
      route: { provider: selection.provider, model: selection.model },
      messages,
      maxTokens: limits.maxTokens,
      ...call.config.reasoningEffort === undefined ? {} : { reasoningEffort: call.config.reasoningEffort },
    })
    const assembler = new BlockAssembler()
    for await (const chunk of call.stream(options)) assembler.push(chunk)
    limit.signal.throwIfAborted()
    return replyText(assembler, assembler.finish, limits.maxTokens)
  } catch (error) {
    signal.throwIfAborted()
    if (error instanceof RemoteError) throw error
    const reason = timeoutOf(limit.signal) !== undefined
      ? `The model did not finish within ${limits.timeoutMs} ms`
      : error instanceof Error ? error.message : String(error)
    throw new RemoteError('urjarvisReviewLoop/draft-failed', reason, {})
  }
}
