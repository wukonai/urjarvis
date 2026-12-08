/**
 * Host half of the task intake: the `urjarvisTaskIntake` Remote lists the open GitHub issues of a Workspace's
 * repository with the GitHub CLI, and prepares a Session to start work on one the way Orca starts a workspace from an
 * issue: it asks for a worktree on a new branch named after the issue, names the Session after it, and returns the
 * first message for the user to send.
 */

import type { Context } from '@deepseek-ai/cordis'
import { credentialRef, isCredentialRefName, normalizeApiKey, resolveCredentialRef } from '@deepseek-ai/dsh-credentials'
import type { CredentialProvider, CredentialRef } from '@deepseek-ai/dsh-credentials'
import type { ForgeRepository } from '@deepseek-ai/dsh-experimental-forge'
import type {} from '@deepseek-ai/dsh-experimental-client-ui-forge'
import type { Session } from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-session-title'
import { MAX_TIMER_DELAY_MS } from '@deepseek-ai/dsh-timeout'
import { Remote, RemoteError, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import type {} from '@deepseek-ai/dsh-workspace'
import type { WorkspaceId } from '@deepseek-ai/dsh-workspace/types'
import z from '@deepseek-ai/schemastery'
import { runCommand } from './command.ts'
import { baseBranch, branchTaken, fetchRemotes } from './git.ts'
import { issueReply, issuesOf, searchArgs } from './github.ts'
import { issueOfReply, linearRequest, listOf, listRequest, organizationOfReply, VIEWER_QUERY, ISSUE_QUERY } from './linear.ts'
import type { LinearIssueDetail, LinearRequest } from './linear.ts'
import { branchCandidates, linearBranchCandidates, linearSessionTitle, renderLinearPrompt, renderPrompt } from './naming.ts'
import type {
  Config, IssueFilter, IssueList, LinearIssueList, LinearOrganization, StartedIssue, StartedLinearIssue, TaskIssue, TaskRepository,
} from './types.ts'

export type * from './types.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Remote that lists a Workspace's GitHub issues and prepares a Session to start on one. */
    urjarvisTaskIntake: TaskIntakeService
  }
}

/** Every Config field with its default applied. */
type ResolvedConfig = Required<Config>

/**
 * Lists the open issues of the GitHub repository a Workspace's checkout works on, and prepares a Session to start on
 * one. Each list and each start reads the checkout and the code host when the user asks, so both describe them as they
 * are then.
 */
export class TaskIntakeService extends TypertRemoteService {
  static inject = ['forge', 'forgePanel', 'workspaceRegistry']

  static Config: z<Config> = z.object({
    ghCommand: z.string().default('gh'),
    gitCommand: z.string().default('git'),
    commandTimeoutMs: z.number().default(30_000),
    maxOutputBytes: z.number().default(16_777_216),
    maxIssues: z.number().default(36),
    promptTemplate: z.string().default('Complete {{artifact_url}}'),
    branchPrefix: z.string().default(''),
    linearApiUrl: z.string().default('https://api.linear.app/graphql'),
    linearApiKeyEnv: z.string().role('credential-ref').default('LINEAR_API_KEY'),
    linearTimeoutMs: z.number().default(30_000),
    linearMaxReplyBytes: z.number().default(16_777_216),
    linearPromptTemplate: z.string().default('Linked Linear issue: {{identifier}}\n{{artifact_url}}'),
  })

  private readonly config: ResolvedConfig
  private readonly linearKey: CredentialRef

  /** @param ctx - Host with the forge, forge panel, and Workspace services. @param config - deployment choices. */
  constructor(ctx: Context, config: Config) {
    super(ctx, 'urjarvisTaskIntake')
    const resolved = config as ResolvedConfig
    for (const key of ['ghCommand', 'gitCommand', 'promptTemplate', 'linearApiUrl', 'linearPromptTemplate'] as const) {
      if (resolved[key].trim() === '') throw new Error(`task-intake: ${key} must not be empty`)
    }
    for (const key of ['commandTimeoutMs', 'maxOutputBytes', 'maxIssues', 'linearTimeoutMs', 'linearMaxReplyBytes'] as const) {
      if (!Number.isSafeInteger(resolved[key]) || resolved[key] <= 0) throw new Error(`task-intake: ${key} must be a positive integer`)
    }
    for (const key of ['commandTimeoutMs', 'linearTimeoutMs'] as const) {
      if (resolved[key] > MAX_TIMER_DELAY_MS) throw new Error(`task-intake: ${key} must be no greater than ${MAX_TIMER_DELAY_MS}`)
    }
    if (!isCredentialRefName(resolved.linearApiKeyEnv)) {
      throw new Error('task-intake: linearApiKeyEnv must be an environment variable name, such as LINEAR_API_KEY')
    }
    this.linearKey = credentialRef(resolved.linearApiKeyEnv)
    if (resolved.maxIssues > 100) throw new Error('task-intake: maxIssues must be at most 100, the most one GitHub search page holds')
    this.config = resolved
  }

  /**
   * List the open issues of the GitHub repository a Workspace's checkout works on, newest first: the repository of its
   * `upstream` remote, else of `origin`, else of the first other remote GitHub serves.
   * @param workspaceId - Workspace whose checkout names the repository.
   * @param filter - every open issue, or only those assigned to the user signed in to the GitHub CLI.
   * @param signal - request cancellation.
   * @returns the repository and its issues.
   * @throws `urjarvisTaskIntake/no-checkout` when the Workspace is unknown; `urjarvisTaskIntake/no-repository` when no
   * remote names a GitHub repository; `urjarvisTaskIntake/gh-unavailable` when the GitHub CLI does not start;
   * `urjarvisTaskIntake/read-failed` with the host's reason when the search fails.
   */
  @Remote
  async issues(workspaceId: WorkspaceId, filter: IssueFilter, signal: AbortSignal): Promise<IssueList> {
    signal.throwIfAborted()
    const workspace = this.ctx.workspaceRegistry.get(workspaceId)
    if (workspace === undefined) throw new RemoteError('urjarvisTaskIntake/no-checkout', 'The Workspace is not registered', {})
    const repository = await this.repository(workspace.path, signal)
    const reply = issuesOf(await this.gh(repository, searchArgs(repository, filter, this.config.maxIssues), signal))
    if (reply === undefined) throw new RemoteError('urjarvisTaskIntake/read-failed', 'GitHub did not return search results', {})
    return { repository, issues: reply.issues, more: reply.total > reply.issues.length }
  }

  /**
   * Prepare a Session without a started turn to work on an issue of its checkout's repository: ask for a worktree on a
   * new branch named after the issue, created from the default branch of `origin` when the checkout knows it, and name
   * the Session after the issue. The worktree is created when the user sends the first message.
   * @param session - Session without a started turn.
   * @param issue - issue number.
   * @param signal - request cancellation.
   * @returns the issue, the branch and its base, and the first message for the user to send.
   * @throws `urjarvisTaskIntake/no-checkout` when the Session has no working directory;
   * `urjarvisTaskIntake/no-repository`, `urjarvisTaskIntake/gh-unavailable`, and `urjarvisTaskIntake/read-failed` as
   * {@link TaskIntakeService.issues} does; `urjarvisTaskIntake/not-an-issue` when the number names a pull request or is
   * not a number; `urjarvisTaskIntake/branch-taken` when every branch name tried exists; the `forgePanel/*` failures of
   * a worktree request.
   */
  @Remote
  async start(session: Session, issue: number, signal: AbortSignal): Promise<StartedIssue> {
    signal.throwIfAborted()
    if (!Number.isSafeInteger(issue) || issue <= 0) throw new RemoteError('urjarvisTaskIntake/not-an-issue', `${issue} is not an issue number`, {})
    const cwd = session.header.cwd
    if (cwd === undefined) throw new RemoteError('urjarvisTaskIntake/no-checkout', 'The Session has no working directory', {})
    const repository = await this.repository(cwd, signal)
    const found = await this.issue(repository, issue, signal)
    const refs = await this.refs(cwd, signal)
    const branch = branchCandidates(found, this.config.branchPrefix).find(name => !branchTaken(refs, name))
    if (branch === undefined) {
      throw new RemoteError('urjarvisTaskIntake/branch-taken', `Every branch name tried for issue #${issue} exists already`, {})
    }
    const base = baseBranch(refs, await this.originHead(cwd, signal))
    await this.ctx.forgePanel.requestWorktree(session, base, branch, signal)
    this.ctx.get('sessionTitle')?.rename(session, `#${found.number} ${found.title}`)
    return {
      issue: { number: found.number, title: found.title, url: found.url },
      branch,
      base,
      prompt: renderPrompt(this.config.promptTemplate, found),
    }
  }

  /**
   * List the Linear issues that are not completed or canceled, most recently updated first: every such issue of the
   * organization of the stored API key, or only those assigned to its user.
   * @param filter - every open issue, or only those assigned to the key's user.
   * @param signal - request cancellation.
   * @returns the organization and its issues.
   * @throws `urjarvisTaskIntake/linear-not-connected` when no API key is stored or set; `urjarvisTaskIntake/linear-unauthorized`
   * when Linear refuses it; `urjarvisTaskIntake/linear-failed` with the reason when the request fails.
   */
  @Remote
  async linearIssues(filter: IssueFilter, signal: AbortSignal): Promise<LinearIssueList> {
    signal.throwIfAborted()
    const data = await this.linear(await this.linearApiKey(), listRequest(filter, this.config.maxIssues), signal)
    const list = listOf(filter, data)
    if (list === undefined) throw new RemoteError('urjarvisTaskIntake/linear-failed', 'Linear did not return issues', {})
    return list
  }

  /**
   * Check a Linear personal API key with Linear and store it under `linearApiKeyEnv` in the credential store.
   * @param apiKey - the key as the user typed it; surrounding whitespace is ignored.
   * @param signal - request cancellation.
   * @returns the organization of the key.
   * @throws `urjarvisTaskIntake/linear-invalid-key` when the text cannot be a key; `urjarvisTaskIntake/linear-unauthorized`
   * when Linear refuses it; `urjarvisTaskIntake/linear-failed` when the check fails; `urjarvisTaskIntake/linear-store-unavailable`
   * when no credential store is loaded or it cannot write the key.
   */
  @Remote
  async linearConnect(apiKey: string, signal: AbortSignal): Promise<LinearOrganization> {
    signal.throwIfAborted()
    const checked = normalizeApiKey(apiKey)
    if (!checked.ok) throw new RemoteError('urjarvisTaskIntake/linear-invalid-key', `The API key is ${checked.reason === 'empty' ? 'empty' : 'not printable ASCII'}`, {})
    const credentials = this.credentials()
    const organization = organizationOfReply(await this.linear(checked.value, { query: VIEWER_QUERY, variables: {} }, signal))
    if (organization === undefined) throw new RemoteError('urjarvisTaskIntake/linear-failed', 'Linear did not return the organization', {})
    try {
      await credentials.set(this.linearKey, checked.value)
    } catch (error) {
      throw new RemoteError('urjarvisTaskIntake/linear-store-unavailable', `The credential store did not keep the key: ${String(error)}`, {})
    }
    return organization
  }

  /**
   * Remove the Linear API key from the credential store. A key set in the environment stays in effect.
   * @param signal - request cancellation.
   * @throws `urjarvisTaskIntake/linear-store-unavailable` when no credential store is loaded.
   */
  @Remote
  async linearDisconnect(signal: AbortSignal): Promise<void> {
    signal.throwIfAborted()
    await this.credentials().unset(this.linearKey)
  }

  /**
   * Prepare a Session without a started turn to work on a Linear issue in its checkout, as Orca starts a workspace from
   * one: ask for a worktree on Linear's branch name for the issue, created from the default branch of `origin` when the
   * checkout knows it, and name the Session after the issue. When Linear has no branch name or Git refuses it, the
   * branch is named after the identifier and title. The worktree is created when the user sends the first message.
   * @param session - Session without a started turn.
   * @param issueId - Linear's issue ID or the issue's identifier, such as `ENG-123`.
   * @param signal - request cancellation.
   * @returns the issue, the branch and its base, and the first message for the user to send.
   * @throws `urjarvisTaskIntake/linear-missing` when no issue has the ID; `urjarvisTaskIntake/no-checkout` when the Session
   * has no working directory; `urjarvisTaskIntake/no-repository` when Git cannot list its branches;
   * `urjarvisTaskIntake/branch-taken` when every branch name tried exists; the failures of {@link TaskIntakeService.linearIssues};
   * the `forgePanel/*` failures of a worktree request.
   */
  @Remote
  async linearStart(session: Session, issueId: string, signal: AbortSignal): Promise<StartedLinearIssue> {
    signal.throwIfAborted()
    if (issueId.trim() === '' || issueId.length > 200) throw new RemoteError('urjarvisTaskIntake/linear-missing', 'The issue ID is empty or too long', {})
    const cwd = session.header.cwd
    if (cwd === undefined) throw new RemoteError('urjarvisTaskIntake/no-checkout', 'The Session has no working directory', {})
    const found = issueOfReply(await this.linear(await this.linearApiKey(), { query: ISSUE_QUERY, variables: { id: issueId } }, signal))
    if (found === undefined) throw new RemoteError('urjarvisTaskIntake/linear-failed', 'Linear did not return the issue', {})
    if (found === null) throw new RemoteError('urjarvisTaskIntake/linear-missing', `Linear has no issue ${issueId}`, {})
    const refs = await this.refs(cwd, signal)
    const usable = await this.usableBranch(found, cwd, signal)
    const branch = linearBranchCandidates({ ...found, branchName: usable }, this.config.branchPrefix).find(name => !branchTaken(refs, name))
    if (branch === undefined) {
      throw new RemoteError('urjarvisTaskIntake/branch-taken', `Every branch name tried for issue ${found.identifier} exists already`, {})
    }
    const base = baseBranch(refs, await this.originHead(cwd, signal))
    await this.ctx.forgePanel.requestWorktree(session, base, branch, signal)
    this.ctx.get('sessionTitle')?.rename(session, linearSessionTitle(found))
    return {
      issue: { identifier: found.identifier, title: found.title, url: found.url },
      branch,
      base,
      prompt: renderLinearPrompt(this.config.linearPromptTemplate, found),
    }
  }

  /** Linear's branch name for the issue when Git accepts it as a new branch name. */
  private async usableBranch(issue: LinearIssueDetail, cwd: string, signal: AbortSignal): Promise<string | null> {
    if (issue.branchName === null || issue.branchName.startsWith('-')) return null
    const result = await runCommand(this.config.gitCommand, ['check-ref-format', '--branch', issue.branchName], { ...this.limits(), cwd, signal })
    return result.kind === 'ok' ? issue.branchName : null
  }

  private credentials(): CredentialProvider {
    const credentials = this.ctx.get('credentials')
    if (credentials === undefined) throw new RemoteError('urjarvisTaskIntake/linear-store-unavailable', 'No credential store is loaded', {})
    return credentials
  }

  private async linearApiKey(): Promise<string> {
    const value = await resolveCredentialRef(this.ctx, this.linearKey)
    const checked = value === undefined ? undefined : normalizeApiKey(value)
    if (checked?.ok !== true) {
      throw new RemoteError('urjarvisTaskIntake/linear-not-connected', `No Linear API key is stored or set as ${this.linearKey}`, {})
    }
    return checked.value
  }

  private async linear(apiKey: string, request: LinearRequest, signal: AbortSignal): Promise<unknown> {
    const { linearApiUrl: url, linearTimeoutMs: timeoutMs, linearMaxReplyBytes: maxReplyBytes } = this.config
    const target = { url, apiKey, timeoutMs, maxReplyBytes, signal }
    const result = await linearRequest(target, request)
    if (result.kind === 'unauthorized') throw new RemoteError('urjarvisTaskIntake/linear-unauthorized', `Linear refused the API key: ${result.reason}`, {})
    if (result.kind === 'failed') throw new RemoteError('urjarvisTaskIntake/linear-failed', result.reason, {})
    return result.data
  }

  private async repository(cwd: string, signal: AbortSignal): Promise<TaskRepository> {
    const result = await runCommand(this.config.gitCommand, ['remote', '-v'], { ...this.limits(), cwd, signal })
    if (result.kind !== 'ok') throw new RemoteError('urjarvisTaskIntake/no-repository', `Git could not list the remotes: ${result.reason}`, {})
    const remotes = fetchRemotes(result.stdout)
    for (const remote of remotes) {
      const repository = this.ctx.forge.repositoryFromRemote(remote.url)
      if (repository?.forge === 'github') return repositoryOf(repository)
    }
    const found = remotes.length === 0 ? 'The checkout has no remote' : `No remote names a GitHub repository (${remotes.map(remote => remote.name).join(', ')})`
    throw new RemoteError('urjarvisTaskIntake/no-repository', found, {})
  }

  private async issue(repository: TaskRepository, issue: number, signal: AbortSignal): Promise<TaskIssue> {
    const reply = issueReply(await this.gh(repository, [`repos/${repository.owner}/${repository.name}/issues/${issue}`], signal))
    if (reply === undefined) throw new RemoteError('urjarvisTaskIntake/read-failed', 'GitHub did not return the issue', {})
    if (reply === 'pull-request') throw new RemoteError('urjarvisTaskIntake/not-an-issue', `#${issue} is a pull request`, {})
    return reply
  }

  private async gh(repository: TaskRepository, args: readonly string[], signal: AbortSignal): Promise<string> {
    const result = await runCommand(this.config.ghCommand, ['api', '--hostname', repository.host, ...args], { ...this.limits(), signal })
    if (result.kind === 'missing') throw new RemoteError('urjarvisTaskIntake/gh-unavailable', `The GitHub CLI did not start: ${result.reason}`, {})
    if (result.kind === 'failed') throw new RemoteError('urjarvisTaskIntake/read-failed', result.reason, {})
    return result.stdout
  }

  private async refs(cwd: string, signal: AbortSignal): Promise<Set<string>> {
    const args = ['for-each-ref', '--format=%(refname)', 'refs/heads', 'refs/remotes']
    const result = await runCommand(this.config.gitCommand, args, { ...this.limits(), cwd, signal })
    if (result.kind !== 'ok') throw new RemoteError('urjarvisTaskIntake/no-repository', `Git could not list the branches: ${result.reason}`, {})
    return new Set(result.stdout.split('\n').filter(line => line !== ''))
  }

  private async originHead(cwd: string, signal: AbortSignal): Promise<string | null> {
    const result = await runCommand(this.config.gitCommand, ['symbolic-ref', '--quiet', 'refs/remotes/origin/HEAD'], { ...this.limits(), cwd, signal })
    return result.kind === 'ok' ? result.stdout.trim() : null
  }

  private limits(): { readonly timeoutMs: number; readonly maxOutputBytes: number } {
    return { timeoutMs: this.config.commandTimeoutMs, maxOutputBytes: this.config.maxOutputBytes }
  }
}

function repositoryOf(repository: ForgeRepository): TaskRepository {
  const { host, owner, name } = repository
  return { host, owner, name, url: `https://${host}/${owner}/${name}` }
}

export default TaskIntakeService
