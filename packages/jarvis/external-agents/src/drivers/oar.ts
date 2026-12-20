/**
 * OAR-backed external agent execution driver (`claude`, `codex`, `opencode`, `kimi`, `grok`, `pi`, `antigravity`).
 * Supports native multi-turn `resume`, session-scoped MCP server injection (respecting each runtime's
 * `refusedSessionOptions`), streaming text/reasoning/tool deltas, and cooperative cancellation.
 */

import { randomUUID } from 'node:crypto'
import {
  defaultRuntimes,
  type McpServer as OarMcpServer,
  type Runtime,
  type Session,
  type SessionOptions,
  type TurnOutcome,
} from '@botiverse/oar'
import { awaitTurnEnd } from '@botiverse/oar/observe'
import { buildOarEnvOverlay, mergeEnvLayers } from '../environment.ts'
import type {
  ExternalAgentDescriptor,
  ExternalAgentRunRequest,
  ExternalAgentRunResult,
  ExternalMcpServer,
} from '../types.ts'

/** Optional OAR driver tuning and test seams. */
export interface OarDriverOptions {
  /** Override runtime lookup (used by unit tests). */
  readonly runtimeOverride?: Runtime
  /** Optional appended system instruction (e.g. orchestrator guidance). */
  readonly systemInstruction?: string
}

function toOarMcpServers(servers: readonly ExternalMcpServer[]): OarMcpServer[] {
  return servers.map((server) => {
    if (server.type === 'http') {
      return {
        name: server.name,
        type: 'http' as const,
        url: server.url,
        ...server.headers === undefined ? {} : { headers: server.headers },
      }
    }
    return {
      name: server.name,
      command: server.command,
      ...server.args === undefined ? {} : { args: server.args },
      ...server.env === undefined ? {} : { env: server.env },
    }
  })
}

function hasMcpCredentials(servers: readonly ExternalMcpServer[]): boolean {
  return servers.some((server) => {
    if (server.type === 'http') {
      return server.headers !== undefined && Object.keys(server.headers).length > 0
    }
    return server.env !== undefined && Object.keys(server.env).length > 0
  })
}

function mapTurnOutcome(outcome: TurnOutcome, answer: string, nativeSessionId: string): ExternalAgentRunResult {
  switch (outcome.kind) {
    case 'completed':
      return { answer, nativeSessionId, stopReason: 'completed' }
    case 'aborted':
      return { answer, nativeSessionId, stopReason: 'aborted' }
    case 'failed':
      return {
        answer,
        nativeSessionId,
        stopReason: 'error',
        diagnostic: `OAR runtime turn failed (${outcome.failure})`,
      }
  }
}

/**
 * Execute one turn against an OAR-managed external agent, opening or resuming its native session.
 * @param descriptor - discovered agent descriptor including spawn command.
 * @param request - prompt, working directory, and cancellation signal.
 * @param options - optional driver tuning such as timeouts and MCP servers.
 * @returns run result with answer text, stop reason, and session id.
 */
export async function runOarAgent(
  descriptor: ExternalAgentDescriptor,
  request: ExternalAgentRunRequest,
  options: OarDriverOptions = {},
): Promise<ExternalAgentRunResult> {
  const isAborted = (): boolean => request.signal?.aborted ?? false
  if (isAborted()) {
    return { answer: '', stopReason: 'aborted' }
  }

  const runtime = options.runtimeOverride ?? defaultRuntimes.require(descriptor.id)
  const mergedExtraEnv = mergeEnvLayers(descriptor.env, request.env)
  const envOverlay = buildOarEnvOverlay(mergedExtraEnv)

  if (runtime.installation === undefined) {
    return {
      answer: '',
      stopReason: 'error',
      diagnostic: `OAR runtime "${descriptor.id}" has no installation probe`,
    }
  }

  let installation
  try {
    installation = await runtime.installation({ env: envOverlay })
  } catch (error: unknown) {
    return {
      answer: '',
      stopReason: 'error',
      diagnostic: `failed to probe "${descriptor.id}": ${error instanceof Error ? error.message : String(error)}`,
    }
  }

  if (isAborted()) {
    return { answer: '', stopReason: 'aborted' }
  }
  if (installation.kind !== 'available') {
    const reason = installation.kind === 'unsupported' ? installation.reason : 'executable not found'
    return {
      answer: '',
      stopReason: 'error',
      diagnostic: `external agent "${descriptor.id}" is unavailable (${reason})`,
    }
  }

  const refused = runtime.refusedSessionOptions
  const mcpServers = request.mcpServers ?? []
  const canAttachMcp = mcpServers.length > 0
    && refused?.mcpServers === undefined
    && (!hasMcpCredentials(mcpServers) || refused?.mcpServerCredentials === undefined)

  const launchArgs = [...(descriptor.launchArgs ?? [])]
  const canAppendSystemPrompt = options.systemInstruction !== undefined
    && options.systemInstruction.trim().length > 0
    && refused?.appendSystemPrompt === undefined

  const sessionOptions: SessionOptions = {
    cwd: request.cwd,
    ...request.resumeSessionId === undefined ? {} : { resume: request.resumeSessionId },
    ...request.model === undefined ? {} : { model: request.model },
    ...request.effort === undefined ? {} : { effort: request.effort },
    ...refused?.env === undefined ? { env: envOverlay } : {},
    ...canAttachMcp ? { mcpServers: toOarMcpServers(mcpServers) } : {},
    ...canAppendSystemPrompt ? { appendSystemPrompt: options.systemInstruction } : {},
    ...launchArgs.length > 0 && refused?.launchArgs === undefined ? { launchArgs } : {},
  }

  let session: Session
  try {
    session = await runtime.session(installation, sessionOptions)
  } catch (error: unknown) {
    if (isAborted()) return { answer: '', stopReason: 'aborted' }
    return {
      answer: '',
      stopReason: 'error',
      diagnostic: `failed to start "${descriptor.id}" session: ${error instanceof Error ? error.message : String(error)}`,
    }
  }

  const nativeSessionId = session.id
  if (isAborted()) {
    await session.dispose().catch(() => {})
    return { answer: '', nativeSessionId, stopReason: 'aborted' }
  }

  const messages = new Map<string, string>()
  const toolNames = new Map<string, string>()
  let streamedText = ''
  const state: { phase: 'running' | 'aborted' | 'timeout' | 'settled' } = { phase: 'running' }
  const stopped = Promise.withResolvers<ExternalAgentRunResult>()

  const collectAnswer = (): string => {
    let answer = streamedText
    for (const text of messages.values()) {
      if (text.length > 0) answer = text
    }
    return answer
  }

  const interrupt = (reason: 'aborted' | 'timeout'): void => {
    if (state.phase !== 'running') return
    state.phase = reason
    stopped.resolve({
      answer: collectAnswer(),
      nativeSessionId,
      stopReason: reason === 'aborted' ? 'aborted' : 'error',
      ...reason === 'timeout' ? { diagnostic: `external agent "${descriptor.id}" timed out` } : {},
    })
    void session.abort().catch(() => {})
  }

  const onAbort = (): void => { interrupt('aborted') }
  request.signal?.addEventListener('abort', onAbort, { once: true })

  const timer = request.timeoutMs === undefined
    ? undefined
    : setTimeout(() => { interrupt('timeout') }, request.timeoutMs)

  const unsubscribe = session.events((event) => {
    if (event.sessionId !== nativeSessionId || event.agentPath.length !== 0) return
    if (event.kind === 'text_delta') {
      streamedText += event.text
      if (event.messageId !== undefined) {
        messages.set(event.messageId, (messages.get(event.messageId) ?? '') + event.text)
      }
      request.onDelta?.({ kind: 'text', text: event.text })
    } else if (event.kind === 'reasoning' && event.content.kind === 'text') {
      request.onDelta?.({ kind: 'reasoning', text: event.content.text })
    } else if (event.kind === 'tool_call_started') {
      toolNames.set(event.callId, event.tool)
      request.onDelta?.({
        kind: 'tool',
        name: event.tool,
        status: 'started',
        ...event.input === undefined ? {} : { detail: event.input },
      })
    } else if (event.kind === 'tool_call_ended') {
      const toolName = toolNames.get(event.callId) ?? 'tool'
      request.onDelta?.({
        kind: 'tool',
        name: toolName,
        status: event.result === 'failed' ? 'failed' : 'completed',
      })
    }
  }, { cursor: { sessionId: nativeSessionId, afterSeq: -1 } })

  try {
    const sysInstr = !canAppendSystemPrompt && request.resumeSessionId === undefined
      ? options.systemInstruction?.trim()
      : undefined
    const promptText = sysInstr !== undefined && sysInstr.length > 0
      ? `${sysInstr}\n\n${request.prompt}`
      : request.prompt

    const runTurn = async (): Promise<ExternalAgentRunResult> => {
      const inputId = randomUUID()
      const admitted = await session.prompt(promptText, { inputId })
      if (admitted.kind === 'rejected') {
        return {
          answer: collectAnswer(),
          nativeSessionId,
          stopReason: 'error',
          diagnostic: `external agent "${descriptor.id}" rejected prompt (${admitted.code}: ${admitted.reason})`,
        }
      }
      const outcome = await awaitTurnEnd(session, admitted.seq, inputId)
      return mapTurnOutcome(outcome, collectAnswer(), nativeSessionId)
    }

    const result = await Promise.race([runTurn(), stopped.promise])
    if (state.phase === 'running') state.phase = 'settled'
    return result
  } catch (error: unknown) {
    if (state.phase === 'aborted' || isAborted()) {
      return { answer: collectAnswer(), nativeSessionId, stopReason: 'aborted' }
    }
    return {
      answer: collectAnswer(),
      nativeSessionId,
      stopReason: 'error',
      diagnostic: `external agent "${descriptor.id}" error: ${error instanceof Error ? error.message : String(error)}`,
    }
  } finally {
    if (timer !== undefined) clearTimeout(timer)
    request.signal?.removeEventListener('abort', onAbort)
    unsubscribe()
    await session.dispose().catch(() => {})
  }
}
