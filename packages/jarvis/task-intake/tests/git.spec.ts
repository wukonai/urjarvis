/** What the task intake reads of `git remote -v` and of a checkout's branch names. */

import { describe, expect, it } from 'vitest'
import { baseBranch, branchTaken, fetchRemotes } from '../src/git.ts'

describe('fetchRemotes', () => {
  it('reads fetch remotes, upstream first, then origin, then the rest in order', () => {
    const output = [
      'mirror\thttps://gitlab.com/a/b.git (fetch)',
      'mirror\thttps://gitlab.com/a/b.git (push)',
      'origin\tgit@github.com:me/b.git (fetch)',
      'fork\thttps://github.com/x/b (fetch)',
      'upstream\tgit@github.com:a/b.git (fetch)',
      '',
    ].join('\n')
    expect(fetchRemotes(output).map(remote => remote.name)).toEqual(['upstream', 'origin', 'mirror', 'fork'])
    expect(fetchRemotes(output)[0]).toEqual({ name: 'upstream', url: 'git@github.com:a/b.git' })
    expect(fetchRemotes('')).toEqual([])
  })
})

describe('branchTaken', () => {
  const refs = new Set(['refs/heads/main', 'refs/heads/me/tidy', 'refs/remotes/origin/fix/login', 'refs/remotes/origin/HEAD'])

  it('finds a local branch or a branch of any remote', () => {
    expect(branchTaken(refs, 'main')).toBe(true)
    expect(branchTaken(refs, 'me/tidy')).toBe(true)
    expect(branchTaken(refs, 'fix/login')).toBe(true)
    expect(branchTaken(refs, 'origin/fix/login')).toBe(false)
    expect(branchTaken(refs, 'fix')).toBe(false)
  })
})

describe('baseBranch', () => {
  it('takes the branch origin/HEAD names, then the first fallback that exists, else HEAD', () => {
    const all = new Set(['refs/remotes/origin/trunk', 'refs/remotes/origin/main', 'refs/remotes/origin/master', 'refs/heads/main', 'refs/heads/master'])
    expect(baseBranch(all, 'refs/remotes/origin/trunk')).toBe('refs/remotes/origin/trunk')
    expect(baseBranch(all, 'refs/remotes/origin/gone')).toBe('refs/remotes/origin/main')
    expect(baseBranch(new Set(['refs/remotes/origin/master', 'refs/heads/main']), null)).toBe('refs/remotes/origin/master')
    expect(baseBranch(new Set(['refs/heads/master']), null)).toBe('refs/heads/master')
    expect(baseBranch(new Set(['refs/heads/trunk']), null)).toBeNull()
  })
})
