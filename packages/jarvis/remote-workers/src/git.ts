/**
 * Git facts both computers need for a task: the remotes of a checkout, compared without the URL details that differ
 * between computers, and, on the worker, what a task changed on its branch.
 */

import { execFile } from 'node:child_process'

/** Longest text of one summary section; longer text is cut and marked. */
const SECTION_CHARS = 4_000
/** Most commits a summary lists. */
const MAX_COMMITS = 50

/** A remote of a checkout. */
export interface GitRemote {
  readonly name: string
  readonly url: string
}

/** What a task changed on its branch. */
export interface BranchSummary {
  /** `git log --oneline` of the task's commits, newest first, or an empty string. */
  readonly commits: string
  /** `git diff --stat` of the committed changes, or an empty string. */
  readonly diffStat: string
  /** Paths with uncommitted changes, as `git status --porcelain` prints them, or an empty string. */
  readonly uncommitted: string
  /** Whether the remote-tracking branch of the matched remote points at the branch's last commit. */
  readonly pushed: boolean
}

/**
 * Run git in a directory.
 * @param cwd - the directory.
 * @param args - git arguments.
 * @param signal - cancellation.
 * @returns standard output, or undefined when git failed.
 */
export function git(cwd: string, args: readonly string[], signal: AbortSignal): Promise<string | undefined> {
  const { promise, resolve } = Promise.withResolvers<string | undefined>()
  execFile('git', ['-C', cwd, ...args], { signal, maxBuffer: 4 * 1024 * 1024, windowsHide: true }, (error, stdout) => {
    resolve(error === null ? stdout : undefined)
  })
  return promise
}

/**
 * List the remotes of a checkout.
 * @param cwd - a directory inside the checkout.
 * @param signal - cancellation.
 * @returns the remotes with their fetch URLs; none when the directory is not in a checkout.
 */
export async function remotesOf(cwd: string, signal: AbortSignal): Promise<GitRemote[]> {
  const out = await git(cwd, ['remote', '-v'], signal) ?? ''
  const remotes: GitRemote[] = []
  for (const line of out.split('\n')) {
    const match = /^(\S+)\s+(\S+)\s+\(fetch\)$/.exec(line.trim())
    if (match?.[1] !== undefined && match[2] !== undefined) remotes.push({ name: match[1], url: match[2] })
  }
  return remotes
}

/**
 * Reduce a remote URL to host and path, so the HTTPS and SSH URLs of one repository compare equal: the scheme, user,
 * port, trailing `.git`, and trailing slashes go, and letters become lower case.
 * @param url - a remote URL, or an SCP-like `user@host:path`.
 * @returns the reduced URL.
 */
export function normalizeRemote(url: string): string {
  let text = url.trim()
  const scheme = /^[a-z][a-z0-9+.-]*:\/\/(?:[^@/]*@)?([^/:]+)(?::\d*)?(\/.*)?$/i.exec(text)
  const scp = /^(?:[^@/]+@)?([^/:]+):(?!\/)(.+)$/.exec(text)
  if (scheme !== null) text = scheme.slice(1, 3).join('/')
  else if (scp !== null) text = scp.slice(1, 3).join('/')
  return text.replace(/\/+$/, '').replace(/\.git$/i, '').replace(/\/+/g, '/').toLowerCase()
}

/**
 * Describe what a task changed since it started.
 * @param cwd - the task's worktree.
 * @param baseCommit - the commit the task's branch started from.
 * @param remote - the remote whose tracking branch shows a push.
 * @param branch - the task's branch.
 * @param signal - cancellation.
 * @returns the commits, the diff statistics, the uncommitted paths, and whether the branch is pushed.
 */
export async function summarizeBranch(
  cwd: string, baseCommit: string, remote: string, branch: string, signal: AbortSignal,
): Promise<BranchSummary> {
  const [commits, diffStat, uncommitted, head, tracking] = await Promise.all([
    git(cwd, ['log', '--oneline', `--max-count=${MAX_COMMITS}`, `${baseCommit}..HEAD`], signal),
    git(cwd, ['diff', '--stat', baseCommit, 'HEAD'], signal),
    git(cwd, ['status', '--porcelain'], signal),
    git(cwd, ['rev-parse', 'HEAD'], signal),
    git(cwd, ['rev-parse', '--verify', '--quiet', `refs/remotes/${remote}/${branch}`], signal),
  ])
  return {
    commits: section(commits),
    diffStat: section(diffStat),
    uncommitted: section(uncommitted),
    pushed: head !== undefined && head.trim() !== '' && head.trim() === tracking?.trim(),
  }
}

function section(text: string | undefined): string {
  const trimmed = (text ?? '').trimEnd()
  return trimmed.length <= SECTION_CHARS ? trimmed : `${trimmed.slice(0, SECTION_CHARS)}\n…`
}
