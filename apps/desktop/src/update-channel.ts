/** Resolve the update channel and distribution edition sealed into the installed application manifest. */
import { activeDesktopBrand, type JarvisEdition } from './jarvis-brand.ts'
import type { DesktopUpdatePreferences } from './settings-file.ts'

/** Update channel identifier (`stable`, `develop` or `nightly`). */
export type DesktopUpdateChannel = DesktopUpdatePreferences['channel']

/**
 * Read the packaged channel; older manifests retain their existing nightly behavior.
 * @param manifest Parsed application manifest.
 * @returns Validated channel. Invalid explicit values reject instead of changing feeds.
 */
export function desktopUpdateChannel(manifest: unknown): DesktopUpdateChannel {
  if (typeof manifest !== 'object' || manifest === null) throw new Error('desktop update: invalid application manifest')
  if (!('dshDesktopUpdateChannel' in manifest)) return 'nightly'
  const channel = manifest.dshDesktopUpdateChannel
  if (channel !== 'nightly' && channel !== 'stable' && channel !== 'develop') throw new Error('desktop update: invalid packaged channel')
  return channel
}

/**
 * Read the URJARVIS distribution edition (`cn` or `global`) sealed into the packaged application manifest,
 * falling back to the active brand's edition during unpackaged source development.
 * @param manifest - Parsed application manifest (`package.json`).
 * @param env - Environment consulted only when the manifest carries no sealed `dshJarvisEdition`.
 * @returns `'cn'` or `'global'` for URJARVIS builds, or `undefined` for upstream DeepSeek Harness.
 * @throws {Error} When `dshJarvisEdition` is present in the manifest with an invalid value.
 */
export function desktopJarvisEdition(
  manifest: unknown,
  env: Readonly<Record<string, string | undefined>> = process.env,
): JarvisEdition | undefined {
  if (typeof manifest !== 'object' || manifest === null) throw new Error('desktop edition: invalid application manifest')
  if ('dshJarvisEdition' in manifest && manifest.dshJarvisEdition !== undefined) {
    const edition = manifest.dshJarvisEdition
    if (edition !== 'cn' && edition !== 'global') throw new Error('desktop edition: invalid packaged edition')
    return edition
  }
  return activeDesktopBrand(env).edition
}
