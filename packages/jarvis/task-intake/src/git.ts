/** What the task intake reads of a Git checkout: its remotes, its branches, and the base for a new branch. */

/** One remote of a checkout with its fetch URL. */
export interface GitRemote {
  /** Remote name, such as `origin`. */
  readonly name: string
  /** Fetch URL as Git reports it. */
  readonly url: string
}

/**
 * The fetch remotes of `git remote -v` output, `upstream` first, then `origin`, then the rest in Git's order, as Orca
 * picks the repository whose issues a checkout works on.
 * @param output - the command's output.
 * @returns the remotes.
 */
export function fetchRemotes(output: string): GitRemote[] {
  const remotes: GitRemote[] = []
  for (const line of output.split('\n')) {
    const match = /^(\S+)\s+(\S+)\s+\(fetch\)$/.exec(line.trim())
    if (match !== null) remotes.push({ name: match[1] as string, url: match[2] as string })
  }
  const rank = (remote: GitRemote): number => remote.name === 'upstream' ? 0 : remote.name === 'origin' ? 1 : 2
  return remotes.map((remote, index) => ({ remote, index }))
    .sort((left, right) => rank(left.remote) - rank(right.remote) || left.index - right.index)
    .map(entry => entry.remote)
}

/**
 * Whether a branch name exists in the checkout, as a local branch or on any remote.
 * @param refs - full names of the checkout's branches and remote-tracking branches.
 * @param name - branch name.
 * @returns whether the name is taken.
 */
export function branchTaken(refs: ReadonlySet<string>, name: string): boolean {
  if (refs.has(`refs/heads/${name}`)) return true
  for (const ref of refs) {
    if (ref.startsWith('refs/remotes/') && ref.slice('refs/remotes/'.length).split('/').slice(1).join('/') === name) return true
  }
  return false
}

/**
 * The base of a new branch as Orca falls back to one: the branch `origin/HEAD` names, then `origin/main`, `origin/master`,
 * `main`, and `master`, the first that exists.
 * @param refs - full names of the checkout's branches and remote-tracking branches.
 * @param originHead - full name `origin/HEAD` points at, or null.
 * @returns the full branch name, or null for the checkout's HEAD.
 */
export function baseBranch(refs: ReadonlySet<string>, originHead: string | null): string | null {
  const candidates = [originHead, 'refs/remotes/origin/main', 'refs/remotes/origin/master', 'refs/heads/main', 'refs/heads/master']
  return candidates.find((ref): ref is string => ref !== null && refs.has(ref)) ?? null
}
