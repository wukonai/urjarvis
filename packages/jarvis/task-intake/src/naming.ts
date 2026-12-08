/**
 * Branch names and first messages for issues. The name follows Orca's `slugifyForWorkspaceName` and the issue fallback of
 * `getWorkspaceSeedName` in `src/shared/workspace/naming/workspace-name.ts` and `src/renderer/src/lib/workspace/creation/
 * new-workspace.ts`, and the `-2`, `-3` suffixes of `src/main/workspaces/creation/worktree-create-candidates.ts`
 * (commit 4db0a2f4, MIT, see `LICENSE-ORCA`).
 */

/** Suffixed names tried after the plain one, as Orca tries them. */
export const MAX_NAME_ATTEMPTS = 100

/** The issue title without a leading `Issue #12:`, `#12 -`, or a `(#12)` or `#12` reference. */
function titleSubject(title: string): string {
  return title
    .trim()
    .replace(/^(?:issue|pr|pull request|mr|merge request)\s*[#!]?\d+\s*[:-]\s*/i, '')
    .replace(/^#\d+\s*[:-]\s*/, '')
    .replace(/\([#!]?\d+\)/g, '')
    // Orca writes this step as `\b#\d+\b`, which misses a `#12` after a space.
    .replace(/(^|\s)#\d+\b/g, '$1')
    .trim()
}

/**
 * The lowercase slug Orca makes of a title: letters, digits, dots, underscores, and hyphens, at most 48 characters.
 * @param input - text to slug.
 * @returns the slug, empty when nothing of the text survives, such as a title in Chinese.
 */
export function slug(input: string): string {
  return input
    .replace(/[‘’]/g, '\'')
    .replace(/([\p{L}\p{N}])'(?=[\p{L}\p{N}])/gu, '$1')
    .trim()
    .toLowerCase()
    .replace(/[\\/]+/g, '-')
    .replace(/\s+/g, '-')
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/\.{2,}/g, '.')
    .replace(/^[.-]+|[.-]+$/g, '')
    .slice(0, 48)
    .replace(/[-._]+$/g, '')
}

/**
 * The branch names to try for an issue, in order: the slug of its title, or `issue-<number>` when the slug is empty,
 * after the prefix, then the same with `-2` up to `-100`.
 * @param issue - number and title of the issue.
 * @param prefix - text put before each name.
 * @returns the candidates.
 */
export function branchCandidates(issue: { readonly number: number; readonly title: string }, prefix: string): string[] {
  return suffixed(`${prefix}${slug(titleSubject(issue.title)) || `issue-${issue.number}`}`)
}

function suffixed(base: string): string[] {
  return Array.from({ length: MAX_NAME_ATTEMPTS }, (_, index) => index === 0 ? base : `${base}-${index + 1}`)
}

/** A Linear issue title without a leading copy of its identifier, as in `ENG-123: Fix login`. */
function linearSubject(issue: { readonly identifier: string; readonly title: string }): string {
  const title = issue.title.trim()
  const lead = title.slice(0, issue.identifier.length)
  if (lead.toUpperCase() !== issue.identifier.toUpperCase()) return title
  const rest = title.slice(issue.identifier.length)
  return /^(?:\s|[:-]|$)/.test(rest) ? rest.replace(/^\s*[:-]?\s*/, '') : title
}

/**
 * The Session title of a Linear issue, as Orca names a workspace for one: the identifier, then the title without a
 * leading copy of the identifier.
 * @param issue - identifier and title.
 * @returns the title, such as `ENG-123 Fix login`.
 */
export function linearSessionTitle(issue: { readonly identifier: string; readonly title: string }): string {
  const subject = linearSubject(issue)
  return subject === '' ? issue.identifier : `${issue.identifier} ${subject}`
}

/**
 * The branch names to try for a Linear issue, in order: Linear's branch name as it is, without the prefix, or, when
 * it has none, the slug of the identifier and the title after the prefix; then the same with `-2` up to `-100`.
 * @param issue - identifier, title, and Linear's branch name, null when it has none or Git refuses it.
 * @param prefix - text put before a generated name.
 * @returns the candidates.
 */
export function linearBranchCandidates(
  issue: { readonly identifier: string; readonly title: string; readonly branchName: string | null },
  prefix: string,
): string[] {
  return suffixed(issue.branchName ?? `${prefix}${slug(`${issue.identifier} ${linearSubject(issue)}`)}`)
}

/**
 * The first message of an issue's Session: the template with `{{artifact_url}}` replaced by the issue URL and `{{issue}}`
 * by its number, as Orca renders its issue command.
 * @param template - the configured template.
 * @param issue - number and URL of the issue.
 * @returns the message.
 */
export function renderPrompt(template: string, issue: { readonly number: number; readonly url: string }): string {
  return template.replace(/\{\{artifact_url\}\}/g, issue.url).replace(/\{\{issue\}\}/g, String(issue.number))
}

/**
 * The first message of a Linear issue's Session: the template with `{{identifier}}` replaced by the issue's identifier
 * and `{{artifact_url}}` by its URL.
 * @param template - the configured template.
 * @param issue - identifier and URL of the issue.
 * @returns the message.
 */
export function renderLinearPrompt(template: string, issue: { readonly identifier: string; readonly url: string }): string {
  return template.replace(/\{\{identifier\}\}/g, issue.identifier).replace(/\{\{artifact_url\}\}/g, issue.url)
}
