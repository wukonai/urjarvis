/** How one `gh` or `git` run of the task intake ends. */

import { describe, expect, it } from 'vitest'
import { runCommand } from '../src/command.ts'

const limits = { timeoutMs: 10_000, maxOutputBytes: 1024 }
const node = process.execPath
const signal = () => new AbortController().signal

describe('runCommand', () => {
  it('returns the output of a run that succeeds, without standard input', async () => {
    const result = await runCommand(node, ['-e', 'process.stdin.on("end", () => process.stdout.write("done")).resume()'], { ...limits, signal: signal() })
    expect(result).toEqual({ kind: 'ok', stdout: 'done' })
  })

  it('runs in the working directory with prompts and colors off', async () => {
    const script = 'process.stdout.write([process.cwd(), process.env.GH_PROMPT_DISABLED, process.env.GIT_TERMINAL_PROMPT, process.env.NO_COLOR].join(" "))'
    const result = await runCommand(node, ['-e', script], { ...limits, cwd: '/', signal: signal() })
    expect(result).toEqual({ kind: 'ok', stdout: '/ 1 0 1' })
  })

  it('reports the standard error of a failed run, or its exit code without one', async () => {
    expect(await runCommand(node, ['-e', 'process.stderr.write(" bad \\n"); process.exit(3)'], { ...limits, signal: signal() }))
      .toEqual({ kind: 'failed', exitCode: 3, reason: 'bad' })
    expect(await runCommand(node, ['-e', 'process.exit(4)'], { ...limits, signal: signal() }))
      .toEqual({ kind: 'failed', exitCode: 4, reason: 'exited with 4' })
  })

  it('reports a program that does not start', async () => {
    const result = await runCommand('/nonexistent/urjarvis-task-intake-gh', [], { ...limits, signal: signal() })
    expect(result.kind).toBe('missing')
  })

  it('reports a run that times out or prints too much', async () => {
    expect(await runCommand(node, ['-e', 'setTimeout(() => {}, 10000)'], { timeoutMs: 100, maxOutputBytes: 1024, signal: signal() }))
      .toEqual({ kind: 'failed', exitCode: undefined, reason: 'timed out after 100ms' })
    expect(await runCommand(node, ['-e', 'process.stdout.write("x".repeat(4096))'], { ...limits, signal: signal() }))
      .toEqual({ kind: 'failed', exitCode: undefined, reason: 'printed more than 1024 bytes' })
  })

  it('rejects with the reason of a cancelled run', async () => {
    const controller = new AbortController()
    const running = runCommand(node, ['-e', 'setTimeout(() => {}, 10000)'], { ...limits, signal: controller.signal })
    const reason = new Error('stopped')
    controller.abort(reason)
    await expect(running).rejects.toBe(reason)
  })
})
