/**
 * Give the URJARVIS Desktop its own product home.
 *
 * Imported first by `main.ts`, so it runs before any module resolves `DSH_HOME`. Without it the
 * shell would share `~/.dsh` with an installed DeepSeek Harness and both would claim the same
 * reserved `profiles/desktop`. An explicit, nonblank `DSH_HOME` still wins, and the Host inherits
 * the value through the ordinary environment.
 */

import { homedir } from 'node:os'
import { join } from 'node:path'
import { activeDesktopBrand, type DesktopBrand } from './jarvis-brand.ts'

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

applyBrandHome()
