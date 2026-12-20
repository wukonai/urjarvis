/**
 * The URJARVIS bundle over dsh-base, dsh-web-app and the forge bundle, composed in the order the desktop
 * profile lists them (apps/desktop/src/jarvis-brand.ts `bundles`).
 */
import { fileURLToPath } from 'node:url'
import { runInNewContext } from 'node:vm'
import { applyEntryPatches } from '@deepseek-ai/cordis-plugin-include'
import { loadOverlayPatches } from '@deepseek-ai/dsh-app-boot'
import { describe, expect, it } from 'vitest'

interface Row {
  id?: string
  name?: string
  disabled?: boolean
  group?: boolean
  config?: unknown
}

function patch(label: string, relative: string) {
  return loadOverlayPatches(label, fileURLToPath(new URL(relative, import.meta.url)))
}

function composed(includeJarvis = true): Row[] {
  const patches = [
    ...patch('dsh-base', '../../../bundle/base/cordis.patch.yml'),
    ...patch('dsh-web-app', '../../../bundle/web-app/cordis.patch.yml'),
    ...patch('dsh-experimental-forge-bundle', '../../../experimental/forge-bundle/cordis.patch.yml'),
    ...includeJarvis ? patch('dsh-jarvis-bundle', '../cordis.patch.yml') : [],
  ]
  const rows: Row[] = []
  const collect = (list: readonly Row[]): void => {
    for (const row of list) {
      rows.push(row)
      if (row.group === true && Array.isArray(row.config)) collect(row.config as Row[])
    }
  }
  collect(applyEntryPatches([], patches, (message: string) => { throw new Error(`patch did not apply: ${message}`) }).data as Row[])
  return rows
}

function row(rows: readonly Row[], id: string): Row {
  const matches = rows.filter(candidate => candidate.id === id)
  expect(matches, id).toHaveLength(1)
  return matches[0]!
}

describe('@urjarvis/dsh-jarvis-bundle', () => {
  it('swaps the official brand for the URJARVIS brand', () => {
    const rows = composed()
    expect(row(rows, 'ui-brand-official').disabled).toBe(true)
    expect(row(rows, 'ui-brand-jarvis').name).toBe('@urjarvis/dsh-client-ui-brand-jarvis')
    expect(row(rows, 'ui-brand-jarvis').disabled).not.toBe(true)
  })

  it('replaces the Harness identity with the URJARVIS service and the selected model', () => {
    const system = row(composed(), 'system-prompt')
    expect(system.disabled).not.toBe(true)
    expect(system.config).toMatchObject({ includeHarnessIdentity: false })
    const personaPrefix: unknown = typeof system.config === 'object' && system.config !== null && 'personaPrefix' in system.config
      ? system.config.personaPrefix
      : undefined
    expect(personaPrefix).toMatch(/贾维斯智能体.*\{\{model\}\}/u)
    expect(row(composed(false), 'system-prompt').config).not.toHaveProperty('includeHarnessIdentity', false)
  })

  it('hides the run trajectory view', () => {
    expect(row(composed(), 'ui-trajectory').disabled).toBe(true)
  })

  it('sends nothing to DeepSeek telemetry', () => {
    const rows = composed()
    for (const id of ['session-telemetry-otel', 'desktop-product-telemetry', 'product-analytics']) {
      expect(row(rows, id).disabled, id).toBe(true)
    }
  })

  it('enables generic parallel BYOK model settings, edition-locked Cloud, and workflow tools while disabling every built-in DeepSeek surface', () => {
    const rows = composed()
    for (const id of [
      'deepseek-account', 'deepseek-auth', 'llm-deepseek-account', 'llm-deepseek',
      'deepseek-llm-api-extensions', 'plugin-package-inventory-deepseek',
      'session-log-deepseek', 'ui-settings-session-log',
      'web-search-deepseek', 'web-deepseek-api', 'ui-settings-web-search',
      'ui-settings-account', 'ui-account-notifications',
    ]) {
      expect(row(rows, id).disabled, id).toBe(true)
    }
    for (const id of ['ui-settings-models', 'llm-pi-ai', 'web-fetch-http']) {
      expect(row(rows, id).disabled, id).not.toBe(true)
    }
    expect(row(rows, 'ui-settings-models').config).toEqual({ credentialOnboarding: false, welcomeNotice: false })
    for (const [id, packageName] of [
      ['urjarvis-account', '@urjarvis/dsh-account'],
      ['llm-urjarvis', '@urjarvis/dsh-llm-urjarvis'],
      ['browser-use', '@deepseek-ai/dsh-browser-use'],
      ['browser-urjarvis', '@urjarvis/dsh-browser-urjarvis'],
      ['genoffice', '@urjarvis/dsh-genoffice'],
      ['design-mode', '@urjarvis/dsh-design-mode'],
      ['remote-workers', '@urjarvis/dsh-remote-workers'],
      ['external-agents', '@urjarvis/dsh-external-agents'],
      ['orchestrator-mcp', '@urjarvis/dsh-orchestrator-mcp'],
      ['agent-console', '@urjarvis/dsh-agent-console'],
      ['speech-to-text', '@deepseek-ai/dsh-experimental-speech-to-text'],
      ['speech-to-text-urjarvis', '@urjarvis/dsh-speech-to-text-urjarvis'],
      ['friday', '@urjarvis/dsh-friday'],
    ]) {
      expect(row(rows, id!).name, id).toBe(packageName)
      expect(row(rows, id!).disabled, id).not.toBe(true)
    }
    expect(row(rows, 'speech-to-text').config).toEqual({
      defaultProvider: 'urjarvis-asr',
      autoOrder: ['urjarvis-asr'],
      language: 'auto',
    })
    expect(row(rows, 'speech-to-text-urjarvis').config).toEqual({
      prompt: '星期五, Friday, 贾维斯, Jarvis, 最小化, 最大化, 往下滚动, 往上滚动, 下一屏, 上一屏, 停下',
    })
  })

  it('locks the account region from an explicit URJARVIS_EDITION only, leaving unset to the compiled edition', () => {
    const config = row(composed(), 'urjarvis-account').config
    const region: unknown = typeof config === 'object' && config !== null && 'region' in config ? config.region : undefined
    expect(typeof region === 'object' && region !== null && '__jsExpr' in region && typeof region.__jsExpr === 'string', 'region must be a !!js expression').toBe(true)
    const expression = (region as { __jsExpr: string }).__jsExpr
    const evaluate = (value: string | undefined): unknown => runInNewContext(expression, {
      process: { env: value === undefined ? {} : { URJARVIS_EDITION: value } },
    })
    expect(evaluate(undefined)).toBeUndefined()
    expect(evaluate('')).toBeUndefined()
    expect(evaluate('global')).toBe('global')
    expect(evaluate('cn')).toBe('cn')
    expect(evaluate(' cn ')).toBe('cn')
    expect(() => evaluate('auto')).toThrow(/URJARVIS_EDITION must be "cn" or "global"/u)
  })

  it('leaves no enabled row of any built-in DeepSeek account, auth, session-log, search, or pre-pinned official model package', () => {
    const enabled = composed().filter(candidate => candidate.disabled !== true && typeof candidate.name === 'string')
    const names = enabled.map(candidate => candidate.name as string)
    for (const name of [
      '@deepseek-ai/dsh-deepseek-account', '@deepseek-ai/dsh-deepseek-auth',
      '@deepseek-ai/dsh-llm-deepseek-account', '@deepseek-ai/dsh-llm-deepseek-api-key',
      '@deepseek-ai/dsh-deepseek-llm-api-extensions', '@deepseek-ai/dsh-plugin-package-inventory-deepseek',
      '@deepseek-ai/dsh-session-log-deepseek', '@deepseek-ai/dsh-client-ui-settings-session-log',
      '@deepseek-ai/dsh-web-search-deepseek', '@deepseek-ai/dsh-web-deepseek-api', '@deepseek-ai/dsh-client-ui-settings-web-search',
      '@deepseek-ai/dsh-client-ui-settings-account', '@deepseek-ai/dsh-client-ui-account-notifications',
    ]) expect(names, name).not.toContain(name)
  })

  it('turns on worktrees, the Changes view and pull request status from the forge bundle', () => {
    const rows = composed()
    for (const [id, packageName] of [
      ['worktree', '@deepseek-ai/dsh-experimental-worktree'],
      ['tool-worktree', '@deepseek-ai/dsh-experimental-tool-worktree'],
      ['forge', '@deepseek-ai/dsh-experimental-forge'],
      ['forge-github', '@deepseek-ai/dsh-experimental-forge-github'],
      ['forge-gitlab', '@deepseek-ai/dsh-forge-gitlab'],
      ['forge-session', '@deepseek-ai/dsh-experimental-forge-session'],
      ['forge-panel', '@deepseek-ai/dsh-experimental-client-ui-forge'],
    ]) {
      expect(row(rows, id!).name, id).toBe(packageName)
      expect(row(rows, id!).disabled, id).not.toBe(true)
    }
  })

  it('offers worktree workers on the base spawn provider and the forge worktree service', () => {
    const rows = composed()
    const workers = row(rows, 'worktree-workers')
    expect(workers.name).toBe('@urjarvis/dsh-worktree-workers')
    expect(workers.disabled).not.toBe(true)
    expect(row(rows, 'subagent-spawn-in-process').config).toMatchObject({ providerName: 'spawn' })
    expect(row(rows, 'worktree').disabled).not.toBe(true)
  })

  it('offers the review loop on the forge services of the forge bundle', () => {
    const rows = composed()
    const loop = row(rows, 'review-loop')
    expect(loop.name).toBe('@urjarvis/dsh-review-loop')
    expect(loop.disabled).not.toBe(true)
    for (const id of ['forge', 'forge-session', 'forge-panel']) expect(row(rows, id).disabled, id).not.toBe(true)
  })

  it('offers the task intake on the forge services of the forge bundle', () => {
    const rows = composed()
    const intake = row(rows, 'task-intake')
    expect(intake.name).toBe('@urjarvis/dsh-task-intake')
    expect(intake.disabled).not.toBe(true)
    for (const id of ['forge', 'forge-panel']) expect(row(rows, id).disabled, id).not.toBe(true)
  })

  it('composes every row id once', () => {
    const ids = composed().map(candidate => candidate.id).filter((id): id is string => id !== undefined)
    expect(ids.filter((id, index) => ids.indexOf(id) !== index)).toEqual([])
  })

  it('keeps Bot plugins out of the public Harness desktop bundle', () => {
    const enabled = composed().filter(candidate => candidate.disabled !== true)
    for (const entry of enabled) {
      expect(entry.id ?? '').not.toMatch(/(?:^|[-_])bot(?:$|[-_])|rakazo/iu)
      expect(entry.name ?? '').not.toMatch(/(?:^|[/-])bot(?:$|[/-])|rakazo/iu)
    }
  })
})
