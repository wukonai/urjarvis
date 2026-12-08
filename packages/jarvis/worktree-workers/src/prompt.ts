/** Prompt preamble handed to a delegated worker running inside its dedicated Git worktree. */

/**
 * The worker's task as the parent wrote it, after the worktree instructions the worker follows.
 * @param branch - the branch the worker's worktree checks out.
 * @param task - the parent's task text.
 * @returns the worker's first message.
 */
export function workerPrompt(branch: string, task: string): string {
  return [
    `You work in your own Git worktree on branch ${branch}, created from the delegating agent's HEAD; its uncommitted changes are not here.`,
    `Commit your changes on ${branch} before you finish, and do not push, merge, or switch branches. End with a short summary of what you changed.`,
    '',
    task,
  ].join('\n')
}
