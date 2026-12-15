/**
 * The `urjarvisTaskIntake` Remote through the real Loader composition of `composition.ts`: it lists the issues of a
 * Workspace's GitHub repository with the fake `gh`, and prepares a Session to start on one with a worktree request,
 * a title, and a first message.
 */

import { chmod, mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execa } from 'execa'
import { afterEach, describe, expect, it } from 'vitest'
import type { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { WorkspaceId } from '@deepseek-ai/dsh-workspace/types'
import TaskIntakeService from '../src/index.ts'
import { compose, failure, fakeGh, git, repository, session, worktreeRecords } from './composition.ts'
import type { FakeGh } from './composition.ts'

let context: Context | undefined
let root: string | undefined

afterEach(async () => {
  await context?.fiber.dispose()
  context = undefined
  if (root !== undefined) await rm(root, { recursive: true, force: true })
  root = undefined
})

const signal = () => new AbortController().signal

/** What one spec drives. */
interface Bench {
  readonly ctx: Context
  readonly gh: FakeGh
  /** The checkout, with `origin` on github.com/acme/widgets unless the spec names other remotes. */
  readonly checkout: string
  readonly workspaceId: WorkspaceId
}

/** What a bench changes: the checkout's remotes and extra `config` lines of the task intake. */
interface BenchOptions {
  readonly remotes?: Readonly<Record<string, string>>
  readonly config?: readonly string[]
}

async function bench(options: BenchOptions = {}): Promise<Bench> {
  root = await realpath(await mkdtemp(join(tmpdir(), 'urjarvis-task-intake-')))
  const checkout = join(root, 'widgets')
  await mkdir(checkout)
  await repository(checkout, options.remotes ?? { origin: 'https://github.com/acme/widgets.git' })
  const gh = await fakeGh(root)
  const ctx = context = await compose(root, gh, options.config)
  const workspace = await ctx.workspaceRegistry.create(checkout)
  return { ctx, gh, checkout, workspaceId: workspace.id }
}

function issue(number: number, title: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    number, title, html_url: `https://github.com/acme/widgets/issues/${number}`, user: { login: 'octo' },
    labels: [{ name: 'bug' }], assignees: [], updated_at: '2026-12-01T00:00:00Z', ...extra,
  }
}

function search(total: number, items: readonly Record<string, unknown>[]): { stdout: string } {
  return { stdout: JSON.stringify({ total_count: total, items }) }
}

describe('issues', () => {
  it('lists the newest open issues of the origin repository without pull requests', async () => {
    const { ctx, gh, workspaceId } = await bench()
    await gh.reply('per_page=36', search(40, [issue(12, 'Fix login'), issue(11, 'Old PR', { pull_request: {} }), issue(9, 'Docs', {
      user: null, labels: ['plain'], assignees: [{ login: 'me' }],
    })]))

    const list = await ctx.urjarvisTaskIntake.issues(workspaceId, 'open', signal())

    expect(list).toEqual({
      repository: { host: 'github.com', owner: 'acme', name: 'widgets', url: 'https://github.com/acme/widgets' },
      issues: [
        { number: 12, title: 'Fix login', url: 'https://github.com/acme/widgets/issues/12', author: 'octo', labels: ['bug'], assignees: [], updatedAt: '2026-12-01T00:00:00Z' },
        { number: 9, title: 'Docs', url: 'https://github.com/acme/widgets/issues/9', author: null, labels: ['plain'], assignees: ['me'], updatedAt: '2026-12-01T00:00:00Z' },
      ],
      more: true,
    })
    expect(await gh.calls()).toContainEqual([
      'api', '--hostname', 'github.com', '-X', 'GET', 'search/issues', '-f', 'q=repo:acme/widgets is:issue is:open',
      '-f', 'sort=created', '-f', 'order=desc', '-F', 'per_page=36',
    ])
  })

  it('searches the upstream repository for the issues assigned to the user, as many as configured', async () => {
    const { ctx, gh, workspaceId } = await bench({
      remotes: { mirror: 'https://gitlab.com/acme/widgets.git', origin: 'git@github.com:me/widgets.git', upstream: 'git@github.com:acme/widgets.git' },
      config: ['maxIssues: 2'],
    })
    await gh.reply('per_page=2', search(1, [issue(3, 'Mine')]))

    const list = await ctx.urjarvisTaskIntake.issues(workspaceId, 'assigned', signal())

    expect(list.repository.owner).toBe('acme')
    expect(list.more).toBe(false)
    expect((await gh.calls()).at(-1)).toContain('q=repo:acme/widgets is:issue is:open assignee:@me')
  })

  it('reports a Workspace it does not know, and a checkout without a GitHub remote', async () => {
    const { ctx } = await bench({ remotes: { mirror: 'https://gitlab.com/acme/widgets.git' } })
    expect(await failure(ctx.urjarvisTaskIntake.issues(brandString<WorkspaceId>('missing'), 'open', signal())))
      .toMatchObject({ code: 'urjarvisTaskIntake/no-checkout' })
    const workspaces = ctx.workspaceRegistry.list()
    expect(await failure(ctx.urjarvisTaskIntake.issues(workspaces[0]!.id, 'open', signal())))
      .toMatchObject({ code: 'urjarvisTaskIntake/no-repository', message: 'No remote names a GitHub repository (mirror)' })
  })

  it('reports a checkout without remotes, and a folder that is not a checkout', async () => {
    const { ctx } = await bench({ remotes: {} })
    expect(await failure(ctx.urjarvisTaskIntake.issues(ctx.workspaceRegistry.list()[0]!.id, 'open', signal())))
      .toMatchObject({ code: 'urjarvisTaskIntake/no-repository', message: 'The checkout has no remote' })
    const plain = join(root!, 'plain')
    await mkdir(plain)
    const workspace = await ctx.workspaceRegistry.create(plain)
    const refused = await failure(ctx.urjarvisTaskIntake.issues(workspace.id, 'open', signal()))
    expect(refused.code).toBe('urjarvisTaskIntake/no-repository')
    expect(refused.message).toMatch(/^Git could not list the remotes: /)
  })

  it('reports the host reason of a failed search and a reply that is not a search result', async () => {
    const { ctx, gh, workspaceId } = await bench()
    await gh.reply('per_page=36', { stderr: 'HTTP 401: Bad credentials\n', exit: 1 })
    expect(await failure(ctx.urjarvisTaskIntake.issues(workspaceId, 'open', signal())))
      .toEqual(expect.objectContaining({ code: 'urjarvisTaskIntake/read-failed', message: 'HTTP 401: Bad credentials' }))
    await gh.reply('per_page=36', { stdout: '<html>' })
    expect(await failure(ctx.urjarvisTaskIntake.issues(workspaceId, 'open', signal())))
      .toMatchObject({ code: 'urjarvisTaskIntake/read-failed', message: 'GitHub did not return search results' })
  })

  it('reports a GitHub CLI that does not start', async () => {
    const { ctx, workspaceId } = await bench({ config: [`ghCommand: ${JSON.stringify(join(tmpdir(), 'urjarvis-no-such-gh'))}`] })
    const refused = await failure(ctx.urjarvisTaskIntake.issues(workspaceId, 'open', signal()))
    expect(refused.code).toBe('urjarvisTaskIntake/gh-unavailable')
    expect(refused.message).toMatch(/^The GitHub CLI did not start: /)
  })
})

describe('start', () => {
  it('requests a worktree on a branch named after the issue from origin\'s default branch, titles the Session, and drafts the message', async () => {
    const { ctx, gh, checkout } = await bench()
    await git(checkout, 'update-ref', 'refs/remotes/origin/main', 'HEAD')
    await git(checkout, 'update-ref', 'refs/remotes/origin/fix-login', 'HEAD')
    await git(checkout, 'symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main')
    await gh.reply('repos/acme/widgets/issues/12', { stdout: JSON.stringify(issue(12, 'Issue #12: Fix login')) })
    const target = await session(ctx, checkout)

    const started = await ctx.urjarvisTaskIntake.start(target, 12, signal())

    expect(started).toEqual({
      issue: { number: 12, title: 'Issue #12: Fix login', url: 'https://github.com/acme/widgets/issues/12' },
      branch: 'fix-login-2',
      base: 'refs/remotes/origin/main',
      prompt: 'Complete https://github.com/acme/widgets/issues/12',
    })
    expect(worktreeRecords(target)).toEqual([{ action: 'request', from: 'refs/remotes/origin/main', name: 'fix-login-2' }])
    expect(ctx.sessionTitle.get(target)?.title).toBe('#12 Issue #12: Fix login')
    expect((await gh.calls()).at(-1)).toEqual(['api', '--hostname', 'github.com', 'repos/acme/widgets/issues/12'])
  })

  it('names a title without Latin letters after the number, from the local main branch, with the configured prefix and template', async () => {
    const { ctx, gh, checkout } = await bench({ config: ['branchPrefix: me/', "promptTemplate: 'Work on #{{issue}}: {{artifact_url}}'"] })
    await gh.reply('repos/acme/widgets/issues/7', { stdout: JSON.stringify(issue(7, '修复登录')) })
    const target = await session(ctx, checkout)

    expect(await ctx.urjarvisTaskIntake.start(target, 7, signal())).toMatchObject({
      branch: 'me/issue-7', base: 'refs/heads/main', prompt: 'Work on #7: https://github.com/acme/widgets/issues/7',
    })
  })

  it('starts from HEAD when no default branch exists', async () => {
    const { ctx, gh, checkout } = await bench()
    await git(checkout, 'branch', '-m', 'main', 'trunk')
    await gh.reply('repos/acme/widgets/issues/7', { stdout: JSON.stringify(issue(7, 'Tidy')) })
    expect(await ctx.urjarvisTaskIntake.start(await session(ctx, checkout), 7, signal())).toMatchObject({ branch: 'tidy', base: null })
  })

  it('refuses a pull request, a number that is no issue number, and a Session without a working directory', async () => {
    const { ctx, gh, checkout } = await bench()
    await gh.reply('repos/acme/widgets/issues/5', { stdout: JSON.stringify(issue(5, 'A change', { pull_request: {} })) })
    expect(await failure(ctx.urjarvisTaskIntake.start(await session(ctx, checkout), 5, signal())))
      .toMatchObject({ code: 'urjarvisTaskIntake/not-an-issue', message: '#5 is a pull request' })
    expect(await failure(ctx.urjarvisTaskIntake.start(await session(ctx, checkout, 'other'), 1.5, signal())))
      .toMatchObject({ code: 'urjarvisTaskIntake/not-an-issue', message: '1.5 is not an issue number' })
    expect(await failure(ctx.urjarvisTaskIntake.start(await session(ctx, undefined, 'nowhere'), 5, signal())))
      .toMatchObject({ code: 'urjarvisTaskIntake/no-checkout' })
  })

  it('reports an issue reply it cannot read', async () => {
    const { ctx, gh, checkout } = await bench()
    await gh.reply('repos/acme/widgets/issues/5', { stdout: '{}' })
    expect(await failure(ctx.urjarvisTaskIntake.start(await session(ctx, checkout), 5, signal())))
      .toMatchObject({ code: 'urjarvisTaskIntake/read-failed', message: 'GitHub did not return the issue' })
  })

  it('reports a checkout whose branches Git cannot list', async () => {
    root = await realpath(await mkdtemp(join(tmpdir(), 'urjarvis-task-intake-')))
    const real = (await execa('sh', ['-c', 'command -v git'])).stdout.trim()
    const wrapper = join(root, 'git-without-refs')
    await writeFile(wrapper, `#!/bin/sh\nif [ "$1" = for-each-ref ]; then echo 'fatal: bad refs' >&2; exit 128; fi\nexec ${real} "$@"\n`)
    await chmod(wrapper, 0o755)
    const checkout = join(root, 'widgets')
    await mkdir(checkout)
    await repository(checkout, { origin: 'https://github.com/acme/widgets.git' })
    const gh = await fakeGh(root)
    const ctx = context = await compose(root, gh, [`gitCommand: ${JSON.stringify(wrapper)}`])
    await gh.reply('repos/acme/widgets/issues/5', { stdout: JSON.stringify(issue(5, 'Tidy')) })
    expect(await failure(ctx.urjarvisTaskIntake.start(await session(ctx, checkout), 5, signal())))
      .toMatchObject({ code: 'urjarvisTaskIntake/no-repository', message: 'Git could not list the branches: fatal: bad refs' })
  })

  it('refuses an issue whose every branch name is taken', async () => {
    const { ctx, gh, checkout } = await bench()
    const head = await git(checkout, 'rev-parse', 'HEAD')
    const names = ['tidy', ...Array.from({ length: 99 }, (_, index) => `tidy-${index + 2}`)]
    for (const name of names) await git(checkout, 'update-ref', `refs/remotes/origin/${name}`, head)
    await gh.reply('repos/acme/widgets/issues/7', { stdout: JSON.stringify(issue(7, 'Tidy')) })
    expect(await failure(ctx.urjarvisTaskIntake.start(await session(ctx, checkout), 7, signal())))
      .toMatchObject({ code: 'urjarvisTaskIntake/branch-taken', message: 'Every branch name tried for issue #7 exists already' })
  })

  it('passes on a worktree request the forge panel refuses', async () => {
    const { ctx, gh, checkout } = await bench({ config: ['branchPrefix: bad..'] })
    await gh.reply('repos/acme/widgets/issues/7', { stdout: JSON.stringify(issue(7, 'Tidy')) })
    expect(await failure(ctx.urjarvisTaskIntake.start(await session(ctx, checkout), 7, signal())))
      .toMatchObject({ code: 'forgePanel/invalid-name' })
  })
})

/** Dispose the task intake's Loader entry. */
async function unload(ctx: Context): Promise<void> {
  const entry = [...ctx.loader.entries()].find(candidate => candidate.options.name === 'cordis:@urjarvis/dsh-task-intake')
  await entry?.fiber?.dispose()
}

describe('task intake configuration', () => {
  it.each([
    [{ ghCommand: ' ' }, 'task-intake: ghCommand must not be empty'],
    [{ gitCommand: '' }, 'task-intake: gitCommand must not be empty'],
    [{ promptTemplate: ' ' }, 'task-intake: promptTemplate must not be empty'],
    [{ commandTimeoutMs: 0 }, 'task-intake: commandTimeoutMs must be a positive integer'],
    [{ commandTimeoutMs: 2_147_483_648 }, 'task-intake: commandTimeoutMs must be no greater than 2147483647'],
    [{ maxOutputBytes: 1.5 }, 'task-intake: maxOutputBytes must be a positive integer'],
    [{ maxIssues: 101 }, 'task-intake: maxIssues must be at most 100, the most one GitHub search page holds'],
  ])('refuses %j at load', async (config, message) => {
    const { ctx } = await bench()
    await unload(ctx)
    await expect(ctx.plugin(TaskIntakeService, config)).rejects.toThrow(message)
  })

  it('removes its Remote when unloaded', async () => {
    const { ctx } = await bench()
    await unload(ctx)
    expect(ctx.get('urjarvisTaskIntake')).toBeUndefined()
  })
})
