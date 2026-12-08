/**
 * Prompts that ask a model to draft a commit message or the fields of a new change request, the patch text they quote,
 * and the readers of the model's reply. The text follows Orca's `src/shared/source-control/ai/generation/`
 * `commit-message-generation.ts`, `pull-request-generation.ts`, `commit-message-prompt.ts` (patch truncation), and
 * `commit-message-agent-output.ts` (reply cleanup) at commit 4db0a2f4 (MIT, Copyright (c) 2026 Lovecast Inc., see
 * LICENSE-ORCA), with forge's diff files in place of Git's output.
 */

import type { ForgeCommit } from '@deepseek-ai/dsh-experimental-forge'
import type { ForgeDiffFile, ForgeDiffStatus } from '@deepseek-ai/dsh-experimental-client-ui-forge'
import type { ChangeRequestFields, CommitDraftScope } from './types.ts'

/** What the commit message prompt describes. */
export interface CommitDraftContext {
  /** Checked-out branch, or null when HEAD is detached. */
  readonly branch: string | null
  /** Which changes the commit takes. */
  readonly scope: CommitDraftScope
  /** The changed files. */
  readonly files: readonly ForgeDiffFile[]
}

/** What the change request prompt describes. */
export interface ChangeRequestDraftContext {
  /** Checked-out branch, or null when HEAD is detached. */
  readonly branch: string | null
  /** Ref the branch forks from, such as `origin/main`. */
  readonly base: string
  /** Code host forge id of the checkout's repository, such as `github`, or null when no provider serves it. */
  readonly forge: string | null
  /** The branch's commits, oldest first. */
  readonly commits: readonly ForgeCommit[]
  /** The files the commits change. */
  readonly files: readonly ForgeDiffFile[]
}

const STATUS_LETTERS = { added: 'A', deleted: 'D', modified: 'M', renamed: 'R' } as const satisfies Record<ForgeDiffStatus, string>

/** Code host names the change request prompt uses, by forge id; other hosts use `hosted-review`. */
const PROVIDER_LABELS: Readonly<Record<string, string>> = { github: 'GitHub', gitlab: 'GitLab' }

/** Most commits the change request prompt lists, newest first, as Orca's `git log --max-count=50`. */
const MAX_LISTED_COMMITS = 50

/**
 * List changed files as `git diff --name-status` does, without rename scores.
 * @param files - the changed files.
 * @returns one `<letter>\t<path>` line per file; a rename names the old path first.
 */
export function nameStatus(files: readonly ForgeDiffFile[]): string {
  return files.map(file => [STATUS_LETTERS[file.status], ...file.previousPath === null ? [] : [file.previousPath], file.path].join('\t'))
    .join('\n')
}

/** A hunk range as Git prints it: a range that covers no line names the line before it, where the panel's names the line after. */
function hunkRange(start: number, lines: number): string {
  return `${lines === 0 ? start - 1 : start},${lines}`
}

/**
 * Write changed files as a unified patch in Git's layout. A binary file gets Git's `Binary files … differ` line; an
 * untracked file over the panel's diff limit gets a line saying its content is left out.
 * @param files - the changed files with their hunks.
 * @returns the patch, each file starting with `diff --git`.
 */
export function unifiedPatch(files: readonly ForgeDiffFile[]): string {
  return files.map((file) => {
    const before = file.previousPath ?? file.path
    const oldName = file.status === 'added' ? '/dev/null' : `a/${before}`
    const newName = file.status === 'deleted' ? '/dev/null' : `b/${file.path}`
    const lines = [`diff --git a/${before} b/${file.path}`]
    if (file.status === 'renamed') lines.push(`rename from ${before}`, `rename to ${file.path}`)
    if (file.binary) lines.push(`Binary files ${oldName} and ${newName} differ`)
    else if (file.oversized) lines.push('(content omitted: the untracked file exceeds the diff size limit)')
    else if (file.hunks.length > 0) lines.push(`--- ${oldName}`, `+++ ${newName}`)
    for (const hunk of file.hunks) {
      lines.push(`@@ -${hunkRange(hunk.oldStart, hunk.oldLines)} +${hunkRange(hunk.newStart, hunk.newLines)} @@`, ...hunk.lines)
    }
    return `${lines.join('\n')}\n`
  }).join('')
}

function limitSection(value: string, maxChars: number): string {
  if (value.length <= maxChars) return value
  return `${value.slice(0, maxChars)}\n\n[truncated: ${value.length - maxChars} characters omitted]`
}

/** Split at `diff --git` headers, keeping each boundary newline with the section before it. */
function fileSections(diff: string): string[] {
  const sections: string[] = []
  let start = 0
  for (let next = diff.indexOf('\ndiff --git '); next !== -1; next = diff.indexOf('\ndiff --git ', start)) {
    sections.push(diff.slice(start, next + 1))
    start = next + 1
  }
  sections.push(diff.slice(start))
  return sections
}

/** Clip to a UTF-16 budget at a line end unless that drops most of it, ending with an omission marker. */
function clipSection(section: string, limit: number): string {
  if (section.length <= limit) return section
  const markerFor = (omitted: number): string => `\n...(diff truncated, ${omitted} bytes omitted)\n`
  if (markerFor(section.length).length >= limit) return markerFor(section.length).slice(0, limit)
  const target = limit - markerFor(section.length).length
  const lineBreak = section.lastIndexOf('\n', target)
  const cut = lineBreak > target / 2 ? lineBreak : target
  const marker = markerFor(section.length - cut)
  return `${section.slice(0, Math.min(cut, limit - marker.length))}${marker}`
}

/** A file section of a patch and the UTF-16 budget it is granted. */
interface Share {
  readonly section: string
  granted: number
}

/** Grant each section an equal share of the budget, passing what a short section leaves to the longer ones. */
function grantShares(shares: readonly Share[], budget: number): void {
  let active = shares
  let remaining = budget
  while (active.length > 0 && Math.floor(remaining / active.length) > 0) {
    const share = Math.floor(remaining / active.length)
    for (const entry of active) {
      const granted = Math.min(entry.section.length, entry.granted + share)
      remaining -= granted - entry.granted
      entry.granted = granted
    }
    active = active.filter(entry => entry.granted < entry.section.length)
  }
}

/**
 * Fit a patch to a UTF-16 budget: each file gets a fair share, so one large file does not crowd out the others, and each
 * clipped file ends at a line with a marker of what it left out.
 * @param diff - the patch.
 * @param budget - most UTF-16 code units of the result.
 * @returns the patch, unchanged when it fits.
 */
export function truncateDiffForPrompt(diff: string, budget: number): string {
  if (diff.length <= budget) return diff
  const shares = fileSections(diff).map((section): Share => ({ section, granted: 0 }))
  grantShares(shares, budget)
  return shares.map(({ section, granted }) => clipSection(section, granted)).join('')
}

/**
 * The prompt that asks for one commit message of the changes a commit takes.
 * @param context - the branch, the scope, and the changed files.
 * @param diffChars - most UTF-16 code units of the patch the prompt quotes.
 * @returns the prompt.
 */
export function commitMessagePrompt(context: CommitDraftContext, diffChars: number): string {
  const label = context.scope === 'staged' ? 'Staged' : 'Uncommitted'
  return [
    'You are generating a single git commit message.',
    'Return only the commit message text. Do not include a preamble, quotes, or code fences.',
    '',
    'Rules:',
    '- First line: imperative mood, <= 72 chars, no trailing period.',
    '- Optional body: blank line, then short wrapped bullet points or prose explaining WHY.',
    '- Capture the primary user-visible or developer-visible change.',
    `- Use only the ${context.scope} changes below as context.`,
    '- Do not include "Co-authored-by" or other git trailers.',
    '',
    `Branch: ${context.branch ?? '(detached)'}`,
    '',
    `${label} files:`,
    limitSection(nameStatus(context.files), 6_000),
    '',
    `${label} patch:`,
    '```diff',
    truncateDiffForPrompt(unifiedPatch(context.files), diffChars),
    '```',
  ].join('\n')
}

/**
 * The prompt that asks for the base, title, description, and draft state of a new change request for the branch.
 * @param context - the branch, its base, the code host, the commits, and the changed files.
 * @param diffChars - most UTF-16 code units of the patch the prompt quotes.
 * @returns the prompt.
 */
export function changeRequestPrompt(context: ChangeRequestDraftContext, diffChars: number): string {
  const provider = (context.forge === null ? undefined : PROVIDER_LABELS[context.forge]) ?? 'hosted-review'
  const commits = context.commits.toReversed().slice(0, MAX_LISTED_COMMITS).map(commit => `- ${commit.title}`).join('\n')
  return [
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
    `- No ${provider} issue is linked; do not invent one.`,
    '- Retain every heading, required section, and checklist from Current description; add Problem and Solution first when absent.',
    '- Include testing notes only when evidence exists.',
    '- Leave genuinely unknown template items as TODO or unchecked instead of deleting them.',
    '- draft: true only when the changes clearly look unfinished, WIP, or unsafe to review.',
    '- Do not include labels, reviewers, code fences, prose, or any keys beyond base/title/body/draft.',
    '',
    `Head branch: ${context.branch ?? '(detached)'}`,
    `Current base: ${context.base}`,
    'Current title: (empty)',
    'Current description: (empty)',
    'Current draft: false',
    `Linked ${provider} issue: (none)`,
    '',
    'Commits:',
    limitSection(commits || '(none)', 8_000),
    '',
    'Changed files:',
    limitSection(nameStatus(context.files) || '(none)', 8_000),
    '',
    'Patch:',
    '```diff',
    truncateDiffForPrompt(unifiedPatch(context.files), diffChars),
    '```',
    '',
    'Final output requirement:',
    'Return compact JSON only with keys base, title, body, and draft. No prose or code fences.',
  ].join('\n')
}

/** Reasoning a model can print before its answer, which the reply readers drop. */
const REASONING_TAGS = [['<think>', '</think>'], ['◁think▷', '◁/think▷']] as const

function withoutReasoning(text: string): string {
  for (const [open, close] of REASONING_TAGS) {
    if (!text.startsWith(open)) continue
    const end = text.indexOf(close, open.length)
    return end === -1 ? text : text.slice(end + close.length).trim()
  }
  return text
}

/**
 * Read a commit message from the model's reply: drop leading reasoning, an enclosing code fence, and a leading list
 * marker, then take the first line as the subject without trailing periods.
 * @param reply - the model's text.
 * @returns the subject and body joined by a blank line, or null when no subject remains.
 */
export function commitMessageOf(reply: string): string | null {
  let text = withoutReasoning(reply.replaceAll('\r\n', '\n').trim())
  text = /^```[\w.+-]*\n([\s\S]*)\n```$/u.exec(text)?.[1]?.trim() ?? text
  text = text.replace(/^(?:[-*•●]\s+|\d+[.)]\s+)/u, '').trim()
  const newline = text.indexOf('\n')
  const subject = (newline === -1 ? text : text.slice(0, newline)).trim().replace(/[.]+$/u, '').trimEnd()
  if (subject === '') return null
  const body = newline === -1 ? '' : text.slice(newline + 1).trim()
  return body === '' ? subject : `${subject}\n\n${body}`
}

/** The text between the first `{` and the last `}` of a reply, inside its code fence when the whole reply is one. */
function jsonText(reply: string): string {
  const text = /^```(?:json)?\r?\n([\s\S]*?)\r?\n```$/iu.exec(reply)?.[1]?.trim() ?? reply
  const start = text.indexOf('{')
  const end = text.lastIndexOf('}')
  return start !== -1 && end > start ? text.slice(start, end + 1) : text
}

/**
 * Read the change request fields from the model's JSON reply. A missing or mistyped field takes the prompt's current
 * value: the base, an empty description, and not a draft; a title that is missing or blank becomes
 * `Update project files`.
 * @param reply - the model's text.
 * @param base - the base the prompt named.
 * @returns the fields, or null when the reply holds no JSON object.
 */
export function changeRequestFieldsOf(reply: string, base: string): ChangeRequestFields | null {
  let parsed: unknown
  try {
    parsed = JSON.parse(jsonText(withoutReasoning(reply.trim())))
  } catch {
    return null // A reply that is not JSON has no fields to read; the caller reports the failure.
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return null
  const record = parsed as Readonly<Record<string, unknown>>
  const title = typeof record.title === 'string' ? record.title.trim().replace(/[.]+$/u, '') : ''
  return {
    base: (typeof record.base === 'string' ? record.base.trim() : '') || base,
    title: title || 'Update project files',
    body: typeof record.body === 'string' ? record.body.trimEnd() : '',
    draft: typeof record.draft === 'boolean' ? record.draft : false,
  }
}
