/**
 * Browser half of the task intake: an Issues page in the sidebar that lists the open GitHub issues of a Workspace's
 * repository and starts a Session on one. The Host prepares the Session's worktree branch and first message; the page
 * opens the Session with that message in its input for the user to send.
 */
import type { Context } from '@deepseek-ai/cordis'
// This package mounts its own namespace, so no shared Remote assembly has to know it.
import taskIntakeRemote from '@urjarvis/dsh-task-intake/remote'
import { mountTaskIntake } from './mount.ts'

export { inject, ISSUES_PANEL, mountTaskIntake } from './mount.ts'
export { createNotices, listFailure, startAction, startFailure } from './actions.ts'
export type { FailureCopy, StartDeps, TaskIntakeNotice, TaskIntakeNotices, TaskIntakeRemote } from './actions.ts'
export { IssuesPage } from './IssuesPage.tsx'
export type { IssuesPageInjected, IssuesPageProps } from './IssuesPage.tsx'
export { IssuesNavIcon } from './IssuesNavIcon.tsx'
export { TaskIntakeToast } from './TaskIntakeToast.tsx'
export type { TaskIntakeToastProps } from './TaskIntakeToast.tsx'
export { de, en, es, fr, ja, NS, pt, ru, zh } from './locales.ts'
export type { TaskIntakeKey } from './locales.ts'

/**
 * Mount the task intake's Remote and its Issues page.
 * @param ctx - client root context.
 * @returns the namespace disposer.
 */
export async function apply(ctx: Context): Promise<() => Promise<void>> {
  return await mountTaskIntake(ctx, taskIntakeRemote)
}
