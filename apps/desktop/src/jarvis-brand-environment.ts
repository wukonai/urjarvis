/**
 * Give the URJARVIS Desktop its own product home.
 *
 * Imported first by `main.ts`, so it runs before any module resolves `DSH_HOME`. Without it the
 * shell would share `~/.dsh` with an installed DeepSeek Harness and both would claim the same
 * reserved `profiles/desktop`. An explicit, nonblank `DSH_HOME` still wins, and the Host inherits
 * the value through the ordinary environment.
 */

import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { activeDesktopBrand, EDITION_ENV, type DesktopBrand, type JarvisEdition } from './jarvis-brand.ts'

/**
 * Seal `URJARVIS_EDITION` from the packaged manifest before any module resolves `activeDesktopBrand()` or `DSH_HOME`,
 * so Finder/Dock/Start-menu launches with no inherited environment always select their sealed edition (`cn` or `global`).
 * @param env - Environment to update.
 * @param manifestPath - Path to the application manifest (`package.json`).
 * @returns The edition applied from the manifest, or `undefined` when left unchanged.
 */
export function applyPackagedEdition(
  env: NodeJS.ProcessEnv = process.env,
  manifestPath: URL | string = new URL('../package.json', import.meta.url),
): JarvisEdition | undefined {
  if (env.VITEST !== undefined && env.VITEST !== '') return undefined
  if ((env[EDITION_ENV] ?? '').trim() !== '') return undefined
  try {
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as { dshJarvisEdition?: unknown }
    if (manifest.dshJarvisEdition === 'cn' || manifest.dshJarvisEdition === 'global') {
      env[EDITION_ENV] = manifest.dshJarvisEdition
      return manifest.dshJarvisEdition
    }
  } catch (error) {
    void error
  }
  return undefined
}

/**
 * Set `DSH_HOME` to the brand's home directory when the environment does not choose one.
 * @param env - Environment to update.
 * @param brand - Identity whose home directory applies; the upstream identity changes nothing.
 * @param home - User home directory.
 * @returns The `DSH_HOME` value this call set, or undefined when it left the environment alone.
 */
export function applyBrandHome(
  env: NodeJS.ProcessEnv = process.env,
  brand: DesktopBrand = activeDesktopBrand(env),
  home: string = homedir(),
): string | undefined {
  if (brand.id === 'upstream') return undefined
  if ((env.DSH_HOME ?? '').trim() !== '') return undefined
  const value = join(home, brand.homeDirName)
  env.DSH_HOME = value
  return value
}

applyPackagedEdition()
applyBrandHome()
