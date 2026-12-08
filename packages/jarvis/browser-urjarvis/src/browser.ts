/** Locate an installed Chromium-family browser on the local host without downloading binaries. */
import { existsSync } from 'node:fs'
import { posix, win32 } from 'node:path'

function present(value: string | undefined): value is string {
  return value !== undefined && value !== ''
}

/**
 * Where the platform's Chromium-family browsers are installed, best first.
 * @param platform - `process.platform`.
 * @param env - environment naming the install roots.
 * @returns executable paths to try in order.
 */
export function browserCandidates(platform: NodeJS.Platform, env: NodeJS.ProcessEnv): string[] {
  if (platform === 'win32') {
    const roots = [env['ProgramFiles(x86)'], env.ProgramFiles, env.LOCALAPPDATA].filter(present)
    return [
      ...roots.map(root => win32.join(root, 'Microsoft', 'Edge', 'Application', 'msedge.exe')),
      ...roots.map(root => win32.join(root, 'Google', 'Chrome', 'Application', 'chrome.exe')),
    ]
  }
  if (platform === 'darwin') {
    const folders = ['/Applications', present(env.HOME) ? posix.join(env.HOME, 'Applications') : undefined].filter(present)
    return [
      ...folders.map(folder => posix.join(folder, 'Google Chrome.app', 'Contents', 'MacOS', 'Google Chrome')),
      ...folders.map(folder => posix.join(folder, 'Microsoft Edge.app', 'Contents', 'MacOS', 'Microsoft Edge')),
      ...folders.map(folder => posix.join(folder, 'Chromium.app', 'Contents', 'MacOS', 'Chromium')),
    ]
  }
  return ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser', 'microsoft-edge'].map(command => `/usr/bin/${command}`)
}

/**
 * The browser this computer has.
 * @param platform - `process.platform`.
 * @param env - environment naming the install roots.
 * @param exists - file existence check.
 * @returns the first installed browser executable, or undefined.
 */
export function findBrowser(
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
  exists: (path: string) => boolean = existsSync,
): string | undefined {
  return browserCandidates(platform, env).find(path => exists(path))
}
