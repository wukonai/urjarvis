/**
 * The task intake's Linear methods through the real Loader composition of `composition.ts` with the local credential
 * store and a fake Linear endpoint: connecting checks and stores the API key, lists read the key's issues, and a start
 * prepares a Session with Linear's branch name, a title, and a first message. The request function's failures run
 * against the same endpoint.
 */

import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { Context } from '@deepseek-ai/cordis'
import { credentialRef } from '@deepseek-ai/dsh-credentials'
import { linearRequest, OPEN_FILTER, VIEWER_QUERY } from '../src/linear.ts'
import TaskIntakeService from '../src/index.ts'
import { ALL, compose, failure, fakeGh, git, repository, session, worktreeRecords } from './composition.ts'
import { fakeLinear } from './fake-linear.ts'
import type { FakeLinear, LinearAnswer, LinearCall } from './fake-linear.ts'

const KEY_ENV = 'URJARVIS_TASK_INTAKE_TEST_LINEAR_KEY'

let context: Context | undefined
let root: string | undefined
let linear: FakeLinear | undefined

afterEach(async () => {
  await context?.fiber.dispose()
  context = undefined
  await linear?.close()
  linear = undefined
  if (root !== undefined) await rm(root, { recursive: true, force: true })
  root = undefined
})

const signal = () => new AbortController().signal

/** What one spec drives. */
interface Bench {
  readonly ctx: Context
  readonly linear: FakeLinear
  /** The checkout, with `origin` on github.com/acme/widgets. */
  readonly checkout: string
  readonly root: string
}

async function bench(config: readonly string[] = [], modules: ReadonlySet<string> = ALL): Promise<Bench> {
  root = await realpath(await mkdtemp(join(tmpdir(), 'urjarvis-task-intake-linear-')))
  const checkout = join(root, 'widgets')
  await mkdir(checkout)
  await repository(checkout, { origin: 'https://github.com/acme/widgets.git' })
  linear = await fakeLinear()
  const lines = [`linearApiUrl: ${JSON.stringify(linear.url)}`, `linearApiKeyEnv: ${KEY_ENV}`, ...config]
  const ctx = context = await compose(root, await fakeGh(root), lines, modules)
  return { ctx, linear, checkout, root }
}

const ORGANIZATION = { name: 'Acme', urlKey: 'acme' }

function node(identifier: string, title: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: `id-${identifier}`, identifier, title, url: `https://linear.app/acme/issue/${identifier.toLowerCase()}`,
    branchName: `octo/${identifier.toLowerCase()}-${title.toLowerCase().replace(/\W+/g, '-')}`, updatedAt: '2026-12-01T00:00:00Z',
    state: { name: 'Todo', type: 'unstarted' }, assignee: { displayName: 'Octo' }, labels: { nodes: [{ name: 'Bug' }] }, ...extra,
  }
}

/** Answer viewer, list, and issue queries the way Linear does. */
function linearAnswers(issues: readonly Record<string, unknown>[], more = false): (call: LinearCall) => LinearAnswer {
  const connection = { nodes: issues, pageInfo: { hasNextPage: more } }
  return (call) => {
    if (call.query.includes('UrjarvisLinearViewer')) return { json: { data: { viewer: { organization: ORGANIZATION } } } }
    if (call.query.includes('UrjarvisLinearAssignedIssues')) return { json: { data: { viewer: { organization: ORGANIZATION, assignedIssues: connection } } } }
    if (call.query.includes('UrjarvisLinearIssues')) return { json: { data: { viewer: { organization: ORGANIZATION }, issues: connection } } }
    return { json: { data: { issue: issues.find(issue => issue['id'] === call.variables['id'] || issue['identifier'] === call.variables['id']) ?? null } } }
  }
}

async function connected(config: readonly string[] = []): Promise<Bench> {
  const result = await bench(config)
  result.linear.answer(linearAnswers([]))
  await result.ctx.urjarvisTaskIntake.linearConnect('lin_api_test', signal())
  return result
}

describe('linearConnect and linearDisconnect', () => {
  it('checks the key with Linear, stores it, and lists with it until it is removed', async () => {
    const { ctx, linear } = await bench()
    expect(await failure(ctx.urjarvisTaskIntake.linearIssues('open', signal())))
      .toMatchObject({ code: 'urjarvisTaskIntake/linear-not-connected', message: `No Linear API key is stored or set as ${KEY_ENV}` })
    linear.answer(linearAnswers([]))

    expect(await ctx.urjarvisTaskIntake.linearConnect('  lin_api_test\n', signal()))
      .toEqual({ name: 'Acme', urlKey: 'acme', url: 'https://linear.app/acme' })
    expect(linear.calls[0]).toEqual({ authorization: 'lin_api_test', query: VIEWER_QUERY, variables: {} })
    expect(await ctx.credentials.describe(credentialRef(KEY_ENV))).toMatchObject({ configured: true, source: 'file' })
    expect((await ctx.urjarvisTaskIntake.linearIssues('open', signal())).organization.name).toBe('Acme')
    expect(linear.calls[1]?.authorization).toBe('lin_api_test')

    await ctx.urjarvisTaskIntake.linearDisconnect(signal())
    expect(await failure(ctx.urjarvisTaskIntake.linearIssues('open', signal()))).toMatchObject({ code: 'urjarvisTaskIntake/linear-not-connected' })
  })

  it('refuses text that cannot be a key without asking Linear', async () => {
    const { ctx, linear } = await bench()
    expect(await failure(ctx.urjarvisTaskIntake.linearConnect(' ', signal())))
      .toMatchObject({ code: 'urjarvisTaskIntake/linear-invalid-key', message: 'The API key is empty' })
    expect(await failure(ctx.urjarvisTaskIntake.linearConnect('lin api', signal())))
      .toMatchObject({ code: 'urjarvisTaskIntake/linear-invalid-key', message: 'The API key is not printable ASCII' })
    expect(linear.calls).toEqual([])
  })

  it('stores nothing when Linear refuses the key or answers without the organization', async () => {
    const { ctx, linear } = await bench()
    linear.answer(() => ({ status: 401, json: { errors: [{ message: 'Authentication required' }] } }))
    expect(await failure(ctx.urjarvisTaskIntake.linearConnect('lin_api_bad', signal())))
      .toMatchObject({ code: 'urjarvisTaskIntake/linear-unauthorized', message: 'Linear refused the API key: Linear answered HTTP 401' })
    linear.answer(() => ({ json: { data: { viewer: null } } }))
    expect(await failure(ctx.urjarvisTaskIntake.linearConnect('lin_api_test', signal())))
      .toMatchObject({ code: 'urjarvisTaskIntake/linear-failed', message: 'Linear did not return the organization' })
    expect(await ctx.credentials.describe(credentialRef(KEY_ENV))).toMatchObject({ configured: false })
  })

  it('reports a credential store that cannot keep the key', async () => {
    const { ctx, linear, root: dir } = await bench()
    linear.answer(linearAnswers([]))
    await mkdir(join(dir, 'credentials.yaml'))
    const refused = await failure(ctx.urjarvisTaskIntake.linearConnect('lin_api_test', signal()))
    expect(refused.code).toBe('urjarvisTaskIntake/linear-store-unavailable')
    expect(refused.message).toMatch(/^The credential store did not keep the key: /)
  })

  it('reports a Host without a credential store', async () => {
    const { ctx, linear } = await bench([], new Set([...ALL].filter(name => name !== '@deepseek-ai/dsh-credentials-local')))
    for (const operation of [ctx.urjarvisTaskIntake.linearConnect('lin_api_test', signal()), ctx.urjarvisTaskIntake.linearDisconnect(signal())]) {
      expect(await failure(operation)).toMatchObject({ code: 'urjarvisTaskIntake/linear-store-unavailable', message: 'No credential store is loaded' })
    }
    expect(linear.calls).toEqual([])
  })
})

describe('linearIssues', () => {
  it('lists the open issues of the organization, most recently updated first, as many as configured', async () => {
    const { ctx, linear } = await connected(['maxIssues: 2'])
    linear.answer(linearAnswers([
      node('ENG-12', 'Fix login'),
      node('ENG-9', 'Docs', { state: null, assignee: null, labels: null, branchName: null }),
    ], true))

    expect(await ctx.urjarvisTaskIntake.linearIssues('open', signal())).toEqual({
      organization: { name: 'Acme', urlKey: 'acme', url: 'https://linear.app/acme' },
      issues: [
        { id: 'id-ENG-12', identifier: 'ENG-12', title: 'Fix login', url: 'https://linear.app/acme/issue/eng-12', state: 'Todo', assignee: 'Octo', labels: ['Bug'], updatedAt: '2026-12-01T00:00:00Z' },
        { id: 'id-ENG-9', identifier: 'ENG-9', title: 'Docs', url: 'https://linear.app/acme/issue/eng-9', state: '', assignee: null, labels: [], updatedAt: '2026-12-01T00:00:00Z' },
      ],
      more: true,
    })
    const call = linear.calls.at(-1)
    expect(call?.query).toContain('issues(first: $first, filter: $filter, orderBy: updatedAt)')
    expect(call?.variables).toEqual({ first: 2, filter: OPEN_FILTER })
  })

  it('lists the open issues assigned to the key\'s user', async () => {
    const { ctx, linear } = await connected()
    linear.answer(linearAnswers([node('ENG-3', 'Mine')]))
    const list = await ctx.urjarvisTaskIntake.linearIssues('assigned', signal())
    expect(list.issues.map(issue => issue.identifier)).toEqual(['ENG-3'])
    expect(list.more).toBe(false)
    expect(linear.calls.at(-1)?.query).toContain('assignedIssues(first: $first, filter: $filter, orderBy: updatedAt)')
  })

  it('reports a reply without issues and a key Linear no longer accepts', async () => {
    const { ctx, linear } = await connected()
    linear.answer(() => ({ json: { data: { viewer: { organization: ORGANIZATION } } } }))
    for (const filter of ['open', 'assigned'] as const) {
      expect(await failure(ctx.urjarvisTaskIntake.linearIssues(filter, signal())))
        .toMatchObject({ code: 'urjarvisTaskIntake/linear-failed', message: 'Linear did not return issues' })
    }
    linear.answer(() => ({ json: { errors: [{ message: 'Invalid token', extensions: { type: 'authentication error', code: 'AUTHENTICATION_ERROR' } }] } }))
    expect(await failure(ctx.urjarvisTaskIntake.linearIssues('open', signal())))
      .toMatchObject({ code: 'urjarvisTaskIntake/linear-unauthorized', message: 'Linear refused the API key: Invalid token' })
    linear.answer(() => ({ json: { errors: [{ message: 'Rate limited' }, { message: 'Try later', extensions: {} }] } }))
    expect(await failure(ctx.urjarvisTaskIntake.linearIssues('open', signal())))
      .toMatchObject({ code: 'urjarvisTaskIntake/linear-failed', message: 'Rate limited; Try later' })
  })
})

describe('linearStart', () => {
  it('requests a worktree on Linear\'s branch name from origin\'s default branch, titles the Session, and drafts Orca\'s message', async () => {
    const { ctx, linear, checkout } = await connected(['branchPrefix: pre/'])
    await git(checkout, 'update-ref', 'refs/remotes/origin/main', 'HEAD')
    await git(checkout, 'symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main')
    await git(checkout, 'branch', 'octo/eng-12-fix-login')
    linear.answer(linearAnswers([node('ENG-12', 'ENG-12: Fix login', { branchName: 'octo/eng-12-fix-login' })]))
    const target = await session(ctx, checkout)

    expect(await ctx.urjarvisTaskIntake.linearStart(target, 'ENG-12', signal())).toEqual({
      issue: { identifier: 'ENG-12', title: 'ENG-12: Fix login', url: 'https://linear.app/acme/issue/eng-12' },
      branch: 'octo/eng-12-fix-login-2',
      base: 'refs/remotes/origin/main',
      prompt: 'Linked Linear issue: ENG-12\nhttps://linear.app/acme/issue/eng-12',
    })
    expect(worktreeRecords(target)).toEqual([{ action: 'request', from: 'refs/remotes/origin/main', name: 'octo/eng-12-fix-login-2' }])
    expect(ctx.sessionTitle.get(target)?.title).toBe('ENG-12 Fix login')
    expect(linear.calls.at(-1)?.variables).toEqual({ id: 'ENG-12' })
  })

  it.each([
    ['no branch name', null],
    ['a branch name Git refuses', 'octo/bad..name'],
    ['a branch name that reads as an option', '-octo'],
  ])('names the branch after the identifier and title, with the prefix, for %s, and renders the configured template', async (_case, branchName) => {
    const { ctx, linear, checkout } = await connected(['branchPrefix: pre/', `linearPromptTemplate: ${JSON.stringify('Do {{identifier}} at {{artifact_url}}')}`])
    linear.answer(linearAnswers([node('ENG-7', 'Tidy the API', { branchName })]))
    const started = await ctx.urjarvisTaskIntake.linearStart(await session(ctx, checkout), 'id-ENG-7', signal())
    expect(started.branch).toBe('pre/eng-7-tidy-the-api')
    expect(started.base).toBe('refs/heads/main')
    expect(started.prompt).toBe('Do ENG-7 at https://linear.app/acme/issue/eng-7')
  })

  it('refuses an ID Linear does not know, an empty ID, and a Session without a working directory', async () => {
    const { ctx, linear, checkout } = await connected()
    linear.answer(linearAnswers([]))
    expect(await failure(ctx.urjarvisTaskIntake.linearStart(await session(ctx, checkout, 'a'), 'ENG-404', signal())))
      .toMatchObject({ code: 'urjarvisTaskIntake/linear-missing', message: 'Linear has no issue ENG-404' })
    for (const id of [' ', 'x'.repeat(201)]) {
      expect(await failure(ctx.urjarvisTaskIntake.linearStart(await session(ctx, checkout, `b${id.length}`), id, signal())))
        .toMatchObject({ code: 'urjarvisTaskIntake/linear-missing', message: 'The issue ID is empty or too long' })
    }
    expect(await failure(ctx.urjarvisTaskIntake.linearStart(await session(ctx, undefined, 'c'), 'ENG-1', signal())))
      .toMatchObject({ code: 'urjarvisTaskIntake/no-checkout' })
  })

  it('reports an issue reply it cannot read, a folder that is not a checkout, and every branch name taken', async () => {
    const { ctx, linear, checkout, root: dir } = await connected()
    linear.answer(() => ({ json: { data: { issue: { id: 'x' } } } }))
    expect(await failure(ctx.urjarvisTaskIntake.linearStart(await session(ctx, checkout, 'a'), 'ENG-1', signal())))
      .toMatchObject({ code: 'urjarvisTaskIntake/linear-failed', message: 'Linear did not return the issue' })

    linear.answer(linearAnswers([node('ENG-1', 'One', { branchName: 'one' })]))
    const plain = join(dir, 'plain')
    await mkdir(plain)
    expect(await failure(ctx.urjarvisTaskIntake.linearStart(await session(ctx, plain, 'b'), 'ENG-1', signal())))
      .toMatchObject({ code: 'urjarvisTaskIntake/no-repository' })

    const head = await git(checkout, 'rev-parse', 'HEAD')
    for (const name of ['one', ...Array.from({ length: 99 }, (_, index) => `one-${index + 2}`)]) {
      await git(checkout, 'update-ref', `refs/remotes/origin/${name}`, head)
    }
    expect(await failure(ctx.urjarvisTaskIntake.linearStart(await session(ctx, checkout, 'c'), 'ENG-1', signal())))
      .toMatchObject({ code: 'urjarvisTaskIntake/branch-taken', message: 'Every branch name tried for issue ENG-1 exists already' })
  })
})

describe('Linear configuration', () => {
  it.each([
    [{ linearApiUrl: ' ' }, 'task-intake: linearApiUrl must not be empty'],
    [{ linearPromptTemplate: '' }, 'task-intake: linearPromptTemplate must not be empty'],
    [{ linearTimeoutMs: 0 }, 'task-intake: linearTimeoutMs must be a positive integer'],
    [{ linearTimeoutMs: 2_147_483_648 }, 'task-intake: linearTimeoutMs must be no greater than 2147483647'],
    [{ linearMaxReplyBytes: 1.5 }, 'task-intake: linearMaxReplyBytes must be a positive integer'],
    [{ linearApiKeyEnv: 'linear-key' }, 'task-intake: linearApiKeyEnv must be an environment variable name, such as LINEAR_API_KEY'],
  ])('refuses %j at load', async (config, message) => {
    const { ctx } = await bench()
    const entry = [...ctx.loader.entries()].find(candidate => candidate.options.name === 'cordis:@urjarvis/dsh-task-intake')
    await entry?.fiber?.dispose()
    await expect(ctx.plugin(TaskIntakeService, config)).rejects.toThrow(message)
  })
})

describe('linearRequest', () => {
  async function request(
    answer: (call: LinearCall) => LinearAnswer,
    overrides: { timeoutMs?: number; maxReplyBytes?: number; signal?: AbortSignal; url?: string } = {},
  ) {
    linear = await fakeLinear()
    linear.answer(answer)
    return linearRequest({
      url: overrides.url ?? linear.url, apiKey: 'k', timeoutMs: overrides.timeoutMs ?? 5_000,
      maxReplyBytes: overrides.maxReplyBytes ?? 1_000, signal: overrides.signal ?? signal(),
    }, { query: VIEWER_QUERY, variables: {} })
  }

  it('reads the data of a reply', async () => {
    expect(await request(() => ({ json: { data: { viewer: 1 } } }))).toEqual({ kind: 'ok', data: { viewer: 1 } })
  })

  it.each([
    ['an HTTP failure without GraphQL errors', () => ({ status: 500, json: {} }), 'Linear answered HTTP 500'],
    ['a reply that is not JSON', () => ({ raw: (response) => { response.end('<html>') } }), /^Linear answered HTTP 200 without JSON: /],
    ['JSON that is no GraphQL reply', () => ({ json: [1] }), 'Linear answered HTTP 200 without a GraphQL reply'],
    ['a reply over the byte limit', () => ({ json: { data: 'x'.repeat(2_000) } }), 'Linear answered with more than 1000 bytes'],
  ] satisfies [string, (call: LinearCall) => LinearAnswer, string | RegExp][])('reports %s', async (_case, answer, reason) => {
    const result = await request(answer)
    expect(result.kind).toBe('failed')
    expect(result.kind === 'failed' ? result.reason : '').toMatch(reason)
  })

  it('reports Linear refusing the key with HTTP 403', async () => {
    expect(await request(() => ({ status: 403, json: {} }))).toEqual({ kind: 'unauthorized', reason: 'Linear answered HTTP 403' })
  })

  it('reports a request without an answer in time, and an endpoint that does not listen', async () => {
    expect(await request(() => ({ raw: () => undefined }), { timeoutMs: 50 })).toEqual({ kind: 'failed', reason: 'Linear did not answer within 50 ms' })
    const closed = await fakeLinear()
    await closed.close()
    const result = await request(() => ({ json: {} }), { url: closed.url })
    expect(result).toMatchObject({ kind: 'failed', reason: 'fetch failed' })
  })

  it('throws the reason of a cancelled request', async () => {
    const controller = new AbortController()
    const reason = new Error('cancelled')
    const pending = request(() => ({ raw: () => { controller.abort(reason) } }), { signal: controller.signal })
    await expect(pending).rejects.toBe(reason)
  })
})
