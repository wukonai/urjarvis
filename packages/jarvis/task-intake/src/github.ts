/** The GitHub REST requests of the task intake and the readers of their replies. */

import z from 'zod'
import type { IssueFilter, TaskIssue } from './types.ts'

/** The fields of an issue the task intake reads from search results and the issue endpoint. */
const issueSchema = z.object({
  number: z.number().int().positive(),
  title: z.string(),
  html_url: z.string(),
  user: z.object({ login: z.string() }).nullable().optional(),
  labels: z.array(z.union([z.string(), z.object({ name: z.string() })])).optional(),
  assignees: z.array(z.object({ login: z.string() })).nullable().optional(),
  updated_at: z.string(),
  pull_request: z.unknown().optional(),
})

const searchSchema = z.object({ total_count: z.number(), items: z.array(issueSchema) })

type RawIssue = z.infer<typeof issueSchema>

/**
 * The `gh api` arguments that search a repository's open issues, newest first, as Orca's task page searches them.
 * @param repository - owner and name.
 * @param filter - every open issue, or only those assigned to the signed-in user.
 * @param limit - issues to return, at most 100.
 * @returns the arguments after `gh api --hostname <host>`.
 */
export function searchArgs(repository: { readonly owner: string; readonly name: string }, filter: IssueFilter, limit: number): string[] {
  const query = `repo:${repository.owner}/${repository.name} is:issue is:open${filter === 'assigned' ? ' assignee:@me' : ''}`
  return ['-X', 'GET', 'search/issues', '-f', `q=${query}`, '-f', 'sort=created', '-f', 'order=desc', '-F', `per_page=${limit}`]
}

function issueOf(raw: RawIssue): TaskIssue {
  return {
    number: raw.number,
    title: raw.title,
    url: raw.html_url,
    author: raw.user?.login ?? null,
    labels: (raw.labels ?? []).map(label => typeof label === 'string' ? label : label.name),
    assignees: (raw.assignees ?? []).map(assignee => assignee.login),
    updatedAt: raw.updated_at,
  }
}

/**
 * Read a search reply, leaving out pull requests.
 * @param text - the JSON reply.
 * @returns the issues and whether the host holds more matches, or undefined when the reply is not a search result.
 */
export function issuesOf(text: string): { readonly issues: TaskIssue[]; readonly total: number } | undefined {
  const parsed = searchSchema.safeParse(parseJson(text))
  if (!parsed.success) return undefined
  return { issues: parsed.data.items.filter(item => item.pull_request === undefined).map(issueOf), total: parsed.data.total_count }
}

/**
 * Read the reply of the issue endpoint.
 * @param text - the JSON reply.
 * @returns the issue, `pull-request` when the number names a pull request, or undefined when the reply is not an issue.
 */
export function issueReply(text: string): TaskIssue | 'pull-request' | undefined {
  const parsed = issueSchema.safeParse(parseJson(text))
  if (!parsed.success) return undefined
  return parsed.data.pull_request === undefined ? issueOf(parsed.data) : 'pull-request'
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch (error) {
    // A reply that is not JSON is not a reply the readers accept; the caller reports it.
    void error
    return undefined
  }
}
