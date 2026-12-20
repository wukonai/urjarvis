/** Resolve the profile install anchor across packaged and unpackaged Desktop layouts. */

import { readFileSync } from 'node:fs'
import { join } from 'node:path'

/** Synthetic package name written into packaged Desktop runtimes. */
export const DESKTOP_RUNTIME_PACKAGE_NAME = '@deepseek-ai/dsh-desktop-runtime'

function errnoCode(error: unknown): string | undefined {
  return typeof error === 'object' && error !== null && 'code' in error
    ? (error as NodeJS.ErrnoException).code
    : undefined
}

/**
 * Determine the `package.json` anchor that `@deepseek-ai/dsh-app-boot` resolves profile plugins from.
 * Packaged Desktop distributions flatten runtime dependencies next to `<runtimeDir>/package.json` under
 * {@link DESKTOP_RUNTIME_PACKAGE_NAME}; development checkouts (whose runtime manifest is absent or not the
 * packaged runtime marker) fall back to `@deepseek-ai/dsh`.
 * @param runtimeDir - Bundled runtime directory handed to Desktop Host.
 * @returns Absolute path to the effective `package.json` install anchor.
 * @throws {Error} When the packaged manifest exists but cannot be read, parsed, or is not a JSON object.
 */
export function resolveDesktopInstallAnchor(runtimeDir: string): string {
  const packagedAnchor = join(runtimeDir, 'package.json')
  let raw: string
  try {
    raw = readFileSync(packagedAnchor, 'utf8')
  } catch (error) {
    if (errnoCode(error) === 'ENOENT') {
      return join(runtimeDir, 'node_modules', '@deepseek-ai', 'dsh', 'package.json')
    }
    throw new Error(`desktop runtime: failed to read install anchor ${packagedAnchor}: ${String(error)}`, { cause: error })
  }
  let manifest: unknown
  try {
    manifest = JSON.parse(raw)
  } catch (error) {
    throw new Error(`desktop runtime: invalid JSON in install anchor ${packagedAnchor}: ${String(error)}`, { cause: error })
  }
  if (typeof manifest !== 'object' || manifest === null || Array.isArray(manifest)) {
    throw new Error(`desktop runtime: install anchor ${packagedAnchor} must hold a JSON object`)
  }
  if ((manifest as { name?: unknown }).name === DESKTOP_RUNTIME_PACKAGE_NAME) return packagedAnchor
  return join(runtimeDir, 'node_modules', '@deepseek-ai', 'dsh', 'package.json')
}
