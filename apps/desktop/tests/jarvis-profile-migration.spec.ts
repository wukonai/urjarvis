import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  migrateDesktopProfile,
  PROFILE_MIGRATION_FILE,
  PROFILE_MIGRATION_VERSION,
} from '../src/jarvis-profile-migration.ts'

const tempDirs: string[] = []

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'jarvis-profile-migration-'))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    try {
      chmodSync(dir, 0o700)
    } catch (error) {
      // Directory may already be removed.
      void error
    }
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('migrateDesktopProfile', () => {
  it('keeps unreachable local dependencies, disables their bundle activation, and prunes retired bundles', () => {
    const profileDir = makeTempDir()
    const validLocalPlugin = join(profileDir, 'local-ok')
    mkdirSync(validLocalPlugin, { recursive: true })
    mkdirSync(join(profileDir, 'sessions'), { recursive: true })
    writeFileSync(join(profileDir, 'sessions', 's1.jsonl'), '{"type":"session"}\n')
    writeFileSync(join(profileDir, '.env'), 'OPENAI_API_KEY=sk-test-secret\n')

    writeFileSync(join(profileDir, 'package.json'), JSON.stringify({
      name: 'profile',
      dependencies: {
        '@deepseek-ai/dsh-experimental-schedule-bundle': '1.0.0',
        'stale-link-plugin': 'link:./does-not-exist',
        'stale-file-plugin': 'file:./also-missing',
        'valid-link-plugin': `link:${validLocalPlugin}`,
        'valid-npm-plugin': '^1.2.3',
      },
      dsh: {
        profile: {
          bundles: [
            '@deepseek-ai/dsh-base',
            '@deepseek-ai/dsh-experimental-schedule-bundle',
            'stale-link-plugin',
            'stale-file-plugin',
            'valid-link-plugin',
            'valid-npm-plugin',
          ],
        },
      },
    }, undefined, 2))
    writeFileSync(join(profileDir, 'cordis.patch.yml'), '- id: custom-row\n  disabled: false\n')

    const fixedNow = new Date('2026-12-18T10:15:30.123Z')
    const report = migrateDesktopProfile(profileDir, { now: () => fixedNow })

    expect(report.updatedManifest).toBe(true)
    expect(report.updatedMarker).toBe(true)
    expect(report.unresolvedLocalLinks).toEqual(['stale-file-plugin', 'stale-link-plugin'])
    expect(report.removedRetiredBundles).toEqual(['@deepseek-ai/dsh-experimental-schedule-bundle'])
    expect(report.patchBackupPath).toBeUndefined()

    const updatedPkg = JSON.parse(readFileSync(join(profileDir, 'package.json'), 'utf8')) as {
      dependencies: Record<string, string>
      dsh: { profile: { bundles: string[] } }
    }
    // Unreachable local dependencies stay declared so a temporarily unmounted target is not deleted.
    expect(updatedPkg.dependencies).toEqual({
      'stale-link-plugin': 'link:./does-not-exist',
      'stale-file-plugin': 'file:./also-missing',
      'valid-link-plugin': `link:${validLocalPlugin}`,
      'valid-npm-plugin': '^1.2.3',
    })
    expect(updatedPkg.dsh.profile.bundles).toEqual([
      '@deepseek-ai/dsh-base',
      'valid-link-plugin',
      'valid-npm-plugin',
    ])
    // Valid patch file, sessions, and .env remain completely intact.
    expect(readFileSync(join(profileDir, 'cordis.patch.yml'), 'utf8')).toBe('- id: custom-row\n  disabled: false\n')
    expect(readFileSync(join(profileDir, 'sessions', 's1.jsonl'), 'utf8')).toBe('{"type":"session"}\n')
    expect(readFileSync(join(profileDir, '.env'), 'utf8')).toBe('OPENAI_API_KEY=sk-test-secret\n')
    expect(readdirSync(profileDir).filter(name => name.endsWith('.tmp'))).toEqual([])

    const marker = JSON.parse(readFileSync(join(profileDir, PROFILE_MIGRATION_FILE), 'utf8')) as {
      version: number
      unresolvedLocalLinks: string[]
    }
    expect(marker.version).toBe(PROFILE_MIGRATION_VERSION)
    expect(marker.unresolvedLocalLinks).toEqual(['stale-file-plugin', 'stale-link-plugin'])

    // Subsequent clean runs are no-ops even while the recorded unreachable links remain declared.
    const second = migrateDesktopProfile(profileDir, { now: () => fixedNow })
    expect(second.updatedManifest).toBe(false)
    expect(second.updatedMarker).toBe(false)
    expect(second.removedRetiredBundles).toEqual([])
    expect(second.unresolvedLocalLinks).toEqual(['stale-file-plugin', 'stale-link-plugin'])
  })

  it('backs up and resets a corrupted cordis.patch.yml without crashing', () => {
    const profileDir = makeTempDir()
    writeFileSync(join(profileDir, 'package.json'), JSON.stringify({ name: 'profile', dependencies: {} }))
    writeFileSync(join(profileDir, 'cordis.patch.yml'), 'not_an_array: [unclosed\n')

    const report = migrateDesktopProfile(profileDir, { now: () => new Date(2026, 11, 18, 9, 8, 7, 42) })
    expect(report.patchBackupPath).toBe(join(profileDir, 'cordis.patch.yml.bak-20261218090807042'))
    expect(existsSync(report.patchBackupPath!)).toBe(true)
    expect(readFileSync(report.patchBackupPath!, 'utf8')).toBe('not_an_array: [unclosed\n')
    expect(readFileSync(join(profileDir, 'cordis.patch.yml'), 'utf8')).toBe('[]\n')
  })

  it('backs up each same-millisecond corrupt patch run to a distinct exclusive file', () => {
    const profileDir = makeTempDir()
    writeFileSync(join(profileDir, 'package.json'), JSON.stringify({ name: 'profile', dependencies: {} }))
    const patchPath = join(profileDir, 'cordis.patch.yml')
    const fixedNow = () => new Date(2026, 11, 18, 9, 8, 7, 42)

    writeFileSync(patchPath, 'first: broken\n')
    const first = migrateDesktopProfile(profileDir, { now: fixedNow })
    writeFileSync(patchPath, 'second: broken\n')
    const second = migrateDesktopProfile(profileDir, { now: fixedNow })

    expect(first.patchBackupPath).toBe(join(profileDir, 'cordis.patch.yml.bak-20261218090807042'))
    expect(second.patchBackupPath).toBe(join(profileDir, 'cordis.patch.yml.bak-20261218090807042-1'))
    expect(readFileSync(first.patchBackupPath!, 'utf8')).toBe('first: broken\n')
    expect(readFileSync(second.patchBackupPath!, 'utf8')).toBe('second: broken\n')
  })

  it('backs up invalid package.json and fails loudly instead of silently rewriting it', () => {
    const profileDir = makeTempDir()
    const manifestPath = join(profileDir, 'package.json')
    const original = '{broken package json'
    writeFileSync(manifestPath, original)

    let thrown: unknown
    try {
      migrateDesktopProfile(profileDir, { now: () => new Date(2026, 11, 18, 9, 8, 7, 42) })
    } catch (error) {
      thrown = error
    }
    expect(thrown).toBeInstanceOf(Error)
    expect((thrown as Error).message).toContain(manifestPath)
    expect(readFileSync(manifestPath, 'utf8')).toBe(original)
    const backups = readdirSync(profileDir).filter(name => name.startsWith('package.json.bak-'))
    expect(backups).toHaveLength(1)
    expect(readFileSync(join(profileDir, backups[0]!), 'utf8')).toBe(original)
  })

  it('leaves the original manifest intact when the atomic replacement fails', () => {
    const profileDir = makeTempDir()
    const manifestPath = join(profileDir, 'package.json')
    const original = JSON.stringify({ name: 'profile', dependencies: { 'retired-x': '1.0.0' } })
    writeFileSync(manifestPath, original)

    chmodSync(profileDir, 0o500)
    try {
      expect(() => {
        migrateDesktopProfile(profileDir, {
          retiredBundles: new Set(['retired-x']),
          now: () => new Date(2026, 11, 18, 9, 8, 7, 42),
        })
      }).toThrow()
    } finally {
      chmodSync(profileDir, 0o700)
    }
    expect(readFileSync(manifestPath, 'utf8')).toBe(original)
    expect(existsSync(join(profileDir, PROFILE_MIGRATION_FILE))).toBe(false)
    expect(readdirSync(profileDir).filter(name => name.endsWith('.tmp'))).toEqual([])
  })

  it('records unresolved links without touching retired-bundle wire content', () => {
    const profileDir = makeTempDir()
    writeFileSync(join(profileDir, 'package.json'), JSON.stringify({
      name: 'profile',
      dependencies: { 'missing-link': 'link:./gone' },
      dsh: { profile: { bundles: ['missing-link', '@deepseek-ai/dsh-base'] } },
    }))

    const report = migrateDesktopProfile(profileDir)
    expect(report.unresolvedLocalLinks).toEqual(['missing-link'])
    const manifest = JSON.parse(readFileSync(join(profileDir, 'package.json'), 'utf8')) as {
      dependencies: Record<string, string>
      dsh: { profile: { bundles: string[] } }
    }
    expect(manifest.dependencies['missing-link']).toBe('link:./gone')
    expect(manifest.dsh.profile.bundles).toEqual(['@deepseek-ai/dsh-base'])
  })
})
