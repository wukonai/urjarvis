/** Binary discovery helper for Freefall CLI / MCP server subprocesses. */

import { accessSync, constants } from 'node:fs'
import { delimiter, isAbsolute, join, resolve } from 'node:path'

function isExecutable(filePath: string): boolean {
  try {
    accessSync(filePath, constants.X_OK)
    return true
  } catch {
    // Missing or non-executable candidates are skipped during ordered discovery.
    return false
  }
}

/**
 * Resolve the executable path of `freefall` in priority order:
 * explicit config `freefallBin` -> `env.FREEFALL_BIN` -> local repo sibling `.venv`
 * candidates -> `freefall` on `env.PATH`.
 * @param explicitBin - configured path from plugin settings.
 * @param env - environment map to inspect (`FREEFALL_BIN`, `PATH`).
 * @param searchDirs - extra base directories to probe (e.g. sibling `freefall/.venv/bin`).
 * @returns resolved executable path, or `undefined` when unavailable.
 */
export function resolveFreefallBinary(
  explicitBin = '',
  env: Readonly<Record<string, string | undefined>> = process.env,
  searchDirs: readonly string[] = [],
): string | undefined {
  const exeName = process.platform === 'win32' ? 'freefall.exe' : 'freefall'
  const directCandidates = [explicitBin.trim(), (env.FREEFALL_BIN ?? '').trim()].filter(Boolean)
  for (const candidate of directCandidates) {
    if (isAbsolute(candidate) && isExecutable(candidate)) return candidate
    if (!candidate.includes('/') && !candidate.includes('\\')) {
      const found = findOnPath(candidate, env.PATH)
      if (found !== undefined) return found
    }
  }

  const siblingCandidates =
    explicitBin.trim().length > 0 || (env.FREEFALL_BIN ?? '').trim().length > 0
      ? []
      : [
        ...searchDirs.map(dir => join(dir, exeName)),
        resolve(process.cwd(), '../freefall/.venv/bin', exeName),
        resolve(import.meta.dirname, '../../../../../freefall/.venv/bin', exeName),
      ]
  for (const candidate of siblingCandidates) {
    if (isExecutable(candidate)) return candidate
  }

  return findOnPath(exeName, env.PATH)
}

function findOnPath(name: string, pathEnv: string | undefined): string | undefined {
  if (!pathEnv) return undefined
  for (const dir of pathEnv.split(delimiter)) {
    if (!dir || !isAbsolute(dir)) continue
    const candidate = join(dir, name)
    if (isExecutable(candidate)) return candidate
  }
  return undefined
}
