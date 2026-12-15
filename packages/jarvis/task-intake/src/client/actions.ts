/** What the Issues page does outside its view: read GitHub and Linear issues, start a Session on one, and the notices both report. */

import type { HostObservable } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-experimental-client-ui-forge/types'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { RemoteFailure, RemoteResult } from '@deepseek-ai/dsh-typert-protocol'
import type { WorkspaceId } from '@deepseek-ai/dsh-workspace/types'
import type { IssueFilter, IssueList, LinearIssueList, LinearOrganization, StartedIssue, StartedLinearIssue } from '../types.ts'
import type { TaskIntakeKey } from './locales.ts'

/** The task intake's Remote methods the page calls. */
export interface TaskIntakeRemote {
  /** List a Workspace's issues. */
  readonly issues: (workspaceId: WorkspaceId, filter: IssueFilter, signal: AbortSignal) => Promise<RemoteResult<IssueList>>
  /** Prepare a Session to start on an issue. */
  readonly start: (sessionId: SessionId, issue: number) => Promise<RemoteResult<StartedIssue>>
  /** List the Linear issues of the stored API key. */
  readonly linearIssues: (filter: IssueFilter, signal: AbortSignal) => Promise<RemoteResult<LinearIssueList>>
  /** Check and store a Linear API key. */
  readonly linearConnect: (apiKey: string, signal: AbortSignal) => Promise<RemoteResult<LinearOrganization>>
  /** Remove the stored Linear API key. */
  readonly linearDisconnect: (signal: AbortSignal) => Promise<RemoteResult<void>>
  /** Prepare a Session to start on a Linear issue. */
  readonly linearStart: (sessionId: SessionId, issueId: string) => Promise<RemoteResult<StartedLinearIssue>>
}

/** One notice of the app-wide toast. */
export interface TaskIntakeNotice {
  /** Copy key. */
  readonly key: TaskIntakeKey
  /** Copy parameters. */
  readonly params: Readonly<Record<string, string>>
  /** Success notices show a check; failures a warning. */
  readonly tone: 'success' | 'failure'
  /** Distinguishes repeated notices with the same copy. */
  readonly seq: number
}

/** The notice store the toast renders and the actions report to. */
export interface TaskIntakeNotices {
  /** The current notice. */
  readonly hooks: { readonly notice: HostObservable<TaskIntakeNotice | null> }
  /** Show a notice in place of the current one. */
  readonly report: (key: TaskIntakeKey, tone: TaskIntakeNotice['tone'], params?: Readonly<Record<string, string>>) => void
  /** Hide the current notice. */
  readonly dismiss: () => void
}

/**
 * Create an empty notice store.
 * @returns the store.
 */
export function createNotices(): TaskIntakeNotices {
  let notice: TaskIntakeNotice | null = null
  let seq = 0
  const listeners = new Set<() => void>()
  const publish = (next: TaskIntakeNotice | null): void => {
    notice = next
    for (const listener of [...listeners]) listener()
  }
  return {
    hooks: {
      notice: {
        getSnapshot: () => notice,
        subscribe(listener) {
          listeners.add(listener)
          return () => { listeners.delete(listener) }
        },
      },
    },
    report: (key, tone, params = {}) => { publish({ key, params, tone, seq: ++seq }) },
    dismiss: () => { publish(null) },
  }
}

/** Copy of a failure: its key and parameters. */
export interface FailureCopy {
  /** Copy key. */
  readonly key: TaskIntakeKey
  /** Copy parameters. */
  readonly params: Readonly<Record<string, string>>
}

/**
 * The copy of a failed list: the reason by its code, with the Host's message where it names what was found.
 * @param error - the failure.
 * @returns its copy.
 */
export function listFailure(error: RemoteFailure): FailureCopy {
  const message = { message: error.message }
  switch (error.code) {
    case 'urjarvisTaskIntake/no-checkout': return { key: 'error.noCheckout', params: {} }
    case 'urjarvisTaskIntake/no-repository': return { key: 'error.noRepository', params: message }
    case 'urjarvisTaskIntake/gh-unavailable': return { key: 'error.ghUnavailable', params: {} }
    case 'urjarvisTaskIntake/read-failed': return { key: 'error.readFailed', params: message }
    case 'urjarvisTaskIntake/linear-unauthorized': return { key: 'error.linearUnauthorized', params: {} }
    case 'urjarvisTaskIntake/linear-failed': return { key: 'error.linearFailed', params: message }
    case 'urjarvisTaskIntake/linear-invalid-key': return { key: 'error.linearInvalidKey', params: {} }
    case 'urjarvisTaskIntake/linear-store-unavailable': return { key: 'error.linearStore', params: message }
    // Any other code, such as a carrier failure, keeps the Host's message.
    default: return { key: 'error.failed', params: message }
  }
}

/**
 * Whether a failed Linear list asks for an API key: none is stored, or Linear refused the stored one.
 * @param error - the failure.
 * @returns true when the page should offer to connect.
 */
export function needsLinearKey(error: RemoteFailure): boolean {
  return error.code === 'urjarvisTaskIntake/linear-not-connected' || error.code === 'urjarvisTaskIntake/linear-unauthorized'
}

/** The task a start is for: a GitHub issue by number, or a Linear issue by ID with its identifier. */
export type StartTarget =
  | { readonly kind: 'github'; readonly number: number }
  | { readonly kind: 'linear'; readonly id: string; readonly identifier: string }

/**
 * How notices name a task: `#12` or `ENG-12`.
 * @param target - the task.
 * @returns its name.
 */
export function taskName(target: StartTarget): string {
  return target.kind === 'github' ? `#${target.number}` : target.identifier
}

/**
 * The copy of a failed start.
 * @param error - the failure.
 * @param target - the task.
 * @returns its copy.
 */
export function startFailure(error: RemoteFailure, target: StartTarget): FailureCopy {
  const task = { task: taskName(target) }
  switch (error.code) {
    case 'urjarvisTaskIntake/not-an-issue': return { key: 'start.notAnIssue', params: task }
    case 'urjarvisTaskIntake/branch-taken': return { key: 'start.branchTaken', params: task }
    case 'urjarvisTaskIntake/linear-missing': return { key: 'start.linearMissing', params: task }
    case 'forgePanel/session-busy': return { key: 'start.sessionBusy', params: {} }
    case 'urjarvisTaskIntake/no-checkout':
    case 'urjarvisTaskIntake/no-repository':
    case 'urjarvisTaskIntake/gh-unavailable':
    case 'urjarvisTaskIntake/read-failed':
    case 'urjarvisTaskIntake/linear-not-connected':
    case 'urjarvisTaskIntake/linear-unauthorized':
    case 'urjarvisTaskIntake/linear-failed':
      return listFailure(error)
    // Any other code, such as a worktree request refusal, keeps the Host's message.
    default: return { key: 'start.failed', params: { message: error.message } }
  }
}

/** What a start needs from the Client. */
export interface StartDeps {
  /** The Remote. */
  readonly remote: Pick<TaskIntakeRemote, 'start' | 'linearStart'>
  /** Resolve the Session a new conversation in the Workspace uses. */
  readonly connect: (workspaceId: WorkspaceId) => Promise<SessionId>
  /** Show the Session with the message in its input in place of any draft. */
  readonly open: (sessionId: SessionId, prompt: string) => Promise<void>
  /** Notices. */
  readonly notices: Pick<TaskIntakeNotices, 'report'>
}

/**
 * Create the start action: it resolves the Workspace's new-conversation Session, has the Host prepare it for the
 * issue, shows it with the first message drafted, and reports the branch or the failure.
 * @param deps - the Remote, Session navigation, and notices.
 * @returns the action; it settles once the outcome is reported.
 */
export function startAction(deps: StartDeps): (workspaceId: WorkspaceId, target: StartTarget) => Promise<void> {
  const failed = (error: unknown): void => {
    deps.notices.report('start.failed', 'failure', { message: error instanceof Error ? error.message : String(error) })
  }
  return async (workspaceId, target) => {
    let sessionId: SessionId
    try {
      sessionId = await deps.connect(workspaceId)
    } catch (error) {
      failed(error)
      return
    }
    const result = target.kind === 'github' ? await deps.remote.start(sessionId, target.number) : await deps.remote.linearStart(sessionId, target.id)
    if (!result.ok) {
      const { key, params } = startFailure(result.error, target)
      deps.notices.report(key, 'failure', params)
      return
    }
    try {
      await deps.open(sessionId, result.value.prompt)
    } catch (error) {
      failed(error)
      return
    }
    deps.notices.report('start.done', 'success', { task: taskName(target), branch: result.value.branch })
  }
}
