/**
 * Brand bundles reach Desktop profiles created before a release listed them.
 *
 * `initProfile` writes a profile's bundle list once, at first launch, and the plugin manager owns it
 * afterwards, so a bundle that a later release adds to the brand's `bundles` (src/jarvis-brand.ts) would
 * never reach an existing profile. Each launch offers every brand bundle the profile has not been offered
 * yet: it is added just before the brand's own layer and recorded in {@link OFFERED_BRAND_BUNDLES_FILE}.
 * A bundle the person later switches off in the plugin manager stays off, because it is already recorded.
 */

import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { readProfileManifest, writeProfileManifest } from '@deepseek-ai/dsh-app-boot'

/** File in the profile directory that lists the brand bundles the profile has been offered. */
export const OFFERED_BRAND_BUNDLES_FILE = 'urjarvis-profile-bundles.json'

/** Read the offered list; an absent file is an empty list and an unreadable one stops the launch. */
function readOffered(path: string): string[] {
  if (!existsSync(path)) return []
  const parsed = JSON.parse(readFileSync(path, 'utf8')) as { offered?: unknown } | null
  const offered = parsed?.offered
  if (!Array.isArray(offered) || !offered.every((name): name is string => typeof name === 'string')) {
    throw new Error(`desktop project: ${path} must hold {"offered": [bundle names]}; delete it to offer the brand bundles again`)
  }
  return offered
}

/**
 * Add the brand bundles this profile has not been offered yet and record every brand bundle as offered.
 * A profile without a bundle list is left alone. The caller holds the profile lock.
 * @param profileDir - the initialized Desktop profile directory.
 * @param brandBundles - the active brand's `bundles`, the brand's own layer last.
 * @returns the bundles added to the profile's list, in brand order.
 */
export function offerBrandBundles(profileDir: string, brandBundles: readonly string[]): string[] {
  const brandLayer = brandBundles.at(-1)
  if (brandLayer === undefined) return []
  const manifest = readProfileManifest('dsh', profileDir)
  const selected = manifest.dsh?.profile?.bundles
  if (selected === undefined) return []
  const recordPath = join(profileDir, OFFERED_BRAND_BUNDLES_FILE)
  const offered = readOffered(recordPath)
  const added = brandBundles.filter(name => !selected.includes(name) && !offered.includes(name))
  if (added.length > 0) {
    const layer = selected.indexOf(brandLayer)
    const bundles = layer === -1 ? [...selected, ...added] : [...selected.slice(0, layer), ...added, ...selected.slice(layer)]
    writeProfileManifest(profileDir, { ...manifest, dsh: { ...manifest.dsh, profile: { ...manifest.dsh?.profile, bundles } } })
  }
  const next = [...new Set([...offered, ...brandBundles])]
  if (next.length !== offered.length) {
    writeFileSync(recordPath, `${JSON.stringify({ offered: next }, undefined, 2)}\n`, { mode: 0o600 })
  }
  return added
}
