/** The GitHub search arguments of the task intake and its readers of GitHub replies. */

import { describe, expect, it } from 'vitest'
import { issueReply, issuesOf, searchArgs } from '../src/github.ts'

const raw = { number: 1, title: 'T', html_url: 'https://github.com/a/b/issues/1', updated_at: '2026-12-01T00:00:00Z' }

describe('searchArgs', () => {
  it('searches open issues, newest first, optionally only those assigned to the user', () => {
    expect(searchArgs({ owner: 'a', name: 'b' }, 'open', 5)).toEqual([
      '-X', 'GET', 'search/issues', '-f', 'q=repo:a/b is:issue is:open', '-f', 'sort=created', '-f', 'order=desc', '-F', 'per_page=5',
    ])
    expect(searchArgs({ owner: 'a', name: 'b' }, 'assigned', 5)[4]).toBe('q=repo:a/b is:issue is:open assignee:@me')
  })
})

describe('issuesOf', () => {
  it('reads an issue without optional fields', () => {
    expect(issuesOf(JSON.stringify({ total_count: 1, items: [raw] }))).toEqual({
      issues: [{ number: 1, title: 'T', url: raw.html_url, author: null, labels: [], assignees: [], updatedAt: raw.updated_at }],
      total: 1,
    })
    expect(issuesOf(JSON.stringify({ total_count: 1, items: [{ ...raw, assignees: null }] }))?.issues[0]?.assignees).toEqual([])
  })

  it.each(['not json', '{}', JSON.stringify({ total_count: 1, items: [{ ...raw, number: 0 }] })])('refuses %j', (text) => {
    expect(issuesOf(text)).toBeUndefined()
  })
})

describe('issueReply', () => {
  it('reads an issue, names a pull request, and refuses anything else', () => {
    expect(issueReply(JSON.stringify(raw))).toMatchObject({ number: 1, title: 'T' })
    expect(issueReply(JSON.stringify({ ...raw, pull_request: { url: 'x' } }))).toBe('pull-request')
    expect(issueReply('[]')).toBeUndefined()
  })
})
