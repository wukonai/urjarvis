/** One `gh` or `git` run on the Host, in a scrubbed, non-interactive environment, as forge-github runs `gh`. */

import { scrubbedParentEnv } from '@deepseek-ai/dsh-subprocess'
import { execa } from 'execa'

/** Limits of one run. */
export interface CommandLimits {
  /** Deadline in milliseconds. */
  readonly timeoutMs: number
  /** Largest output in bytes. */
  readonly maxOutputBytes: number
}

/** How one run ended. */
export type CommandResult =
  | { readonly kind: 'ok'; readonly stdout: string }
  /** The program did not start, such as when it is not installed. */
  | { readonly kind: 'missing'; readonly reason: string }
  /** The program ran and failed, timed out, or printed too much. */
  | { readonly kind: 'failed'; readonly exitCode: number | undefined; readonly reason: string }

/**
 * Run a program without a shell or standard input; `gh` and Git read their own credentials and configuration.
 * @param command - executable name or path.
 * @param args - arguments.
 * @param options - working directory, limits, and cancellation.
 * @returns the output, or why the run failed.
 * @throws `signal.reason` when the run is cancelled.
 */
export async function runCommand(
  command: string,
  args: readonly string[],
  options: CommandLimits & { readonly cwd?: string; readonly signal: AbortSignal },
): Promise<CommandResult> {
  const result = await execa(command, args, {
    ...options.cwd === undefined ? {} : { cwd: options.cwd },
    env: {
      ...scrubbedParentEnv(),
      GH_PROMPT_DISABLED: '1', GH_NO_UPDATE_NOTIFIER: '1', GH_PAGER: '', GIT_TERMINAL_PROMPT: '0', NO_COLOR: '1', CLICOLOR: '0',
    },
    extendEnv: false,
    stdin: 'ignore',
    reject: false,
    timeout: options.timeoutMs,
    cancelSignal: options.signal,
    maxBuffer: options.maxOutputBytes,
  })
  if (result.isCanceled) throw options.signal.reason
  if (result.timedOut) return { kind: 'failed', exitCode: undefined, reason: `timed out after ${options.timeoutMs}ms` }
  if (result.isMaxBuffer) return { kind: 'failed', exitCode: undefined, reason: `printed more than ${options.maxOutputBytes} bytes` }
  if (result.exitCode === undefined) return { kind: 'missing', reason: String(result.shortMessage) }
  if (result.exitCode !== 0) {
    return { kind: 'failed', exitCode: result.exitCode, reason: result.stderr.trim() || `exited with ${result.exitCode}` }
  }
  return { kind: 'ok', stdout: result.stdout }
}
