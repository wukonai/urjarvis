/** The draft prompts, the patch text they quote, and the readers of the model's reply. */

import { describe, expect, it } from 'vitest'
import type { ForgeDiffFile } from '@deepseek-ai/dsh-experimental-client-ui-forge'
import type { ForgeCommit } from '@deepseek-ai/dsh-experimental-forge'
import {
  changeRequestFieldsOf, changeRequestPrompt, commitMessageOf, commitMessagePrompt, nameStatus, truncateDiffForPrompt, unifiedPatch,
} from '../src/drafts.ts'

function file(path: string, overrides: Partial<ForgeDiffFile> = {}): ForgeDiffFile {
  return {
    path, previousPath: null, status: 'modified', binary: false, oversized: false, untracked: false, submodule: false, additions: 1, deletions: 1,
    hunks: [{ oldStart: 1, oldLines: 1, newStart: 1, newLines: 1, lines: ['-old', '+new'] }], layer: 'implementation', digest: path,
    ...overrides,
  }
}

function commit(title: string): ForgeCommit {
  return { sha: title, parent: null, title, author: 'Octo', authoredAt: '2026-12-01T00:00:00Z' }
}

const MODIFIED = file('src/app.ts')
const ADDED = file('src/new.ts', { status: 'added', deletions: 0, hunks: [{ oldStart: 1, oldLines: 0, newStart: 1, newLines: 1, lines: ['+new'] }] })
const DELETED = file('src/gone.ts', { status: 'deleted', additions: 0, hunks: [{ oldStart: 1, oldLines: 1, newStart: 1, newLines: 0, lines: ['-old'] }] })
const RENAMED = file('src/moved.ts', { status: 'renamed', previousPath: 'src/old.ts', additions: 0, deletions: 0, hunks: [] })
const BINARY = file('logo.png', { binary: true, hunks: [] })
const OVERSIZED = file('dump.log', { status: 'added', untracked: true, oversized: true, hunks: [] })

describe('nameStatus', () => {
  it('lists each file as git diff --name-status does, a rename naming its old path first', () => {
    expect(nameStatus([MODIFIED, ADDED, DELETED, RENAMED])).toBe('M\tsrc/app.ts\nA\tsrc/new.ts\nD\tsrc/gone.ts\nR\tsrc/old.ts\tsrc/moved.ts')
  })
})

describe('unifiedPatch', () => {
  it('writes modified, added, and deleted files in Git layout, an empty hunk range naming the line before it', () => {
    expect(unifiedPatch([MODIFIED, ADDED, DELETED])).toBe([
      'diff --git a/src/app.ts b/src/app.ts', '--- a/src/app.ts', '+++ b/src/app.ts', '@@ -1,1 +1,1 @@', '-old', '+new',
      'diff --git a/src/new.ts b/src/new.ts', '--- /dev/null', '+++ b/src/new.ts', '@@ -0,0 +1,1 @@', '+new',
      'diff --git a/src/gone.ts b/src/gone.ts', '--- a/src/gone.ts', '+++ /dev/null', '@@ -1,1 +0,0 @@', '-old',
      '',
    ].join('\n'))
  })

  it('names a rename\'s paths, and writes binary and oversized files without content', () => {
    const edited = file('src/edited.ts', { status: 'renamed', previousPath: 'src/draft.ts' })
    expect(unifiedPatch([RENAMED, edited, BINARY, OVERSIZED, file('empty.txt', { status: 'added', hunks: [] })])).toBe([
      'diff --git a/src/old.ts b/src/moved.ts', 'rename from src/old.ts', 'rename to src/moved.ts',
      'diff --git a/src/draft.ts b/src/edited.ts', 'rename from src/draft.ts', 'rename to src/edited.ts',
      '--- a/src/draft.ts', '+++ b/src/edited.ts', '@@ -1,1 +1,1 @@', '-old', '+new',
      'diff --git a/logo.png b/logo.png', 'Binary files a/logo.png and b/logo.png differ',
      'diff --git a/dump.log b/dump.log', '(content omitted: the untracked file exceeds the diff size limit)',
      'diff --git a/empty.txt b/empty.txt',
      '',
    ].join('\n'))
  })

  it('writes an added binary file against /dev/null', () => {
    expect(unifiedPatch([file('logo.png', { status: 'added', binary: true, hunks: [] })]))
      .toBe('diff --git a/logo.png b/logo.png\nBinary files /dev/null and b/logo.png differ\n')
  })
})

describe('truncateDiffForPrompt', () => {
  const small = 'diff --git a/a b/a\n+a\n'
  const large = `diff --git a/b b/b\n${Array.from({ length: 50 }, (_, index) => `+line ${index}`).join('\n')}\n`

  it('keeps a patch that fits, up to the exact budget', () => {
    const diff = small + large
    expect(truncateDiffForPrompt(diff, diff.length)).toBe(diff)
  })

  it('keeps a small file whole and clips a large one at a line end with a marker of what it left out', () => {
    const result = truncateDiffForPrompt(small + large, 200)
    expect(result.length).toBeLessThanOrEqual(200)
    expect(result.startsWith(small + 'diff --git a/b b/b\n+line 0\n')).toBe(true)
    const [, kept = '', omitted = ''] = /^([\s\S]*)\n\.\.\.\(diff truncated, (\d+) bytes omitted\)\n$/u.exec(result.slice(small.length)) ?? []
    expect(large.startsWith(`${kept}\n`)).toBe(true)
    expect(Number(omitted)).toBe(large.length - kept.length)
  })

  it('gives files an equal share, passing a short file\'s rest to the longer ones', () => {
    const other = large.replaceAll('a/b b/b', 'a/c b/c')
    const result = truncateDiffForPrompt(small + large + other, 300)
    expect(result.length).toBeLessThanOrEqual(300)
    const [first = '', second = '', third = ''] = result.split(/(?=diff --git )/u)
    expect(first).toBe(small)
    expect(Math.abs(second.length - third.length)).toBeLessThanOrEqual(1)
    expect(second.length).toBeGreaterThan(Math.floor((300 - small.length) / 2) - 8)
  })

  it('cuts a file without a line end in its kept half at the budget', () => {
    const line = `diff --git a/x b/x\n+${'x'.repeat(400)}\n`
    const result = truncateDiffForPrompt(line, 100)
    expect(result).toHaveLength(100)
    expect(result).toMatch(/^diff --git a\/x b\/x\n\+x+\n\.\.\.\(diff truncated, \d+ bytes omitted\)\n$/u)
  })

  it('writes only the start of the marker when the budget cannot hold it', () => {
    expect(truncateDiffForPrompt(large, 10)).toBe('\n...(diff ')
    expect(truncateDiffForPrompt(small + large, 1)).toBe('')
  })
})

describe('commitMessagePrompt', () => {
  it('asks for one commit message of the staged changes with Orca\'s rules', () => {
    expect(commitMessagePrompt({ branch: 'feature', scope: 'staged', files: [MODIFIED] }, 1_000)).toBe([
      'You are generating a single git commit message.',
      'Return only the commit message text. Do not include a preamble, quotes, or code fences.',
      '',
      'Rules:',
      '- First line: imperative mood, <= 72 chars, no trailing period.',
      '- Optional body: blank line, then short wrapped bullet points or prose explaining WHY.',
      '- Capture the primary user-visible or developer-visible change.',
      '- Use only the staged changes below as context.',
      '- Do not include "Co-authored-by" or other git trailers.',
      '',
      'Branch: feature',
      '',
      'Staged files:',
      'M\tsrc/app.ts',
      '',
      'Staged patch:',
      '```diff',
      'diff --git a/src/app.ts b/src/app.ts\n--- a/src/app.ts\n+++ b/src/app.ts\n@@ -1,1 +1,1 @@\n-old\n+new\n',
      '```',
    ].join('\n'))
  })

  it('labels uncommitted changes and a detached HEAD, and fits the patch to the budget', () => {
    const prompt = commitMessagePrompt({ branch: null, scope: 'uncommitted', files: [MODIFIED, ADDED] }, 60)
    expect(prompt).toContain('- Use only the uncommitted changes below as context.')
    expect(prompt).toContain('Branch: (detached)\n\nUncommitted files:\nM\tsrc/app.ts\nA\tsrc/new.ts\n\nUncommitted patch:\n```diff\n')
    expect(prompt).toContain('...(diff truncated, ')
  })

  it('truncates a file list over 6000 characters', () => {
    const files = Array.from({ length: 700 }, (_, index) => file(`src/file-${String(index).padStart(3, '0')}.ts`))
    const list = nameStatus(files)
    expect(commitMessagePrompt({ branch: 'b', scope: 'staged', files }, 10))
      .toContain(`${list.slice(0, 6_000)}\n\n[truncated: ${list.length - 6_000} characters omitted]\n\nStaged patch:`)
  })
})

describe('changeRequestPrompt', () => {
  it('asks for the fields of a GitHub pull request with Orca\'s rules, listing the commits newest first', () => {
    const prompt = changeRequestPrompt({
      branch: 'feature', base: 'origin/main', forge: 'github', commits: [commit('Add the parser'), commit('Use the parser')], files: [ADDED],
    }, 1_000)
    expect(prompt).toBe([
      'You are generating pull request details.',
      'Return ONLY compact JSON with this exact shape:',
      '{"base":"branch-name","title":"short title","body":"markdown description","draft":false}',
      '',
      'Rules:',
      '- Use the branch diff and commits below as source of truth.',
      '- Keep the base branch as the current base unless the diff clearly targets a different branch.',
      '- Title: concise, specific, no trailing period.',
      '- Body: start with `## Problem`, then `## Solution`, in simple ELI5 language before details.',
      '- Reuse equivalent existing sections instead of duplicating them.',
      '- No GitHub issue is linked; do not invent one.',
      '- Retain every heading, required section, and checklist from Current description; add Problem and Solution first when absent.',
      '- Include testing notes only when evidence exists.',
      '- Leave genuinely unknown template items as TODO or unchecked instead of deleting them.',
      '- draft: true only when the changes clearly look unfinished, WIP, or unsafe to review.',
      '- Do not include labels, reviewers, code fences, prose, or any keys beyond base/title/body/draft.',
      '',
      'Head branch: feature',
      'Current base: origin/main',
      'Current title: (empty)',
      'Current description: (empty)',
      'Current draft: false',
      'Linked GitHub issue: (none)',
      '',
      'Commits:',
      '- Use the parser',
      '- Add the parser',
      '',
      'Changed files:',
      'A\tsrc/new.ts',
      '',
      'Patch:',
      '```diff',
      'diff --git a/src/new.ts b/src/new.ts\n--- /dev/null\n+++ b/src/new.ts\n@@ -0,0 +1,1 @@\n+new\n',
      '```',
      '',
      'Final output requirement:',
      'Return compact JSON only with keys base, title, body, and draft. No prose or code fences.',
    ].join('\n'))
  })

  it.each([
    ['gitlab', 'GitLab'],
    ['gitea', 'hosted-review'],
    [null, 'hosted-review'],
  ])('names the %s code host as %s', (forge, label) => {
    const prompt = changeRequestPrompt({ branch: null, base: 'HEAD', forge, commits: [], files: [] }, 1_000)
    expect(prompt).toContain(`- No ${label} issue is linked; do not invent one.`)
    expect(prompt).toContain(`Head branch: (detached)\nCurrent base: HEAD\nCurrent title: (empty)\nCurrent description: (empty)\nCurrent draft: false\nLinked ${label} issue: (none)`)
    expect(prompt).toContain('Commits:\n(none)\n\nChanged files:\n(none)\n\nPatch:\n```diff\n\n```')
  })

  it('lists the newest 50 commits', () => {
    const commits = Array.from({ length: 60 }, (_, index) => commit(`Commit ${index}`))
    const prompt = changeRequestPrompt({ branch: 'b', base: 'origin/main', forge: 'github', commits, files: [] }, 1_000)
    const listed = prompt.slice(prompt.indexOf('Commits:\n') + 9, prompt.indexOf('\n\nChanged files:')).split('\n')
    expect(listed).toEqual(Array.from({ length: 50 }, (_, index) => `- Commit ${59 - index}`))
  })
})

describe('commitMessageOf', () => {
  it.each([
    ['Add the parser', 'Add the parser'],
    ['  Add the parser...  \n', 'Add the parser'],
    ['Add the parser.\r\n\r\n- Parse once\r\n- Cache the tree\r\n', 'Add the parser\n\n- Parse once\n- Cache the tree'],
    ['<think>The diff adds a parser.</think>\nAdd the parser', 'Add the parser'],
    ['◁think▷reasoning◁/think▷Add the parser', 'Add the parser'],
    ['```text\nAdd the parser\n\nWhy it matters.\n```', 'Add the parser\n\nWhy it matters.'],
    ['```\nAdd the parser\n```', 'Add the parser'],
    ['- Add the parser', 'Add the parser'],
    ['1. Add the parser', 'Add the parser'],
    ['• Add the parser', 'Add the parser'],
    ['<think>unfinished reasoning', '<think>unfinished reasoning'],
  ])('reads %j as %j', (reply, message) => {
    expect(commitMessageOf(reply)).toBe(message)
  })

  it.each(['', '  \n ', '...', '<think>only reasoning</think>', '```\n\n```'])('reads no message from %j', (reply) => {
    expect(commitMessageOf(reply)).toBeNull()
  })
})

describe('changeRequestFieldsOf', () => {
  it.each([
    ['{"base":"develop","title":"Add the parser.","body":"## Problem\\nSlow\\n\\n","draft":true}', { base: 'develop', title: 'Add the parser', body: '## Problem\nSlow', draft: true }],
    ['```json\n{"base":"main","title":"T","body":"B","draft":false}\n```', { base: 'main', title: 'T', body: 'B', draft: false }],
    ['<think>plan</think>Here it is: {"title":"T"} done', { base: 'origin/main', title: 'T', body: '', draft: false }],
    ['{"base":" ","title":" . ","body":7,"draft":"yes"}', { base: 'origin/main', title: 'Update project files', body: '', draft: false }],
    ['{}', { base: 'origin/main', title: 'Update project files', body: '', draft: false }],
  ])('reads %j', (reply, fields) => {
    expect(changeRequestFieldsOf(reply, 'origin/main')).toEqual(fields)
  })

  it.each(['', 'Add the parser', '{"title":', '[1]', 'null', '42', '```json\n"text"\n```'])('reads no fields from %j', (reply) => {
    expect(changeRequestFieldsOf(reply, 'origin/main')).toBeNull()
  })
})
