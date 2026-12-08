/** Bundled GenOffice MCP server registration and system-prompt guidance. */
import { fileURLToPath } from 'node:url'
import type { McpServerRegistration } from '@deepseek-ai/dsh-mcp-manager'
import type { Config } from './index.ts'

/** MCP server name; the tools are named `mcp__genoffice__*`. */
export const SERVER_NAME = 'genoffice'

/** The pack's server entry, relative to the pack directory. */
export const PACK_ENTRY = 'genoffice-mcp.cjs'

/** What the model reads about GenOffice in every system prompt. */
export const GUIDANCE = 'Tools named `mcp__genoffice__*` come from GenOffice, the Office engine built into URJARVIS (贾维斯);'
  + ' call it GenOffice in replies, not MCP. Prefer them to writing Python for .docx, .xlsx and .pptx files: a create_* tool for a new file,'
  + ' the matching *_read tool then *_apply to edit one, and deck_start, deck_page and deck_build for a longer presentation someone will present.'
  + ' Call `guide` for the op reference before writing ops, and give absolute paths.'
  + ' To look at the pages, or to convert to PDF, use office_render and office_convert; load the office skill when they are not in your tools.'

/** The pack shipped with this package: `pack/` beside `src/` and `lib/`. */
export const BUNDLED_PACK = fileURLToPath(new URL('../pack/', import.meta.url))

/**
 * The MCP server entry for a pack.
 * @param entry - absolute path of the pack's server script.
 * @param config - resolved settings.
 * @param execPath - executable that runs the script; Electron runs it as Node.
 * @returns the registration the MCP manager takes.
 */
export function serverEntry(entry: string, config: Config, execPath = process.execPath): McpServerRegistration {
  return {
    transport: 'stdio',
    command: execPath,
    args: [entry],
    env: {
      ELECTRON_RUN_AS_NODE: '1',
      GENOFFICE_MCP_COMPACT_SCHEMAS: config.compactSchemas ? '1' : '0',
      // The session already records every tool call; GenOffice's own log would go to ~/.genoffice.
      GENOFFICE_AUDIT_LOG: 'off',
    },
    toolLoading: config.toolLoading,
    ...config.toolCallTimeoutMs === undefined ? {} : { toolCallTimeoutMs: config.toolCallTimeoutMs },
  }
}
