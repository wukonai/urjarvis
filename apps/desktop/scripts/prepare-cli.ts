/** Package terminal launch scripts that reuse the installed Electron runtime. */

import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { activeDesktopBrand, desktopExecutableName, type DesktopBrand } from '../src/jarvis-brand.ts'

/**
 * Copy the platform launcher into the application's public command directory.
 * @param destination - Physical runtime/cli directory prepared for the application.
 * @param platform - Target Desktop operating system.
 * @param brand - Active Desktop brand identity.
 */
export function prepareDesktopCli(
  destination: string,
  platform: 'darwin' | 'win32' | 'linux',
  brand: DesktopBrand = activeDesktopBrand(),
): void {
  const name = platform === 'win32' ? 'dsh.cmd' : 'dsh'
  const command = join(destination, 'bin', name)
  mkdirSync(join(destination, 'bin'), { recursive: true })
  // The packaged launcher must invoke the active brand's executable on this platform.
  const executableName = platform === 'linux' ? brand.artifactPrefix : desktopExecutableName(brand, platform)
  const template = readFileSync(join(import.meta.dirname, '..', 'cli', name), 'utf8')
  writeFileSync(command, template.replaceAll('__DSH_EXECUTABLE_NAME__', executableName))
  if (platform !== 'win32') chmodSync(command, 0o755)
}
