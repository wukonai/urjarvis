/** GenOffice over a real MCP manager, running the built pack the way the app does. */
import { createHash } from 'node:crypto'
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import McpServerManager from '@deepseek-ai/dsh-mcp-manager'
import PersistedSessionDataService from '@deepseek-ai/dsh-session-data-persisted'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SystemPrompt, { renderPrompt } from '@deepseek-ai/dsh-system-prompt'
import * as NativeToolRegistry from '@deepseek-ai/dsh-tool-registry-native'
import { executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import * as GenOffice from '../src/index.ts'
import { BUNDLED_PACK, GUIDANCE, PACK_ENTRY, SERVER_NAME, serverEntry } from '../src/pack.ts'

const cleanups: Array<() => Promise<void>> = []
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup() })

/** The tools the pack serves: GenOffice's own, without cloud, desktop-window and desktop-renderer tools. */
const TOOLS = [
  'convert', 'create_docx', 'create_pptx', 'create_xlsx', 'deck_build', 'deck_page', 'deck_replace', 'deck_start',
  'docs_apply', 'docs_check', 'docs_read', 'guide', 'info', 'merge', 'pdf_read', 'sheet_apply', 'sheet_check',
  'sheet_read', 'slides_apply', 'slides_audit', 'slides_check', 'slides_read', 'slides_replace',
]
const LEFT_OUT = ['capabilities', 'create_pdf', 'image', 'media', 'open', 'render', 'search', 'selection', 'slides_render']

async function scratch(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'urjarvis-genoffice-'))
  cleanups.push(() => rm(dir, { recursive: true, force: true }))
  return dir
}

/** A Host with the tool runtime, the system prompt and the MCP manager, and GenOffice mounted on it. */
async function host(config: Partial<GenOffice.Config> = {}) {
  const ctx = new Context()
  cleanups.push(async () => { await ctx.fiber.dispose() })
  await ctx.plugin(PersistedSessionDataService)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  await ctx.plugin(NativeToolRegistry)
  await ctx.plugin(McpServerManager, {})
  const plugin = ctx.plugin(GenOffice, { toolLoading: 'eager', ...config })
  await plugin.await()
  const view = () => ctx.mcpManager.list().find(entry => entry.name === SERVER_NAME)
  const call = async (tool: string, args: Record<string, unknown>) => {
    const result = await executeToolFixture(ctx, {
      callId: ToolCallId(`genoffice-${tool}`), name: `mcp__genoffice__${tool}`, arguments: args, signal: new AbortController().signal,
    })
    return { isError: result.isError, text: JSON.stringify(result.content) }
  }
  const prompt = async () => renderPrompt(await ctx.systemPrompt.assemble())
  return { ctx, plugin, view, call, prompt }
}

describe('settings', () => {
  it('loads tools on demand with typed op schemas from the bundled pack', () => {
    expect(GenOffice.Config({})).toEqual({ toolLoading: 'on-demand', compactSchemas: false, packDirectory: '' })
  })

  it('runs the pack under the current executable as Node, with GenOffice\'s own log off', () => {
    const entry = serverEntry('/app/pack/genoffice-mcp.cjs', GenOffice.Config({ compactSchemas: true, toolCallTimeoutMs: 90_000 }), '/app/URJARVIS')
    expect(entry).toEqual({
      transport: 'stdio',
      command: '/app/URJARVIS',
      args: ['/app/pack/genoffice-mcp.cjs'],
      env: { ELECTRON_RUN_AS_NODE: '1', GENOFFICE_MCP_COMPACT_SCHEMAS: '1', GENOFFICE_AUDIT_LOG: 'off' },
      toolLoading: 'on-demand',
      toolCallTimeoutMs: 90_000,
    })
  })
})

describe('the pack', () => {
  it('matches its manifest: every file, GenOffice without ee/, and the tool list', async () => {
    const manifest = JSON.parse(await readFile(join(BUNDLED_PACK, 'manifest.json'), 'utf8')) as {
      entry: string
      upstream: { spdx_license: string; excluded: string[] }
      tools: string[]
      dropped_tools: string[]
      files: Array<{ path: string; size_bytes: number; sha256: string }>
    }
    expect(manifest.entry).toBe(PACK_ENTRY)
    expect(manifest.upstream).toMatchObject({ spdx_license: 'Apache-2.0', excluded: ['ee/'] })
    expect(manifest.tools).toEqual(TOOLS)
    expect([...manifest.dropped_tools].sort()).toEqual(LEFT_OUT)
    expect(manifest.files.map(file => file.path)).toEqual(expect.arrayContaining([
      PACK_ENTRY, 'xlsx-sidecar-wasi.cjs', 'wasm/xlsx-sidecar.wasm', 'wasm/pdfium.wasm',
      'LICENSE.genoffice', 'NOTICE.genoffice', 'THIRD_PARTY_NOTICES.md',
    ]))
    for (const file of manifest.files) {
      const path = join(BUNDLED_PACK, file.path)
      expect((await stat(path)).size, file.path).toBe(file.size_bytes)
      expect(createHash('sha256').update(await readFile(path)).digest('hex'), file.path).toBe(file.sha256)
    }
  })
})

describe('on the MCP manager', () => {
  it('serves GenOffice\'s tools and guidance for the plugin lifetime', { timeout: 120_000 }, async () => {
    const { ctx, plugin, view, prompt } = await host()
    await vi.waitFor(() => { expect(view()?.status.state).toBe('connected') }, { timeout: 60_000 })
    for (const tool of TOOLS) expect(ctx.tools.get(`mcp__genoffice__${tool}`), tool).toBeDefined()
    for (const tool of LEFT_OUT) expect(ctx.tools.get(`mcp__genoffice__${tool}`), tool).toBeUndefined()
    expect(await prompt()).toContain(GUIDANCE)

    await plugin.dispose()
    expect(view()).toBeUndefined()
    expect(ctx.tools.get('mcp__genoffice__create_docx')).toBeUndefined()
    expect(await prompt()).not.toContain(GUIDANCE)
  })

  it('writes and reads back a Word document and a workbook on this computer', { timeout: 120_000 }, async () => {
    const dir = await scratch()
    const { view, call } = await host()
    await vi.waitFor(() => { expect(view()?.status.state).toBe('connected') }, { timeout: 60_000 })

    const docx = join(dir, '季度汇报.docx')
    expect(await call('create_docx', { markdown: '# 季度汇报\n\n收入增长 12%。\n\n| 区域 | 收入 |\n|---|---|\n| 华东 | 420 |\n', out: docx }))
      .toMatchObject({ isError: false })
    const read = await call('docs_read', { file: docx })
    expect(read.isError).toBe(false)
    expect(read.text).toContain('季度汇报')
    expect(read.text).toContain('华东')

    // The workbook path runs the WASI sidecar as a second child under the same executable.
    const xlsx = join(dir, 'sales.xlsx')
    expect(await call('create_xlsx', { data: [['区域', '收入'], ['华东', 420], ['华南', 380], ['合计', '=SUM(B2:B3)']], out: xlsx }))
      .toMatchObject({ isError: false })
    const sheet = await call('sheet_read', { file: xlsx })
    expect(sheet.isError).toBe(false)
    expect(sheet.text).toContain('华南')
    expect(sheet.text).toContain('SUM(B2:B3)')
  })

  it('builds a deck from a page spec, reads it back and audits its layout', { timeout: 120_000 }, async () => {
    const dir = await scratch()
    const { view, call } = await host()
    await vi.waitFor(() => { expect(view()?.status.state).toBe('connected') }, { timeout: 60_000 })

    const pptx = join(dir, '路演.pptx')
    const title = { type: 'text', x: 80, y: 60, w: 1000, h: 80, paragraphs: [{ runs: [{ text: '贾维斯 2027 路演', sizePt: 36, bold: true, color: '#FFFFFF' }] }] }
    const point = { type: 'text', x: 80, y: 220, w: 1000, h: 60, paragraphs: [{ runs: [{ text: '本地生成，不出电脑', sizePt: 24, color: '#DDE6F5' }] }] }
    expect(await call('create_pptx', { spec: { pages: [{ background: '#101A2B', elements: [title, point] }] }, out: pptx }))
      .toMatchObject({ isError: false })
    const read = await call('slides_read', { file: pptx })
    expect(read.isError).toBe(false)
    expect(read.text).toContain('贾维斯 2027 路演')
    expect(read.text).toContain('本地生成，不出电脑')
    expect(await call('slides_audit', { file: pptx })).toMatchObject({ isError: false })
  })

  it('offers nothing when the pack is missing', async () => {
    const empty = await scratch()
    const { view, prompt } = await host({ packDirectory: empty })
    expect(view()).toBeUndefined()
    expect(await prompt()).not.toContain(GUIDANCE)
  })
})
