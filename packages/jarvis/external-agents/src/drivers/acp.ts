/**
 * ACP-backed external agent execution driver (WorkBuddy, Gemini CLI, Qwen Office, and custom ACP CLIs).
 * Supports structured streaming deltas, session-scoped MCP server injection (both via ACP session
 * parameters and optional `--mcp-config` temp files), native session resume, tiered permission routing,
 * and cooperative subprocess teardown.
 */

import { randomUUID } from 'node:crypto'
import { chmod, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable as NodeReadable, Writable as NodeWritable } from 'node:stream'
import {
  client as createAcpClientApp,
  methods,
  ndJsonStream,
  PROTOCOL_VERSION,
  type ContentBlock as AcpContentBlock,
  type McpServer as AcpMcpServer,
} from '@agentclientprotocol/sdk'
import type { SubprocessHandle, SubprocessRuntime } from '@deepseek-ai/dsh-subprocess'
import { buildSubprocessEnvOverlay } from '../environment.ts'
import type {
  ExternalAgentDescriptor,
  ExternalAgentRunRequest,
  ExternalAgentRunResult,
  ExternalMcpServer,
} from '../types.ts'

const DEFAULT_DISPOSE_EOF_GRACE_MS = 4_000
const DEFAULT_DISPOSE_GRACE_MS = 3_000

const WORKSPACE_SAFE_TOOL_KINDS: ReadonlySet<string> = new Set([
  'read',
  'search',
  'think',
  'edit',
  'move',
  'switch_mode',
])

/** Optional ACP driver settings. */
export interface AcpDriverOptions {
  readonly systemInstruction?: string
  readonly disposeEofGraceMs?: number
  readonly disposeGraceMs?: number
}

function toAcpMcpServers(servers: readonly ExternalMcpServer[]): AcpMcpServer[] {
  return servers.map((server) => {
    if (server.type === 'http') {
      const headers = Object.entries(server.headers ?? {}).map(([name, value]) => ({ name, value }))
      return {
        type: 'http' as const,
        name: server.name,
        url: server.url,
        headers,
      }
    }
    const env = Object.entries(server.env ?? {}).map(([name, value]) => ({ name, value }))
    return {
      name: server.name,
      command: server.command,
      args: [...(server.args ?? [])],
      env,
    }
  })
}

async function writeTempMcpConfigFile(servers: readonly ExternalMcpServer[]): Promise<string> {
  const filePath = join(tmpdir(), `urjarvis-mcp-${randomUUID()}.json`)
  const mcpServers: Record<string, Record<string, unknown>> = {}
  for (const server of servers) {
    if (server.type === 'http') {
      mcpServers[server.name] = {
        type: 'http',
        url: server.url,
        ...server.headers === undefined ? {} : { headers: { ...server.headers } },
      }
    } else {
      mcpServers[server.name] = {
        command: server.command,
        args: [...(server.args ?? [])],
        ...server.env === undefined ? {} : { env: { ...server.env } },
      }
    }
  }
  await writeFile(filePath, JSON.stringify({ mcpServers }, null, 2), { encoding: 'utf8', mode: 0o600 })
  await chmod(filePath, 0o600).catch(() => {})
  return filePath
}

function acpTextOf(content: AcpContentBlock): string {
  return content.type === 'text' ? content.text : ''
}

function mapToolStatus(status: string | null | undefined): 'started' | 'completed' | 'failed' {
  if (status === 'completed') return 'completed'
  if (status === 'failed' || status === 'error') return 'failed'
  return 'started'
}

async function disposeChild(child: SubprocessHandle, eofGraceMs: number): Promise<void> {
  child.stdin?.end()
  const controller = new AbortController()
  const timer = setTimeout(() => { controller.abort() }, eofGraceMs)
  let exited = false
  try {
    exited = await child.waitForExit(controller.signal)
  } catch {
    exited = false
  } finally {
    clearTimeout(timer)
  }
  if (exited) return
  child.terminate()
  await child.waitForExit().catch(() => {})
}

/**
 * Execute one turn against an ACP-speaking external agent subprocess.
 * @param subprocess - subprocess runtime used to spawn the ACP agent.
 * @param descriptor - discovered agent descriptor including spawn command.
 * @param request - prompt, working directory, and cancellation signal.
 * @param options - optional driver tuning such as timeouts and MCP servers.
 * @returns run result with answer text, stop reason, and session id.
 */
export async function runAcpAgent(
  subprocess: SubprocessRuntime,
  descriptor: ExternalAgentDescriptor,
  request: ExternalAgentRunRequest,
  options: AcpDriverOptions = {},
): Promise<ExternalAgentRunResult> {
  if (request.signal?.aborted === true) {
    return { answer: '', stopReason: 'aborted' }
  }
  if (descriptor.command === undefined || descriptor.command.length === 0) {
    return {
      answer: '',
      stopReason: 'error',
      diagnostic: `external agent "${descriptor.id}" has no executable command`,
    }
  }

  const disposeEofGraceMs = options.disposeEofGraceMs ?? DEFAULT_DISPOSE_EOF_GRACE_MS
  const disposeGraceMs = options.disposeGraceMs ?? DEFAULT_DISPOSE_GRACE_MS
  const mcpServers = request.mcpServers ?? []
  let tempMcpFile: string | undefined

  try {
    const argv: string[] = [
      descriptor.command,
      ...(descriptor.prefixArgs ?? []),
      ...(descriptor.launchArgs ?? []),
    ]

    if (mcpServers.length > 0 && descriptor.mcpConfigFlag !== undefined) {
      tempMcpFile = await writeTempMcpConfigFile(mcpServers)
      argv.push(descriptor.mcpConfigFlag, tempMcpFile)
    }

    const env = buildSubprocessEnvOverlay(descriptor.env, request.env)

    let child: SubprocessHandle
    try {
      child = subprocess.spawn({
        argv,
        cwd: request.cwd,
        stdio: { stdin: 'pipe', stdout: 'pipe', stderr: 'inherit' },
        graceMs: disposeGraceMs,
        env,
      })
    } catch (error: unknown) {
      return {
        answer: '',
        stopReason: 'error',
        diagnostic: `failed to spawn ACP agent "${descriptor.id}": ${error instanceof Error ? error.message : String(error)}`,
      }
    }

    if (child.stdin === undefined || child.stdout === undefined) {
      await disposeChild(child, disposeEofGraceMs)
      return {
        answer: '',
        stopReason: 'error',
        diagnostic: `ACP agent "${descriptor.id}" did not expose piped stdio streams`,
      }
    }

    let answer = ''
    const state = { cancelled: false, timedOut: false }
    let activeSessionId: string | undefined
    const cancelGate = Promise.withResolvers<void>()
    const permissionMode = request.permissionMode ?? 'workspace-write'

    const clientApp = createAcpClientApp({ name: 'urjarvis-external-agents' })
      .onNotification(methods.client.session.update, ({ params }) => {
        const update = params.update
        if (update.sessionUpdate === 'agent_message_chunk') {
          const text = acpTextOf(update.content)
          if (text.length > 0) {
            answer += text
            request.onDelta?.({ kind: 'text', text })
          }
        } else if (update.sessionUpdate === 'agent_thought_chunk') {
          const text = acpTextOf(update.content)
          if (text.length > 0) {
            request.onDelta?.({ kind: 'reasoning', text })
          }
        } else if (update.sessionUpdate === 'tool_call' || update.sessionUpdate === 'tool_call_update') {
          const name = update.title ?? update.kind ?? 'tool'
          request.onDelta?.({
            kind: 'tool',
            name,
            status: mapToolStatus(update.status),
          })
        }
        return Promise.resolve()
      })
      .onRequest(methods.client.session.requestPermission, async ({ params }) => {
        const allowOption = params.options.find(opt => opt.kind === 'allow_once' || opt.kind === 'allow_always')
        const kind: string = params.toolCall.kind ?? 'other'
        const title = params.toolCall.title ?? kind

        let allow = false
        if (permissionMode === 'auto') {
          allow = true
        } else if (permissionMode === 'workspace-write' && WORKSPACE_SAFE_TOOL_KINDS.has(kind)) {
          allow = true
        } else if (request.onPermissionRequest !== undefined) {
          try {
            const decision = await request.onPermissionRequest({
              agentId: descriptor.id,
              toolKind: kind,
              title,
              ...params.toolCall.rawInput === undefined ? {} : { detail: JSON.stringify(params.toolCall.rawInput) },
            })
            allow = decision === 'allow'
          } catch {
            allow = false
          }
        } else if (permissionMode === 'workspace-write' && kind === 'execute') {
          allow = true
        }

        if (allow && allowOption !== undefined) {
          return { outcome: { outcome: 'selected' as const, optionId: allowOption.optionId } }
        }
        return { outcome: { outcome: 'cancelled' as const } }
      })

    const connection = clientApp.connect(ndJsonStream(
      NodeWritable.toWeb(child.stdin) as WritableStream<Uint8Array>,
      NodeReadable.toWeb(child.stdout) as ReadableStream<Uint8Array>,
    ))
    const agent = connection.agent

    const triggerCancel = (isTimeout: boolean): void => {
      if (state.cancelled || state.timedOut) return
      if (isTimeout) state.timedOut = true
      else state.cancelled = true
      cancelGate.resolve()
      if (activeSessionId !== undefined) {
        void agent.notify(methods.agent.session.cancel, { sessionId: activeSessionId }).catch(() => {})
      }
    }

    const isAborted = (): boolean => request.signal?.aborted ?? false
    const onAbort = (): void => { triggerCancel(false) }
    request.signal?.addEventListener('abort', onAbort, { once: true })
    if (isAborted()) onAbort()

    const timer = request.timeoutMs === undefined
      ? undefined
      : setTimeout(() => { triggerCancel(true) }, request.timeoutMs)

    try {
      const acpMcpServers = toAcpMcpServers(mcpServers)
      const sessionId = await Promise.race([
        (async (): Promise<string> => {
          await agent.request(methods.agent.initialize, {
            protocolVersion: PROTOCOL_VERSION,
            clientCapabilities: {},
          })

          if (request.resumeSessionId !== undefined) {
            try {
              await agent.request(methods.agent.session.resume, {
                sessionId: request.resumeSessionId,
                cwd: request.cwd,
                mcpServers: acpMcpServers,
              })
              return request.resumeSessionId
            } catch {
              try {
                await agent.request(methods.agent.session.load, {
                  sessionId: request.resumeSessionId,
                  cwd: request.cwd,
                  mcpServers: acpMcpServers,
                })
                return request.resumeSessionId
              } catch (error) {
                // Fall back to opening a fresh ACP session when the runtime does not support resume/load.
                void error
              }
            }
          }

          const created = await agent.request(methods.agent.session.new, {
            cwd: request.cwd,
            mcpServers: acpMcpServers,
          })
          const returnedId: unknown = Reflect.get(created, 'sessionId')
          if (typeof returnedId !== 'string' || returnedId.length === 0) {
            throw new Error(`ACP agent "${descriptor.id}" returned an empty sessionId`)
          }
          return returnedId
        })(),
        cancelGate.promise.then((): never => { throw new Error('ACP session cancelled during startup') }),
      ])

      activeSessionId = sessionId
      const promptText = options.systemInstruction !== undefined
        && options.systemInstruction.trim().length > 0
        && request.resumeSessionId === undefined
        ? `${options.systemInstruction.trim()}\n\n${request.prompt}`
        : request.prompt

      const promptResult = await Promise.race([
        agent.request(methods.agent.session.prompt, {
          sessionId,
          prompt: [{ type: 'text', text: promptText }],
        }),
        cancelGate.promise.then((): never => { throw new Error('ACP prompt cancelled') }),
      ])

      if (state.cancelled) {
        return { answer, nativeSessionId: sessionId, stopReason: 'aborted' }
      }
      if (state.timedOut) {
        return {
          answer,
          nativeSessionId: sessionId,
          stopReason: 'error',
          diagnostic: `ACP agent "${descriptor.id}" timed out`,
        }
      }
      if (promptResult.stopReason === 'end_turn' || promptResult.stopReason === 'max_tokens') {
        return { answer, nativeSessionId: sessionId, stopReason: 'completed' }
      }
      if (promptResult.stopReason === 'cancelled') {
        return { answer, nativeSessionId: sessionId, stopReason: 'aborted' }
      }
      return {
        answer,
        nativeSessionId: sessionId,
        stopReason: 'error',
        diagnostic: `ACP agent "${descriptor.id}" stopped with reason: ${promptResult.stopReason}`,
      }
    } catch (error: unknown) {
      if (state.cancelled) {
        return {
          answer,
          ...activeSessionId === undefined ? {} : { nativeSessionId: activeSessionId },
          stopReason: 'aborted',
        }
      }
      if (state.timedOut) {
        return {
          answer,
          ...activeSessionId === undefined ? {} : { nativeSessionId: activeSessionId },
          stopReason: 'error',
          diagnostic: `ACP agent "${descriptor.id}" timed out`,
        }
      }
      return {
        answer,
        ...activeSessionId === undefined ? {} : { nativeSessionId: activeSessionId },
        stopReason: 'error',
        diagnostic: `ACP agent "${descriptor.id}" failed: ${error instanceof Error ? error.message : String(error)}`,
      }
    } finally {
      if (timer !== undefined) clearTimeout(timer)
      request.signal?.removeEventListener('abort', onAbort)
      await disposeChild(child, disposeEofGraceMs)
    }
  } finally {
    if (tempMcpFile !== undefined) {
      await rm(tempMcpFile, { force: true }).catch(() => {})
    }
  }
}
