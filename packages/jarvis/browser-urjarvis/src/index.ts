/**
 * Browser tools for the URJARVIS (贾维斯) edition. The provider is DeepSeek Harness's Playwright provider
 * (`@deepseek-ai/dsh-experimental-browser-use-playwright-mcp`, unchanged). It runs the Chromium-family browser
 * the computer already has, so no browser is downloaded: Microsoft Edge on Windows (it ships with the system),
 * otherwise Chrome. Without such a browser the provider is not mounted and no browser tools are offered.
 * @module @urjarvis/dsh-browser-urjarvis
 */
import type { Context } from '@deepseek-ai/cordis'
import Schema from '@deepseek-ai/schemastery'
import * as Playwright from '@deepseek-ai/dsh-experimental-browser-use-playwright-mcp'
import { findBrowser } from './browser.ts'

/** Cordis plugin name used by loader diagnostics. */
export const name = 'browser-urjarvis'

/** Browser settings. */
export interface Config {
  /** Run the browser without a window. */
  headless?: boolean
  /** Per-call timeout of one browser tool, in milliseconds; the MCP client default when absent. */
  toolCallTimeoutMs?: number
}

export const Config: Schema<Config> = Schema.object({
  headless: Schema.boolean().default(true),
  toolCallTimeoutMs: Schema.number().step(1).min(1),
})

/**
 * Mount the Playwright provider on the installed browser.
 * @param ctx - plugin context.
 * @param config - browser settings.
 * @param locate - finds the browser; replaceable in tests.
 */
export function apply(ctx: Context, config: Config, locate: () => string | undefined = findBrowser): void {
  // Every field without a default is optional.
  const resolved = Config(config) as Config & { headless: boolean }
  const executablePath = locate()
  if (executablePath === undefined) {
    ctx.logger.info('browser-urjarvis: no Edge or Chrome installed; browser tools are off')
    return
  }
  ctx.plugin(Playwright, {
    mode: 'launch',
    headless: resolved.headless,
    executablePath,
    ...resolved.toolCallTimeoutMs === undefined ? {} : { toolCallTimeoutMs: resolved.toolCallTimeoutMs },
  })
}
