/**
 * Startup Desktop profile self-healing and versioned migration (`urjarvis-profile-migration.json`).
 *
 * Runs on every launch inside `DesktopProjectManager.withLock()` before bundle offering:
 * 1. Records unreachable `link:` / `file:` dependencies without deleting their dependency entry;
 *    only the bundle activation is removed so the missing package is not loaded.
 * 2. Prunes retired bundles (`RETIRED_BUNDLES`) from `package.json` dependencies and `dsh.profile.bundles`.
 * 3. Validates `cordis.patch.yml`; backs up and resets corrupt files instead of crashing Host boot.
 * 4. Backs up a corrupt `package.json` exclusively and fails loudly instead of silently rewriting it.
 * 5. Preserves all valid plugins, user customizations, sessions, credentials, API keys, and workspaces.
 */

import {
  closeSync,
  existsSync,
  fsyncSync,
  openSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeSync,
} from 'node:fs'
import { randomBytes } from 'node:crypto'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadOverlayPatches } from '@deepseek-ai/dsh-app-boot'
import { RETIRED_BUNDLES } from '@deepseek-ai/dsh-official-bundles'

/** Versioned marker file written inside the Desktop profile directory. */
export const PROFILE_MIGRATION_FILE = 'urjarvis-profile-migration.json'

/** Current migration schema version. */
export const PROFILE_MIGRATION_VERSION = 1

export interface ProfileMigrationReport {
  readonly version: number
  readonly migratedAt?: string
  /** Local link/file dependencies whose target was unreachable; dependency entries were kept. */
  readonly unresolvedLocalLinks: readonly string[]
  readonly removedRetiredBundles: readonly string[]
  readonly patchBackupPath?: string
  readonly manifestBackupPath?: string
  readonly updatedManifest: boolean
  readonly updatedMarker: boolean
}

export interface MigrateDesktopProfileOptions {
  readonly retiredBundles?: ReadonlySet<string>
  readonly now?: () => Date
}

interface RecordedMarker {
  readonly version: number | undefined
  readonly unresolvedLocalLinks: readonly string[]
}

function pad(value: number, width: number): string {
  return String(value).padStart(width, '0')
}

function formatTimestamp(date: Date): string {
  return [
    date.getFullYear(),
    pad(date.getMonth() + 1, 2),
    pad(date.getDate(), 2),
    pad(date.getHours(), 2),
    pad(date.getMinutes(), 2),
    pad(date.getSeconds(), 2),
    pad(date.getMilliseconds(), 3),
  ].join('')
}

function resolveLocalSpecPath(profileDir: string, spec: unknown): string | undefined {
  if (typeof spec !== 'string') return undefined
  if (spec.startsWith('link:')) {
    const raw = spec.slice('link:'.length).trim()
    return raw.length > 0 ? resolve(profileDir, raw) : undefined
  }
  if (spec.startsWith('file://')) {
    try {
      return fileURLToPath(spec)
    } catch {
      return undefined
    }
  }
  if (spec.startsWith('file:')) {
    const raw = spec.slice('file:'.length).trim()
    return raw.length > 0 ? resolve(profileDir, raw) : undefined
  }
  return undefined
}

function readRecordedMarker(markerPath: string): RecordedMarker {
  if (!existsSync(markerPath)) return { version: undefined, unresolvedLocalLinks: [] }
  let raw: string
  try {
    raw = readFileSync(markerPath, 'utf8')
  } catch (error) {
    // Unreadable markers are treated as absent; corrupt content is rewritten below.
    void error
    return { version: undefined, unresolvedLocalLinks: [] }
  }
  try {
    const parsed: unknown = JSON.parse(raw)
    if (typeof parsed === 'object' && parsed !== null) {
      const record = parsed as { version?: unknown; unresolvedLocalLinks?: unknown }
      const version = typeof record.version === 'number' && Number.isFinite(record.version)
        ? record.version
        : undefined
      const links = Array.isArray(record.unresolvedLocalLinks)
        ? record.unresolvedLocalLinks.filter((entry): entry is string => typeof entry === 'string')
        : []
      return { version, unresolvedLocalLinks: links }
    }
  } catch (error) {
    // Corrupt JSON is rewritten cleanly by the migration.
    void error
  }
  return { version: undefined, unresolvedLocalLinks: [] }
}

function sameList(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index])
}

function fsyncDirectory(directory: string): void {
  let descriptor: number
  try {
    descriptor = openSync(directory, 'r')
  } catch (error) {
    // Some filesystems and Windows reject directory fsync; the rename is already durable there.
    void error
    return
  }
  try {
    fsyncSync(descriptor)
  } catch (error) {
    // Some filesystems and Windows reject directory fsync; the rename is already durable there.
    void error
  } finally {
    closeSync(descriptor)
  }
}

/**
 * Replace `targetPath` atomically: temp file in the same directory, fsync, then rename.
 * On any failure the original file stays intact and the temp file is removed.
 */
function writeFileAtomic(targetPath: string, content: string): void {
  const tempPath = join(
    dirname(targetPath),
    `.${basename(targetPath)}.${String(process.pid)}.${randomBytes(8).toString('hex')}.tmp`,
  )
  let descriptor: number | undefined
  try {
    descriptor = openSync(tempPath, 'wx', 0o600)
    const buffer = Buffer.from(content, 'utf8')
    let offset = 0
    while (offset < buffer.length) {
      offset += writeSync(descriptor, buffer, offset, buffer.length - offset)
    }
    fsyncSync(descriptor)
    closeSync(descriptor)
    descriptor = undefined
    renameSync(tempPath, targetPath)
    fsyncDirectory(dirname(targetPath))
  } catch (error) {
    if (descriptor !== undefined) {
      try { closeSync(descriptor) } catch (_closeError) { /* The original failure is reported. */ }
    }
    try { unlinkSync(tempPath) } catch (_unlinkError) { /* The temp file may not have been created. */ }
    throw error
  }
}

/**
 * Create a new backup file without overwriting any existing file. The millisecond timestamp keeps
 * ordinary backups distinct; the counter handles two backups created in the same millisecond.
 */
function writeExclusiveBackup(targetPath: string, content: string, date: Date): string {
  const stamp = formatTimestamp(date)
  for (let attempt = 0; attempt < 10_000; attempt += 1) {
    const suffix = attempt === 0 ? '' : `-${String(attempt)}`
    const candidate = `${targetPath}.bak-${stamp}${suffix}`
    let descriptor: number
    try {
      descriptor = openSync(candidate, 'wx', 0o600)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') continue
      throw error
    }
    try {
      const buffer = Buffer.from(content, 'utf8')
      let offset = 0
      while (offset < buffer.length) {
        offset += writeSync(descriptor, buffer, offset, buffer.length - offset)
      }
      fsyncSync(descriptor)
    } finally {
      closeSync(descriptor)
    }
    return candidate
  }
  throw new Error(`desktop profile migration: exhausted backup names for ${targetPath}`)
}

/**
 * Self-heal retired bundles and corrupt `cordis.patch.yml` inside `profileDir`, recording
 * unreachable local dependencies without deleting them. A corrupt `package.json` is backed up
 * exclusively and reported as an error.
 * Caller must hold the profile lock.
 * @param profileDir - absolute Desktop profile directory.
 * @param options - retired bundle set and clock override.
 * @returns migration summary with relative-kept dependency diagnostics and backup paths.
 */
export function migrateDesktopProfile(
  profileDir: string,
  options: MigrateDesktopProfileOptions = {},
): ProfileMigrationReport {
  const retired = options.retiredBundles ?? RETIRED_BUNDLES
  const now = options.now ?? (() => new Date())
  const manifestPath = join(profileDir, 'package.json')
  const patchPath = join(profileDir, 'cordis.patch.yml')
  const markerPath = join(profileDir, PROFILE_MIGRATION_FILE)

  const unresolvedLocalLinks: string[] = []
  const removedRetiredBundles: string[] = []
  let updatedManifest = false
  let patchBackupPath: string | undefined
  let manifestBackupPath: string | undefined

  if (existsSync(manifestPath)) {
    const rawManifest = readFileSync(manifestPath, 'utf8')
    let manifest: Record<string, unknown> | undefined
    try {
      const parsed: unknown = JSON.parse(rawManifest)
      if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
        manifest = parsed as Record<string, unknown>
      }
    } catch {
      manifest = undefined
    }
    if (manifest === undefined) {
      manifestBackupPath = writeExclusiveBackup(manifestPath, rawManifest, now())
      throw new Error(
        `desktop profile migration: invalid JSON in ${manifestPath}; `
        + `the original was backed up to ${manifestBackupPath}`,
      )
    }

    const unreachablePackages = new Set<string>()
    for (const sectionName of ['dependencies', 'optionalDependencies', 'devDependencies'] as const) {
      const section = manifest[sectionName]
      if (typeof section !== 'object' || section === null || Array.isArray(section)) continue
      const map = section as Record<string, unknown>
      const keptEntries: [string, unknown][] = []
      let sectionChanged = false
      for (const [pkgName, spec] of Object.entries(map)) {
        if (retired.has(pkgName)) {
          if (!removedRetiredBundles.includes(pkgName)) removedRetiredBundles.push(pkgName)
          sectionChanged = true
          updatedManifest = true
          continue
        }
        const localPath = resolveLocalSpecPath(profileDir, spec)
        if (localPath !== undefined && !existsSync(localPath)) {
          // Keep the dependency entry: an unmounted volume or temporary move must not delete the
          // user's declaration. Disable bundle activation below and record the package in the marker.
          if (!unresolvedLocalLinks.includes(pkgName)) unresolvedLocalLinks.push(pkgName)
          unreachablePackages.add(pkgName)
        }
        keptEntries.push([pkgName, spec])
      }
      if (sectionChanged) {
        manifest[sectionName] = Object.fromEntries(keptEntries)
      }
    }
    unresolvedLocalLinks.sort()

    const dsh = manifest.dsh
    if (typeof dsh === 'object' && dsh !== null && !Array.isArray(dsh)) {
      const profile = (dsh as Record<string, unknown>).profile
      if (typeof profile === 'object' && profile !== null && !Array.isArray(profile)) {
        const bundles = (profile as Record<string, unknown>).bundles
        if (Array.isArray(bundles)) {
          const nextBundles = bundles.filter((entry): entry is string => {
            if (typeof entry !== 'string') return false
            if (retired.has(entry)) {
              if (!removedRetiredBundles.includes(entry)) removedRetiredBundles.push(entry)
              return false
            }
            return !unreachablePackages.has(entry)
          })
          if (nextBundles.length !== bundles.length) {
            (profile as Record<string, unknown>).bundles = nextBundles
            updatedManifest = true
          }
        }
      }
    }

    if (updatedManifest) {
      writeFileAtomic(manifestPath, `${JSON.stringify(manifest, undefined, 2)}\n`)
    }
  }

  if (existsSync(patchPath)) {
    try {
      loadOverlayPatches('dsh', patchPath)
    } catch {
      const original = readFileSync(patchPath, 'utf8')
      patchBackupPath = writeExclusiveBackup(patchPath, original, now())
      writeFileAtomic(patchPath, '[]\n')
    }
  }

  const previous = readRecordedMarker(markerPath)
  const needsMarker = previous.version === undefined
    || previous.version < PROFILE_MIGRATION_VERSION
    || updatedManifest
    || patchBackupPath !== undefined
    || !sameList(previous.unresolvedLocalLinks, unresolvedLocalLinks)

  if (needsMarker) {
    const migratedAt = now().toISOString()
    const payload = {
      version: PROFILE_MIGRATION_VERSION,
      migratedAt,
      unresolvedLocalLinks,
      removedRetiredBundles,
      ...(patchBackupPath === undefined ? {} : { patchBackupPath }),
    }
    writeFileAtomic(markerPath, `${JSON.stringify(payload, undefined, 2)}\n`)
    return {
      version: PROFILE_MIGRATION_VERSION,
      migratedAt,
      unresolvedLocalLinks,
      removedRetiredBundles,
      ...(patchBackupPath === undefined ? {} : { patchBackupPath }),
      updatedManifest,
      updatedMarker: true,
    }
  }

  return {
    version: PROFILE_MIGRATION_VERSION,
    unresolvedLocalLinks,
    removedRetiredBundles,
    updatedManifest,
    updatedMarker: false,
  }
}
