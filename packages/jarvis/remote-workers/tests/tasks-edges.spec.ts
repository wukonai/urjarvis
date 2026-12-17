/**
 * Failure paths of sending and running tasks: a fake worker that refuses, garbles, forgets, or stops answering; a
 * child stopped while it waits; task requests a well-behaved sender never makes; an app without the services tasks
 * run on; and the Git and answer helpers on their own.
 */

import { randomUUID } from 'node:crypto'
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import type { Server } from 'node:https'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { SessionHistoryRecord } from '@deepseek-ai/dsh-api-session-controller/types'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { ToolCallId } from '@deepseek-ai/dsh-llm'
import type { SubagentRunEndInfo, SubagentRunInfo } from '@deepseek-ai/dsh-subagent'
import { executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import type { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import { textResponse } from '../../../core/agent-loop/tests/mock-adapter.ts'
import { pickComputer } from '../src/dispatch.ts'
import { normalizeRemote, remotesOf, summarizeBranch } from '../src/git.ts'
import { encodePairingCode } from '../src/pairing.ts'
import type { MachineId, MachineView } from '../src/index.ts'
import { SenderSide } from '../src/sender.ts'
import { answerOf } from '../src/session-host.ts'
import { readSender, SENDER_KEY } from '../src/store.ts'
import { pinnedTls } from '../src/tls.ts'
import { call } from '../src/wire.ts'
import type { WireResult } from '../src/wire.ts'
import { compose } from './composition.ts'
import { fakeId, fakeWorker, identity } from './fake-worker.ts'
import type { Reply, Route } from './fake-worker.ts'
import { composeTasks, gitIn, repositories } from './tasks-composition.ts'
import type { TaskComposition } from './tasks-composition.ts'

const roots: string[] = []
const contexts: Context[] = []
const servers: Server[] = []

afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
  for (const server of servers.splice(0)) {
    server.closeAllConnections()
    await new Promise<void>((resolve) => { server.close(() => { resolve() }) })
  }
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true })
})

const signal = new AbortController().signal

async function tempRoot(): Promise<string> {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'jarvis-remote-edges-')))
  roots.push(root)
  return root
}

async function boot(
  root: string, parentDirectory: string, script: Parameters<typeof composeTasks>[2] = [], config: readonly string[] = [],
  omit: readonly string[] = [],
): Promise<TaskComposition> {
  const retry = config.some(line => line.startsWith('retryDelayMs:')) ? [] : ['retryDelayMs: 1']
  const composition = await composeTasks(root, parentDirectory, script, [...retry, ...config], omit)
  contexts.push(composition.ctx)
  return composition
}

/** Boot with the sending agent in a clone, the worker's Workspace on another clone, and pair the composition with itself. */
async function selfPaired(script: Parameters<typeof composeTasks>[2] = [], config: readonly string[] = [], omit: readonly string[] = []) {
  const root = await tempRoot()
  const repos = await repositories(root)
  const composition = await boot(root, repos.sender, script, config, omit)
  const { ctx } = composition
  if (!omit.includes('test:workspaces')) {
    composition.workspaces.workspaces.push({ id: brandString<WorkspaceId>('workspace-1'), path: repos.worker, title: 'worker-project' })
  }
  await ctx.urjarvisRemoteWorkers.setAccepting(true, signal)
  await ctx.urjarvisRemoteWorkers.pair(ctx.urjarvisRemoteWorkers.createPairingCode(signal).code, '', signal)
  // Assigning keeps the composition's getters, which throw only for an omitted stand-in that a spec reads.
  return Object.assign(composition, { repos })
}

/** A request to the composition's own worker, with the token it gave itself. */
async function request(ctx: Context, path: string, body: unknown): Promise<WireResult> {
  const record = await readSender(ctx)
  if (record === undefined || record === 'invalid' || record.machines[0] === undefined) throw new Error('not paired')
  const machine = record.machines[0]
  const port = ctx.urjarvisRemoteWorkers.worker().listening!.port
  const target = { host: '127.0.0.1', port, tls: pinnedTls(machine.cert, machine.fingerprint), token: machine.token }
  return call(target, path, body, { timeoutMs: 30_000, maxBodyBytes: 1_048_576, signal })
}

function startBody(remotes: readonly string[], taskId = randomUUID()) {
  return { taskId, title: 'task', prompt: 'Do it.', remotes, branch: `b-${taskId.slice(0, 8)}`, model }
}

/** A model a test lends with a task. */
const model = { id: 'test-model', name: 'Test model', reasoningEffort: 'high', reasoning: { efforts: [{ id: 'high', name: 'High' }] } }


/** Boot with the sending agent in a clone, pair only with a fake worker, and wait for the tool. */
async function pairedWithFake(routes: Record<string, Route>, config: readonly string[] = [], script: Parameters<typeof composeTasks>[2] = [textResponse('noted'), textResponse('noted again')]) {
  const root = await tempRoot()
  const repos = await repositories(root)
  const composition = await boot(root, repos.sender, script, config)
  const fake = await fakeWorker(routes, servers)
  const code = encodePairingCode({ v: 1, id: fakeId, name: 'fake', addresses: [fake.address], fingerprint: identity.fingerprint, ticket: 'a'.repeat(43) })
  await composition.ctx.urjarvisRemoteWorkers.pair(code, '', signal)
  await vi.waitFor(() => { expect(composition.ctx.tools.get('dispatch_to_computer')).toBeDefined() })
  const started: SubagentRunInfo[] = []
  composition.ctx.on('subagent/start', (info) => { started.push(info) })
  return { ...composition, fake, started }
}

function dispatch(ctx: Context, parent: Agent | undefined, args: Record<string, string>) {
  return executeToolFixture(ctx, {
    name: 'dispatch_to_computer', callId: brandString<ToolCallId>(`dispatch-${randomUUID()}`), arguments: args,
    ...parent === undefined ? {} : { agent: parent }, signal,
  })
}

const STARTED = [200, { result: { project: 'p', branch: 'b', remote: 'origin' } }] as const

async function ended(list: readonly SubagentRunEndInfo[]): Promise<SubagentRunEndInfo> {
  await vi.waitFor(() => { expect(list).toHaveLength(1) }, { timeout: 5_000 })
  return list[0]!
}

describe('the dispatch tool', () => {
  it('picks a computer by name regardless of case or by ID, and lists them otherwise', () => {
    const view = (id: string, name: string): MachineView => ({ id: brandString<MachineId>(id), name, address: 'a:1', pairedAt: 0 })
    const machines = [view('id-1', 'Studio'), view('id-2', 'laptop'), view('id-3', 'laptop')]
    expect(pickComputer(machines, ' studio ').id).toBe('id-1')
    expect(pickComputer(machines, 'id-2').id).toBe('id-2')
    expect(() => pickComputer(machines, 'laptop')).toThrow('pass one of these IDs: Studio (id-1), laptop (id-2), laptop (id-3)')
    expect(() => pickComputer(machines, 'desk')).toThrow('No paired computer is named desk')
    expect(() => pickComputer([], 'desk')).toThrow('the paired computers are none')
  })

  it('needs a calling agent and reports when the paired worker has no open workspace', async () => {
    const root = await tempRoot()
    const { ctx } = await boot(root, '/')
    const bareParent = await ctx.agentLoop.create(brandString<SessionId>('orphan-parent'), { provider: 'mock', model: 'mock' }, { cwd: '/' })
    await ctx.urjarvisRemoteWorkers.setAccepting(true, signal)
    await ctx.urjarvisRemoteWorkers.pair(ctx.urjarvisRemoteWorkers.createPairingCode(signal).code, '', signal)
    await vi.waitFor(() => { expect(ctx.tools.get('dispatch_to_computer')).toBeDefined() })
    const name = ctx.urjarvisRemoteWorkers.worker().name

    const orphan = await dispatch(ctx, undefined, { computer: name, description: 'd', prompt: 'p' })
    expect(orphan.isError && orphan.error.message).toContain('requires a calling agent')
    const outside = await dispatch(ctx, bareParent, { computer: name, description: 'd', prompt: 'p' })
    expect(outside.isError && outside.error.info).toMatchObject({ code: 'REMOTE_TASK_REFUSED' })
    expect(outside.isError && outside.error.message).toContain('No workspace is open on this computer')
  })

  it('names a computer that does not answer, refuses, or replies with something else', async () => {
    let start: Route = () => [409, { error: { code: 'task-refused', message: 'no project here' } }]
    const { ctx, parent, fake } = await pairedWithFake({ '/v1/tasks/start': body => start(body) })
    const refused = await dispatch(ctx, parent, { computer: 'fake', description: 'd', prompt: 'p' })
    expect(refused.isError && refused.error.message).toBe('fake refused the task: no project here')

    start = () => [200, { result: { nothing: true } }]
    const garbled = await dispatch(ctx, parent, { computer: 'fake', description: 'd', prompt: 'p' })
    expect(garbled.isError && garbled.error.message).toBe('fake replied with something other than a started task')

    fake.server.closeAllConnections()
    await new Promise<void>((resolve) => { fake.server.close(() => { resolve() }) })
    servers.splice(servers.indexOf(fake.server), 1)
    const silent = await dispatch(ctx, parent, { computer: 'fake', description: 'd', prompt: 'p', base: 'main' })
    expect(silent.isError && silent.error.info).toMatchObject({ code: 'REMOTE_COMPUTER_UNREACHABLE' })
  })

  it('refuses a backend start that does not come from the tool', async () => {
    const { ctx, parent } = await pairedWithFake({})
    await expect(ctx.subagents.startActivation({
      provider: 'remote-computer', label: 'x', prompt: [{ type: 'text', text: 'x' }], parent, signal, delivery: 'parent',
    })).rejects.toMatchObject({ code: 'REMOTE_COMPUTER_NO_TASK' })
  })

  it('keeps asking through running, pending input, and trouble, then reports a task that ended without an answer', async () => {
    const states: Reply[] = [
      [200, { result: { state: 'running' } }],
      [200, { result: { state: 'needs-input' } }],
      [200, { result: { state: 'odd' } }],
      [500, { error: { code: 'internal', message: 'boom' } }],
      [200, { result: { state: 'finished', answer: '', commits: '', diffStat: '', uncommitted: ' M file.txt', pushed: false } }],
    ]
    const { ctx, parent, ended: list } = await pairedWithFake({ '/v1/tasks/start': () => STARTED, '/v1/tasks/wait': () => states.shift()! })
    const started = await dispatch(ctx, parent, { computer: 'fake', description: 'd', prompt: 'p' })
    expect(started.value).toMatchObject({ computer: 'fake', project: 'p', branch: 'b' })
    const end = await ended(list)
    expect(end.stopReason).toBe('error')
    const notice = JSON.stringify(end.lastAssistantMessage)
    expect(notice).toContain('branch b: not pushed.')
    expect(notice).toContain('Uncommitted changes left on that computer:')
    expect(notice).not.toContain('Changed files:')
  })

  it.each([
    ['not-found', 404, 'no longer knows task'],
    ['unauthorized', 401, 'no longer accepts this computer; pair them again'],
  ] as const)('ends the child when the computer answers %s', async (code, status, text) => {
    const { ctx, parent, adapter, ended: list } = await pairedWithFake({
      '/v1/tasks/start': () => STARTED, '/v1/tasks/wait': () => [status, { error: { code, message: code } }],
    })
    await dispatch(ctx, parent, { computer: 'fake', description: 'd', prompt: 'p' })
    expect((await ended(list)).stopReason).toBe('error')
    // The parent's notice turn carries the reason.
    await vi.waitFor(() => { expect(JSON.stringify(adapter.requests.at(-1)?.messages)).toContain(text) })
  })

  it('reports a task lost once its computer stays in trouble past the limit', async () => {
    const { ctx, parent, ended: list } = await pairedWithFake({
      '/v1/tasks/start': () => STARTED, '/v1/tasks/wait': () => [500, { error: { code: 'internal', message: 'boom' } }],
    }, ['unreachableLimitMs: 20'])
    await dispatch(ctx, parent, { computer: 'fake', description: 'd', prompt: 'p' })
    expect((await ended(list)).stopReason).toBe('error')
  })

  it('ends the child when its computer is unpaired while the task runs', async () => {
    let waits = 0
    const { ctx, parent, ended: list } = await pairedWithFake({
      '/v1/tasks/start': () => STARTED,
      '/v1/tasks/wait': () => {
        waits++
        return [200, { result: { state: 'running' } }]
      },
    })
    await dispatch(ctx, parent, { computer: 'fake', description: 'd', prompt: 'p' })
    await vi.waitFor(() => { expect(waits).toBeGreaterThan(0) })
    const [machine] = await ctx.urjarvisRemoteWorkers.machines()
    await ctx.urjarvisRemoteWorkers.removeMachine(machine!.id, signal)
    expect((await ended(list)).stopReason).toBe('error')
  })

  it('cancels the task there when the child is stopped while it waits for the state', async () => {
    const { ctx, parent, ended: list, fake, started } = await pairedWithFake({
      '/v1/tasks/start': () => STARTED, '/v1/tasks/wait': () => 'hold',
    })
    await dispatch(ctx, parent, { computer: 'fake', description: 'd', prompt: 'p' })
    await vi.waitFor(() => { expect(fake.held).toHaveLength(1) })
    ctx.subagents.interrupt(started[0]!.id, { kind: 'user' })
    expect((await ended(list)).stopReason).toBe('aborted')
    expect(fake.seen).toContain('/v1/tasks/cancel')
  })

  it('stops between two state requests, and tells nobody when the computer was unpaired meanwhile', async () => {
    const { ctx, parent, ended: list, fake, started } = await pairedWithFake({
      '/v1/tasks/start': () => STARTED, '/v1/tasks/wait': () => [500, { error: { code: 'internal', message: 'boom' } }],
    }, ['retryDelayMs: 60000'])
    await dispatch(ctx, parent, { computer: 'fake', description: 'd', prompt: 'p' })
    await vi.waitFor(() => { expect(fake.seen).toContain('/v1/tasks/wait') })
    const [machine] = await ctx.urjarvisRemoteWorkers.machines()
    await ctx.urjarvisRemoteWorkers.removeMachine(machine!.id, signal)
    ctx.subagents.interrupt(started[0]!.id, { kind: 'user' })
    expect((await ended(list)).stopReason).toBe('aborted')
    expect(fake.seen).not.toContain('/v1/tasks/cancel')
  })

  it('offers no tool while the stored list of computers cannot be read', async () => {
    const root = await tempRoot()
    const first = await boot(root, root)
    await first.ctx.credentials.modifyRecord(SENDER_KEY, () => Promise.resolve({ kind: 'grant', payload: { version: 2 } }))
    await first.ctx.fiber.dispose()
    contexts.splice(contexts.indexOf(first.ctx), 1)
    const again = await boot(root, root)
    await new Promise(resolve => setTimeout(resolve, 50))
    expect(again.ctx.tools.get('dispatch_to_computer')).toBeUndefined()
  })
})

describe('the worker side of tasks', () => {
  it('refuses malformed, duplicate, unknown, and unmatched task requests', async () => {
    const { ctx, repos } = await selfPaired([textResponse('done')])
    const remotes = [normalizeRemote(repos.remote)]
    expect(await request(ctx, '/v1/tasks/start', { taskId: 'x' })).toMatchObject({ kind: 'failed', code: 'bad-request' })
    expect(await request(ctx, '/v1/tasks/start', { ...startBody(['example.com/none']), base: 'main' })).toMatchObject({ kind: 'failed', code: 'task-refused' })
    const body = startBody(remotes)
    expect(await request(ctx, '/v1/tasks/start', body)).toMatchObject({ kind: 'ok', result: { project: 'worker-project' } })
    expect(await request(ctx, '/v1/tasks/start', body)).toMatchObject({ kind: 'failed', code: 'bad-request', message: 'A task with that ID exists' })
    expect(await request(ctx, '/v1/tasks/wait', { taskId: randomUUID(), waitMs: 0 })).toMatchObject({ kind: 'failed', code: 'not-found' })
    expect(await request(ctx, '/v1/tasks/nothing', {})).toMatchObject({ kind: 'failed', code: 'not-found' })
  })

  it('refuses a follow-up while the task runs, reports pending input, and cancels the task', async () => {
    const { ctx, sessions, repos } = await selfPaired(['hang'])
    const body = startBody([normalizeRemote(repos.remote)])
    await request(ctx, '/v1/tasks/start', body)
    expect(await request(ctx, '/v1/tasks/send', { taskId: body.taskId, prompt: 'More.', model }))
      .toMatchObject({ kind: 'failed', code: 'task-refused', message: 'The task is still running; wait for it to end or stop it first' })
    expect(await request(ctx, '/v1/tasks/wait', { taskId: body.taskId, waitMs: 10 })).toMatchObject({ kind: 'ok', result: { state: 'running' } })
    sessions.inputRequired = true
    expect(await request(ctx, '/v1/tasks/wait', { taskId: body.taskId, waitMs: 0 })).toMatchObject({ kind: 'ok', result: { state: 'needs-input' } })
    sessions.inputRequired = false
    expect(await request(ctx, '/v1/tasks/cancel', { taskId: body.taskId })).toEqual({ kind: 'ok', result: {} })
    expect(sessions.cancelled).toHaveLength(1)
  })

  it('reports a task that could not start', async () => {
    const { ctx, sessions, repos } = await selfPaired()
    sessions.resolveError = new Error('no agent')
    expect(await request(ctx, '/v1/tasks/start', startBody([normalizeRemote(repos.remote)])))
      .toMatchObject({ kind: 'failed', code: 'task-refused', message: 'The task could not start: Error: no agent' })
  })

  it.each([['test:sessions'], ['@deepseek-ai/dsh-experimental-worktree'], ['test:workspaces']])('refuses tasks in an app without %s', async (omitted) => {
    const { ctx, repos } = await selfPaired([], [], omitted === 'test:workspaces' ? ['test:workspaces', 'test:sessions'] : [omitted])
    expect(await request(ctx, '/v1/tasks/start', startBody([normalizeRemote(repos.remote)])))
      .toMatchObject({ kind: 'failed', code: 'task-refused', message: 'This computer cannot run tasks: its app has no Sessions, projects, or worktrees' })
  })
})

describe('following the paired computers', () => {
  it('never calls a watch stopped before its first call', async () => {
    const ctx = await compose(await tempRoot())
    contexts.push(ctx)
    const sender = new SenderSide(ctx, { name: 'n', requestTimeoutMs: 1_000, maxBodyBytes: 1_000 })
    const calls: unknown[] = []
    sender.watch((machines) => { calls.push(machines) })()
    const kept = await new Promise(resolve => sender.watch(resolve))
    expect(kept).toEqual([])
    expect(calls).toEqual([])
  })
})

describe('configuration', () => {
  it('refuses a state wait or retry pause that the timers cannot hold', async () => {
    const root = await tempRoot()
    await expect(compose(root, ['pollWaitMs: 2000000000', 'requestTimeoutMs: 2000000000'])).rejects.toThrow('pollWaitMs and requestTimeoutMs')
    await expect(compose(root, ['retryDelayMs: 100000000'])).rejects.toThrow('retryDelayMs times 30')
  })
})

describe('Git and answer helpers', () => {
  it('reduces the URLs of one repository to the same text', () => {
    const expected = 'github.com/owner/repo'
    for (const url of [
      'https://github.com/owner/repo.git', 'https://user@GitHub.com:443/owner/repo/', 'ssh://git@github.com:22/owner/repo.git',
      'git@github.com:owner/repo.git', 'github.com:owner/repo',
    ]) expect(normalizeRemote(url)).toBe(expected)
    expect(normalizeRemote('/srv/git//Repo.git')).toBe('/srv/git/repo')
  })

  it('summarizes nothing outside a checkout and cuts a long summary', async () => {
    const root = await tempRoot()
    expect(await remotesOf(root, signal)).toEqual([])
    expect(await summarizeBranch(root, 'HEAD', 'origin', 'main', signal)).toEqual({ commits: '', diffStat: '', uncommitted: '', pushed: false })
    const git = gitIn(root)
    await git('init')
    await writeFile(join(root, 'base.txt'), 'base\n')
    await git('add', '.')
    await git('commit', '-m', 'base')
    const base = (await git('rev-parse', 'HEAD')).trim()
    for (let index = 0; index < 120; index++) await writeFile(join(root, `${'long-file-name-'.repeat(4)}${index}.txt`), 'x\n')
    await git('add', '.')
    await git('commit', '-m', 'many')
    const summary = await summarizeBranch(root, base, 'origin', 'main', signal)
    expect(summary.diffStat.endsWith('\n…')).toBe(true)
    expect(summary.diffStat.length).toBe(4_002)
  })

  it('takes the newest assistant message with text as the answer', () => {
    const record = (type: string, data: JsonValue): SessionHistoryRecord => ({ type: 'event', event: { type, seq: 1, time: 0, data } })
    expect(answerOf([
      record('user/message', { message: { content: [{ type: 'text', text: 'question' }] } }),
      record('assistant/message', { nothing: true }),
      record('assistant/message', { message: { content: [{ type: 'tool-call' }, { type: 'text', text: '  ' }] } }),
      record('assistant/message', { message: { content: [{ type: 'text', text: 'Answer' }, { type: 'text', text: '.' }] } }),
    ])).toBe('Answer.')
    expect(answerOf([])).toBe('')
  })
})

describe('lending the model', () => {
  const STOP = (stop: boolean): Reply => [200, { result: { stop } }]

  /** A collected request of the fake worker for `model`. */
  function lentCall(model = 'mock'): Reply {
    return [200, { result: { call: { id: randomUUID(), request: { route: 'remote-computer:x', model, messages: [] } } } }]
  }

  /** Replies in order, then holds. */
  function inOrder(replies: Reply[]): Route {
    return () => replies.shift() ?? 'hold'
  }

  /** The output batches the fake worker received, in order. */
  function batches(fake: { readonly bodies: readonly { readonly path: string; readonly body: Record<string, unknown> }[] }) {
    return fake.bodies.filter(entry => entry.path === '/v1/model/chunks').map(entry => entry.body as { callId: string; seq: number; chunks: { type: string }[]; end: boolean })
  }

  it('lends the parent\'s model while the task runs, posting the output of each collected request in order', async () => {
    const { ctx, parent, fake, adapter } = await pairedWithFake({
      '/v1/tasks/start': () => STARTED, '/v1/tasks/wait': () => 'hold',
      '/v1/model/next': inOrder([[500, { error: { code: 'internal', message: 'boom' } }], lentCall()]),
      '/v1/model/chunks': inOrder(['drop', STOP(false), STOP(false), STOP(false)]),
    }, [], [textResponse('lent answer')])
    await dispatch(ctx, parent, { computer: 'fake', description: 'd', prompt: 'p' })
    expect(fake.bodies.find(entry => entry.path === '/v1/tasks/start')?.body).toMatchObject({ model: { id: 'mock', name: 'mock' } })
    await vi.waitFor(() => { expect(batches(fake).at(-1)?.end).toBe(true) })
    const sent = batches(fake)
    // The first batch was cut off, so it went again with the same number.
    expect(sent[0]!.seq).toBe(0)
    expect(sent.slice(1).map(batch => batch.seq)).toEqual(sent.slice(1).map((_batch, index) => index))
    expect(sent.flatMap(batch => batch.chunks).map(chunk => chunk.type)).toContain('finish')
    expect(JSON.stringify(sent)).toContain('lent answer')
    expect(adapter.requests[0]).toMatchObject({ provider: 'mock', model: 'mock' })
  })

  it('refuses a model it did not lend, and stops a request the worker no longer wants', async () => {
    const { ctx, parent, fake, adapter } = await pairedWithFake({
      '/v1/tasks/start': () => STARTED, '/v1/tasks/wait': () => 'hold',
      '/v1/model/next': inOrder([lentCall('other'), lentCall()]),
      '/v1/model/chunks': () => STOP(true),
    }, [], ['hang'])
    await dispatch(ctx, parent, { computer: 'fake', description: 'd', prompt: 'p' })
    await vi.waitFor(() => { expect(new Set(batches(fake).map(batch => batch.callId)).size).toBe(2) })
    expect(JSON.stringify(batches(fake)[0])).toContain('This computer lends fake only mock, not other')
    // Told to stop, the request ends at once and posts nothing more.
    await vi.waitFor(() => { expect(adapter.requests).toHaveLength(1) })
    expect(batches(fake)).toHaveLength(2)
  })

  it('keeps a quiet request alive with empty batches, and stops it when the task stops', async () => {
    const { ctx, parent, fake, started } = await pairedWithFake({
      '/v1/tasks/start': () => STARTED, '/v1/tasks/wait': () => 'hold',
      '/v1/model/next': inOrder([lentCall()]),
      '/v1/model/chunks': () => STOP(false),
    }, ['pollWaitMs: 4'], ['hang'])
    await dispatch(ctx, parent, { computer: 'fake', description: 'd', prompt: 'p' })
    await vi.waitFor(() => { expect(batches(fake).filter(batch => batch.chunks.length === 0).length).toBeGreaterThan(1) })
    ctx.subagents.interrupt(started[0]!.id, { kind: 'user' })
    await vi.waitFor(() => { expect(batches(fake).at(-1)?.end).toBe(true) })
    // The finish may go in the last batch or, when it arrives while another batch is in flight, in the one before.
    expect(batches(fake).flatMap(batch => batch.chunks).at(-1)).toMatchObject({ type: 'finish', reason: { kind: 'aborted' } })
  })

  it('gives up posting to a worker that stops answering', async () => {
    let answering = true
    const { ctx, parent, fake } = await pairedWithFake({
      '/v1/tasks/start': () => STARTED, '/v1/tasks/wait': () => 'hold',
      '/v1/model/next': inOrder([lentCall()]),
      '/v1/model/chunks': () => answering ? STOP(false) : 'drop',
    }, ['pollWaitMs: 4', 'requestTimeoutMs: 200'], ['hang'])
    await dispatch(ctx, parent, { computer: 'fake', description: 'd', prompt: 'p' })
    await vi.waitFor(() => { expect(batches(fake).length).toBeGreaterThan(0) })
    answering = false
    const posts = () => batches(fake).length
    await vi.waitFor(async () => {
      const before = posts()
      await new Promise(resolve => setTimeout(resolve, 300))
      expect(posts()).toBe(before)
    }, { timeout: 5_000 })
  })

  it('reports a request whose model call fails on this computer, once when the worker refuses the batch', async () => {
    const { ctx, parent, fake } = await pairedWithFake({
      '/v1/tasks/start': () => STARTED, '/v1/tasks/wait': () => 'hold',
      '/v1/model/next': inOrder([lentCall()]),
      '/v1/model/chunks': () => [500, { error: { code: 'internal', message: 'boom' } }],
    })
    ctx.on('llm/stream', () => { throw new Error('middleware broke') })
    await dispatch(ctx, parent, { computer: 'fake', description: 'd', prompt: 'p' })
    await vi.waitFor(() => { expect(batches(fake)).toHaveLength(1) })
    expect(JSON.stringify(batches(fake))).toContain('The model request failed on this computer: Error: middleware broke')
  })

  it('keeps lending while another task on the computer runs', async () => {
    const { ctx, parent, fake, started, ended: list } = await pairedWithFake({
      '/v1/tasks/start': () => STARTED, '/v1/tasks/wait': () => 'hold', '/v1/model/next': () => 'hold',
    })
    await dispatch(ctx, parent, { computer: 'fake', description: 'one', prompt: 'p' })
    await dispatch(ctx, parent, { computer: 'fake', description: 'two', prompt: 'p' })
    await vi.waitFor(() => { expect(fake.seen.filter(path => path === '/v1/model/next')).toHaveLength(1) })
    ctx.subagents.interrupt(started[0]!.id, { kind: 'user' })
    await ended(list)
    // The first loan ended; the second keeps the one collecting request.
    expect(fake.seen.filter(path => path === '/v1/model/next')).toHaveLength(1)
  })

  it('stops lending to a computer unpaired meanwhile', async () => {
    const { ctx, parent, fake } = await pairedWithFake({
      '/v1/tasks/start': () => STARTED, '/v1/tasks/wait': () => 'hold',
      '/v1/model/next': (() => {
        const first = inOrder([lentCall()])
        let served = false
        return (body: Record<string, unknown>) => {
          if (served) return [500, { error: { code: 'internal', message: 'boom' } }] as const
          served = true
          return first(body)
        }
      })(),
      '/v1/model/chunks': () => 'drop',
    }, ['retryDelayMs: 50'], ['hang'])
    await dispatch(ctx, parent, { computer: 'fake', description: 'd', prompt: 'p' })
    await vi.waitFor(() => { expect(batches(fake).length).toBeGreaterThan(0) })
    const [machine] = await ctx.urjarvisRemoteWorkers.machines()
    await ctx.urjarvisRemoteWorkers.removeMachine(machine!.id, signal)
    const asked = fake.seen.length
    await new Promise(resolve => setTimeout(resolve, 300))
    // Neither the collecting nor the posting went on after the unpairing.
    expect(fake.seen.slice(asked)).toEqual([])
  })

  it('needs a model on the calling agent', async () => {
    const { ctx, repos } = await selfPaired()
    const bare = await ctx.agentLoop.create(brandString<SessionId>('no-model'), {}, { cwd: repos.sender })
    const result = await dispatch(ctx, bare, { computer: ctx.urjarvisRemoteWorkers.worker().name, description: 'd', prompt: 'p' })
    expect(result.isError && result.error.info).toMatchObject({ code: 'REMOTE_TASK_NO_MODEL' })
  })
})
