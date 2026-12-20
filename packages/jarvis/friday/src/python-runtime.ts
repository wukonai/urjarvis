/** Resolve the Python executable and embedded Freefall engine source directory for Friday. */

import { existsSync } from 'node:fs'
import { dirname, join, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'

function resolveUnpacked(candidate: string): string {
  if (existsSync(candidate)) return candidate
  const asarSegment = `${sep}app.asar${sep}`
  if (candidate.includes(asarSegment)) {
    return candidate.replace(asarSegment, `${sep}app.asar.unpacked${sep}`)
  }
  return candidate
}

function isExecutableFile(candidate: string): boolean {
  if (!existsSync(candidate)) return false
  if (candidate.includes('/') || candidate.includes('\\')) return true
  return false
}

function commandOnPath(name: string): string | undefined {
  const probe = process.platform === 'win32'
    ? spawnSync('where', [name], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
    : spawnSync('which', [name], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
  if (probe.status !== 0) return undefined
  const first = probe.stdout.split(/\r?\n/, 1)[0]?.trim()
  return first ? first : undefined
}

function packageRootDir(): string {
  const currentDir = dirname(fileURLToPath(import.meta.url))
  const direct = join(currentDir, '..', 'engine', 'src', 'freefall', 'friday_server.py')
  if (existsSync(resolveUnpacked(direct))) {
    return resolve(dirname(resolveUnpacked(direct)), '..', '..', '..')
  }
  const nested = join(currentDir, '..', '..', 'engine', 'src', 'freefall', 'friday_server.py')
  if (existsSync(resolveUnpacked(nested))) {
    return resolve(dirname(resolveUnpacked(nested)), '..', '..', '..')
  }
  return resolve(currentDir, '..')
}

/**
 * Locate the embedded Freefall MIT engine `src` directory containing `freefall/friday_server.py`.
 * @returns absolute path to `<pkg>/engine/src`, or `undefined` when missing.
 */
export function resolveEngineSrcDir(): string | undefined {
  const candidate = resolveUnpacked(join(packageRootDir(), 'engine', 'src'))
  return existsSync(join(candidate, 'freefall', 'friday_server.py')) ? candidate : undefined
}

/**
 * Resolve the Python 3.11+ interpreter used to launch `freefall.friday_server`.
 * Search order: explicit config `pythonBin`, `URJARVIS_FRIDAY_PYTHON` env var,
 * packaged Electron `resources/friday-python`, `$DSH_HOME/friday/venv`, then `python3`/`python` on `PATH`.
 * @param configPythonBin - optional explicit interpreter path from Cordis config.
 * @returns executable path or command name, or `undefined` when no Python runtime is found.
 */
export function resolvePythonExecutable(configPythonBin: string): string | undefined {
  const explicit = configPythonBin.trim() || process.env.URJARVIS_FRIDAY_PYTHON?.trim() || ''
  if (explicit) {
    if (explicit.includes('/') || explicit.includes('\\')) {
      return existsSync(explicit) ? explicit : undefined
    }
    return commandOnPath(explicit)
  }

  const resourcesPath = (process as { resourcesPath?: string }).resourcesPath
  const pySubpath = process.platform === 'win32'
    ? join('Scripts', 'python.exe')
    : join('bin', 'python3')
  if (resourcesPath) {
    const packaged = join(resourcesPath, 'friday-python', pySubpath)
    if (isExecutableFile(packaged)) return packaged
  }

  const dshHome = process.env.DSH_HOME?.trim()
  if (dshHome) {
    const venvPy = join(dshHome, 'friday', 'venv', pySubpath)
    if (isExecutableFile(venvPy)) return venvPy
  }

  for (const cmd of process.platform === 'win32' ? ['python', 'python3'] : ['python3', 'python']) {
    const found = commandOnPath(cmd)
    if (found) return found
  }
  return undefined
}

/**
 * Resolve the compiled native Freefall desktop client binary (`freefall-client` on macOS).
 * Search order: explicit config `nativeClientBin`, `URJARVIS_FRIDAY_CLIENT_BIN` env var,
 * packaged Electron `resources/friday-client`, then embedded `<pkg>/engine/app/.build/{release,debug}/freefall-client`.
 * @param configNativeClientBin - optional explicit binary path from Cordis config.
 * @returns executable path when available on the current platform, or `undefined` to use Python `local_io`.
 */
export function resolveNativeClientBinary(configNativeClientBin = ''): string | undefined {
  const explicit = configNativeClientBin.trim() || process.env.URJARVIS_FRIDAY_CLIENT_BIN?.trim() || ''
  if (explicit) {
    if (explicit.includes('/') || explicit.includes('\\')) {
      return existsSync(explicit) ? explicit : undefined
    }
    return commandOnPath(explicit)
  }

  if (process.platform !== 'darwin') {
    return undefined
  }

  const resourcesPath = (process as { resourcesPath?: string }).resourcesPath
  if (resourcesPath) {
    const packaged = join(resourcesPath, 'friday-client', 'freefall-client')
    if (isExecutableFile(packaged)) return packaged
  }

  const root = packageRootDir()
  for (const profile of ['release', 'debug'] as const) {
    const built = resolveUnpacked(join(root, 'engine', 'app', '.build', profile, 'freefall-client'))
    if (isExecutableFile(built)) return built
  }
  return undefined
}
