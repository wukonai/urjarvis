/** Branch names and first messages for issues, as Orca makes them. */

import { describe, expect, it } from 'vitest'
import {
  branchCandidates, linearBranchCandidates, linearSessionTitle, MAX_NAME_ATTEMPTS, renderLinearPrompt, renderPrompt, slug,
} from '../src/naming.ts'

describe('slug', () => {
  it.each([
    ['Fix the login page', 'fix-the-login-page'],
    ['Don’t crash on “quotes”', 'dont-crash-on-quotes'],
    ['src/app\\main: tidy', 'src-app-main-tidy'],
    ['..Release v1..2--rc..', 'release-v1.2-rc'],
    ['修复登录', ''],
    ['A'.repeat(60), 'a'.repeat(48)],
    [`${'b'.repeat(47)}-tail`, 'b'.repeat(47)],
  ])('makes %j into %j', (input, expected) => {
    expect(slug(input)).toBe(expected)
  })
})

describe('branchCandidates', () => {
  it.each([
    ['Issue #12: Fix login', 'fix-login'],
    ['#12 - Fix login', 'fix-login'],
    ['Fix login (#12)', 'fix-login'],
    ['Fix login, see #12', 'fix-login-see'],
    ['PR !12 - Fix login', 'fix-login'],
    ['修复登录', 'issue-12'],
  ])('names issue 12 titled %j after its subject', (title, first) => {
    expect(branchCandidates({ number: 12, title }, '')[0]).toBe(first)
  })

  it('tries the prefixed name, then suffixes up to the attempt limit', () => {
    const names = branchCandidates({ number: 3, title: 'Tidy' }, 'me/')
    expect(names).toHaveLength(MAX_NAME_ATTEMPTS)
    expect(names.slice(0, 3)).toEqual(['me/tidy', 'me/tidy-2', 'me/tidy-3'])
    expect(names.at(-1)).toBe('me/tidy-100')
  })
})

describe('renderPrompt', () => {
  it('replaces every URL and number placeholder', () => {
    expect(renderPrompt('Complete {{artifact_url}} ({{issue}}); see {{artifact_url}}', { number: 4, url: 'https://x/4' }))
      .toBe('Complete https://x/4 (4); see https://x/4')
  })
})

describe('linearSessionTitle', () => {
  it.each([
    ['Fix login', 'ENG-12 Fix login'],
    ['ENG-12: Fix login', 'ENG-12 Fix login'],
    ['eng-12 - Fix login', 'ENG-12 Fix login'],
    ['ENG-12', 'ENG-12'],
    ['ENG-123 is another issue', 'ENG-12 ENG-123 is another issue'],
    ['  ', 'ENG-12'],
  ])('names %j as %j', (title, expected) => {
    expect(linearSessionTitle({ identifier: 'ENG-12', title })).toBe(expected)
  })
})

describe('linearBranchCandidates', () => {
  it('keeps Linear\'s branch name as it is, without the prefix', () => {
    const names = linearBranchCandidates({ identifier: 'ENG-12', title: 'Fix login', branchName: 'Octo/ENG-12_fix' }, 'me/')
    expect(names.slice(0, 2)).toEqual(['Octo/ENG-12_fix', 'Octo/ENG-12_fix-2'])
    expect(names).toHaveLength(MAX_NAME_ATTEMPTS)
  })

  it('names the branch after the identifier and title without repeating the identifier', () => {
    expect(linearBranchCandidates({ identifier: 'ENG-12', title: 'ENG-12: Fix login', branchName: null }, 'me/')[0]).toBe('me/eng-12-fix-login')
  })
})

describe('renderLinearPrompt', () => {
  it('replaces every identifier and URL placeholder', () => {
    expect(renderLinearPrompt('Linked Linear issue: {{identifier}}\n{{artifact_url}} ({{identifier}})', { identifier: 'ENG-1', url: 'https://l/1' }))
      .toBe('Linked Linear issue: ENG-1\nhttps://l/1 (ENG-1)')
  })
})
