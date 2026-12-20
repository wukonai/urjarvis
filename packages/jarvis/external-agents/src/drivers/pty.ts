/**
 * PTY and stream-json fallback execution driver for custom CLIs and domestic office CLIs
 * (such as Doubao Office) that do not speak OAR or ACP.
 *
 * - `stream-json`: spawns the CLI with piped stdout, parses NDJSON events incrementally into
 *   text/tool deltas, and captures `session_id` / `sessionId` when reported.
 * - `pty`: spawns the CLI with `promptFlag` / `cwdFlag` / `resumeFlag` (or stdin delivery when
 *   no `promptFlag` is configured), streams terminal output deltas, and strips ANSI escape
 *   sequences from the final answer.
 */

import { randomUUID } from 'node:crypto'
import { chmod, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { SubprocessHandle, SubprocessRuntime } from '@deepseek-ai/dsh-subprocess'
import { buildSubprocessEnvOverlay } from '../environment.ts'
import type {
  ExternalAgentDescriptor,
  ExternalAgentRunRequest,
  ExternalAgentRunResult,
  ExternalMcpServer,
} from '../types.ts'

const DEFAULT_GRACE_MS = 3_000

/** Optional PTY / stream-json driver tuning. */
export interface PtyDriverOptions {
  readonly systemInstruction?: string
  readonly graceMs?: number
}

// CSI and OSC ANSI escape sequence matcher for clean terminal text extraction.
const ANSI_ESCAPE_RE = /\u001B(?:\[[0-?]*[ -/]*[@-~]|\][^\u0007\u001B]*(?:\u0007|\u001B\\)|[@-Z\\-_])/g

/**
 * Remove ANSI color/cursor escape sequences and normalize CRLF line endings.
 * @param text - raw terminal output text.
 * @returns cleaned text without ANSI escapes and with LF line endings.
 */
export function stripAnsi(text: string): string {
  return text.replace(ANSI_ESCAPE_RE, '').replace(/\r\n/g, '\n')
}

async function writeTempMcpConfigFile(servers: readonly ExternalMcpServer[]): Promise<string> {
  const filePath = join(tmpdir(), `urjarvis-cli-mcp-${randomUUID()}.json`)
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

interface ParsedStreamJsonLine {
  readonly text?: string
  readonly isResult?: boolean
  readonly error?: string
  readonly sessionId?: string
  readonly toolName?: string
  readonly toolStatus?: 'started' | 'completed' | 'failed'
}

function parseStreamJsonLine(line: string): ParsedStreamJsonLine | undefined {
  const trimmed = line.trim()
  if (!trimmed.startsWith('{')) return undefined
  let parsed: unknown
  try {
    parsed = JSON.parse(trimmed)
  } catch {
    return undefined
  }
  if (typeof parsed !== 'object' || parsed === null) return undefined
  const obj = parsed as Record<string, unknown>

  const sessionId = typeof obj.session_id === 'string' && obj.session_id.length > 0
    ? obj.session_id
    : typeof obj.sessionId === 'string' && obj.sessionId.length > 0
      ? obj.sessionId
      : undefined

  // Delta shape: { type: "content_block_delta", delta: { text: "..." } } or { type: "text_delta", text: "..." }
  if (typeof obj.text === 'string' && obj.text.length > 0) {
    return { text: obj.text, ...sessionId === undefined ? {} : { sessionId } }
  }
  const delta = obj.delta
  if (typeof delta === 'object' && delta !== null && typeof (delta as Record<string, unknown>).text === 'string') {
    return {
      text: (delta as Record<string, unknown>).text as string,
      ...sessionId === undefined ? {} : { sessionId },
    }
  }

  // Claude / CodeBuddy stream-json assistant message shape: { type: "assistant", message: { content: [{ type: "text", text }] } }
  const message = obj.message
  if (typeof message === 'object' && message !== null && Array.isArray((message as Record<string, unknown>).content)) {
    const parts: string[] = []
    for (const block of (message as Record<string, unknown>).content as unknown[]) {
      if (typeof block === 'object' && block !== null) {
        const b = block as Record<string, unknown>
        if (b.type === 'text' && typeof b.text === 'string') parts.push(b.text)
      }
    }
    if (parts.length > 0) {
      return { text: parts.join(''), ...sessionId === undefined ? {} : { sessionId } }
    }
  }

  // Final result shape: { type: "result", is_error?: boolean, errors?: string[], result?: "..." }
  if (obj.type === 'result') {
    if (obj.is_error === true) {
      const errorList = Array.isArray(obj.errors)
        ? obj.errors.filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
        : []
      const errorText = errorList.length > 0
        ? errorList.join('; ')
        : typeof obj.result === 'string' && obj.result.trim().length > 0
          ? obj.result.trim()
          : 'stream-json result reported error'
      return { error: errorText, ...sessionId === undefined ? {} : { sessionId } }
    }
    if (typeof obj.result === 'string') {
      return { text: obj.result, isResult: true, ...sessionId === undefined ? {} : { sessionId } }
    }
  }

  // Tool event shapes
  if (obj.type === 'tool_use' && typeof obj.name === 'string') {
    return { toolName: obj.name, toolStatus: 'started', ...sessionId === undefined ? {} : { sessionId } }
  }
  if (obj.type === 'tool_result' && typeof obj.name === 'string') {
    return {
      toolName: obj.name,
      toolStatus: obj.is_error === true ? 'failed' : 'completed',
      ...sessionId === undefined ? {} : { sessionId },
    }
  }

  return sessionId === undefined ? undefined : { sessionId }
}

/**
 * Execute one turn against a `stream-json` or `pty` CLI agent via `ctx.subprocess`.
 * @param subprocess - subprocess runtime used to spawn the CLI agent.
 * @param descriptor - discovered agent descriptor including spawn command.
 * @param request - prompt, working directory, and cancellation signal.
 * @param options - optional driver tuning such as timeouts and MCP servers.
 * @returns run result with answer text, stop reason, and session id.
 */
export async function runPtyOrStreamJsonAgent(
  subprocess: SubprocessRuntime,
  descriptor: ExternalAgentDescriptor,
  request: ExternalAgentRunRequest,
  options: PtyDriverOptions = {},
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

  const graceMs = options.graceMs ?? DEFAULT_GRACE_MS
  const mcpServers = request.mcpServers ?? []
  let tempMcpFile: string | undefined

  try {
    const promptText = options.systemInstruction !== undefined
      && options.systemInstruction.trim().length > 0
      && request.resumeSessionId === undefined
      ? `${options.systemInstruction.trim()}\n\n${request.prompt}`
      : request.prompt

    const argv: string[] = [
      descriptor.command,
      ...(descriptor.prefixArgs ?? []),
      ...(descriptor.launchArgs ?? []),
    ]

    if (descriptor.cwdFlag !== undefined) {
      argv.push(descriptor.cwdFlag, request.cwd)
    }
    if (request.resumeSessionId !== undefined && descriptor.resumeFlag !== undefined) {
      argv.push(descriptor.resumeFlag, request.resumeSessionId)
    }
    if (mcpServers.length > 0 && descriptor.mcpConfigFlag !== undefined) {
      tempMcpFile = await writeTempMcpConfigFile(mcpServers)
      argv.push(descriptor.mcpConfigFlag, tempMcpFile)
    }
    if (descriptor.promptFlag !== undefined) {
      argv.push(descriptor.promptFlag, promptText)
    }

    const env = buildSubprocessEnvOverlay(descriptor.env, request.env)
    const runAbort = new AbortController()
    const state = { cancelled: false, timedOut: false }

    const onAbort = (): void => {
      state.cancelled = true
      runAbort.abort(request.signal?.reason)
    }
    request.signal?.addEventListener('abort', onAbort, { once: true })

    const timer = request.timeoutMs === undefined
      ? undefined
      : setTimeout(() => {
        state.timedOut = true
        runAbort.abort(new Error(`external agent "${descriptor.id}" timed out`))
      }, request.timeoutMs)

    let child: SubprocessHandle
    try {
      child = subprocess.spawn({
        argv,
        cwd: request.cwd,
        stdio: {
          stdin: descriptor.promptFlag === undefined ? { data: `${promptText}\n` } : 'ignore',
          stdout: 'pipe',
          stderr: 'pipe',
        },
        graceMs,
        signal: runAbort.signal,
        env,
      })
    } catch (error: unknown) {
      if (timer !== undefined) clearTimeout(timer)
      request.signal?.removeEventListener('abort', onAbort)
      return {
        answer: '',
        stopReason: 'error',
        diagnostic: `failed to spawn "${descriptor.id}": ${error instanceof Error ? error.message : String(error)}`,
      }
    }

    let rawStdout = ''
    let rawStderr = ''
    let streamJsonAnswer = ''
    let streamJsonError: string | undefined
    let lineBuffer = ''
    let nativeSessionId: string | undefined = request.resumeSessionId
    const isStreamJson = descriptor.protocol === 'stream-json'

    const handleStreamJsonLine = (line: string): void => {
      const parsed = parseStreamJsonLine(line)
      if (parsed === undefined) return
      if (parsed.sessionId !== undefined) nativeSessionId = parsed.sessionId
      if (parsed.error !== undefined) streamJsonError = parsed.error
      if (parsed.text !== undefined && parsed.text.length > 0) {
        if (parsed.isResult !== true || streamJsonAnswer.length === 0) {
          streamJsonAnswer += parsed.text
          request.onDelta?.({ kind: 'text', text: parsed.text })
        }
      }
      if (parsed.toolName !== undefined && parsed.toolStatus !== undefined) {
        request.onDelta?.({ kind: 'tool', name: parsed.toolName, status: parsed.toolStatus })
      }
    }

    const stdoutDone = new Promise<void>((resolve) => {
      if (child.stdout === undefined) {
        resolve()
        return
      }
      child.stdout.setEncoding('utf8')
      child.stdout.on('data', (chunk: string) => {
        rawStdout += chunk
        if (isStreamJson) {
          lineBuffer += chunk
          const lines = lineBuffer.split(/\r?\n/)
          lineBuffer = lines.pop() ?? ''
          for (const line of lines) handleStreamJsonLine(line)
        } else {
          request.onDelta?.({ kind: 'terminal', text: chunk })
        }
      })
      child.stdout.on('end', () => {
        if (isStreamJson && lineBuffer.trim().length > 0) {
          handleStreamJsonLine(lineBuffer)
          lineBuffer = ''
        }
        resolve()
      })
      child.stdout.on('error', () => { resolve() })
    })

    const stderrDone = new Promise<void>((resolve) => {
      if (child.stderr === undefined) {
        resolve()
        return
      }
      child.stderr.setEncoding('utf8')
      child.stderr.on('data', (chunk: string) => {
        if (rawStderr.length < 16_384) rawStderr += chunk
      })
      child.stderr.on('end', () => { resolve() })
      child.stderr.on('error', () => { resolve() })
    })

    try {
      const [outcome] = await Promise.all([child.done, stdoutDone, stderrDone])
      const finalAnswer = isStreamJson
        ? (streamJsonAnswer.length > 0 ? streamJsonAnswer : stripAnsi(rawStdout).trim())
        : stripAnsi(rawStdout).trim()

      if (state.cancelled) {
        return {
          answer: finalAnswer,
          ...nativeSessionId === undefined ? {} : { nativeSessionId },
          stopReason: 'aborted',
        }
      }
      if (state.timedOut) {
        return {
          answer: finalAnswer,
          ...nativeSessionId === undefined ? {} : { nativeSessionId },
          stopReason: 'error',
          diagnostic: `external agent "${descriptor.id}" timed out`,
        }
      }
      if (outcome.exitCode === 0) {
        if (streamJsonError !== undefined) {
          return {
            answer: finalAnswer,
            ...nativeSessionId === undefined ? {} : { nativeSessionId },
            stopReason: 'error',
            diagnostic: streamJsonError,
          }
        }
        return {
          answer: finalAnswer,
          ...nativeSessionId === undefined ? {} : { nativeSessionId },
          stopReason: 'completed',
        }
      }
      const errDetail = stripAnsi(rawStderr).trim().slice(0, 512)
      return {
        answer: finalAnswer,
        ...nativeSessionId === undefined ? {} : { nativeSessionId },
        stopReason: 'error',
        diagnostic: errDetail.length > 0
          ? `external agent "${descriptor.id}" exited with code ${outcome.exitCode ?? 'null'}: ${errDetail}`
          : `external agent "${descriptor.id}" exited with code ${outcome.exitCode ?? 'null'}`,
      }
    } catch (error: unknown) {
      const finalAnswer = isStreamJson
        ? (streamJsonAnswer.length > 0 ? streamJsonAnswer : stripAnsi(rawStdout).trim())
        : stripAnsi(rawStdout).trim()
      if (state.cancelled) {
        return {
          answer: finalAnswer,
          ...nativeSessionId === undefined ? {} : { nativeSessionId },
          stopReason: 'aborted',
        }
      }
      return {
        answer: finalAnswer,
        ...nativeSessionId === undefined ? {} : { nativeSessionId },
        stopReason: 'error',
        diagnostic: `external agent "${descriptor.id}" failed: ${error instanceof Error ? error.message : String(error)}`,
      }
    } finally {
      if (timer !== undefined) clearTimeout(timer)
      request.signal?.removeEventListener('abort', onAbort)
    }
  } finally {
    if (tempMcpFile !== undefined) {
      await rm(tempMcpFile, { force: true }).catch(() => {})
    }
  }
}
