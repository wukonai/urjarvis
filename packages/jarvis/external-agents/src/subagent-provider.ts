/**
 * Subagent provider bridging `ctx.subagents` to `@urjarvis/dsh-external-agents`.
 * Allows built-in URJARVIS agents to delegate one-shot tasks to any locally discovered
 * external agent via the standard subagent registry.
 */

import { randomUUID } from 'node:crypto'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { ContentBlock } from '@deepseek-ai/dsh-llm'
import type { SessionId } from '@deepseek-ai/dsh-session'
import {
  assertUsableCwd,
  NO_START_CAPABILITIES,
  settleRunResult,
  subprocessRunHandle,
  type ResolvedSubagentStartRequest,
  type SubagentProvider,
  type SubagentResult,
  type SubagentRun,
} from '@deepseek-ai/dsh-subagent'
import type {
  ExternalAgentDescriptor,
  ExternalAgentRunRequest,
  ExternalAgentRunResult,
} from './types.ts'

/** Minimal service surface used by the subagent provider. */
export interface ExternalSubagentHost {
  listAgents(options?: { readonly force?: boolean }): Promise<readonly ExternalAgentDescriptor[]>
  run(request: ExternalAgentRunRequest): Promise<ExternalAgentRunResult>
}

function promptTextOf(blocks: readonly ContentBlock[]): string {
  const parts: string[] = []
  for (const block of blocks) {
    if (block.type === 'text') parts.push(block.text)
  }
  return parts.join('')
}

/**
 * Create a {@link SubagentProvider} that dispatches to the first ready external agent
 * (or a preferred agent id when configured).
 * @param providerName - backend name registered on `ctx.subagents`.
 * @param host - external-agents service supplying discovery and runs.
 * @param preferredAgentId - optional agent id to prefer over the first ready one.
 * @returns subagent provider dispatching to external CLI agents.
 */
export function createExternalSubagentProvider(
  providerName: string,
  host: ExternalSubagentHost,
  preferredAgentId?: string,
): SubagentProvider {
  return {
    name: providerName,
    capabilities: NO_START_CAPABILITIES,
    inheritsParentContext: false,
    async start(request: ResolvedSubagentStartRequest): Promise<SubagentRun> {
      if (request.signal.aborted) {
        throw new Error('subagent request was aborted before external agent started')
      }
      const cwd = assertUsableCwd('external-agents', 'child cwd', request.cwd)
      const prompt = promptTextOf(request.prompt).trim()
      if (prompt.length === 0) {
        throw new Error('external-agents: subagent prompt must contain non-empty text')
      }

      const agents = await host.listAgents()
      const target = preferredAgentId !== undefined
        ? agents.find(a => a.id === preferredAgentId && a.available)
        : agents.find(a => a.available && a.authState === 'logged_in') ?? agents.find(a => a.available)

      if (target === undefined) {
        throw new Error('external-agents: no available local external agent found on this computer')
      }

      const id = brandString<SessionId>(randomUUID())
      const childAbort = new AbortController()
      let latestAnswer = ''
      let cancelled = false

      const requestCancel = (): void => {
        if (cancelled) return
        cancelled = true
        childAbort.abort(request.signal.reason)
      }
      const onAbort = (): void => { requestCancel() }
      request.signal.addEventListener('abort', onAbort, { once: true })
      const isAborted = (): boolean => request.signal.aborted
      if (isAborted()) onAbort()

      const result: Promise<SubagentResult> = settleRunResult({
        attempt: async () => {
          const outcome = await host.run({
            agentId: target.id,
            prompt,
            cwd,
            role: 'worker',
            workerId: String(id),
            permissionMode: 'workspace-write',
            signal: childAbort.signal,
            onDelta: (delta) => {
              if (delta.kind === 'text' || delta.kind === 'terminal') {
                latestAnswer += delta.text
              }
            },
          })
          if (outcome.answer.length > 0) latestAnswer = outcome.answer
          return {
            output: latestAnswer.length === 0 ? [] : [{ type: 'text', text: latestAnswer }],
            stopReason: outcome.stopReason,
            ...outcome.diagnostic === undefined ? {} : { diagnostic: outcome.diagnostic },
          }
        },
        collectOutput: () => (latestAnswer.length === 0 ? [] : [{ type: 'text', text: latestAnswer }]),
        cancelled: () => cancelled,
        signal: request.signal,
        onAbort,
      })

      return subprocessRunHandle({
        id,
        result,
        signal: request.signal,
        onAbort,
        requestCancel,
        teardown: async () => {
          requestCancel()
          await result
        },
      })
    },
  }
}
