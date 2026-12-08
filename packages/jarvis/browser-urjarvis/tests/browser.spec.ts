/** Choosing the installed browser for DeepSeek's Playwright provider. */
import { describe, expect, it, vi } from 'vitest'
import * as Playwright from '@deepseek-ai/dsh-experimental-browser-use-playwright-mcp'
import { browserCandidates, findBrowser } from '../src/browser.ts'
import * as Browser from '../src/index.ts'

const WINDOWS = { 'ProgramFiles(x86)': 'C:\\Program Files (x86)', ProgramFiles: 'C:\\Program Files', LOCALAPPDATA: 'C:\\Users\\u\\AppData\\Local' }
const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'

function bench() {
  const plugin = vi.fn()
  const info = vi.fn()
  return { ctx: { plugin, logger: { info } } as never, plugin, info }
}

describe('URJARVIS browser tools', () => {
  it("prefers Windows' own Edge, then Chrome, including per-user installs", () => {
    expect(findBrowser('win32', WINDOWS, () => true)).toBe(EDGE)
    const chromeOnly = (path: string) => path === 'C:\\Users\\u\\AppData\\Local\\Google\\Chrome\\Application\\chrome.exe'
    expect(findBrowser('win32', WINDOWS, chromeOnly)).toBe('C:\\Users\\u\\AppData\\Local\\Google\\Chrome\\Application\\chrome.exe')
    // An unset install root is skipped rather than joined as a relative path.
    expect(browserCandidates('win32', { ProgramFiles: 'C:\\Program Files' }).every(path => path.startsWith('C:\\Program Files\\'))).toBe(true)
  })

  it('finds Chrome or Edge on macOS and Linux, and nothing when neither is installed', () => {
    const edgeOnly = (path: string) => path === '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge'
    expect(findBrowser('darwin', { HOME: '/Users/u' }, edgeOnly)).toBe('/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge')
    expect(browserCandidates('darwin', { HOME: '/Users/u' })[0]).toBe('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome')
    expect(findBrowser('linux', {}, path => path === '/usr/bin/chromium')).toBe('/usr/bin/chromium')
    expect(findBrowser('win32', WINDOWS, () => false)).toBeUndefined()
  })

  it("mounts DeepSeek's Playwright provider headless on the installed browser", () => {
    const { ctx, plugin } = bench()
    Browser.apply(ctx, {}, () => EDGE)
    expect(plugin).toHaveBeenCalledWith(Playwright, { mode: 'launch', headless: true, executablePath: EDGE })
    Browser.apply(ctx, { headless: false, toolCallTimeoutMs: 60_000 }, () => EDGE)
    expect(plugin).toHaveBeenLastCalledWith(Playwright, { mode: 'launch', headless: false, executablePath: EDGE, toolCallTimeoutMs: 60_000 })
  })

  it('offers no browser tools when the computer has no Chromium-family browser', () => {
    const { ctx, plugin, info } = bench()
    Browser.apply(ctx, {}, () => undefined)
    expect(plugin).not.toHaveBeenCalled()
    expect(info).toHaveBeenCalled()
  })
})
