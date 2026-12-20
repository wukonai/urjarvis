/**
 * Git worktree lifecycle helpers: optional post-creation setup script execution,
 * listing active worker worktrees, safe branch merging with conflict rollback,
 * and worktree + branch cleanup.
 */

import { execFile } from 'node:child_process'
import { join } from 'node:path'
import { HarnessError } from '@deepseek-ai/dsh-error'

/** One registered Git worktree with its HEAD, branch, and dirty/main status. */
export interface WorktreeEntry {
  readonly path: string
  readonly branch?: string
  readonly head: string
  readonly dirty: boolean
  readonly isMain: boolean
}

/** Outcome of running a post-creation worktree setup command. */
export interface SetupResult {
  readonly command: string
  readonly stdout: string
  readonly stderr: string
}

/** Outcome of merging a worker branch into the main checkout's HEAD. */
export interface MergeWorktreeResult {
  readonly merged: boolean
  readonly branch: string
  readonly commit?: string
  readonly conflicts: readonly string[]
  readonly message: string
}

/** Outcome of removing a worker worktree and optionally deleting its branch. */
export interface CleanupWorktreeResult {
  readonly removed: boolean
  readonly path: string
  readonly branch?: string
  readonly branchDeleted: boolean
  readonly message: string
}

interface ExecResult {
  readonly exitCode: number
  readonly stdout: string
  readonly stderr: string
}

function runProcess(
  command: string,
  args: readonly string[],
  cwd: string,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<ExecResult> {
  return new Promise((resolve, reject) => {
    const child = execFile(command, [...args], {
      cwd,
      timeout: timeoutMs,
      maxBuffer: 1024 * 1024,
      windowsHide: true,
      signal,
    }, (error, stdout, stderr) => {
      if (error !== null && typeof error.code !== 'number') {
        if (signal?.aborted) {
          reject(signal.reason instanceof Error ? signal.reason : new Error('operation aborted'))
          return
        }
        resolve({ exitCode: 1, stdout, stderr: stderr || error.message })
        return
      }
      const exitCode = error === null ? 0 : (typeof error.code === 'number' ? error.code : 1)
      resolve({ exitCode, stdout, stderr })
    })
    child.stdin?.end()
  })
}

function runGit(cwd: string, args: readonly string[], signal?: AbortSignal): Promise<ExecResult> {
  return runProcess(
    'git',
    ['-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', ...args],
    cwd,
    30_000,
    signal,
  )
}

/**
 * Resolve the top-level Git repository root for `cwd`.
 *
 * @param cwd - directory inside the Git repository.
 * @param signal - optional abort signal cancels the Git invocation.
 * @returns absolute path of the repository root.
 */
export async function resolveGitRoot(cwd: string, signal?: AbortSignal): Promise<string> {
  const res = await runGit(cwd, ['rev-parse', '--show-toplevel'], signal)
  if (res.exitCode !== 0 || res.stdout.trim().length === 0) {
    throw new HarnessError(`directory is not inside a Git repository: ${cwd}`, 'WORKTREE_NOT_GIT_REPO')
  }
  return res.stdout.trim()
}

/**
 * Run a post-creation setup command inside a newly created worktree.
 *
 * @param worktreePath - directory where the setup command runs.
 * @param command - shell command line to execute.
 * @param timeoutMs - maximum runtime in milliseconds before aborting.
 * @param signal - optional abort signal cancels the command.
 * @returns captured command text and trimmed stdout/stderr.
 */
export async function runWorktreeSetup(
  worktreePath: string,
  command: string,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<SetupResult> {
  const trimmed = command.trim()
  const shell = process.platform === 'win32' ? 'cmd.exe' : '/bin/sh'
  const shellArgs = process.platform === 'win32' ? ['/d', '/s', '/c', trimmed] : ['-c', trimmed]
  const res = await runProcess(shell, shellArgs, worktreePath, timeoutMs, signal)
  if (res.exitCode !== 0) {
    throw new HarnessError(
      `worktree setup command failed (exit ${res.exitCode}): ${(res.stderr || res.stdout).trim() || trimmed}`,
      'WORKTREE_SETUP_FAILED',
    )
  }
  return { command: trimmed, stdout: res.stdout.trim(), stderr: res.stderr.trim() }
}

/**
 * List registered worktrees of the repository, marking dirty state and whether each is the main checkout.
 *
 * @param cwd - directory inside the Git repository.
 * @param signal - optional abort signal cancels the Git invocations.
 * @returns one entry per registered worktree in `git worktree list` order.
 */
export async function listWorktrees(cwd: string, signal?: AbortSignal): Promise<readonly WorktreeEntry[]> {
  const repoRoot = await resolveGitRoot(cwd, signal)
  const res = await runGit(repoRoot, ['worktree', 'list', '--porcelain'], signal)
  if (res.exitCode !== 0) {
    throw new HarnessError(`failed to list worktrees: ${res.stderr.trim()}`, 'WORKTREE_LIST_FAILED')
  }

  const blocks = res.stdout.split(/\r?\n\r?\n/).filter(block => block.trim().length > 0)
  const entries: WorktreeEntry[] = []

  for (const [index, block] of blocks.entries()) {
    let path = ''
    let head = ''
    let branch: string | undefined
    for (const line of block.split(/\r?\n/)) {
      if (line.startsWith('worktree ')) path = line.slice('worktree '.length).trim()
      else if (line.startsWith('HEAD ')) head = line.slice('HEAD '.length).trim()
      else if (line.startsWith('branch refs/heads/')) branch = line.slice('branch refs/heads/'.length).trim()
    }
    if (path.length === 0) continue
    const status = await runGit(path, ['status', '--porcelain'], signal)
    entries.push({
      path,
      ...branch === undefined ? {} : { branch },
      head,
      dirty: status.exitCode === 0 && status.stdout.trim().length > 0,
      isMain: index === 0,
    })
  }
  return entries
}

/**
 * Merge a worker's branch into the current HEAD of `cwd`.
 * If merge conflicts occur, automatically aborts the merge so the main checkout stays clean.
 *
 * @param cwd - directory inside the Git repository.
 * @param branch - branch name to merge.
 * @param options - optional squash and merge-message controls.
 * @param signal - optional abort signal cancels the Git invocations.
 * @returns merge outcome with conflicts or the resulting HEAD commit.
 */
export async function mergeWorktreeBranch(
  cwd: string,
  branch: string,
  options: { readonly squash?: boolean; readonly message?: string } = {},
  signal?: AbortSignal,
): Promise<MergeWorktreeResult> {
  const repoRoot = await resolveGitRoot(cwd, signal)
  const refCheck = await runGit(repoRoot, ['show-ref', '--verify', '--quiet', `refs/heads/${branch}`], signal)
  if (refCheck.exitCode !== 0) {
    throw new HarnessError(`branch does not exist: ${branch}`, 'WORKTREE_BRANCH_NOT_FOUND')
  }

  const mergeArgs = options.squash === true
    ? ['merge', '--squash', '--', branch]
    : ['merge', '--no-edit', ...options.message ? ['-m', options.message] : [], '--', branch]
  const mergeRes = await runGit(repoRoot, mergeArgs, signal)

  if (mergeRes.exitCode !== 0) {
    const conflictRes = await runGit(repoRoot, ['diff', '--name-only', '--diff-filter=U'], signal)
    const conflicts = conflictRes.stdout.split(/\r?\n/).map(s => s.trim()).filter(Boolean)
    if (options.squash === true) {
      await runGit(repoRoot, ['reset', '--hard', 'HEAD'], signal)
    } else {
      await runGit(repoRoot, ['merge', '--abort'], signal)
    }
    return {
      merged: false,
      branch,
      conflicts,
      message: conflicts.length > 0
        ? `Merge aborted due to conflicts in: ${conflicts.join(', ')}`
        : `Merge failed and was aborted: ${(mergeRes.stderr || mergeRes.stdout).trim()}`,
    }
  }

  if (options.squash === true) {
    const commitMsg = options.message?.trim() || `Merge worktree branch ${branch}`
    const commitRes = await runGit(
      repoRoot,
      ['-c', 'commit.gpgSign=false', 'commit', '-m', commitMsg],
      signal,
    )
    if (commitRes.exitCode !== 0 && !commitRes.stdout.includes('nothing to commit')) {
      throw new HarnessError(`squash commit failed: ${(commitRes.stderr || commitRes.stdout).trim()}`, 'WORKTREE_MERGE_FAILED')
    }
  }

  const headRes = await runGit(repoRoot, ['rev-parse', 'HEAD'], signal)
  return {
    merged: true,
    branch,
    commit: headRes.stdout.trim(),
    conflicts: [],
    message: `Merged branch ${branch} cleanly into HEAD (${headRes.stdout.trim().slice(0, 8)}).`,
  }
}

/**
 * Remove a worker worktree checkout and optionally delete its branch, then prune stale metadata.
 *
 * @param cwd - directory inside the Git repository.
 * @param target - worktree branch name, path, or pool name to remove.
 * @param options - optional branch-deletion and force controls.
 * @param signal - optional abort signal cancels the Git invocations.
 * @returns cleanup outcome with removed path and branch-deletion status.
 */
export async function cleanupWorktree(
  cwd: string,
  target: string,
  options: { readonly deleteBranch?: boolean; readonly force?: boolean } = {},
  signal?: AbortSignal,
): Promise<CleanupWorktreeResult> {
  const repoRoot = await resolveGitRoot(cwd, signal)
  const entries = await listWorktrees(repoRoot, signal)
  const normalizedTarget = target.trim()
  const poolCandidate = join(repoRoot, '.agents', 'worktrees', normalizedTarget)

  const match = entries.find(entry =>
    !entry.isMain && (
      entry.branch === normalizedTarget
      || entry.path === normalizedTarget
      || entry.path === poolCandidate
    ),
  )

  if (match === undefined) {
    throw new HarnessError(`no worker worktree matched "${normalizedTarget}"`, 'WORKTREE_NOT_FOUND')
  }

  const removeArgs = options.force === true
    ? ['worktree', 'remove', '--force', '--', match.path]
    : ['worktree', 'remove', '--', match.path]
  const removeRes = await runGit(repoRoot, removeArgs, signal)
  if (removeRes.exitCode !== 0) {
    throw new HarnessError(
      `failed to remove worktree "${match.path}": ${(removeRes.stderr || removeRes.stdout).trim()}`,
      'WORKTREE_CLEANUP_FAILED',
    )
  }

  await runGit(repoRoot, ['worktree', 'prune'], signal)

  let branchDeleted = false
  if (options.deleteBranch !== false && match.branch !== undefined) {
    const deleteFlag = options.force === true ? '-D' : '-d'
    const delRes = await runGit(repoRoot, ['branch', deleteFlag, '--', match.branch], signal)
    branchDeleted = delRes.exitCode === 0
  }

  return {
    removed: true,
    path: match.path,
    ...match.branch === undefined ? {} : { branch: match.branch },
    branchDeleted,
    message: branchDeleted && match.branch !== undefined
      ? `Removed worktree ${match.path} and deleted branch ${match.branch}.`
      : `Removed worktree ${match.path}.`,
  }
}
