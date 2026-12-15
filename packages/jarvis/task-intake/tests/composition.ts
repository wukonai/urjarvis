/**
 * The task intake's real Loader composition for its specs: the session store with JSONL persistence, JSON storage and
 * the Workspace registry, projections, Agents, the system prompt, the local filesystem and subprocess runtime behind a
 * pass-through sandbox, the working directory, forge with the GitHub provider, forge-session, the worktree service, the
 * forge panel, Session titles, the local credential store, and the task intake. `gh` is a script that answers from a
 * reply table and logs its calls.
 */

import { randomUUID } from 'node:crypto'
import { chmod, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { execa } from 'execa'
import { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import Include from '@deepseek-ai/cordis-plugin-include'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import AgentRegistry from '@deepseek-ai/dsh-agent'
import { createLiveSession } from '@deepseek-ai/dsh-agent-loop-testkit'
import ForgePanelController from '@deepseek-ai/dsh-experimental-client-ui-forge'
import LocalCredentialProvider from '@deepseek-ai/dsh-credentials-local'
import ForgeService from '@deepseek-ai/dsh-experimental-forge'
import * as ForgeGithub from '@deepseek-ai/dsh-experimental-forge-github'
import ForgeSessionService from '@deepseek-ai/dsh-experimental-forge-session'
import WorktreeService from '@deepseek-ai/dsh-experimental-worktree'
import LocalFileSystem from '@deepseek-ai/dsh-fs-local'
import SandboxProvider from '@deepseek-ai/dsh-sandbox'
import type { ConfinedArgv } from '@deepseek-ai/dsh-sandbox'
import SandboxPolicyService from '@deepseek-ai/dsh-sandbox-policy'
import * as SessionStore from '@deepseek-ai/dsh-session-store'
import { pluginRecordOf } from '@deepseek-ai/dsh-session-store'
import PersistedSessionDataService from '@deepseek-ai/dsh-session-data-persisted'
import type { Session, SessionId } from '@deepseek-ai/dsh-session'
import * as JsonlPersistence from '@deepseek-ai/dsh-session-persistence-jsonl'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SessionTitleService from '@deepseek-ai/dsh-session-title'
import * as Storage from '@deepseek-ai/dsh-storage'
import * as StorageDomain from '@deepseek-ai/dsh-storage-domain'
import * as StorageJson from '@deepseek-ai/dsh-storage-json'
import LocalSubprocessRuntime from '@deepseek-ai/dsh-subprocess-local'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import WorkingDirectoryService from '@deepseek-ai/dsh-working-directory'
import * as Workspace from '@deepseek-ai/dsh-workspace'
import TaskIntakeService from '../src/index.ts'

/** A sandbox that runs every command unconfined. */
class PassThroughSandbox extends SandboxProvider {
  confine(argv: readonly string[]): Promise<ConfinedArgv> {
    return Promise.resolve({ argv: [...argv], enforcement: 'full', denialSignatures: [], runnerFailureRules: [] })
  }
}

/** One reply of the fake `gh`: what it prints and its exit code. */
export interface GhReply {
  readonly stdout?: string
  readonly stderr?: string
  readonly exit?: number
}

/** The fake `gh` of a composition. */
export interface FakeGh {
  /** Absolute path of the script. */
  readonly command: string
  /** Set the reply to the call whose arguments, joined by spaces, end with `suffix`; later replies win. */
  reply(suffix: string, reply: GhReply): Promise<void>
  /** The arguments of every call so far, in call order. */
  calls(): Promise<string[][]>
}

/**
 * Write a fake `gh` into `root`: each run logs its arguments and prints the reply whose suffix ends its arguments.
 * @param root - directory for the script, its reply table, and its call log.
 * @returns the fake.
 */
export async function fakeGh(root: string): Promise<FakeGh> {
  const command = join(root, 'gh')
  const replies = join(root, 'gh-replies.json')
  const log = join(root, 'gh-calls.jsonl')
  await writeFile(replies, '[]')
  await writeFile(log, '')
  await writeFile(command, [
    `#!${process.execPath}`,
    "const { appendFileSync, readFileSync } = require('node:fs')",
    'const args = process.argv.slice(2)',
    `appendFileSync(${JSON.stringify(log)}, JSON.stringify(args) + '\\n')`,
    `const replies = JSON.parse(readFileSync(${JSON.stringify(replies)}, 'utf8'))`,
    "const joined = args.join(' ')",
    'const found = replies.findLast(entry => joined.endsWith(entry.suffix))',
    "if (found === undefined) { process.stderr.write('no reply for ' + joined); process.exit(2) }",
    "process.stdout.write(found.stdout ?? '')",
    "process.stderr.write(found.stderr ?? '')",
    'process.exit(found.exit ?? 0)',
    '',
  ].join('\n'))
  await chmod(command, 0o755)
  return {
    command,
    async reply(suffix, reply) {
      const table = JSON.parse(await readFile(replies, 'utf8')) as unknown[]
      await writeFile(replies, JSON.stringify([...table, { suffix, ...reply }]))
    },
    async calls() {
      return (await readFile(log, 'utf8')).split('\n').filter(line => line !== '').map(line => JSON.parse(line) as string[])
    },
  }
}

/**
 * Run Git in a directory.
 * @param cwd - working directory.
 * @param args - arguments.
 * @returns the trimmed output.
 */
export async function git(cwd: string, ...args: string[]): Promise<string> {
  const result = await execa('git', args, { cwd, env: { GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' } })
  return result.stdout.trim()
}

/**
 * Create a repository with one commit on `main` and the given remotes.
 * @param path - existing empty directory.
 * @param remotes - remote names and URLs.
 */
export async function repository(path: string, remotes: Readonly<Record<string, string>>): Promise<void> {
  await git(path, 'init', '-q', '-b', 'main')
  await git(path, 'config', 'user.email', 'test@example.invalid')
  await git(path, 'config', 'user.name', 'Test')
  await writeFile(join(path, 'file.txt'), 'committed\n')
  await git(path, 'add', 'file.txt')
  await git(path, 'commit', '-q', '-m', 'first')
  for (const [name, url] of Object.entries(remotes)) await git(path, 'remote', 'add', name, url)
}

/** The plugins of the composition, by the specifier its cordis.yml names. */
const MODULES = new Map<string, unknown>([
  ['@deepseek-ai/dsh-session-data-persisted', PersistedSessionDataService],
  ['@deepseek-ai/dsh-session-store', SessionStore],
  ['@deepseek-ai/dsh-session-persistence-jsonl', JsonlPersistence],
  ['@deepseek-ai/dsh-storage', Storage],
  ['@deepseek-ai/dsh-storage-json', StorageJson],
  ['@deepseek-ai/dsh-storage-domain', StorageDomain],
  ['@deepseek-ai/dsh-workspace', Workspace],
  ['@deepseek-ai/dsh-credentials-local', LocalCredentialProvider],
  ['@deepseek-ai/dsh-agent', AgentRegistry],
  ['@deepseek-ai/dsh-session-projection', SessionProjectionRegistry],
  ['@deepseek-ai/dsh-system-prompt', SystemPrompt],
  ['@deepseek-ai/dsh-fs-local', LocalFileSystem],
  ['@deepseek-ai/dsh-subprocess-local', LocalSubprocessRuntime],
  ['test:sandbox', PassThroughSandbox],
  ['@deepseek-ai/dsh-sandbox-policy', SandboxPolicyService],
  ['@deepseek-ai/dsh-working-directory', WorkingDirectoryService],
  ['@deepseek-ai/dsh-experimental-forge', ForgeService],
  ['@deepseek-ai/dsh-experimental-forge-github', ForgeGithub],
  ['@deepseek-ai/dsh-experimental-forge-session', ForgeSessionService],
  ['@deepseek-ai/dsh-experimental-worktree', WorktreeService],
  ['@deepseek-ai/dsh-experimental-client-ui-forge', ForgePanelController],
  ['@deepseek-ai/dsh-session-title', SessionTitleService],
  ['@urjarvis/dsh-task-intake', TaskIntakeService],
])

/** Every plugin of the composition. */
export const ALL: ReadonlySet<string> = new Set(MODULES.keys())

/**
 * Boot the composition from a test cordis.yml written into `root`; the caller disposes the returned context's fiber.
 * @param root - directory of the test cordis.yml, the stores, and the fake `gh`.
 * @param gh - the fake `gh`, which the GitHub provider and the task intake run.
 * @param config - extra `config` lines of the task intake; its `ghCommand` is the fake unless they name another.
 * @param modules - the plugins to load; every one by default.
 * @returns the booted context.
 */
export async function compose(
  root: string, gh: FakeGh, config: readonly string[] = [], modules: ReadonlySet<string> = ALL,
): Promise<Context> {
  const rows: Readonly<Record<string, readonly string[]>> = {
    '@deepseek-ai/dsh-session-persistence-jsonl': [`root: ${JSON.stringify(join(root, 'sessions'))}`],
    '@deepseek-ai/dsh-storage-json': [`root: ${JSON.stringify(join(root, 'storage'))}`],
    '@deepseek-ai/dsh-storage-domain': ['backend: json'],
    '@deepseek-ai/dsh-credentials-local': [`path: ${JSON.stringify(join(root, 'credentials.yaml'))}`, 'watch: false'],
    '@deepseek-ai/dsh-fs-local': [`cwd: ${JSON.stringify(root)}`],
    '@deepseek-ai/dsh-sandbox-policy': ['mode: danger-full-access'],
    '@deepseek-ai/dsh-experimental-forge': ['activeIntervalMs: 600000', 'idleIntervalMs: 600000'],
    '@deepseek-ai/dsh-experimental-forge-github': [`ghCommand: ${JSON.stringify(gh.command)}`],
    '@deepseek-ai/dsh-session-title': ['fallbackMaxWords: 5', 'fallbackMaxBytes: 40', 'maxTitleBytes: 80'],
    '@urjarvis/dsh-task-intake': [
      ...config.some(line => line.startsWith('ghCommand:')) ? [] : [`ghCommand: ${JSON.stringify(gh.command)}`],
      ...config,
    ],
  }
  const configPath = join(root, 'cordis.yml')
  await writeFile(configPath, [...MODULES.keys()].filter(name => modules.has(name)).flatMap((name) => {
    const lines = rows[name] ?? []
    return [`- name: 'cordis:${name}'`, ...lines.length === 0 ? [] : ['  config:', ...lines.map(line => `    ${line}`)]]
  }).join('\n') + '\n')
  const ctx = new Context()
  try {
    ctx.baseUrl = pathToFileURL(root).href + '/'
    await ctx.plugin(Loader)
    ctx.loader.builtins.include = Include
    for (const [specifier, plugin] of MODULES) ctx.loader.builtins[specifier] = plugin
    await ctx.loader.create({ name: 'cordis:include', config: { path: pathToFileURL(configPath).href } })
    await ctx.loader.await()
    for (const entry of ctx.loader.entries()) await entry.fiber?.await()
    return ctx
  } catch (error) {
    await ctx.fiber.dispose()
    throw error
  }
}

/**
 * The failure of an operation that must reject.
 * @param operation - the operation.
 * @returns its error, read as a Remote failure.
 */
export async function failure(operation: Promise<unknown>): Promise<{ code: string; message: string }> {
  try {
    await operation
  } catch (error) {
    return error as { code: string; message: string }
  }
  throw new Error('the operation fulfilled')
}

/**
 * Create a Session without a started turn.
 * @param ctx - the booted composition.
 * @param cwd - its working directory, or undefined for none.
 * @param id - its ID.
 * @returns the Session.
 */
export async function session(ctx: Context, cwd: string | undefined, id = `ti-${randomUUID()}`): Promise<Session> {
  return createLiveSession(ctx, {
    id: brandString<SessionId>(id),
    ...cwd === undefined ? {} : { meta: { cwd } },
  })
}

/**
 * The worktree records the forge panel appended to a Session.
 * @param target - the Session.
 * @returns the records' data, in order.
 */
export function worktreeRecords(target: Session): unknown[] {
  return target.snapshotEvents().flatMap((event) => {
    const record = pluginRecordOf(event)
    return record?.type === 'plugin:client-ui-forge/worktree' ? [record.data] : []
  })
}
