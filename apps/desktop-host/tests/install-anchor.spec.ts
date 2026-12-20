import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { DESKTOP_RUNTIME_PACKAGE_NAME, resolveDesktopInstallAnchor } from '../src/install-anchor.ts'

const tempDirs: string[] = []

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-install-anchor-'))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

describe('resolveDesktopInstallAnchor', () => {
  it('prefers the packaged runtime package.json when its name matches @deepseek-ai/dsh-desktop-runtime', () => {
    const dir = makeTempDir()
    const packagedManifest = join(dir, 'package.json')
    writeFileSync(packagedManifest, JSON.stringify({ name: DESKTOP_RUNTIME_PACKAGE_NAME, version: '0.4.8' }))
    expect(resolveDesktopInstallAnchor(dir)).toBe(packagedManifest)
  })

  it('falls back to node_modules/@deepseek-ai/dsh/package.json when runtime package.json is absent', () => {
    const dir = makeTempDir()
    expect(resolveDesktopInstallAnchor(dir)).toBe(join(dir, 'node_modules', '@deepseek-ai', 'dsh', 'package.json'))
  })

  it('falls back when runtime package.json belongs to another package name', () => {
    const otherDir = makeTempDir()
    mkdirSync(join(otherDir, 'node_modules', '@deepseek-ai', 'dsh'), { recursive: true })
    writeFileSync(join(otherDir, 'package.json'), JSON.stringify({ name: 'other-pkg' }))
    expect(resolveDesktopInstallAnchor(otherDir)).toBe(
      join(otherDir, 'node_modules', '@deepseek-ai', 'dsh', 'package.json'),
    )
  })

  it('fails loud with the manifest path when the packaged runtime manifest holds invalid JSON or a non-object', () => {
    const corruptDir = makeTempDir()
    const corruptManifest = join(corruptDir, 'package.json')
    writeFileSync(corruptManifest, '{not-json')
    expect(() => resolveDesktopInstallAnchor(corruptDir)).toThrow(corruptManifest)

    const arrayDir = makeTempDir()
    const arrayManifest = join(arrayDir, 'package.json')
    writeFileSync(arrayManifest, '[]')
    expect(() => resolveDesktopInstallAnchor(arrayDir)).toThrow(arrayManifest)
  })

  it('fails loud when the runtime manifest exists but cannot be read as a file', () => {
    const dir = makeTempDir()
    const manifestPath = join(dir, 'package.json')
    mkdirSync(manifestPath)
    expect(() => resolveDesktopInstallAnchor(dir)).toThrow(manifestPath)
  })
})
