/**
 * The `urjarvisReviewLoop` draft methods through the real Loader composition of `composition.ts`: the forge panel reads
 * a real Git checkout, and a scripted model on the Session's current route answers the draft prompt.
 */

import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, describe, expect, it } from 'vitest'
import type { Context } from '@deepseek-ai/cordis'
import type { ModelSelection } from '@deepseek-ai/dsh-agent'
import { ReasoningEffortId } from '@deepseek-ai/dsh-llm'
import type { StreamChunk } from '@deepseek-ai/dsh-llm'
import { pluginRecordOf } from '@deepseek-ai/dsh-session'
import type { Session, SessionEvent } from '@deepseek-ai/dsh-session'
import { FakeProvider } from '../../../experimental/forge/tests/fake-provider.ts'
import type { DraftRequestRecord } from '../src/index.ts'
import { compose, draftAgent, SCRIPTED, ScriptedModel, textReply } from './composition.ts'
import type { ScriptedReply } from './composition.ts'

const execute = promisify(execFile)

let context: Context | undefined
let root: string | undefined

afterEach(async () => {
  await context?.fiber.dispose()
  context = undefined
  if (root !== undefined) await rm(root, { recursive: true, force: true })
  root = undefined
})

/** Run Git in `cwd`, isolated from the developer's configuration. */
async function git(cwd: string, ...args: string[]): Promise<string> {
  const { stdout } = await execute('git', ['-c', 'core.hooksPath=/dev/null', ...args], {
    cwd,
    env: {
      ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '', GIT_DIR: undefined, GIT_WORK_TREE: undefined, GIT_INDEX_FILE: undefined,
      GIT_AUTHOR_DATE: '2026-12-01T00:00:00Z', GIT_COMMITTER_DATE: '2026-12-01T00:00:00Z',
    },
  })
  return stdout.trim()
}

/** Write a file of the checkout and commit it. */
async function commitFile(repo: string, path: string, text: string, title: string): Promise<void> {
  await writeFile(join(repo, path), text)
  await git(repo, 'add', path)
  await git(repo, 'commit', '-m', title)
}

const SELECTION: ModelSelection = { provider: SCRIPTED, model: 'drafter' }

/** What one spec drives. */
interface Bench {
  readonly ctx: Context
  readonly model: ScriptedModel
  readonly session: Session
  /** The checkout: `main` with `tracked.txt`, `origin/main` at that commit as `origin`'s default branch on `github.test`. */
  readonly repo: string
  /** Data of the Session's draft request records in log order. */
  readonly records: DraftRequestRecord[]
  /** The selection the Session's Agent reports; undefined stands for none. */
  selection: Readonly<ModelSelection> | undefined
}

/**
 * Boot the composition with a checkout and a Session in it whose Agent uses {@link SELECTION}.
 * @param config - extra `config` lines of the review loop.
 * @param options - whether the checkout has `origin`.
 */
async function bench(config: readonly string[] = [], options: { readonly remote?: boolean } = {}): Promise<Bench> {
  root = await realpath(await mkdtemp(join(tmpdir(), 'urjarvis-review-loop-draft-')))
  const repo = join(root, 'repo')
  await mkdir(repo)
  await git(repo, 'init', '-b', 'main')
  const settings: readonly (readonly [string, string])[] = [
    ['user.name', 'Octo'], ['user.email', 'octo@example.invalid'], ['commit.gpgSign', 'false'], ['core.autocrlf', 'false'],
  ]
  for (const [key, value] of settings) {
    await git(repo, 'config', key, value)
  }
  await commitFile(repo, 'tracked.txt', 'one\ntwo\nthree\n', 'Start the project')
  if (options.remote !== false) {
    await git(repo, 'remote', 'add', 'origin', 'fake://github.test/Octo/Demo')
    await git(repo, 'update-ref', 'refs/remotes/origin/main', 'HEAD')
    await git(repo, 'symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main')
  }
  const model = new ScriptedModel()
  const ctx = context = await compose({ root, providers: [new FakeProvider('github', ['github.test'])], model, config })
  const session = ctx.sessions.create(undefined, { meta: { cwd: repo } })
  const records: DraftRequestRecord[] = []
  ctx.on('session/event', (target: Session, event: SessionEvent) => {
    const record = pluginRecordOf(event)
    if (target === session && record?.type === 'plugin:urjarvis-review-loop/draft-request') records.push(record.data as DraftRequestRecord)
  })
  const state: Bench = { ctx, model, session, repo, records, selection: SELECTION }
  await draftAgent(ctx, session, () => state.selection)
  return state
}

const signal = () => new AbortController().signal

async function failure(operation: Promise<unknown>): Promise<{ code: string; message: string }> {
  try {
    await operation
  } catch (error) {
    return error as { code: string; message: string }
  }
  throw new Error('the operation fulfilled')
}

/** The prompt text of the model's only request. */
function promptOf(model: ScriptedModel): string {
  expect(model.requests).toHaveLength(1)
  const [message] = model.requests[0]?.messages ?? []
  expect(message?.role).toBe('user')
  const [block] = message?.role === 'user' ? message.content : []
  return block?.type === 'text' ? block.text : ''
}

/** Settle with the request's abort reason once its signal aborts, as a stalled provider does. */
async function aborted(signal: AbortSignal | undefined): Promise<never> {
  if (signal === undefined) throw new Error('the draft request carries no signal')
  if (!signal.aborted) await new Promise((resolve) => { signal.addEventListener('abort', resolve, { once: true }) })
  signal.throwIfAborted()
  throw new Error('the signal aborted without a reason')
}

/** A reply that streams `chunks` and then finishes with `reason`. */
function reply(chunks: readonly StreamChunk[], reason: Extract<StreamChunk, { type: 'finish' }>['reason']): ScriptedReply {
  return async function* () {
    yield* chunks
    yield { type: 'finish', reason }
  }
}

describe('commitDraft through real Loader composition', () => {
  it('drafts a message of the staged changes with the Session\'s model, after logging the exact request', async () => {
    const { ctx, model, session, repo, records } = await bench()
    await git(repo, 'checkout', '-b', 'feature')
    await writeFile(join(repo, 'tracked.txt'), 'one\n2\nthree\n')
    await git(repo, 'add', 'tracked.txt')
    await writeFile(join(repo, 'notes.txt'), 'not staged\n')
    model.replies.push(textReply('<think>The second line changes.</think>\nRename the second line.\n\nUse a digit.'))

    const draft = await ctx.urjarvisReviewLoop.commitDraft(session, signal())

    expect(draft).toEqual({ kind: 'commit', scope: 'staged', message: 'Rename the second line\n\nUse a digit.', model: { provider: SCRIPTED, model: 'drafter' } })
    const prompt = promptOf(model)
    expect(prompt.startsWith('You are generating a single git commit message.\n')).toBe(true)
    expect(prompt).toContain('- Use only the staged changes below as context.')
    expect(prompt).toContain([
      'Branch: feature', '', 'Staged files:', 'M\ttracked.txt', '', 'Staged patch:', '```diff',
      'diff --git a/tracked.txt b/tracked.txt', '--- a/tracked.txt', '+++ b/tracked.txt', '@@ -1,3 +1,3 @@', ' one', '-two', '+2', ' three', '', '```',
    ].join('\n'))
    expect(prompt).not.toContain('notes.txt')
    const [request] = model.requests
    expect(request).toMatchObject({ provider: SCRIPTED, model: 'drafter', maxTokens: 16_384, sessionId: session.id, purpose: 'urjarvis-review-loop-draft' })
    expect(request?.tools).toBeUndefined()
    expect(request?.system).toBeUndefined()
    expect(records).toEqual([{
      draft: 'commit', route: { provider: SCRIPTED, model: 'drafter' }, maxTokens: 16_384,
      messages: [{ role: 'user', content: [{ type: 'text', text: prompt }] }],
    }])
  })

  it('drafts a message of all uncommitted changes, untracked files included, when nothing is staged', async () => {
    const { ctx, model, session, repo } = await bench()
    await git(repo, 'checkout', '--detach')
    await writeFile(join(repo, 'tracked.txt'), 'one\ntwo\nthree\nfour\n')
    await writeFile(join(repo, 'notes.txt'), 'new\n')
    model.replies.push(textReply('```\n- Add notes\n```'))

    expect(await ctx.urjarvisReviewLoop.commitDraft(session, signal()))
      .toEqual({ kind: 'commit', scope: 'uncommitted', message: 'Add notes', model: { provider: SCRIPTED, model: 'drafter' } })
    const prompt = promptOf(model)
    expect(prompt).toContain('- Use only the uncommitted changes below as context.')
    expect(prompt).toContain('Branch: (detached)\n\nUncommitted files:\n')
    expect(prompt).toMatch(/Uncommitted files:\n(?:M\ttracked\.txt\nA\tnotes\.txt|A\tnotes\.txt\nM\ttracked\.txt)\n/u)
    expect(prompt).toContain('diff --git a/notes.txt b/notes.txt\n--- /dev/null\n+++ b/notes.txt\n@@ -0,0 +1,1 @@\n+new\n')
  })

  it('fits the patch to draftDiffChars and caps the reply at draftMaxTokens', async () => {
    const { ctx, model, session, repo, records } = await bench(['draftDiffChars: 120', 'draftMaxTokens: 100'])
    await writeFile(join(repo, 'tracked.txt'), Array.from({ length: 40 }, (_, index) => `line ${index}`).join('\n'))
    model.replies.push(textReply('Rewrite the lines'))

    await ctx.urjarvisReviewLoop.commitDraft(session, signal())

    const prompt = promptOf(model)
    const patch = prompt.slice(prompt.indexOf('```diff\n') + 8, prompt.lastIndexOf('\n```'))
    expect(patch.length).toBeLessThanOrEqual(120)
    expect(patch).toMatch(/\.\.\.\(diff truncated, \d+ bytes omitted\)\n$/u)
    expect(model.requests[0]?.maxTokens).toBe(100)
    expect(records[0]?.maxTokens).toBe(100)
  })

  it('returns nothing for a clean checkout without asking the model', async () => {
    const { ctx, model, session, records } = await bench()
    expect(await ctx.urjarvisReviewLoop.commitDraft(session, signal())).toEqual({ kind: 'nothing' })
    expect(model.requests).toEqual([])
    expect(records).toEqual([])
  })

  it('reports a reply without a message', async () => {
    const { ctx, model, session, repo } = await bench([], { remote: false })
    await writeFile(join(repo, 'tracked.txt'), 'changed\n')
    model.replies.push(textReply('<think>nothing to say</think>'))
    expect(await failure(ctx.urjarvisReviewLoop.commitDraft(session, signal())))
      .toMatchObject({ code: 'urjarvisReviewLoop/draft-failed', message: 'The model returned no commit message' })
  })
})

describe('changeRequestDraft through real Loader composition', () => {
  it('drafts the fields of a change request for the branch\'s commits beyond its fork point', async () => {
    const { ctx, model, session, repo, records } = await bench()
    await git(repo, 'checkout', '-b', 'feature')
    await commitFile(repo, 'parser.ts', 'export const parse = 1\n', 'Add the parser')
    await commitFile(repo, 'tracked.txt', 'one\ntwo\nthree\nfour\n', 'Count to four')
    await writeFile(join(repo, 'scratch.txt'), 'uncommitted\n')
    model.replies.push(textReply('```json\n{"base":"main","title":"Add the parser.","body":"## Problem\\nNo parser.\\n\\n## Solution\\nAdd one.","draft":false}\n```'))

    const draft = await ctx.urjarvisReviewLoop.changeRequestDraft(session, signal())

    expect(draft).toEqual({
      kind: 'change-request', base: 'main', title: 'Add the parser', body: '## Problem\nNo parser.\n\n## Solution\nAdd one.', draft: false,
      branch: 'feature', commits: 2, model: { provider: SCRIPTED, model: 'drafter' },
    })
    const prompt = promptOf(model)
    expect(prompt.startsWith('You are generating pull request details.\n')).toBe(true)
    expect(prompt).toContain('- No GitHub issue is linked; do not invent one.')
    expect(prompt).toContain('Head branch: feature\nCurrent base: origin/main\n')
    expect(prompt).toContain('Linked GitHub issue: (none)\n\nCommits:\n- Count to four\n- Add the parser\n\nChanged files:\n')
    expect(prompt).toMatch(/Changed files:\n(?:A\tparser\.ts\nM\ttracked\.txt|M\ttracked\.txt\nA\tparser\.ts)\n\nPatch:\n```diff\n/u)
    expect(prompt).toContain('diff --git a/parser.ts b/parser.ts\n--- /dev/null\n+++ b/parser.ts\n@@ -0,0 +1,1 @@\n+export const parse = 1\n')
    expect(prompt).not.toContain('scratch.txt')
    expect(prompt.endsWith('Return compact JSON only with keys base, title, body, and draft. No prose or code fences.')).toBe(true)
    expect(records).toEqual([expect.objectContaining({ draft: 'change-request', messages: [{ role: 'user', content: [{ type: 'text', text: prompt }] }] })])
  })

  it('keeps the fork point as the base when the reply names none', async () => {
    const { ctx, model, session, repo } = await bench()
    await commitFile(repo, 'parser.ts', 'export const parse = 1\n', 'Add the parser')
    model.replies.push(textReply('Sure: {"title":"Add the parser","draft":true}'))
    expect(await ctx.urjarvisReviewLoop.changeRequestDraft(session, signal())).toMatchObject({
      kind: 'change-request', base: 'origin/main', title: 'Add the parser', body: '', draft: true, branch: 'main', commits: 1,
    })
  })

  it('returns nothing for a branch without commits beyond its fork point', async () => {
    const { ctx, model, session } = await bench()
    expect(await ctx.urjarvisReviewLoop.changeRequestDraft(session, signal())).toEqual({ kind: 'nothing' })
    expect(model.requests).toEqual([])
  })

  it('reports a reply without JSON fields', async () => {
    const { ctx, model, session, repo } = await bench()
    await commitFile(repo, 'parser.ts', 'export const parse = 1\n', 'Add the parser')
    model.replies.push(textReply('Add the parser'))
    expect(await failure(ctx.urjarvisReviewLoop.changeRequestDraft(session, signal())))
      .toMatchObject({ code: 'urjarvisReviewLoop/draft-failed', message: 'The model did not return the change request fields as JSON' })
  })

  it('passes on the forge panel\'s failure for a checkout without a fork point', async () => {
    const { ctx, model, session, repo } = await bench([], { remote: false })
    await commitFile(repo, 'parser.ts', 'export const parse = 1\n', 'Add the parser')
    expect(await failure(ctx.urjarvisReviewLoop.changeRequestDraft(session, signal()))).toMatchObject({ code: 'forgePanel/no-fork-point' })
    expect(model.requests).toEqual([])
  })
})

describe('draft requests', () => {
  it('uses the model\'s default reasoning effort and reads only the text of a reply', async () => {
    const { ctx, model, session, repo, records } = await bench()
    model.reasoning = {
      efforts: [{ id: ReasoningEffortId('low'), name: 'Low' }, { id: ReasoningEffortId('high'), name: 'High' }], defaultEffort: ReasoningEffortId('high'),
    }
    await writeFile(join(repo, 'tracked.txt'), 'changed\n')
    model.replies.push(reply([
      { type: 'block-start', index: 0, blockType: 'reasoning' },
      { type: 'reasoning-delta', index: 0, text: 'Think it over.' },
      { type: 'block-end', index: 0, block: { type: 'reasoning', text: 'Think it over.' } },
      { type: 'block-start', index: 1, blockType: 'text' },
      { type: 'text-delta', index: 1, text: 'Change ' },
      { type: 'text-delta', index: 1, text: 'the file' },
      { type: 'block-end', index: 1, block: { type: 'text', text: 'Change the file' } },
    ], { kind: 'tool-calls' }))

    expect(await ctx.urjarvisReviewLoop.commitDraft(session, signal())).toMatchObject({ message: 'Change the file' })
    expect(model.requests[0]?.reasoningEffort).toBe('high')
    expect(records[0]?.reasoningEffort).toBe('high')
  })

  it.each([
    ['the reply passes the token cap', reply([], { kind: 'max-tokens' }), 'The model\'s reply exceeded the cap of 16384 output tokens'],
    ['the model fails', reply([], { kind: 'error', failure: { code: 'RATE_LIMITED', message: 'Slow down' } }), 'Slow down'],
    ['the model stops the reply', reply([], { kind: 'aborted', failure: { code: 'ABORTED', message: 'Stopped upstream' } }), 'Stopped upstream'],
    ['the adapter throws', () => { throw new Error('The connection dropped') }, 'The connection dropped'],
  ])('reports a draft failure when %s, after logging the request', async (_case, scripted: ScriptedReply, message) => {
    const { ctx, model, session, repo, records } = await bench()
    await writeFile(join(repo, 'tracked.txt'), 'changed\n')
    model.replies.push(scripted)
    expect(await failure(ctx.urjarvisReviewLoop.commitDraft(session, signal()))).toMatchObject({ code: 'urjarvisReviewLoop/draft-failed', message })
    expect(records).toHaveLength(1)
  })

  it('reports a route that cannot take the Session\'s reasoning effort, before logging a request', async () => {
    const state = await bench()
    state.selection = { ...SELECTION, reasoningEffort: ReasoningEffortId('high') }
    await writeFile(join(state.repo, 'tracked.txt'), 'changed\n')
    expect(await failure(state.ctx.urjarvisReviewLoop.commitDraft(state.session, signal()))).toMatchObject({
      code: 'urjarvisReviewLoop/draft-failed', message: 'provider "scripted" model "drafter" does not support reasoning effort "high"',
    })
    expect(state.model.requests).toEqual([])
    expect(state.records).toEqual([])
  })

  it('reports a model route that cannot be prepared, whatever it throws', async () => {
    const { ctx, model, session, repo, records } = await bench()
    await writeFile(join(repo, 'tracked.txt'), 'changed\n')
    model.resolveFailure = { reason: 'the catalog is offline' }
    expect(await failure(ctx.urjarvisReviewLoop.commitDraft(session, signal())))
      .toMatchObject({ code: 'urjarvisReviewLoop/draft-failed', message: 'the catalog is offline' })
    expect(records).toEqual([])
  })

  it('reports a reply that passes draftTimeoutMs', async () => {
    const { ctx, model, session, repo } = await bench(['draftTimeoutMs: 50'])
    await writeFile(join(repo, 'tracked.txt'), 'changed\n')
    model.replies.push(async function* (options) {
      await aborted(options.signal)
      yield { type: 'finish', reason: { kind: 'stop' } }
    })
    expect(await failure(ctx.urjarvisReviewLoop.commitDraft(session, signal())))
      .toMatchObject({ code: 'urjarvisReviewLoop/draft-failed', message: 'The model did not finish within 50 ms' })
  })

  it('stops with the caller\'s reason when the caller cancels', async () => {
    const { ctx, model, session, repo, records } = await bench()
    await writeFile(join(repo, 'tracked.txt'), 'changed\n')
    const controller = new AbortController()
    const reason = new Error('the user closed the view')
    model.replies.push(async function* (options) {
      controller.abort(reason)
      await aborted(options.signal)
      yield { type: 'finish', reason: { kind: 'stop' } }
    })
    expect(await failure(ctx.urjarvisReviewLoop.commitDraft(session, controller.signal))).toBe(reason)
    expect(records).toHaveLength(1)
    expect(await failure(ctx.urjarvisReviewLoop.changeRequestDraft(session, controller.signal))).toBe(reason)
  })

  it('stops with the caller\'s reason when the caller cancels while the checkout is inspected', async () => {
    const { ctx, model, session, repo } = await bench()
    await writeFile(join(repo, 'tracked.txt'), 'changed\n')
    const controller = new AbortController()
    const reason = new Error('the user closed the view')
    const drafting = failure(ctx.urjarvisReviewLoop.commitDraft(session, controller.signal))
    controller.abort(reason)
    expect(await drafting).toBe(reason)
    expect(model.requests).toEqual([])
  })

  it('refuses a Session whose Agent has no model, or that has no Agent', async () => {
    const state = await bench()
    state.selection = undefined
    const { ctx, session } = state
    expect(await failure(ctx.urjarvisReviewLoop.commitDraft(session, signal())))
      .toEqual(expect.objectContaining({ code: 'urjarvisReviewLoop/no-model', message: 'The Session has no model to draft with' }))
    expect(await failure(ctx.urjarvisReviewLoop.changeRequestDraft(ctx.sessions.create(), signal())))
      .toMatchObject({ code: 'urjarvisReviewLoop/no-model' })
  })

  it('passes on the forge panel\'s failure for a Session outside a checkout', async () => {
    const { ctx, model, repo } = await bench()
    const outside = ctx.sessions.create(undefined, { meta: { cwd: join(repo, '..') } })
    await draftAgent(ctx, outside, () => SELECTION)
    expect(await failure(ctx.urjarvisReviewLoop.commitDraft(outside, signal()))).toMatchObject({ code: 'forgePanel/not-a-checkout' })
    expect(model.requests).toEqual([])
  })
})
