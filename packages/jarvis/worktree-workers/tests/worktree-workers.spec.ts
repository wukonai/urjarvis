/** `delegate_in_worktree` through a real Loader composition: the spawn backend, the worktree service, and a scripted model. */

import { executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import * as NativeToolExecutor from '@deepseek-ai/dsh-tool-executor-native'
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import Include from '@deepseek-ai/cordis-plugin-include'
import AgentRegistry, { type Agent, type PreStepDecision } from '@deepseek-ai/dsh-agent'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import LocalFileSystem from '@deepseek-ai/dsh-fs-local'
import { brandString } from '@deepseek-ai/dsh-brand'
import LlmRuntime, { type ToolCallId } from '@deepseek-ai/dsh-llm'
import LocalSandbox from '@deepseek-ai/dsh-sandbox-local'
import SandboxPolicyService from '@deepseek-ai/dsh-sandbox-policy'
import SessionStore, { type SessionId } from '@deepseek-ai/dsh-session'
import * as JsonlSessionPersistence from '@deepseek-ai/dsh-session-persistence-jsonl'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SubagentRuntime, { type SubagentRunEndInfo } from '@deepseek-ai/dsh-subagent'
import * as Spawn from '@deepseek-ai/dsh-subagent-spawn-in-process'
import LocalSubprocessRuntime from '@deepseek-ai/dsh-subprocess-local'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import WorkingDirectoryService from '@deepseek-ai/dsh-working-directory'
import WorktreeService from '@deepseek-ai/dsh-experimental-worktree'
import { MockAdapter, textResponse } from '../../../core/agent-loop/tests/mock-adapter.ts'
import * as WorktreeWorkers from '../src/index.ts'
import { workerPrompt } from '../src/prompt.ts'

const exec = promisify(execFile)
let context: Context | undefined
let root: string | undefined

afterEach(async () => {
  await context?.fiber.dispose()
  context = undefined
  if (root !== undefined) await rm(root, { recursive: true, force: true })
  root = undefined
})

const MODULES = new Map<string, unknown>([
  ['@deepseek-ai/dsh-agent', AgentRegistry],
  ['@deepseek-ai/dsh-session', SessionStore],
  // Continuable children need a persistence backend.
  ['@deepseek-ai/dsh-session-persistence-jsonl', JsonlSessionPersistence],
  ['@deepseek-ai/dsh-session-projection', SessionProjectionRegistry],
  ['@deepseek-ai/dsh-system-prompt', SystemPrompt],
  ['@deepseek-ai/dsh-llm', LlmRuntime],
  ['@deepseek-ai/dsh-tools', ToolRuntime],
  ['@deepseek-ai/dsh-tool-executor-native', NativeToolExecutor],
  ['@deepseek-ai/dsh-fs-local', LocalFileSystem],
  ['@deepseek-ai/dsh-subprocess-local', LocalSubprocessRuntime],
  ['@deepseek-ai/dsh-sandbox-local', LocalSandbox],
  ['@deepseek-ai/dsh-sandbox-policy', SandboxPolicyService],
  ['@deepseek-ai/dsh-working-directory', WorkingDirectoryService],
  ['@deepseek-ai/dsh-experimental-worktree', WorktreeService],
  ['@deepseek-ai/dsh-subagent', SubagentRuntime],
  ['@deepseek-ai/dsh-subagent-spawn-in-process', Spawn],
  ['@urjarvis/dsh-worktree-workers', WorktreeWorkers],
  ['@deepseek-ai/dsh-agent-loop', AgentLoop],
])

/**
 * Boot the composition from a test cordis.yml and give the parent a scripted model.
 * @param overrides - extra `config` lines by plugin name.
 */
async function compose(
  directory: string,
  script: ConstructorParameters<typeof MockAdapter>[0],
  overrides: Readonly<Record<string, readonly string[]>> = {},
) {
  const rows: Readonly<Record<string, readonly string[]>> = {
    '@deepseek-ai/dsh-sandbox-policy': ['mode: danger-full-access'],
    '@deepseek-ai/dsh-agent-loop': ['agents: []'],
    '@deepseek-ai/dsh-subagent-spawn-in-process': ['providerName: spawn'],
    '@deepseek-ai/dsh-session-persistence-jsonl': [`root: '${join(root!, 'sessions')}'`],
    ...overrides,
  }
  const config = [...MODULES.keys()].flatMap((name) => {
    const lines = rows[name] ?? []
    return [`- name: 'cordis:${name}'`, ...lines.length === 0 ? [] : ['  config:', ...lines.map(line => `    ${line}`)]]
  }).join('\n') + '\n'
  const configPath = join(root!, 'cordis.yml')
  await writeFile(configPath, config)
  context = new Context()
  context.baseUrl = pathToFileURL(root!).href + '/'
  await context.plugin(Loader)
  context.loader.builtins.include = Include
  for (const [specifier, plugin] of MODULES) context.loader.builtins[specifier] = plugin
  await context.loader.create({ name: 'cordis:include', config: { path: pathToFileURL(configPath).href } })
  await context.loader.await()
  const adapter = new MockAdapter(script)
  context.llm.registerAdapter(['mock'], adapter)
  const parent = await context.agentLoop.create(brandString<SessionId>('delegating-parent'), { provider: 'mock', model: 'mock' }, { cwd: directory })
  const ended: SubagentRunEndInfo[] = []
  context.on('subagent/end', (info) => { ended.push(info) })
  return { ctx: context, parent, adapter, ended }
}

function delegate(ctx: Context, parent: Agent, args: Record<string, string>, signal = new AbortController().signal) {
  return executeToolFixture(ctx, {
    name: 'delegate_in_worktree', callId: brandString<ToolCallId>('delegate'), arguments: args, agent: parent, signal,
  })
}

/** Run `listener` at the first step of every agent but the parent, ahead of the plugin's own hook. */
function beforeWorkerFirstStep(ctx: Context, parent: Agent, listener: () => Promise<PreStepDecision | undefined>) {
  ctx.on('agent/pre-step', async ({ agent, step }, next) => {
    if (agent === parent || step !== 1) return await next()
    return await listener() ?? await next()
  }, { prepend: true })
}

async function settle(ctx: Context, parent: Agent): Promise<void> {
  do {
    await parent.whenIdle()
  } while (await ctx.subagents.waitForTreeWork(parent))
}

async function repositoryAt(directory: string) {
  await mkdir(directory)
  const git = (...args: string[]) => exec('git', ['-c', 'core.hooksPath=/dev/null', ...args], {
    cwd: directory,
    env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '', GIT_CONFIG_PARAMETERS: '', GIT_CONFIG_COUNT: '0', GIT_DIR: undefined, GIT_WORK_TREE: undefined, GIT_INDEX_FILE: undefined },
  })
  await git('init', '-b', 'main')
  await git('config', 'core.autocrlf', 'false')
  await writeFile(join(directory, 'file.txt'), 'committed\n')
  await git('add', 'file.txt')
  await git('-c', 'user.name=Worker fixture', '-c', 'user.email=worker@example.invalid', '-c', 'commit.gpgSign=false', 'commit', '-m', 'initial')
  return git
}

describe('delegate_in_worktree through real Loader composition', () => {
  it('starts the worker in its own worktree and branch before its first request', async () => {
    root = await realpath(await mkdtemp(join(tmpdir(), 'jarvis-worktree-workers-')))
    const repository = join(root, 'repo')
    const git = await repositoryAt(repository)
    // The worker answers first; the parent then takes the completion notice.
    const { ctx, parent, adapter, ended } = await compose(repository, [textResponse('worker done'), textResponse('noted')])

    const result = await delegate(ctx, parent, { description: 'fix a', prompt: 'Do the task.', name: 'fix-a' })
    expect(result.isError).not.toBe(true)
    const worktree = join(repository, '.agents/worktrees/fix-a')
    expect(result.value).toEqual({ name: 'fix-a', branch: 'fix-a', path: worktree })
    await settle(ctx, parent)

    expect((await git('worktree', 'list', '--porcelain')).stdout).toContain(`worktree ${worktree}\nHEAD `)
    expect((await git('branch', '--list', 'fix-a')).stdout).toContain('fix-a')
    expect(await readFile(join(worktree, 'file.txt'), 'utf8')).toBe('committed\n')
    expect(ctx.workingDirectory.get(parent.session)).toBe(repository)

    const first = JSON.stringify(adapter.requests[0]!.messages)
    expect(first).toContain(JSON.stringify(workerPrompt('fix-a', 'Do the task.')).slice(1, -1))
    expect(first).toContain(worktree)
    expect(ended).toHaveLength(1)
    expect(ended[0]!.stopReason).toBe('completed')
  })

  it('returns the worktree error and keeps the worker from working when its checkout cannot get a worktree', async () => {
    root = await realpath(await mkdtemp(join(tmpdir(), 'jarvis-worktree-workers-')))
    const folder = join(root, 'not-a-repository')
    await mkdir(folder)
    const { ctx, parent, adapter, ended } = await compose(folder, [textResponse('noted')])

    const result = await delegate(ctx, parent, { description: 'fix a', prompt: 'Do the task.' })
    expect(result.isError && result.error.info).toMatchObject({ name: 'WorktreeError' })
    await settle(ctx, parent)

    expect(ended).toHaveLength(1)
    expect(ended[0]!.stopReason).toBe('error')
    // Only the parent's notice turn reached the model: the worker never worked in the shared folder.
    expect(adapter.requests).toHaveLength(1)
    expect(JSON.stringify(adapter.requests[0]!.messages)).toContain('failed before it finished')
  })

  it('returns an error when the worker ends before its first step', async () => {
    root = await realpath(await mkdtemp(join(tmpdir(), 'jarvis-worktree-workers-')))
    const repository = join(root, 'repo')
    const git = await repositoryAt(repository)
    const { ctx, parent, adapter } = await compose(repository, [textResponse('noted')])
    beforeWorkerFirstStep(ctx, parent, async () => ({ kind: 'reject' }))

    const result = await delegate(ctx, parent, { description: 'fix a', prompt: 'Do the task.', name: 'fix-a' })
    expect(result.isError && result.error.info).toEqual({ name: 'WorkerEndedError', code: 'WORKER_ENDED_BEFORE_WORKTREE' })
    expect(result.isError && result.error.message).toContain('fix-a ended before its worktree was created')
    await settle(ctx, parent)

    expect((await git('branch', '--list', 'fix-a')).stdout).toBe('')
    expect(adapter.requests).toHaveLength(1)
  })

  it('stops waiting when the call is stopped and still gives the running worker its worktree', async () => {
    root = await realpath(await mkdtemp(join(tmpdir(), 'jarvis-worktree-workers-')))
    const repository = join(root, 'repo')
    const git = await repositoryAt(repository)
    const { ctx, parent, adapter, ended } = await compose(repository, [textResponse('worker done'), textResponse('noted')])
    const call = new AbortController()
    // The worktree is created only after the stopped call has returned.
    beforeWorkerFirstStep(ctx, parent, async () => {
      call.abort(new Error('call stopped'))
      await returned
      return undefined
    })

    const returned = delegate(ctx, parent, { description: 'fix a', prompt: 'Do the task.', name: 'fix-a' }, call.signal)
    const result = await returned
    expect(result.isError && result.error.message).toContain('call stopped')
    expect((await git('branch', '--list', 'fix-a')).stdout).toBe('')
    await settle(ctx, parent)

    expect((await git('branch', '--list', 'fix-a')).stdout).toContain('fix-a')
    expect(JSON.stringify(adapter.requests[0]!.messages)).toContain(join(repository, '.agents/worktrees/fix-a'))
    expect(ended[0]!.stopReason).toBe('completed')
  })

  it('keeps the worktree when a later hook declines the worker\'s first step', async () => {
    root = await realpath(await mkdtemp(join(tmpdir(), 'jarvis-worktree-workers-')))
    const repository = join(root, 'repo')
    const git = await repositoryAt(repository)
    const { ctx, parent, adapter, ended } = await compose(repository, [textResponse('noted')])
    ctx.on('agent/pre-step', async ({ agent, step }, next) => agent === parent || step !== 1 ? await next() : { kind: 'reject' })

    const result = await delegate(ctx, parent, { description: 'fix a', prompt: 'Do the task.', name: 'fix-a' })
    expect(result.value).toEqual({ name: 'fix-a', branch: 'fix-a', path: join(repository, '.agents/worktrees/fix-a') })
    await settle(ctx, parent)

    expect((await git('branch', '--list', 'fix-a')).stdout).toContain('fix-a')
    expect(ended[0]!.stopReason).toBe('refusal')
    expect(JSON.stringify(adapter.requests[0]!.messages)).toContain('declined the task')
  })

  it('applies the delegation depth setting and starts no worker past it', async () => {
    root = await realpath(await mkdtemp(join(tmpdir(), 'jarvis-worktree-workers-')))
    const repository = join(root, 'repo')
    const git = await repositoryAt(repository)
    const { ctx, parent, ended } = await compose(repository, [], { '@deepseek-ai/dsh-subagent': ['maxDepth: 0'] })

    const result = await delegate(ctx, parent, { description: 'fix a', prompt: 'Do the task.', name: 'fix-a' })
    expect(result.isError && result.error.info).toMatchObject({ name: 'SubagentDepthError' })
    await settle(ctx, parent)

    expect(ended).toHaveLength(0)
    expect((await git('branch', '--list', 'fix-a')).stdout).toBe('')
  })

  it('refuses a call without an agent and unregisters the tool with its plugin', async () => {
    root = await realpath(await mkdtemp(join(tmpdir(), 'jarvis-worktree-workers-')))
    const { ctx } = await compose(root, [])
    const definition = ctx.tools.get('delegate_in_worktree')!
    const args = { description: 'fix a', prompt: 'Do the task.' }
    expect(definition.isConcurrencySafe?.(args)).toBe(true)
    expect(definition.presentCall?.(args)).toEqual({ card: 'generic', title: 'delegate_in_worktree', rawInput: args })
    const agentless = await executeToolFixture(ctx, {
      name: 'delegate_in_worktree', callId: brandString<ToolCallId>('agentless'),
      arguments: { description: 'x', prompt: 'y' }, signal: new AbortController().signal,
    })
    expect(agentless.isError && agentless.error.info).toEqual({ name: 'ToolContextUnavailableError', code: 'TOOL_CONTEXT_UNAVAILABLE' })

    const entry = [...ctx.loader.entries()].find(candidate => candidate.options.name === 'cordis:@urjarvis/dsh-worktree-workers')
    await entry!.fiber!.dispose()
    expect(ctx.tools.schemas().some(tool => tool.name === 'delegate_in_worktree')).toBe(false)
  })
})
