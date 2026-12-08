/**
 * Bodies of the requests through which a worker borrows the model of the computer that sent it a task. Only the
 * sending computer opens connections, so it collects the worker's model requests with long requests, runs each on its
 * own model, and posts the output back in numbered batches.
 */

import { brandString } from '@deepseek-ai/dsh-brand'
import type {
  ContentBlock, ContentBlockType, FinishReason, LlmModelReasoningInfo, ReplayEnvelope, RequestMessage, StreamChunk, TokenUsage, ToolCallId,
  ToolSchema,
} from '@deepseek-ai/dsh-llm'
import { z } from 'zod'

const name = z.string().min(1).max(200)

/** A model the sending computer lends with a task: what the worker's Session sees of it. */
export const lentModel = z.object({
  /** Model ID on the sending computer. */
  id: name,
  /** Display name. */
  name,
  /** Reasoning effort the task uses; the model's default when absent. */
  reasoningEffort: name.optional(),
  contextWindow: z.number().int().positive().optional(),
  defaultMaxTokens: z.number().int().positive().optional(),
  reasoning: z.custom<LlmModelReasoningInfo>(value => isRecord(value) && Array.isArray(value.efforts)).optional(),
})
/** A lent model. */
export type LentModel = z.infer<typeof lentModel>

/** Body of `/v1/model/next`. */
export const nextRequest = z.object({ waitMs: z.number().int().min(0).max(600_000) })

const message = z.custom<RequestMessage>(value => isRecord(value) && typeof value.role === 'string' && Array.isArray(value.content))
const tool = z.custom<ToolSchema>(value => isRecord(value) && typeof value.name === 'string' && isRecord(value.parameters))

/** One model request of the worker, without its route: the sending computer picks the route of the lent model. */
export const modelRequest = z.object({
  /** The worker's route name, which the request's earlier assistant messages carry. */
  route: name,
  model: name,
  reasoningEffort: name.optional(),
  messages: z.array(message),
  system: z.string().optional(),
  tools: z.array(tool).optional(),
  temperature: z.number().optional(),
  maxTokens: z.number().int().positive().optional(),
  stop: z.array(z.string()).optional(),
  /** The worker's Session, which adapters may use to keep one conversation's requests together. */
  sessionId: z.string().min(1).max(200).optional(),
})
/** A model request. */
export type ModelRequest = z.infer<typeof modelRequest>

/** Reply to `/v1/model/next`: the oldest model request not yet collected, or none when the wait ended. */
export const nextReply = z.object({
  call: z.object({ id: z.uuid(), request: modelRequest }).nullable(),
})
/** A collected model request. */
export type NextReply = z.infer<typeof nextReply>

const index = z.number().int().min(0)
const block = z.custom<ContentBlock>(value => isRecord(value) && typeof value.type === 'string')
const usage = z.custom<TokenUsage>(isRecord)
const reason = z.custom<FinishReason>(value => isRecord(value) && typeof value.kind === 'string')
const replay = z.custom<ReplayEnvelope>(value => isRecord(value) && 'response' in value)

/** One output chunk of the model, as the stream protocol defines it. */
const chunk: z.ZodType<StreamChunk> = z.discriminatedUnion('type', [
  z.object({ type: z.literal('block-start'), index, blockType: z.custom<ContentBlockType>(value => typeof value === 'string') }),
  z.object({ type: z.literal('text-delta'), index, text: z.string() }),
  z.object({ type: z.literal('reasoning-delta'), index, text: z.string() }),
  z.object({
    type: z.literal('tool-call-delta'), index, id: z.string().min(1).transform(brandString<ToolCallId>), name: z.string().exactOptional(), argumentsDelta: z.string(),
  }),
  z.object({ type: z.literal('block-end'), index, block }),
  z.object({ type: z.literal('usage'), usage }),
  z.object({ type: z.literal('finish'), reason, replayState: replay.exactOptional() }),
])

/** Body of `/v1/model/chunks`: the next batch of one model request's output; an empty batch says the request runs. */
export const chunksRequest = z.object({
  callId: z.uuid(),
  /** Batch number, from 0; the sender repeats a batch whose reply it lost. */
  seq: z.number().int().min(0),
  chunks: z.array(chunk),
  /** Whether this is the last batch. */
  end: z.boolean(),
})
/** A batch of model output. */
export type ChunksRequest = z.infer<typeof chunksRequest>

/** Reply to `/v1/model/chunks`. */
export const chunksReply = z.object({
  /** Whether the worker no longer wants the output, so the sending computer stops the request. */
  stop: z.boolean(),
})

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
