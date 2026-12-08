/**
 * Linear's GraphQL API as the task intake reads it: the queries, the reply readers, and one bounded request with a
 * personal API key. The fields follow Orca's `linear-issue-query-documents.ts` and `issue-context-graphql.ts`
 * (commit 4db0a2f4, MIT, see `LICENSE-ORCA`).
 */

import z from 'zod'
import type { IssueFilter, LinearIssue, LinearIssueList, LinearOrganization } from './types.ts'

const ISSUE_FIELDS = 'id identifier title url branchName updatedAt state { name type } assignee { displayName } labels(first: 50) { nodes { name } }'
const ORGANIZATION_FIELDS = 'organization { name urlKey }'

/** The organization of the API key. */
export const VIEWER_QUERY = `query UrjarvisLinearViewer { viewer { ${ORGANIZATION_FIELDS} } }`

/** Issues of the organization, most recently updated first. */
export const ISSUES_QUERY = `query UrjarvisLinearIssues($first: Int!, $filter: IssueFilter) {
  viewer { ${ORGANIZATION_FIELDS} }
  issues(first: $first, filter: $filter, orderBy: updatedAt) { nodes { ${ISSUE_FIELDS} } pageInfo { hasNextPage } }
}`

/** Issues assigned to the key's user, most recently updated first. */
export const ASSIGNED_QUERY = `query UrjarvisLinearAssignedIssues($first: Int!, $filter: IssueFilter) {
  viewer { ${ORGANIZATION_FIELDS} assignedIssues(first: $first, filter: $filter, orderBy: updatedAt) { nodes { ${ISSUE_FIELDS} } pageInfo { hasNextPage } } }
}`

/** One issue by its ID or identifier. */
export const ISSUE_QUERY = `query UrjarvisLinearIssue($id: String!) { issue(id: $id) { ${ISSUE_FIELDS} } }`

/** Issues that are not completed or canceled, as Orca's open filter keeps them. */
export const OPEN_FILTER = { state: { type: { nin: ['completed', 'canceled'] } } }

const organizationSchema = z.object({ name: z.string(), urlKey: z.string() })

const issueSchema = z.object({
  id: z.string(),
  identifier: z.string(),
  title: z.string(),
  url: z.string(),
  branchName: z.string().nullable().optional(),
  updatedAt: z.string(),
  state: z.object({ name: z.string() }).nullable().optional(),
  assignee: z.object({ displayName: z.string() }).nullable().optional(),
  labels: z.object({ nodes: z.array(z.object({ name: z.string() })) }).nullable().optional(),
})

const connectionSchema = z.object({ nodes: z.array(issueSchema), pageInfo: z.object({ hasNextPage: z.boolean() }) })

const viewerReplySchema = z.object({ viewer: z.object({ organization: organizationSchema }) })
const issuesReplySchema = z.object({ viewer: z.object({ organization: organizationSchema }), issues: connectionSchema })
const assignedReplySchema = z.object({ viewer: z.object({ organization: organizationSchema, assignedIssues: connectionSchema }) })
const issueReplySchema = z.object({ issue: issueSchema.nullable() })

/** An issue as a start reads it: the list fields and Linear's branch name. */
export interface LinearIssueDetail extends LinearIssue {
  /** Branch name Linear suggests for the issue, or null when it has none. */
  readonly branchName: string | null
}

function organizationOf(raw: z.infer<typeof organizationSchema>): LinearOrganization {
  return { name: raw.name, urlKey: raw.urlKey, url: `https://linear.app/${raw.urlKey}` }
}

function issueOf(raw: z.infer<typeof issueSchema>): LinearIssueDetail {
  return {
    id: raw.id,
    identifier: raw.identifier,
    title: raw.title,
    url: raw.url,
    state: raw.state?.name ?? '',
    assignee: raw.assignee?.displayName ?? null,
    labels: raw.labels?.nodes.map(label => label.name) ?? [],
    updatedAt: raw.updatedAt,
    branchName: raw.branchName?.trim() || null,
  }
}

function listIssue({ branchName: _branchName, ...issue }: LinearIssueDetail): LinearIssue {
  return issue
}

/**
 * The query and variables that list issues.
 * @param filter - every open issue of the organization, or only those assigned to the key's user.
 * @param limit - issues to return.
 * @returns the request.
 */
export function listRequest(filter: IssueFilter, limit: number): LinearRequest {
  return { query: filter === 'assigned' ? ASSIGNED_QUERY : ISSUES_QUERY, variables: { first: limit, filter: OPEN_FILTER } }
}

/**
 * Read a list reply.
 * @param filter - the filter the request used.
 * @param data - the reply's `data`.
 * @returns the list, or undefined when the reply has other fields.
 */
export function listOf(filter: IssueFilter, data: unknown): LinearIssueList | undefined {
  if (filter === 'assigned') {
    const parsed = assignedReplySchema.safeParse(data)
    return parsed.success ? listOfConnection(parsed.data.viewer.organization, parsed.data.viewer.assignedIssues) : undefined
  }
  const parsed = issuesReplySchema.safeParse(data)
  return parsed.success ? listOfConnection(parsed.data.viewer.organization, parsed.data.issues) : undefined
}

function listOfConnection(organization: z.infer<typeof organizationSchema>, connection: z.infer<typeof connectionSchema>): LinearIssueList {
  const issues = connection.nodes.map(node => listIssue(issueOf(node)))
  return { organization: organizationOf(organization), issues, more: connection.pageInfo.hasNextPage }
}

/**
 * Read a viewer reply.
 * @param data - the reply's `data`.
 * @returns the organization, or undefined when the reply has other fields.
 */
export function organizationOfReply(data: unknown): LinearOrganization | undefined {
  const parsed = viewerReplySchema.safeParse(data)
  return parsed.success ? organizationOf(parsed.data.viewer.organization) : undefined
}

/**
 * Read an issue reply.
 * @param data - the reply's `data`.
 * @returns the issue, null when Linear has no issue with the ID, or undefined when the reply has other fields.
 */
export function issueOfReply(data: unknown): LinearIssueDetail | null | undefined {
  const parsed = issueReplySchema.safeParse(data)
  if (!parsed.success) return undefined
  return parsed.data.issue === null ? null : issueOf(parsed.data.issue)
}

/** One GraphQL request. */
export interface LinearRequest {
  /** Query document. */
  readonly query: string
  /** Variables. */
  readonly variables: Readonly<Record<string, unknown>>
}

/** Where and how one request runs. */
export interface LinearTarget {
  /** GraphQL endpoint. */
  readonly url: string
  /** Personal API key, sent as Linear expects it: the bare key in `Authorization`. */
  readonly apiKey: string
  /** Deadline in milliseconds. */
  readonly timeoutMs: number
  /** Largest reply in bytes. */
  readonly maxReplyBytes: number
  /** Request cancellation. */
  readonly signal: AbortSignal
}

/** How one request ended. */
export type LinearResult =
  | { readonly kind: 'ok'; readonly data: unknown }
  /** Linear refused the API key. */
  | { readonly kind: 'unauthorized'; readonly reason: string }
  /** The request failed, timed out, answered too much, or answered with errors. */
  | { readonly kind: 'failed'; readonly reason: string }

const errorsSchema = z.object({
  data: z.unknown().optional(),
  errors: z.array(z.object({
    message: z.string(),
    extensions: z.looseObject({ code: z.string().optional(), type: z.string().optional() }).optional(),
  })).optional(),
})

function authenticationError(error: NonNullable<z.infer<typeof errorsSchema>['errors']>[number]): boolean {
  return [error.extensions?.code, error.extensions?.type].some(value => value?.toLowerCase().includes('authentication') === true)
}

/**
 * Send one GraphQL request.
 * @param target - endpoint, key, and limits.
 * @param request - query and variables.
 * @returns the reply's data, or why there is none.
 * @throws `target.signal.reason` when the request is cancelled.
 */
export async function linearRequest(target: LinearTarget, request: LinearRequest): Promise<LinearResult> {
  const deadline = AbortSignal.timeout(target.timeoutMs)
  let text: string
  let status: number
  try {
    const response = await fetch(target.url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': target.apiKey },
      body: JSON.stringify(request),
      signal: AbortSignal.any([target.signal, deadline]),
    })
    status = response.status
    text = await readBounded(response, target.maxReplyBytes)
  } catch (error) {
    target.signal.throwIfAborted()
    if (deadline.aborted) return { kind: 'failed', reason: `Linear did not answer within ${target.timeoutMs} ms` }
    // fetch and the bounded read reject only with Error instances.
    return { kind: 'failed', reason: (error as Error).message }
  }
  if (status === 401 || status === 403) return { kind: 'unauthorized', reason: `Linear answered HTTP ${status}` }
  let json: unknown
  try {
    json = JSON.parse(text)
  } catch (error) {
    return { kind: 'failed', reason: `Linear answered HTTP ${status} without JSON: ${(error as Error).message}` }
  }
  const parsed = errorsSchema.safeParse(json)
  if (!parsed.success) return { kind: 'failed', reason: `Linear answered HTTP ${status} without a GraphQL reply` }
  const errors = parsed.data.errors ?? []
  if (errors.some(authenticationError)) return { kind: 'unauthorized', reason: errors.map(error => error.message).join('; ') }
  if (errors.length > 0) return { kind: 'failed', reason: errors.map(error => error.message).join('; ') }
  if (status < 200 || status >= 300) return { kind: 'failed', reason: `Linear answered HTTP ${status}` }
  return { kind: 'ok', data: parsed.data.data }
}

async function readBounded(response: Response, maxBytes: number): Promise<string> {
  /* v8 ignore next -- fetch exposes a body stream on every reply to a POST; the null guard is defensive. */
  if (response.body === null) return ''
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      total += value.byteLength
      if (total > maxBytes) throw new Error(`Linear answered with more than ${maxBytes} bytes`)
      chunks.push(value)
    }
  } finally {
    /* v8 ignore next 4 -- cancel() after a drained or abandoned read settles without rejecting; unobserved cleanup. */
    await reader.cancel().catch((error: unknown) => {
      // Cancelling after a drained or abandoned read is cleanup; the reply is already decided.
      void error
    })
  }
  return new TextDecoder().decode(Buffer.concat(chunks))
}
