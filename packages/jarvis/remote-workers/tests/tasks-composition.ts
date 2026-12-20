/**
 * A real Loader composition that both sends and runs tasks: the agent stack with a scripted model, the worktree and
 * subagent services, the local credential store, and the plugin. The app's Session controller and Workspace registry
 * are stand-ins that create agents of this stack for the Workspaces a spec opens, so a task runs as a real agent turn
 * in a real worktree. Each spec pairs the composition with itself over loopback.
 */

import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdir, realpath, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import { Context, Service } from '@deepseek-ai/cordis'
import Include from '@deepseek-ai/cordis-plugin-include'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import AgentRegistry, { type Agent } from '@deepseek-ai/dsh-agent'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import { brandString } from '@deepseek-ai/dsh-brand'
import LocalCredentialProvider from '@deepseek-ai/dsh-credentials-local'
import WorktreeService from '@deepseek-ai/dsh-experimental-worktree'
import LocalFileSystem from '@deepseek-ai/dsh-fs-local'
import LlmRuntime, { createUserMessage } from '@deepseek-ai/dsh-llm'
import LocalSandbox from '@deepseek-ai/dsh-sandbox-local'
import SandboxPolicyService from '@deepseek-ai/dsh-sandbox-policy'
import type { SessionId } from '@deepseek-ai/dsh-session'
import SessionStore from '@deepseek-ai/dsh-session-store'
import * as JsonlSessionPersistence from '@deepseek-ai/dsh-session-persistence-jsonl'
import PersistedSessionDataService from '@deepseek-ai/dsh-session-data-persisted'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SubagentRuntime, { type SubagentRunEndInfo } from '@deepseek-ai/dsh-subagent'
import LocalSubprocessRuntime from '@deepseek-ai/dsh-subprocess-local'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import * as NativeToolRegistry from '@deepseek-ai/dsh-tool-registry-native'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import ApprovalService from '@deepseek-ai/dsh-user-approval'
import WorkingDirectoryService from '@deepseek-ai/dsh-working-directory'
import type { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import { MockAdapter } from '../../../core/agent-loop/tests/mock-adapter.ts'
import RemoteWorkersService from '../src/index.ts'

const exec = promisify(execFile)

/** A Workspace the stand-in registry lists. */
export interface TestWorkspace {
  readonly id: WorkspaceId
  readonly path: string
  readonly title: string
}

/** Stand-in Workspace registry: lists the Workspaces a spec opens. */
class TestWorkspaces extends Service {
  readonly workspaces: TestWorkspace[] = []
  constructor(ctx: Context) {
    super(ctx, 'workspaceRegistry')
  }

  list(): TestWorkspace[] {
    return this.workspaces
  }

  async create(dirPath: string, title?: string): Promise<TestWorkspace> {
    await mkdir(dirPath, { recursive: true })
    const canonical = await realpath(dirPath)
    const existing = this.workspaces.find(w => w.path === canonical)
    if (existing !== undefined) return existing
    const entry: TestWorkspace = {
      id: brandString<WorkspaceId>(`ws-${randomUUID().slice(0, 8)}`),
      path: canonical,
      title: title ?? canonical,
    }
    this.workspaces.push(entry)
    return entry
  }
}

/** Stand-in Session controller: Sessions are agents of the composition's agent loop. */
class TestSessions extends Service {
  static inject = ['agentLoop', 'workspaceRegistry']
  readonly agents = new Map<SessionId, Agent>()
  readonly titles = new Map<SessionId, string>()
  readonly cancelled: SessionId[] = []
  /** When set, `wait` reports a pending approval instead of waiting. */
  inputRequired = false
  /** When set, `resolveAgent` fails with it. */
  resolveError: Error | undefined

  constructor(ctx: Context) {
    super(ctx, 'sessionController')
  }

  async create(request: { readonly workspaceId: WorkspaceId }): Promise<{ sessionId: SessionId }> {
    const registry = this.ctx.get('workspaceRegistry')
    const workspace = registry instanceof TestWorkspaces ? registry.workspaces.find(entry => entry.id === request.workspaceId) : undefined
    if (workspace === undefined) throw new Error('no such Workspace')
    const sessionId = brandString<SessionId>(`session-${randomUUID()}`)
    this.agents.set(sessionId, await this.ctx.agentLoop.create(sessionId, { provider: 'mock', model: 'mock' }, { cwd: workspace.path }))
    return { sessionId }
  }

  rename(request: { readonly sessionId: SessionId; readonly title: string }): Promise<void> {
    this.titles.set(request.sessionId, request.title)
    return Promise.resolve()
  }

  resolveAgent(sessionId: SessionId): Promise<{ agent: Agent } | { error: Error }> {
    return Promise.resolve(this.resolveError === undefined ? { agent: this.agent(sessionId) } : { error: this.resolveError })
  }

  state(request: { readonly sessionId: SessionId }): Promise<{ cursor: number }> {
    return Promise.resolve({ cursor: this.agent(request.sessionId).session.seq })
  }

  prompt(request: { readonly sessionId: SessionId; readonly content: readonly { type: 'text'; text: string }[] }): Promise<void> {
    this.agent(request.sessionId).followup(createUserMessage({ content: [...request.content], source: { kind: 'user' } }))
    return Promise.resolve()
  }

  async wait(request: { readonly sessionId: SessionId; readonly afterSeq: number; readonly timeoutMs: number }): Promise<{
    readonly reason: 'idle' | 'input-required' | 'timeout'
    readonly state: { readonly cursor: number }
    readonly output: { readonly records: readonly unknown[]; readonly truncated: false }
  }> {
    const agent = this.agent(request.sessionId)
    const reason = this.inputRequired ? 'input-required' as const : await Promise.race([
      agent.whenIdle().then(() => 'idle' as const),
      sleep(request.timeoutMs).then(() => 'timeout' as const),
    ])
    const records = agent.session.ownEvents()
      .filter(event => event.seq > request.afterSeq && event.type === 'assistant/message')
      .reverse()
      .map(event => ({ type: 'event', event: { type: event.type, seq: event.seq, time: 0, data: event.data } }))
    return { reason, state: { cursor: agent.session.seq }, output: { records, truncated: false } }
  }

  cancel(request: { readonly sessionId: SessionId }): void {
    this.cancelled.push(request.sessionId)
    this.agent(request.sessionId).cancel({ kind: 'user' })
  }

  private agent(sessionId: SessionId): Agent {
    const agent = this.agents.get(sessionId)
    if (agent === undefined) throw new Error('no such Session')
    return agent
  }
}

const MODULES = new Map<string, unknown>([
  ['@deepseek-ai/dsh-credentials-local', LocalCredentialProvider],
  ['@deepseek-ai/dsh-agent', AgentRegistry],
  ['@deepseek-ai/dsh-session-store', SessionStore],
  ['@deepseek-ai/dsh-session-data-persisted', PersistedSessionDataService],
  ['@deepseek-ai/dsh-session-persistence-jsonl', JsonlSessionPersistence],
  ['@deepseek-ai/dsh-session-projection', SessionProjectionRegistry],
  ['@deepseek-ai/dsh-system-prompt', SystemPrompt],
  ['@deepseek-ai/dsh-llm', LlmRuntime],
  ['@deepseek-ai/dsh-tools', ToolRuntime],
  ['@deepseek-ai/dsh-tool-registry-native', NativeToolRegistry],
  ['@deepseek-ai/dsh-fs-local', LocalFileSystem],
  ['@deepseek-ai/dsh-subprocess-local', LocalSubprocessRuntime],
  ['@deepseek-ai/dsh-sandbox-local', LocalSandbox],
  ['@deepseek-ai/dsh-sandbox-policy', SandboxPolicyService],
  ['@deepseek-ai/dsh-user-approval', ApprovalService],
  ['@deepseek-ai/dsh-working-directory', WorkingDirectoryService],
  ['@deepseek-ai/dsh-experimental-worktree', WorktreeService],
  ['@deepseek-ai/dsh-subagent', SubagentRuntime],
  ['@deepseek-ai/dsh-agent-loop', AgentLoop],
  ['test:workspaces', TestWorkspaces],
  ['test:sessions', TestSessions],
  ['@urjarvis/dsh-remote-workers', RemoteWorkersService],
])

/** A booted composition. */
export interface TaskComposition {
  readonly ctx: Context
  /** The delegating agent, working in `parentDirectory`. */
  readonly parent: Agent
  readonly adapter: MockAdapter
  readonly sessions: TestSessions
  readonly workspaces: TestWorkspaces
  /** Ended children of the parent. */
  readonly ended: SubagentRunEndInfo[]
}

/**
 * Boot the composition from a test cordis.yml in `root`; the caller disposes the context's fiber.
 * @param root - directory of the cordis.yml, the credential store, and the Session logs.
 * @param parentDirectory - working directory of the delegating agent.
 * @param script - the scripted model's answers, for every agent of the composition in request order.
 * @param config - extra `config` lines of the plugin.
 * @returns the booted composition.
 */
export async function composeTasks(
  root: string, parentDirectory: string, script: ConstructorParameters<typeof MockAdapter>[0], config: readonly string[] = [],
  omit: readonly string[] = [],
): Promise<TaskComposition> {
  const rows: Readonly<Record<string, readonly string[]>> = {
    '@deepseek-ai/dsh-credentials-local': [`path: ${JSON.stringify(join(root, 'credentials.yaml'))}`, 'watch: false'],
    '@deepseek-ai/dsh-sandbox-policy': ['mode: danger-full-access'],
    '@deepseek-ai/dsh-agent-loop': ['agents: []'],
    '@deepseek-ai/dsh-session-persistence-jsonl': [`root: ${JSON.stringify(join(root, 'sessions'))}`],
    '@urjarvis/dsh-remote-workers': [
      'host: 127.0.0.1',
      'port: 0',
      ...config.some(line => line.startsWith('pollWaitMs:')) ? [] : ['pollWaitMs: 100'],
      ...config.some(line => line.startsWith('remoteWorkspaceRoot:')) ? [] : [`remoteWorkspaceRoot: ${JSON.stringify(join(root, 'remote-workspaces'))}`],
      ...config,
    ],
  }
  const lines = [...MODULES.keys()].filter(name => !omit.includes(name)).flatMap((name) => {
    const entry = rows[name] ?? []
    return [`- name: 'cordis:${name}'`, ...entry.length === 0 ? [] : ['  config:', ...entry.map(line => `    ${line}`)]]
  })
  const configPath = join(root, 'cordis.yml')
  await writeFile(configPath, lines.join('\n') + '\n')
  const ctx = new Context()
  try {
    ctx.baseUrl = pathToFileURL(root).href + '/'
    await ctx.plugin(Loader)
    ctx.loader.builtins.include = Include
    for (const [specifier, plugin] of MODULES) ctx.loader.builtins[specifier] = plugin
    await ctx.loader.create({ name: 'cordis:include', config: { path: pathToFileURL(configPath).href } })
    await ctx.loader.await()
    for (const entry of ctx.loader.entries()) await entry.fiber?.await()
    const adapter = new MockAdapter(script)
    ctx.llm.registerAdapter(['mock'], adapter)
    const parent = await ctx.agentLoop.create(brandString<SessionId>('dispatching-parent'), { provider: 'mock', model: 'mock' }, { cwd: parentDirectory })
    const ended: SubagentRunEndInfo[] = []
    ctx.on('subagent/end', (info) => { ended.push(info) })
    const sessions = ctx.get('sessionController')
    const workspaces = ctx.get('workspaceRegistry')
    return {
      ctx, parent, adapter, ended,
      get sessions() {
        if (!(sessions instanceof TestSessions)) throw new Error('the composition has no Session controller')
        return sessions
      },
      get workspaces() {
        if (!(workspaces instanceof TestWorkspaces)) throw new Error('the composition has no Workspace registry')
        return workspaces
      },
    }
  } catch (error) {
    await ctx.fiber.dispose()
    throw error
  }
}

/** Git with no user or system configuration, so specs see the same Git everywhere. */
export function gitIn(directory: string): (...args: string[]) => Promise<string> {
  return async (...args) => (await exec('git', [
    '-c', 'core.hooksPath=/dev/null', '-c', 'user.name=Remote fixture', '-c', 'user.email=remote@example.invalid',
    '-c', 'commit.gpgSign=false', '-c', 'init.defaultBranch=main', ...args,
  ], {
    cwd: directory,
    env: {
      ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '', GIT_CONFIG_PARAMETERS: '', GIT_CONFIG_COUNT: '0',
      GIT_DIR: undefined, GIT_WORK_TREE: undefined, GIT_INDEX_FILE: undefined,
    },
  })).stdout
}

/**
 * Make a bare repository with one commit on main, and two clones of it: one for the sending agent, one for the
 * worker's Workspace.
 * @param root - parent directory.
 * @returns the three paths.
 */
export async function repositories(root: string): Promise<{ remote: string; sender: string; worker: string }> {
  const remote = join(root, 'remote.git')
  const seed = join(root, 'seed')
  await mkdir(seed)
  await gitIn(root)('init', '--bare', remote)
  await gitIn(seed)('init')
  await writeFile(join(seed, 'file.txt'), 'committed\n')
  await gitIn(seed)('add', 'file.txt')
  await gitIn(seed)('commit', '-m', 'initial')
  await gitIn(seed)('push', remote, 'HEAD:main')
  const sender = join(root, 'sender')
  const worker = join(root, 'worker')
  await gitIn(root)('clone', remote, sender)
  await gitIn(root)('clone', remote, worker)
  return { remote, sender, worker }
}
