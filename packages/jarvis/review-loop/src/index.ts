/**
 * Host half of the review loop: the `urjarvisReviewLoop` Remote builds the message that hands a change request's broken
 * checks or unresolved review threads to the Session's agent, with the text of Orca's fix prompts, and asks the
 * Session's current model to draft a commit message or a new change request for the Session's checkout with Orca's
 * drafting prompts. The checks message carries excerpts of the failed GitHub Actions job logs, read with the GitHub CLI
 * on the host. It also keeps the line review notes of a Session in its log and hands them to the Session's agent in
 * the format of Orca's diff notes.
 */

import { randomUUID } from 'node:crypto'
import { Service } from '@deepseek-ai/cordis'
import type { Context } from '@deepseek-ai/cordis'
import type { ModelSelection } from '@deepseek-ai/dsh-agent'
import type { ChangeRequestRef, ChangeRequestSnapshot, ForgeRepository } from '@deepseek-ai/dsh-experimental-forge'
import type {} from '@deepseek-ai/dsh-experimental-forge-session'
import { brandString } from '@deepseek-ai/dsh-brand'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { appendPluginRecord } from '@deepseek-ai/dsh-session-store'
import type { Session } from '@deepseek-ai/dsh-session'
import type { ProjectionHandle } from '@deepseek-ai/dsh-session-projection'
import { scrubbedParentEnv } from '@deepseek-ai/dsh-subprocess'
import { Remote, RemoteError, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import z from '@deepseek-ai/schemastery'
import { execa } from 'execa'
import { draftWithModel } from './draft-model.ts'
import type { DraftKind } from './draft-model.ts'
import { changeRequestFieldsOf, changeRequestPrompt, commitMessageOf, commitMessagePrompt } from './drafts.ts'
import { actionsJob } from './jobs.ts'
import { logExcerpt } from './log-tail.ts'
import { formatNotes, NOTE_RECORD, reviewNotesProjection } from './notes.ts'
import type { ReviewNotesState } from './notes.ts'
import { fixChecksPrompt, isBrokenCheck, resolveThreadsPrompt } from './prompts.ts'
import type { CheckLog, SelectedThread } from './prompts.ts'
import type {
  ChangeRequestDraft, CommitDraft, CommitDraftScope, Config, NotesSent, ReviewLoopMessage, ReviewNote, ReviewNoteChange, ReviewNoteDraft,
  ReviewNoteId,
} from './types.ts'

export type * from './types.ts'
export type { CheckLog, SelectedThread } from './prompts.ts'
export type { DraftKind, DraftRequestRecord } from './draft-model.ts'
export type { ReviewNotesState } from './notes.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Remote that builds the review loop's messages for change request cards. */
    urjarvisReviewLoop: ReviewLoopService
  }
}

/**
 * Builds the review loop's messages for the change requests bound to a Session, drafts commit messages and new change
 * requests for its checkout, and keeps its review notes. Each read goes to the code host or the checkout when the user
 * asks, so a message or draft describes them as they are then.
 */
export class ReviewLoopService extends TypertRemoteService {
  static inject = ['forge', 'forgeSession', 'forgePanel', 'agents', 'llm', 'sessionProjections']

  static Config: z<Config> = z.object({
    ghCommand: z.string().default('gh'),
    ghTimeoutMs: z.number().default(30_000),
    maxLogBytes: z.number().default(67_108_864),
    maxLogs: z.number().default(5),
    logLines: z.number().default(150),
    draftMaxTokens: z.number().default(16_384),
    draftTimeoutMs: z.number().default(120_000),
    draftDiffChars: z.number().default(200_000),
    maxNotes: z.number().default(200),
    maxNoteChars: z.number().default(10_000),
  })

  private readonly config: Required<Config>
  private notes!: ProjectionHandle<ReviewNotesState>

  /** @param ctx - Host with the forge services. @param config - deployment choices. */
  constructor(ctx: Context, config: Config) {
    super(ctx, 'urjarvisReviewLoop')
    const resolved = config as Required<Config>
    if (resolved.ghCommand.trim() === '') throw new Error('review-loop: ghCommand must not be empty')
    for (const key of ['ghTimeoutMs', 'maxLogBytes', 'logLines', 'draftMaxTokens', 'draftTimeoutMs', 'draftDiffChars', 'maxNotes', 'maxNoteChars'] as const) {
      if (!Number.isSafeInteger(resolved[key]) || resolved[key] <= 0) throw new Error(`review-loop: ${key} must be a positive integer`)
    }
    if (!Number.isSafeInteger(resolved.maxLogs) || resolved.maxLogs < 0) throw new Error('review-loop: maxLogs must be a non-negative integer')
    this.config = resolved
  }

  protected async [Service.init](): Promise<void> {
    this.notes = await this.ctx.sessionProjections.register(reviewNotesProjection)
  }

  /**
   * Build the message that asks the agent to fix the broken checks of a change request bound to a Session, from its
   * complete checks as the code host reports them now.
   * @param session - Session the change request is bound to.
   * @param url - binding URL of the change request.
   * @param signal - request cancellation.
   * @returns the message, or `nothing` when no check failed or was cancelled.
   * @throws `urjarvisReviewLoop/not-bound` unless the URL is a visible binding of the Session that a provider serves;
   * `urjarvisReviewLoop/read-failed` with the host's reason when the host does not provide the checks.
   */
  @Remote
  async checksMessage(session: Session, url: string, signal: AbortSignal): Promise<ReviewLoopMessage> {
    signal.throwIfAborted()
    const snapshot = await this.ctx.forge.fetchChecks(this.bound(session, url), signal)
    if ('code' in snapshot) throw new RemoteError('urjarvisReviewLoop/read-failed', snapshot.message, {})
    const broken = snapshot.checks.filter(isBrokenCheck)
    if (broken.length === 0) return { kind: 'nothing' }
    return { kind: 'message', text: fixChecksPrompt(snapshot, await this.logs(snapshot, signal)), items: broken.length }
  }

  /**
   * Build the message that asks the agent to address the unresolved review threads of a change request bound to a
   * Session, read at the head of its latest status, or of its current checks when no status was polled. Comments of the
   * viewer's pending review are left out.
   * @param session - Session the change request is bound to.
   * @param url - binding URL of the change request.
   * @param signal - request cancellation.
   * @returns the message, or `nothing` when no thread is unresolved.
   * @throws `urjarvisReviewLoop/not-bound` unless the URL is a visible binding of the Session that a provider serves;
   * `urjarvisReviewLoop/read-failed` with the host's reason when the host does not provide the status or the threads.
   */
  @Remote
  async threadsMessage(session: Session, url: string, signal: AbortSignal): Promise<ReviewLoopMessage> {
    signal.throwIfAborted()
    const ref = this.bound(session, url)
    const latest = this.ctx.forge.latest(ref)
    const snapshot = latest !== undefined && 'snapshot' in latest ? latest.snapshot : await this.ctx.forge.fetchChecks(ref, signal)
    if ('code' in snapshot) throw new RemoteError('urjarvisReviewLoop/read-failed', snapshot.message, {})
    const review = await this.ctx.forge.readReview(ref, snapshot.headSha, signal)
    if ('code' in review) throw new RemoteError('urjarvisReviewLoop/read-failed', review.message, {})
    const threads = review.threads.flatMap((thread): SelectedThread[] => {
      const [root, ...replies] = thread.comments.filter(comment => !comment.pending)
      return thread.resolved || root === undefined ? [] : [{ ...thread, comments: [root, ...replies] }]
    })
    if (threads.length === 0) return { kind: 'nothing' }
    return { kind: 'message', text: resolveThreadsPrompt(snapshot, threads, review.truncated), items: threads.length }
  }

  /**
   * Ask the Session's current model for a commit message of the staged changes of the Session's checkout, or of all
   * its uncommitted changes, untracked files included, when nothing is staged. The checkout is read through the forge
   * panel with the Session's sandbox policy.
   * @param session - Session whose checkout and model are used.
   * @param signal - request cancellation.
   * @returns the message and the changes it covers, or `nothing` when the checkout has no uncommitted change.
   * @throws `urjarvisReviewLoop/no-model` when the Session has no model route; the forge panel's error when the
   * checkout cannot be read, such as `forgePanel/not-a-checkout` or `forgePanel/diff-too-large`;
   * `urjarvisReviewLoop/draft-failed` with the reason when the model request fails or its reply holds no subject line.
   */
  @Remote
  async commitDraft(session: Session, signal: AbortSignal): Promise<CommitDraft> {
    signal.throwIfAborted()
    const selection = this.selection(session)
    const { branch } = await this.checkout(session, signal)
    const staged = await this.ctx.forgePanel.localDiff(session, { kind: 'staged' }, signal)
    const scope: CommitDraftScope = staged.files.length > 0 ? 'staged' : 'uncommitted'
    const { files } = scope === 'staged' ? staged : await this.ctx.forgePanel.localDiff(session, { kind: 'uncommitted' }, signal)
    if (files.length === 0) return { kind: 'nothing' }
    const prompt = commitMessagePrompt({ branch, scope, files }, this.config.draftDiffChars)
    const message = commitMessageOf(await this.draft(session, 'commit', selection, prompt, signal))
    if (message === null) throw new RemoteError('urjarvisReviewLoop/draft-failed', 'The model returned no commit message', {})
    return { kind: 'commit', scope, message, model: { provider: selection.provider, model: selection.model } }
  }

  /**
   * Ask the Session's current model for the base, title, description, and draft state of a new change request for the
   * commits the checked-out branch has beyond its fork point, as the forge panel's branch scope finds it.
   * @param session - Session whose checkout and model are used.
   * @param signal - request cancellation.
   * @returns the fields with the branch and the number of commits, or `nothing` when the branch has no commit beyond
   * its fork point.
   * @throws `urjarvisReviewLoop/no-model` when the Session has no model route; the forge panel's error when the
   * checkout cannot be read, such as `forgePanel/not-a-checkout` or `forgePanel/no-fork-point`;
   * `urjarvisReviewLoop/draft-failed` with the reason when the model request fails, its reply holds no JSON object, or
   * Git loses the fork point between the reads.
   */
  @Remote
  async changeRequestDraft(session: Session, signal: AbortSignal): Promise<ChangeRequestDraft> {
    signal.throwIfAborted()
    const selection = this.selection(session)
    const { branch, forge } = await this.checkout(session, signal)
    const { headSha, commits } = await this.ctx.forgePanel.localCommits(session, null, null, signal)
    const [first] = commits
    if (first === undefined) return { kind: 'nothing' }
    // The listed commits end with HEAD's; past `maxCommits` the range covers only the listed ones, as the prompt does.
    const scope = { kind: 'branch', base: null, commits: { from: first.sha, to: headSha } } as const
    const diff = await this.ctx.forgePanel.localDiff(session, scope, signal)
    const { base } = diff
    /* v8 ignore next 3 -- the branch scope names the fork point localCommits found unless Git loses it meanwhile. */
    if (base === null) {
      throw new RemoteError('urjarvisReviewLoop/draft-failed', 'The checkout lost its fork point while the draft read it', {})
    }
    const prompt = changeRequestPrompt({ branch, base, forge, commits, files: diff.files }, this.config.draftDiffChars)
    const fields = changeRequestFieldsOf(await this.draft(session, 'change-request', selection, prompt, signal), base)
    if (fields === null) throw new RemoteError('urjarvisReviewLoop/draft-failed', 'The model did not return the change request fields as JSON', {})
    return {
      kind: 'change-request', ...fields, branch, commits: commits.length, model: { provider: selection.provider, model: selection.model },
    }
  }

  /**
   * Save a review note on lines of the new side of a file of the Session's checkout, in the Session's log.
   * @param session - Session whose checkout the note is about.
   * @param draft - the file, the lines, and the text.
   * @param signal - request cancellation.
   * @returns the identity of the saved note, which starts `open`.
   * @throws `urjarvisReviewLoop/note-invalid` when the text is blank or longer than `maxNoteChars`, the path is empty, or
   * the lines are not positive integers in order; `urjarvisReviewLoop/too-many-notes` when the Session keeps `maxNotes`.
   */
  @Remote
  // oxlint-disable-next-line typescript/require-await -- async keeps a refused or cancelled request a rejection, as Remote callers expect
  async saveNote(session: Session, draft: ReviewNoteDraft, signal: AbortSignal): Promise<ReviewNoteId> {
    signal.throwIfAborted()
    const { path, startLine, endLine, body } = draft
    if (body.trim() === '' || body.length > this.config.maxNoteChars) {
      throw new RemoteError('urjarvisReviewLoop/note-invalid', `A note needs text of at most ${this.config.maxNoteChars} characters`, {})
    }
    if (path === '' || !Number.isSafeInteger(startLine) || !Number.isSafeInteger(endLine) || startLine < 1 || endLine < startLine) {
      throw new RemoteError('urjarvisReviewLoop/note-invalid', 'A note needs a file and lines in order, counted from 1', {})
    }
    if (this.notes.stateOf(session).notes.length >= this.config.maxNotes) {
      throw new RemoteError('urjarvisReviewLoop/too-many-notes', `The Session keeps ${this.config.maxNotes} notes already`, {})
    }
    const id = brandString<ReviewNoteId>(randomUUID())
    appendPluginRecord(session, NOTE_RECORD, { action: 'save', note: { id, path, startLine, endLine, body } })
    return id
  }

  /**
   * Send open review notes to the Session's agent as one user message in Orca's diff note format, queued as the next
   * turn's message. The notes turn `sent` at once, `working` when a turn takes the message, and `handled` when that turn
   * completes.
   * @param session - Session whose notes and agent are used.
   * @param ids - the notes to send, or null for every open note; notes that are not open are left out.
   * @param signal - request cancellation.
   * @returns how many notes the message carries, or `nothing` when none of them is open.
   * @throws `urjarvisReviewLoop/note-missing` when a listed note does not exist; `urjarvisReviewLoop/no-agent` when the
   * Session has no Agent.
   */
  @Remote
  // oxlint-disable-next-line typescript/require-await -- async keeps a refused or cancelled request a rejection, as Remote callers expect
  async sendNotes(session: Session, ids: readonly ReviewNoteId[] | null, signal: AbortSignal): Promise<NotesSent> {
    signal.throwIfAborted()
    const notes = ids === null ? this.notes.stateOf(session).notes : this.listed(session, ids)
    const open = notes.filter(note => note.state === 'open')
    if (open.length === 0) return { kind: 'nothing' }
    const agent = this.ctx.agents.get(session.id)
    if (agent === undefined) throw new RemoteError('urjarvisReviewLoop/no-agent', 'The Session has no agent to send notes to', {})
    const message = createUserMessage({ content: [{ type: 'text', text: formatNotes(open) }], source: { kind: 'user' } })
    // The record comes first, so the projection knows the message before its turn takes it.
    appendPluginRecord(session, NOTE_RECORD, { action: 'send', ids: open.map(note => note.id), messageId: message.id })
    agent.followup(message)
    return { kind: 'sent', notes: open.length }
  }

  /**
   * Mark review notes handled, reopen them, or delete them. A changed note no longer waits for the turn of a message
   * that carried it.
   * @param session - Session whose notes change.
   * @param change - what happens to the notes.
   * @param ids - the notes.
   * @param signal - request cancellation.
   * @throws `urjarvisReviewLoop/note-missing` when a listed note does not exist.
   */
  @Remote
  // oxlint-disable-next-line typescript/require-await -- async keeps a refused or cancelled request a rejection, as Remote callers expect
  async changeNotes(session: Session, change: ReviewNoteChange, ids: readonly ReviewNoteId[], signal: AbortSignal): Promise<void> {
    signal.throwIfAborted()
    this.listed(session, ids)
    appendPluginRecord(session, NOTE_RECORD, { action: change, ids })
  }

  /** The listed notes of the Session, in the order they were saved. */
  private listed(session: Session, ids: readonly ReviewNoteId[]): readonly ReviewNote[] {
    const { notes } = this.notes.stateOf(session)
    if (ids.some(id => !notes.some(note => note.id === id))) {
      throw new RemoteError('urjarvisReviewLoop/note-missing', 'A note does not exist any more', {})
    }
    return notes.filter(note => ids.includes(note.id))
  }

  /** The model route the Session's Agent uses for its next step. */
  private selection(session: Session): Readonly<ModelSelection> {
    const selection = this.ctx.agents.get(session.id)?.model.current()
    if (selection === undefined) throw new RemoteError('urjarvisReviewLoop/no-model', 'The Session has no model to draft with', {})
    return selection
  }

  /** Send one draft prompt to the Session's current model with the configured limits. */
  private async draft(
    session: Session, draft: DraftKind, selection: Readonly<ModelSelection>, prompt: string, signal: AbortSignal,
  ): Promise<string> {
    const limits = { maxTokens: this.config.draftMaxTokens, timeoutMs: this.config.draftTimeoutMs }
    return await draftWithModel(this.ctx, session, { draft, selection, prompt, limits }, signal)
  }

  /**
   * The checked-out branch and the code host forge of the Session's checkout, from the forge panel's first settled
   * inspection; both are null outside a checkout, where the forge panel's reads then fail.
   * @throws `signal.reason` when the request is cancelled.
   */
  private async checkout(session: Session, signal: AbortSignal): Promise<{ branch: string | null; forge: string | null }> {
    const stop = new AbortController()
    let found: { branch: string | null; forge: string | null } = { branch: null, forge: null }
    try {
      for await (const state of this.ctx.forgePanel.follow(session, AbortSignal.any([signal, stop.signal]))) {
        const { checkout } = state
        if (checkout.state === 'pending') continue
        found = { branch: checkout.state === 'ready' ? checkout.checkout.branch : null, forge: state.repository?.forge ?? null }
        break
      }
    } finally {
      stop.abort()
    }
    // The stream ends early when the request is cancelled or the forge panel stops.
    signal.throwIfAborted()
    return found
  }

  /** The reference of a visible binding of the Session that a provider serves. */
  private bound(session: Session, url: string): ChangeRequestRef {
    const ref = this.ctx.forgeSession.changeRequests(session).find(entry => entry.url === url)?.ref
    if (ref == null) throw new RemoteError('urjarvisReviewLoop/not-bound', 'The change request is not bound to this Session or no provider serves it', {})
    return ref
  }

  /** Log excerpts of the first `maxLogs` broken checks that are GitHub Actions jobs, by index into the broken checks. */
  private async logs(snapshot: ChangeRequestSnapshot, signal: AbortSignal): Promise<ReadonlyMap<number, CheckLog>> {
    const logs = new Map<number, CheckLog>()
    const { repository } = snapshot.ref
    if (repository.forge !== 'github') return logs
    await Promise.all(snapshot.checks.filter(isBrokenCheck).slice(0, this.config.maxLogs).map(async (check, index) => {
      const job = actionsJob(check.url, repository)
      if (job === undefined) return
      const log = await this.jobLog(repository, job, signal)
      if (log === undefined) logs.set(index, { kind: 'unavailable' })
      else if (log !== '') logs.set(index, { kind: 'excerpt', text: logExcerpt(log, this.config.logLines) })
    }))
    return logs
  }

  /**
   * Read one job log with `gh api` in a scrubbed, non-interactive environment, as forge-github runs `gh`, so `gh`
   * authenticates from its own credential store.
   * @returns the log, or undefined when it could not be read; the reason goes to the log.
   * @throws `signal.reason` when the request is cancelled.
   */
  private async jobLog(repository: ForgeRepository, job: string, signal: AbortSignal): Promise<string | undefined> {
    const path = `repos/${repository.owner}/${repository.name}/actions/jobs/${job}/logs`
    const result = await execa(this.config.ghCommand, ['api', '--hostname', repository.host, path], {
      env: { ...scrubbedParentEnv(), GH_PROMPT_DISABLED: '1', GH_NO_UPDATE_NOTIFIER: '1', GH_PAGER: '', NO_COLOR: '1', CLICOLOR: '0' },
      extendEnv: false,
      stdin: 'ignore',
      reject: false,
      timeout: this.config.ghTimeoutMs,
      cancelSignal: signal,
      maxBuffer: this.config.maxLogBytes,
      stripFinalNewline: false,
    })
    if (result.isCanceled) throw signal.reason
    const reason = result.timedOut ? `timed out after ${this.config.ghTimeoutMs}ms`
      : result.isMaxBuffer ? 'exceeds maxLogBytes'
        : result.exitCode === undefined ? `could not start: ${String(result.shortMessage)}`
          : result.exitCode !== 0 ? `exited with ${result.exitCode}: ${result.stderr.trim()}`
            : undefined
    if (reason === undefined) return result.stdout
    this.ctx.logger.warn(`review-loop: the log of job ${job} in ${repository.owner}/${repository.name} is unavailable: gh ${reason}`)
    return undefined
  }
}

export default ReviewLoopService
