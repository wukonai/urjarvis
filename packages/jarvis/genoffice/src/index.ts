/**
 * GenOffice, the Office engine built into the URJARVIS (贾维斯) edition. GenOffice's own tools create, read,
 * edit and check .docx, .xlsx and .pptx files, build a presentation page by page (deck_start, deck_page,
 * deck_build), read PDFs and merge documents. They come from the pack in `pack/`, built from GenOffice
 * (Apache-2.0) by `jarvis/scripts/build-genoffice-pack.mjs`, which runs as an MCP server on stdio under
 * the current executable: everything stays on the computer and nothing is downloaded. DeepSeek Harness's
 * own Office tools (`office_render`, `office_convert`, `office_recalculate`) are unchanged and remain the
 * way to look at pages and to convert to PDF; GenOffice's texts point the model at them.
 * @module @urjarvis/dsh-genoffice
 */
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import Schema from '@deepseek-ai/schemastery'
import type {} from '@deepseek-ai/dsh-mcp-manager'
import type {} from '@deepseek-ai/dsh-system-prompt'
import { BUNDLED_PACK, GUIDANCE, PACK_ENTRY, SERVER_NAME, serverEntry } from './pack.ts'

/** Cordis plugin name used by loader diagnostics. */
export const name = 'genoffice'
export const inject = ['mcpManager', 'systemPrompt']

/** GenOffice settings. */
export interface Config {
  /** `on-demand` (default) keeps GenOffice's tools out of each agent's list until it loads them; `eager` sends all of them. */
  toolLoading: 'eager' | 'on-demand'
  /** Advertise op parameters as plain arrays instead of the typed per-op schema, for a small context budget. */
  compactSchemas: boolean
  /** Per-call timeout of one GenOffice tool, in milliseconds; the MCP client default when absent. */
  toolCallTimeoutMs?: number
  /** Directory holding the pack; the pack shipped with this package when empty. */
  packDirectory: string
}

export const Config: Schema<Partial<Config>, Config> = Schema.object({
  toolLoading: Schema.union(['eager', 'on-demand']).default('on-demand'),
  compactSchemas: Schema.boolean().default(false),
  toolCallTimeoutMs: Schema.number().step(1).min(1),
  packDirectory: Schema.string().default(''),
})

/**
 * Register the GenOffice server and its guidance for this plugin's lifetime. Without the pack, as in a
 * checkout where it was not built, nothing is registered and a warning says so.
 * @param ctx - context carrying the MCP manager and the system prompt.
 * @param config - resolved settings.
 */
export function apply(ctx: Context, config: Config): void {
  const entry = join(config.packDirectory === '' ? BUNDLED_PACK : config.packDirectory, PACK_ENTRY)
  if (!existsSync(entry)) {
    ctx.logger.warn(`genoffice: no pack at ${entry}; GenOffice tools are not offered`)
    return
  }
  ctx.mcpManager.register(SERVER_NAME, serverEntry(entry, config))
  // Sections at one order sort by name, so `genoffice` sits among the MCP server sections.
  ctx.systemPrompt.section({
    name: SERVER_NAME,
    order: ctx.systemPrompt.getSectionOrder('MCP_SERVERS'),
    text: GUIDANCE,
  })
}
