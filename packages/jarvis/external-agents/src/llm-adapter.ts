/**
 * LLM adapter that routes main-session turns directly through locally discovered external agents
 * (Claude Code, Codex CLI, Gemini CLI, WorkBuddy, Qwen Office, Doubao Office, custom CLIs).
 *
 * Enables zero-login operation: users with no URJARVIS Cloud account and no API keys can select
 * any ready local external agent as the coordinator brain in the main chat composer, preserving
 * multi-turn native session resume via `ExternalAgentsStore`.
 */

import type { Context } from '@deepseek-ai/cordis'
import {
  LlmAdapter,
  LlmError,
  type GenerateOptions,
  type LlmModelBadge,
  type LlmModelInfo,
  type LlmProviderInfo,
  type LlmResolvedModelInfo,
  type RequestMessage,
  type StreamChunk,
} from '@deepseek-ai/dsh-llm'
import type {
  ExternalAgentDelta,
  ExternalAgentDescriptor,
  ExternalAgentRunRequest,
  ExternalAgentRunResult,
  ExternalSessionMapping,
} from './types.ts'

/** Minimal host contract consumed by {@link ExternalAgentLlmAdapter}. */
export interface ExternalAgentLlmHost {
  listAgents(options?: { readonly force?: boolean }): Promise<readonly ExternalAgentDescriptor[]>
  getAgent(id: string): Promise<ExternalAgentDescriptor | undefined>
  getSession(id: string): Promise<ExternalSessionMapping | undefined>
  saveSession(mapping: ExternalSessionMapping): Promise<ExternalSessionMapping>
  run(request: ExternalAgentRunRequest): Promise<ExternalAgentRunResult>
}

const DEFAULT_PROVIDER_NAME = 'Local External Agents'

function extractTextFromMessage(message: RequestMessage): string {
  const content = message.content
  if (typeof content === 'string') return content
  const parts: string[] = []
  for (const block of content) {
    if (block.type === 'text') parts.push(block.text)
  }
  return parts.join('')
}

/**
 * Extract the prompt to send to the external agent.
 * - When resuming an existing native session, send only the latest user message so the
 *   external runtime's own conversation history stays clean.
 * - On the first turn, if prior turns exist in `messages`, include a concise transcript
 *   prefix followed by the latest user prompt.
 * @param options - generation options carrying the conversation messages.
 * @param hasNativeResume - whether the external CLI resumes its own stored session.
 * @returns prompt string to hand to the external agent.
 */
export function extractPromptForExternalAgent(
  options: GenerateOptions,
  hasNativeResume: boolean,
): string {
  const userMessages = options.messages.filter(m => m.role === 'user')
  const latestUser = userMessages.at(-1)
  const latestText = latestUser === undefined ? '' : extractTextFromMessage(latestUser).trim()

  if (hasNativeResume || userMessages.length <= 1) {
    return latestText
  }

  const historyLines: string[] = []
  for (const msg of options.messages.slice(0, -1)) {
    if (msg.role !== 'user' && msg.role !== 'assistant') continue
    const text = extractTextFromMessage(msg).trim()
    if (text.length === 0) continue
    historyLines.push(`${msg.role === 'user' ? 'User' : 'Assistant'}: ${text}`)
  }

  if (historyLines.length === 0) return latestText
  return `Previous conversation context:\n${historyLines.join('\n\n')}\n\nCurrent user request:\n${latestText}`
}

function badgeForAgent(agent: ExternalAgentDescriptor): LlmModelBadge {
  if (agent.category === 'office') {
    return { text: { en: 'Office Agent', zh: '办公 Agent' }, tone: 'info' }
  }
  if (agent.source === 'custom') {
    return { text: { en: 'Custom CLI', zh: '自定义 CLI' }, tone: 'neutral' }
  }
  return { text: { en: 'Local CLI', zh: '本地 CLI' }, tone: 'success' }
}

function descriptionForAgent(agent: ExternalAgentDescriptor): string {
  const parts = [agent.protocol.toUpperCase()]
  if (agent.version !== undefined) parts.push(`v${agent.version}`)
  if (agent.authState === 'logged_in') parts.push('ready')
  else if (agent.authState === 'logged_out') parts.push('login required')
  return parts.join(' · ')
}

/** Async push-to-pull queue used to bridge callback deltas into an AsyncGenerator. */
class ChunkQueue {
  private readonly buffer: StreamChunk[] = []
  private readonly waiters: Array<(result: IteratorResult<StreamChunk>) => void> = []
  private closed = false

  push(chunk: StreamChunk): void {
    if (this.closed) return
    const waiter = this.waiters.shift()
    if (waiter !== undefined) waiter({ value: chunk, done: false })
    else this.buffer.push(chunk)
  }

  close(): void {
    if (this.closed) return
    this.closed = true
    while (this.waiters.length > 0) {
      const waiter = this.waiters.shift()
      waiter?.({ value: undefined, done: true })
    }
  }

  async *[Symbol.asyncIterator](): AsyncGenerator<StreamChunk> {
    while (true) {
      const next = this.buffer.shift()
      if (next !== undefined) {
        yield next
        continue
      }
      if (this.closed) return
      const result = await new Promise<IteratorResult<StreamChunk>>((resolve) => {
        this.waiters.push(resolve)
      })
      if (result.done) return
      yield result.value
    }
  }
}

/**
 * {@link LlmAdapter} implementation backed by locally installed external CLI agents.
 */
export class ExternalAgentLlmAdapter extends LlmAdapter {
  constructor(
    private readonly ctx: Context,
    private readonly host: ExternalAgentLlmHost,
    private readonly providerName = DEFAULT_PROVIDER_NAME,
  ) {
    super()
  }

  override providerInfo(provider: string): LlmProviderInfo {
    return { id: provider, name: this.providerName }
  }

  override async listModels(provider: string): Promise<readonly LlmModelInfo[]> {
    const agents = await this.host.listAgents()
    return agents
      .filter(agent => agent.available)
      .map(agent => ({
        provider,
        id: agent.id,
        name: agent.name,
        description: descriptionForAgent(agent),
        inputModalities: ['text'] as const,
        badge: badgeForAgent(agent),
      }))
  }

  override async resolveModel(provider: string, model: string): Promise<LlmResolvedModelInfo> {
    const agent = await this.host.getAgent(model)
    return {
      provider,
      id: model,
      name: agent?.name ?? model,
      ...agent === undefined ? {} : { description: descriptionForAgent(agent) },
      inputModalities: ['text'] as const,
      context: { contextWindow: 200_000 },
    }
  }

  override async *stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    const agentId = options.model
    const agent = await this.host.getAgent(agentId)
    if (agent === undefined || !agent.available) {
      throw new LlmError(
        `Local external agent "${agentId}" is not installed or unavailable on this computer.`,
        'UNKNOWN_MODEL',
      )
    }

    const sessionKey = options.sessionId === undefined ? undefined : `main:${String(options.sessionId)}`
    const existing = sessionKey === undefined ? undefined : await this.host.getSession(sessionKey)
    const resumeSessionId = existing !== undefined && existing.agentId === agentId
      ? existing.nativeSessionId
      : undefined

    const prompt = extractPromptForExternalAgent(options, resumeSessionId !== undefined)
    if (prompt.length === 0) {
      throw new LlmError('External agent prompt must not be empty.', 'INVALID_REQUEST')
    }

    const cwd = this.resolveWorkingDirectory(options.sessionId, existing?.cwd)
    const queue = new ChunkQueue()
    let blockIndex = 0
    let activeBlock: { readonly index: number; readonly type: 'text' | 'reasoning'; text: string } | undefined

    const closeActiveBlock = (): void => {
      if (activeBlock === undefined) return
      queue.push({
        type: 'block-end',
        index: activeBlock.index,
        block: activeBlock.type === 'text'
          ? { type: 'text', text: activeBlock.text }
          : { type: 'reasoning', text: activeBlock.text },
      })
      activeBlock = undefined
    }

    const appendBlockText = (type: 'text' | 'reasoning', text: string): void => {
      if (text.length === 0) return
      if (activeBlock === undefined || activeBlock.type !== type) {
        closeActiveBlock()
        activeBlock = { index: blockIndex++, type, text: '' }
        queue.push({ type: 'block-start', index: activeBlock.index, blockType: type })
      }
      activeBlock.text += text
      queue.push(type === 'text'
        ? { type: 'text-delta', index: activeBlock.index, text }
        : { type: 'reasoning-delta', index: activeBlock.index, text })
    }

    const onDelta = (delta: ExternalAgentDelta): void => {
      if (delta.kind === 'text') {
        appendBlockText('text', delta.text)
      } else if (delta.kind === 'reasoning') {
        appendBlockText('reasoning', delta.text)
      } else if (delta.kind === 'terminal') {
        appendBlockText('text', delta.text)
      }
    }

    const controller = new AbortController()
    const onParentAbort = (): void => { controller.abort(options.signal?.reason) }
    options.signal?.addEventListener('abort', onParentAbort, { once: true })
    if (options.signal?.aborted) onParentAbort()

    const now = Date.now()
    if (sessionKey !== undefined) {
      await this.host.saveSession({
        id: sessionKey,
        role: 'coordinator',
        agentId,
        protocol: agent.protocol,
        ...resumeSessionId === undefined ? {} : { nativeSessionId: resumeSessionId },
        cwd,
        status: 'running',
        createdAt: existing?.createdAt ?? now,
        updatedAt: now,
      })
    }

    const runPromise = this.host.run({
      agentId,
      prompt,
      cwd,
      role: 'coordinator',
      ...options.sessionId === undefined ? {} : { sessionId: String(options.sessionId) },
      ...resumeSessionId === undefined ? {} : { resumeSessionId },
      permissionMode: 'workspace-write',
      signal: controller.signal,
      onDelta,
    }).then(async (result) => {
      // Ensure non-streaming CLIs still emit their final answer text.
      if (activeBlock === undefined && result.answer.length > 0) {
        appendBlockText('text', result.answer)
      }
      closeActiveBlock()

      if (sessionKey !== undefined) {
        const finishedAt = Date.now()
        await this.host.saveSession({
          id: sessionKey,
          role: 'coordinator',
          agentId,
          protocol: agent.protocol,
          ...result.nativeSessionId === undefined
            ? (resumeSessionId === undefined ? {} : { nativeSessionId: resumeSessionId })
            : { nativeSessionId: result.nativeSessionId },
          cwd,
          lastSummary: result.answer.slice(0, 500),
          status: result.stopReason === 'completed'
            ? 'idle'
            : result.stopReason === 'aborted'
              ? 'cancelled'
              : 'error',
          createdAt: existing?.createdAt ?? now,
          updatedAt: finishedAt,
        }).catch(() => {})
      }

      if (result.stopReason === 'completed') {
        queue.push({ type: 'finish', reason: { kind: 'stop' } })
      } else if (result.stopReason === 'aborted') {
        queue.push({
          type: 'finish',
          reason: {
            kind: 'aborted',
            failure: { code: 'ABORTED', message: result.diagnostic ?? 'External agent turn aborted' },
          },
        })
      } else {
        queue.push({
          type: 'finish',
          reason: {
            kind: 'error',
            failure: { code: 'EXTERNAL_AGENT_ERROR', message: result.diagnostic ?? 'External agent turn failed' },
          },
        })
      }
    }).catch((error: unknown) => {
      closeActiveBlock()
      queue.push({
        type: 'finish',
        reason: {
          kind: 'error',
          failure: {
            code: 'EXTERNAL_AGENT_ERROR',
            message: error instanceof Error ? error.message : String(error),
          },
        },
      })
    }).finally(() => {
      options.signal?.removeEventListener('abort', onParentAbort)
      queue.close()
    })

    for await (const chunk of queue) {
      yield chunk
    }
    await runPromise
  }

  private resolveWorkingDirectory(sessionId: GenerateOptions['sessionId'], fallbackCwd?: string): string {
    const workingDirectory = this.ctx.get('workingDirectory')
    if (workingDirectory !== undefined) {
      if (sessionId !== undefined) {
        const agents = this.ctx.get('agents')
        const liveAgent = agents?.get(sessionId)
        if (liveAgent !== undefined) {
          return workingDirectory.get(liveAgent.session)
        }
      }
      return fallbackCwd ?? workingDirectory.defaultDirectory
    }
    return fallbackCwd ?? process.cwd()
  }
}
