#!/usr/bin/env node
/**
 * Build the GenOffice pack of @urjarvis/dsh-genoffice (packages/jarvis/genoffice/pack/) from a
 * genspark-ai/genoffice checkout. GenOffice is Apache-2.0 except its ee/ directory, which is never bundled.
 *
 * The pack is one CommonJS file serving GenOffice's own MCP tools on stdio; every command runs in that
 * process and nothing is downloaded at run time. Left out: search, image and media (they send data to a
 * cloud provider), open and selection (they drive the GenOffice desktop window), capabilities (cloud
 * settings), install, skill and mcp (they change other programs' settings), and render, slides_render and
 * create_pdf (they need the GenOffice desktop renderer; DeepSeek Harness's office_render and office_convert
 * do that job here). The texts that pointed the model at the left-out tools now point at those two.
 *
 * Needs the checkout's npm dependencies (`npm ci` in it). xlsx-sidecar.wasm and its WASI runner
 * xlsx-sidecar-wasi.cjs come from --wasm-from, a directory holding xlsx-sidecar-wasi.cjs and
 * wasm/xlsx-sidecar.wasm built from the same commit (for example, the existing packages/jarvis/genoffice/pack
 * directory). pdfium.wasm comes from the checkout, so it matches the
 * pdfium glue code in the bundle.
 *
 * Usage: node jarvis/scripts/build-genoffice-pack.mjs --upstream <genoffice checkout> --wasm-from <dir>
 */

import { createHash } from 'node:crypto'
import { execFileSync, spawn } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const PACK_DIR = join(root, 'packages', 'jarvis', 'genoffice', 'pack')
const { values: cli } = parseArgs({ options: { upstream: { type: 'string' }, 'wasm-from': { type: 'string' } } })
if (cli.upstream === undefined || cli['wasm-from'] === undefined) {
  console.error('usage: node jarvis/scripts/build-genoffice-pack.mjs --upstream <genoffice checkout> --wasm-from <dir>')
  process.exit(2)
}
const UPSTREAM_DIR = resolve(cli.upstream)
const WASM_FROM = resolve(cli['wasm-from'])
const CLI_SRC_DIR = join(UPSTREAM_DIR, 'packages', 'cli', 'src')
if (!existsSync(join(UPSTREAM_DIR, 'packages', 'cli', 'package.json'))) {
  throw new Error(`no GenOffice checkout at ${UPSTREAM_DIR}`)
}
if (!existsSync(join(UPSTREAM_DIR, 'node_modules', 'jsdom', 'package.json'))) {
  throw new Error(`the checkout at ${UPSTREAM_DIR} has no npm dependencies; run npm ci in it first`)
}
const sidecarRunner = join(WASM_FROM, 'xlsx-sidecar-wasi.cjs')
const sidecarWasm = join(WASM_FROM, 'wasm', 'xlsx-sidecar.wasm')
for (const file of [sidecarRunner, sidecarWasm]) {
  if (!existsSync(file)) throw new Error(`--wasm-from has no ${relative(WASM_FROM, file)}`)
}

const upstreamRequire = createRequire(join(UPSTREAM_DIR, 'packages', 'cli', 'package.json'))
const { build } = upstreamRequire('esbuild')
const pdfiumWasm = upstreamRequire.resolve('@embedpdf/pdfium/pdfium.wasm')
const jsdomDefaultCss = readFileSync(
  join(UPSTREAM_DIR, 'node_modules', 'jsdom', 'lib', 'jsdom', 'browser', 'default-stylesheet.css'),
  'utf8',
)
const cliPkg = JSON.parse(readFileSync(join(UPSTREAM_DIR, 'packages', 'cli', 'package.json'), 'utf8'))
const cliVersion = `${cliPkg.version}-urjarvis-mcp`
const upstreamCommit = execFileSync('git', ['-C', UPSTREAM_DIR, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()

/** Commands left out of the registry; see the header. */
const DROPPED_COMMANDS = ['capabilities', 'image', 'install', 'mcp', 'media', 'open', 'render', 'search', 'selection', 'skill']
/** MCP tools left out; the deck_* tools stay. */
const DROPPED_TOOLS = ['capabilities', 'create_pdf', 'image', 'media', 'open', 'render', 'search', 'selection', 'slides_render']
/** Tools the pack must serve, checked against the built server. */
const EXPECTED_TOOLS = [
  'convert', 'create_docx', 'create_pptx', 'create_xlsx', 'deck_build', 'deck_page', 'deck_replace', 'deck_start',
  'docs_apply', 'docs_check', 'docs_read', 'guide', 'info', 'merge', 'pdf_read', 'sheet_apply', 'sheet_check',
  'sheet_read', 'slides_apply', 'slides_audit', 'slides_check', 'slides_read', 'slides_replace',
]

/**
 * Replace the one occurrence of `from`; a missing or repeated match means upstream changed, so the build stops.
 * @param {string} source @param {string} from @param {string} to @param {string} file @returns {string}
 */
function replaceOnce(source, from, to, file) {
  const at = source.indexOf(from)
  if (at === -1 || source.includes(from, at + from.length)) {
    throw new Error(`${file}: expected exactly one ${JSON.stringify(from.slice(0, 80))}`)
  }
  return source.slice(0, at) + to + source.slice(at + from.length)
}

/** @param {string} path @returns {string} */
const readSource = path => readFileSync(path, 'utf8').replaceAll('\r\n', '\n')

/** The tool texts named slides_render to look at pages; office_render does that here. */
const LOOK = /(?<!name: ')slides_render/gu

const mcpEntrySource = `
import { serveStdio } from './mcp/server'

const compactSchemas = /^(1|true|yes|on)$/i.test(process.env.GENOFFICE_MCP_COMPACT_SCHEMAS?.trim() ?? '')
serveStdio({ cwd: process.cwd(), env: process.env, log: (m) => process.stderr.write(m + '\\n'), compactSchemas }).then(
  () => process.exit(0),
  (err) => {
    process.stderr.write(\`genoffice-mcp: \${err instanceof Error ? (err.stack ?? err.message) : String(err)}\\n\`)
    process.exit(1)
  },
)
`

const headlessAppExportSource = `
import { readFileSync, writeFileSync } from 'node:fs'
import { basename, extname } from 'node:path'
import { CliError, EXIT } from '../result'
import { blankDocument, closeDocument, documentHtml, fillFromHtml, openDocument, saveDocument } from './docx'
import { htmlToMarkdown, markdownToDocx } from './markdown'

export async function exportViaApp(input, target, outputPath, opts = {}) {
  const fromExt = extname(input).slice(1).toLowerCase()
  if (target === 'html' && fromExt === 'docx') {
    const doc = await openDocument(readFileSync(input))
    try {
      const exported = documentHtml(doc)
      const title = basename(input, extname(input))
      const fullHtml = [
        '<!doctype html>',
        '<html><head><meta charset="utf-8"><title>' +
          title.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]) +
          '</title></head><body>',
        exported.html,
        '</body></html>',
      ].join('\\n')
      writeFileSync(outputPath, fullHtml, 'utf8')
      return {
        outputPath,
        summary: \`exported \${basename(input)} to HTML (embedded headless)\`,
      }
    } finally {
      closeDocument(doc)
    }
  }

  if (target === 'docx' && (fromExt === 'html' || fromExt === 'htm')) {
    const rawHtml = readFileSync(input, 'utf8')
    const bodyMatch = /<body[^>]*>([\\s\\S]*?)<\\/body>/i.exec(rawHtml)
    const fragment = (bodyMatch ? bodyMatch[1] : rawHtml).trim()
    try {
      const doc = await blankDocument()
      try {
        fillFromHtml(doc, fragment)
        const bytes = await saveDocument(doc)
        writeFileSync(outputPath, bytes)
        return {
          outputPath,
          summary: \`converted \${basename(input)} to DOCX (embedded headless)\`,
        }
      } finally {
        closeDocument(doc)
      }
    } catch {
      const md = await htmlToMarkdown(fragment)
      const bytes = await markdownToDocx(md, { file: input, ctx: { cwd: process.cwd(), env: opts.env ?? process.env } })
      writeFileSync(outputPath, bytes)
      return {
        outputPath,
        summary: \`converted \${basename(input)} to DOCX via Markdown fallback (embedded headless)\`,
      }
    }
  }

  throw new CliError(
    EXIT.app,
    \`Converting .\${fromExt || '?'} to .\${target} is done with office_convert in URJARVIS, not with GenOffice (将 .\${fromExt || '?'} 转为 .\${target} 请用 office_convert)\`,
    { mode: 'embedded_headless', from: fromExt, to: target },
  )
}

export function parseEnvelope() {
  return null
}
`;

const rawTextPlugin = {
  name: 'raw-text',
  setup(b) {
    b.onResolve({ filter: /\?raw$/ }, args => ({
      path: resolve(args.resolveDir, args.path.replace(/\?raw$/, '')),
      namespace: 'raw-text',
    }))
    b.onLoad({ filter: /.*/, namespace: 'raw-text' }, args => ({ contents: readFileSync(args.path, 'utf8'), loader: 'text' }))
  },
}

const urjarvisPlugin = {
  name: 'urjarvis-genoffice-mcp',
  setup(b) {
    // 1. The entry serves the MCP tools on stdio.
    b.onResolve({ filter: /^virtual:genoffice-mcp-entry$/ }, () => ({
      path: join(CLI_SRC_DIR, '__urjarvis_mcp_entry__.ts'),
      namespace: 'urjarvis-mcp-entry',
    }))
    b.onLoad({ filter: /.*/, namespace: 'urjarvis-mcp-entry' }, () => ({
      contents: mcpEntrySource,
      resolveDir: CLI_SRC_DIR,
      loader: 'ts',
    }))

    // 1a. The registry without the left-out commands, and no CLI run of its own inside the bundle.
    b.onLoad({ filter: /packages[\\/]cli[\\/]src[\\/]cli\.ts$/ }, args => {
      let src = readSource(args.path)
      for (const command of DROPPED_COMMANDS) {
        src = replaceOnce(src, `import { ${command}Command } from './commands/${command}'\n`, '', 'cli.ts')
        src = replaceOnce(src, `    .register(${command}Command)\n`, '', 'cli.ts')
      }
      src = replaceOnce(
        src,
        "const isMain =\n  typeof require !== 'undefined' && typeof module !== 'undefined' && require.main === module",
        'const isMain = false',
        'cli.ts',
      )
      return { contents: src, resolveDir: dirname(args.path), loader: 'ts' }
    })

    // 1b. The tool list without the left-out tools, and texts that name the tools this edition has.
    b.onLoad({ filter: /packages[\\/]cli[\\/]src[\\/]mcp[\\/]tools\.ts$/ }, args => {
      let src = readSource(args.path)
      src = replaceOnce(
        src,
        "const GUI_OPEN =\n  'A file open in a GenOffice tab is refused without force (the editor would overwrite the edit on its next save).'",
        "const GUI_OPEN = ''",
        'tools.ts',
      )
      src = replaceOnce(
        src,
        "      {\n        key: 'render',\n        kind: 'boolean',\n        description:\n          'render one PNG per slide after writing and return them as images (detail.previews); starts a hidden GenOffice process for a few seconds',\n      },\n",
        '',
        'tools.ts',
      )
      src = replaceOnce(
        src,
        'Set render=true to get the slide PNGs back in the same call and audit=true for the geometry findings; otherwise run slides_render and slides_audit after.',
        'Set audit=true for the geometry findings, or run slides_audit after.',
        'tools.ts',
      )
      src = replaceOnce(
        src,
        'Targets that need layout (to pdf, docx to html, html to docx) start a hidden GenOffice process for 1-6 s.',
        'To convert to pdf, use office_convert instead.',
        'tools.ts',
      )
      // After the text swap, which would otherwise rename slides_render in the list of tools to leave out.
      src = replaceOnce(
        src.replace(LOOK, 'office_render'),
        'export function resolveTools(registry: CommandRegistry): ResolvedTool[] {\n  return TOOLS.map((tool) => resolveTool(tool, registry))\n}',
        `const URJARVIS_DROPPED = new Set(${JSON.stringify(DROPPED_TOOLS)})\n`
          + 'export function resolveTools(registry: CommandRegistry): ResolvedTool[] {\n'
          + '  return TOOLS.filter((tool) => !URJARVIS_DROPPED.has(tool.name)).map((tool) => resolveTool(tool, registry))\n}',
        'tools.ts',
      )
      return { contents: src, resolveDir: dirname(args.path), loader: 'ts' }
    })

    // 1c. What the server tells the model before any tool is called.
    b.onLoad({ filter: /packages[\\/]cli[\\/]src[\\/]mcp[\\/]server\.ts$/ }, args => {
      let src = readSource(args.path)
      src = replaceOnce(
        src,
        "'GenOffice: create, read, convert, edit and render Office documents locally (docx, xlsx, pptx, pdf, md, html, csv). The app need not be running; render, convert-to-pdf and create_pdf start a hidden GenOffice process for a few seconds.'",
        "'GenOffice: create, read, convert and edit Office documents on this computer (docx, xlsx, pptx, pdf, md, html, csv). To look at pages, or to convert to pdf, use office_render and office_convert; when they are not in your tools, load the office skill first.'",
        'server.ts',
      )
      src = replaceOnce(
        src,
        "'Paths are absolute, or relative to the working directory the server was started in. Only search, image and media send data off the machine, to the provider configured in GenOffice.',",
        "'Give absolute paths. Nothing is sent off this computer.',",
        'server.ts',
      )
      src = replaceOnce(
        src,
        "  'A file open in a GenOffice tab is not written unless force is set. Do not call open unless the user asks to see the file.',\n",
        '',
        'server.ts',
      )
      return { contents: src.replace(LOOK, 'office_render'), resolveDir: dirname(args.path), loader: 'ts' }
    })

    // 1d. The staged deck flow: no cloud settings to report, and office_render to look.
    b.onLoad({ filter: /packages[\\/]cli[\\/]src[\\/]mcp[\\/]deck\.ts$/ }, args => {
      let src = readSource(args.path)
      src = replaceOnce(
        src,
        "runJson(['capabilities'], ctx),",
        "Promise.resolve({ ok: { status: 'ok', command: 'capabilities', summary: 'offline', detail: { image_search: false, note: 'No image search here: leave image_queries empty; use shapes, charts and pictures the user gives.' } } }),",
        'deck.ts',
      )
      return { contents: src.replace(LOOK, 'office_render'), resolveDir: dirname(args.path), loader: 'ts' }
    })

    // 2. Replace app-export.ts so docx <-> html runs in-process and nothing tries to start or suggest
    //    GenOffice Desktop.
    b.onLoad({ filter: /packages[\\/]cli[\\/]src[\\/]formats[\\/]app-export\.ts$/ }, () => ({
      contents: headlessAppExportSource,
      resolveDir: join(CLI_SRC_DIR, 'formats'),
      loader: 'ts',
    }));

    // 3. Inline jsdom in dom.ts instead of searching external node_modules on disk.
    b.onLoad({ filter: /packages[\\/]cli[\\/]src[\\/]dom\.ts$/ }, (args) => {
      const src = readFileSync(args.path, 'utf8');
      const patched = src.replace(
        /async function loadJsdom\(\): Promise<typeof import\('jsdom'\)> \{[\s\S]*?\n\}/,
        `async function loadJsdom(): Promise<typeof import('jsdom')> {\n  return require('jsdom') as typeof import('jsdom')\n}`,
      );
      if (patched === src) {
        throw new Error('Failed to patch loadJsdom() in packages/cli/src/dom.ts');
      }
      return { contents: patched, resolveDir: dirname(args.path), loader: 'ts' };
    });

    // 4. Auto-discover bundled wasm/pdfium.wasm and xlsx-sidecar-wasi.cjs next to the bundle.
    b.onLoad({ filter: /packages[\\/]cli[\\/]src[\\/]resources\.ts$/ }, (args) => {
      let src = readFileSync(args.path, 'utf8');
      src = src.replace(
        'if (process.env.GENOFFICE_PDFIUM_WASM) return process.env.GENOFFICE_PDFIUM_WASM',
        `if (process.env.GENOFFICE_PDFIUM_WASM) return process.env.GENOFFICE_PDFIUM_WASM\n  const siblingPdfium = join(scriptDir(), 'wasm', 'pdfium.wasm')\n  if (existsSync(siblingPdfium)) return siblingPdfium`,
      );
      src = src.replace(
        'if (process.env.XLSX_SIDECAR_PATH) return process.env.XLSX_SIDECAR_PATH',
        `if (process.env.XLSX_SIDECAR_PATH) return process.env.XLSX_SIDECAR_PATH\n  const siblingWasiSidecar = join(scriptDir(), 'xlsx-sidecar-wasi.cjs')\n  if (existsSync(siblingWasiSidecar)) return siblingWasiSidecar`,
      );
      return { contents: src, resolveDir: dirname(args.path), loader: 'ts' };
    });

    // 5. Inline jsdom's default-stylesheet.css & neutralize xhr-sync-worker.js disk resolution.
    b.onLoad(
      { filter: /node_modules[\\/]jsdom[\\/]lib[\\/]jsdom[\\/]living[\\/]helpers[\\/]style-rules\.js$/ },
      (args) => {
        const src = readFileSync(args.path, 'utf8');
        const patched = src.replace(
          /const defaultStyleSheet = fs\.readFileSync\([\s\S]*?\);/,
          `const defaultStyleSheet = ${JSON.stringify(jsdomDefaultCss)};`,
        );
        if (patched === src) {
          throw new Error('Failed to inline default-stylesheet.css in jsdom style-rules.js');
        }
        return { contents: patched, resolveDir: dirname(args.path), loader: 'js' };
      },
    );
    b.onLoad(
      { filter: /node_modules[\\/]jsdom[\\/]lib[\\/]jsdom[\\/]living[\\/]xhr[\\/]XMLHttpRequest-impl\.js$/ },
      (args) => {
        const src = readFileSync(args.path, 'utf8');
        const patched = src.replace(
          'const syncWorkerFile = require.resolve("./xhr-sync-worker.js");',
          'const syncWorkerFile = __filename;',
        );
        if (patched === src) {
          throw new Error('Failed to patch xhr-sync-worker.js in jsdom XMLHttpRequest-impl.js');
        }
        return { contents: patched, resolveDir: dirname(args.path), loader: 'js' };
      },
    );

    // 6. Patch XlsxSidecarClient to execute `.cjs` WASI sidecars via `process.execPath`
    //    with Windows drive (`C:\...` <-> `/c/...`) WASI path translation.
    b.onLoad(
      { filter: /apps[\\/]sheets[\\/]src[\\/]main[\\/]xlsx-sidecar-client\.ts$/ },
      (args) => {
        let src = readFileSync(args.path, 'utf8');
        const helperCode = `
const WASI_OUT_PATH_KEYS = new Set(['path', 'outputDir', 'targetPath', 'sourcePath', 'contentPath', 'patchPath'])
const WASI_IN_PATH_KEYS = new Set(['path', 'resolvedPath', 'sourcePath', 'targetPath'])

function toWasiGuestValue(val: unknown, isWasiWin: boolean): unknown {
  if (!isWasiWin || val === null || val === undefined) return val
  if (Array.isArray(val)) return val.map((item) => toWasiGuestValue(item, isWasiWin))
  if (typeof val === 'object') {
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
      if (typeof v === 'string' && WASI_OUT_PATH_KEYS.has(k)) {
        const m = /^(?:\\\\\\\\\\?\\\\)?([A-Za-z]):[\\\\/](.*)$/.exec(v)
        out[k] = m ? '/' + m[1]!.toLowerCase() + '/' + m[2]!.replace(/\\\\/g, '/') : v
      } else {
        out[k] = toWasiGuestValue(v, isWasiWin)
      }
    }
    return out
  }
  return val
}

function fromWasiGuestValue(val: unknown, isWasiWin: boolean): unknown {
  if (!isWasiWin || val === null || val === undefined) return val
  if (Array.isArray(val)) return val.map((item) => fromWasiGuestValue(item, isWasiWin))
  if (typeof val === 'object') {
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
      if (typeof v === 'string' && WASI_IN_PATH_KEYS.has(k)) {
        const m = /^\\/([a-z])\\/(.*)$/.exec(v)
        out[k] = m ? m[1]!.toUpperCase() + ':\\\\' + m[2]!.replace(/\\//g, '\\\\') : v
      } else {
        out[k] = fromWasiGuestValue(v, isWasiWin)
      }
    }
    return out
  }
  return val
}
`;
        src = src.replace('export class XlsxSidecarClient {', helperCode + '\nexport class XlsxSidecarClient {');
        src = src.replace(
          `    const payload = JSON.stringify({\n      version: PROTOCOL_VERSION,\n      requestId,\n      ...command,\n    })`,
          `    const isWasiWin = process.platform === 'win32' && /\\.(?:c|m)?js$/i.test(this.binaryPath)\n    const normalizedCommand = toWasiGuestValue(command, isWasiWin) as Record<string, unknown>\n    const payload = JSON.stringify({\n      version: PROTOCOL_VERSION,\n      requestId,\n      ...normalizedCommand,\n    })`,
        );
        src = src.replace(
          `      child = spawn(this.binaryPath, [], {\n        stdio: ['pipe', 'pipe', 'pipe'],\n        windowsHide: true,\n      })`,
          `      const isJsSidecar = /\\.(?:c|m)?js$/i.test(this.binaryPath)\n      child = spawn(\n        isJsSidecar ? process.execPath : this.binaryPath,\n        isJsSidecar ? ['--no-warnings', this.binaryPath] : [],\n        {\n          stdio: ['pipe', 'pipe', 'pipe'],\n          windowsHide: true,\n        },\n      )`,
        );
        src = src.replace(
          `    if (response.ok) {\n      pending.resolve(response.result)\n      return\n    }`,
          `    if (response.ok) {\n      const isWasiWin = process.platform === 'win32' && /\\.(?:c|m)?js$/i.test(this.binaryPath)\n      pending.resolve(fromWasiGuestValue(response.result, isWasiWin))\n      return\n    }`,
        );
        if (!src.includes('isJsSidecar')) {
          throw new Error('Failed to patch XlsxSidecarClient for WASI runner');
        }
        return { contents: src, resolveDir: dirname(args.path), loader: 'ts' };
      },
    );
  },
}

rmSync(PACK_DIR, { recursive: true, force: true })
mkdirSync(join(PACK_DIR, 'wasm'), { recursive: true })
const outBundle = join(PACK_DIR, 'genoffice-mcp.cjs')

console.log('[genoffice-mcp] bundling genoffice-mcp.cjs')
const buildResult = await build({
  entryPoints: ['virtual:genoffice-mcp-entry'],
  absWorkingDir: UPSTREAM_DIR,
  outfile: outBundle,
  bundle: true,
  minify: true,
  legalComments: 'none',
  platform: 'node',
  target: 'node20',
  format: 'cjs',
  logLevel: 'warning',
  metafile: true,
  define: {
    'import.meta.url': '__cliImportMetaUrl',
    __GENOFFICE_VERSION__: JSON.stringify(cliVersion),
  },
  banner: {
    js: [
      '/* GenOffice (Apache-2.0) MCP server for URJARVIS, built by jarvis/scripts/build-genoffice-pack.mjs; see LICENSE.genoffice, NOTICE.genoffice and THIRD_PARTY_NOTICES.md */',
      "const __cliImportMetaUrl = require('node:url').pathToFileURL(__filename).href;",
      `const __cliAppVersion = ${JSON.stringify(cliVersion)};`,
    ].join('\n'),
  },
  jsx: 'automatic',
  // jsdom is bundled; these stay out and are never reached by the kept commands.
  external: ['electron', 'mermaid', '@rhwp/core', 'canvas'],
  loader: { '.css': 'empty', '.ttf': 'empty', '.woff': 'empty', '.woff2': 'empty', '.svg': 'empty', '.png': 'empty' },
  plugins: [rawTextPlugin, urjarvisPlugin],
})

const bundleText = readFileSync(outBundle, 'utf8')
if (/\brequire\((["'])electron\1\)/.test(bundleText)) throw new Error('genoffice-mcp.cjs requires electron')
if (/\brequire\((["'])jsdom\1\)/.test(bundleText)) throw new Error('genoffice-mcp.cjs left jsdom external')

// Release checks: nothing from ee/, no copyleft or restricted licence, notices from what was bundled.
const inputPaths = Object.keys(buildResult.metafile.inputs).filter(input => !input.includes(':') || /^[A-Za-z]:/.test(input))
const rel = input => relative(UPSTREAM_DIR, resolve(UPSTREAM_DIR, input)).replaceAll(sep, '/')
const eeInputs = inputPaths.map(rel).filter(path => path === 'ee' || path.startsWith('ee/'))
if (eeInputs.length > 0) throw new Error(`upstream ee/ must never be bundled, found: ${eeInputs.slice(0, 5).join(', ')}`)

const COPYLEFT = /(^|[^L])GPL|AGPL|SSPL|BUSL|Commons-Clause/i
const packages = new Map()
for (const input of inputPaths.map(rel)) {
  const match = /(?:^|\/)node_modules\/((?:@[^/]+\/)?[^/]+)\//.exec(input)
  if (!match || packages.has(match[1])) continue
  const pkgJson = join(UPSTREAM_DIR, input.slice(0, match.index + match[0].length), 'package.json')
  if (!existsSync(pkgJson)) continue
  const pkg = JSON.parse(readFileSync(pkgJson, 'utf8'))
  const license = typeof pkg.license === 'string'
    ? pkg.license
    : pkg.license?.type ?? pkg.licenses?.map(entry => entry.type).join(' OR ') ?? 'UNKNOWN'
  const repository = typeof pkg.repository === 'string' ? pkg.repository : pkg.repository?.url ?? ''
  packages.set(match[1], { name: match[1], version: pkg.version ?? '?', license, repository })
}
const noticeRows = [...packages.values()].sort((a, b) => a.name.localeCompare(b.name))
// A dual licence lets the user take the permissive side; only a package whose every alternative is restricted is refused.
const restricted = license => license.replace(/[()]/g, '').split(/\s+OR\s+/i).every(alternative => COPYLEFT.test(alternative))
const copyleft = noticeRows.filter(row => restricted(row.license))
if (copyleft.length > 0) {
  throw new Error(`bundled packages with a copyleft or restricted licence: ${copyleft.map(row => `${row.name} (${row.license})`).join(', ')}`)
}
const unknownLicense = noticeRows.filter(row => /^(UNKNOWN|UNLICENSED)$/i.test(row.license))
if (unknownLicense.length > 0) console.warn(`[genoffice-mcp] no licence declared for: ${unknownLicense.map(row => row.name).join(', ')}`)
writeFileSync(join(PACK_DIR, 'THIRD_PARTY_NOTICES.md'), [
  '# Third-party notices (GenOffice MCP pack)',
  '',
  `Generated by jarvis/scripts/build-genoffice-pack.mjs from GenOffice upstream commit ${upstreamCommit}.`,
  'The bundle contains GenOffice (Apache-2.0, see LICENSE.genoffice and NOTICE.genoffice) and the',
  'packages below. The upstream `ee/` directory is not part of this bundle.',
  '',
  '| Package | Version | Licence | Repository |',
  '|---|---|---|---|',
  ...noticeRows.map(row => `| ${row.name} | ${row.version} | ${row.license} | ${row.repository.replace(/^git\+/, '')} |`),
  '',
].join('\n'), 'utf8')
copyFileSync(join(UPSTREAM_DIR, 'LICENSE'), join(PACK_DIR, 'LICENSE.genoffice'))
copyFileSync(join(UPSTREAM_DIR, 'NOTICE'), join(PACK_DIR, 'NOTICE.genoffice'))
copyFileSync(sidecarRunner, join(PACK_DIR, 'xlsx-sidecar-wasi.cjs'))
copyFileSync(sidecarWasm, join(PACK_DIR, 'wasm', 'xlsx-sidecar.wasm'))
copyFileSync(pdfiumWasm, join(PACK_DIR, 'wasm', 'pdfium.wasm'))

const upstreamOwned = inputPaths.map(rel).filter(path => !path.includes('node_modules/') && !path.startsWith('..')).sort()
const sourceHash = createHash('sha256')
for (const path of upstreamOwned) {
  sourceHash.update(path + '\n')
  sourceHash.update(createHash('sha256').update(readFileSync(join(UPSTREAM_DIR, path))).digest())
}

/**
 * Start the built server and list its tools over stdio, the way the MCP client will.
 * @returns {Promise<string[]>} the tool names, sorted.
 */
async function listTools() {
  const child = spawn(process.execPath, [outBundle], { stdio: ['pipe', 'pipe', 'inherit'], env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' } })
  const replies = new Map()
  let buffer = ''
  child.stdout.setEncoding('utf8')
  child.stdout.on('data', chunk => {
    buffer += chunk
    for (let end = buffer.indexOf('\n'); end !== -1; end = buffer.indexOf('\n')) {
      const line = buffer.slice(0, end).trim()
      buffer = buffer.slice(end + 1)
      if (line === '') continue
      const message = JSON.parse(line)
      replies.get(message.id)?.(message)
    }
  })
  const call = (id, method, params) => new Promise((resolveCall, reject) => {
    const timer = setTimeout(() => reject(new Error(`${method}: no reply in 60 s`)), 60_000)
    replies.set(id, message => {
      clearTimeout(timer)
      if (message.error !== undefined) reject(new Error(`${method}: ${JSON.stringify(message.error)}`))
      else resolveCall(message.result)
    })
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n')
  })
  try {
    await call(1, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'build-genoffice-pack', version: '1' } })
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n')
    const listed = await call(2, 'tools/list', {})
    return listed.tools.map(tool => tool.name).sort()
  } finally {
    child.kill()
  }
}

const tools = await listTools()
const missing = EXPECTED_TOOLS.filter(tool => !tools.includes(tool))
const leftOver = DROPPED_TOOLS.filter(tool => tools.includes(tool))
if (missing.length > 0 || leftOver.length > 0 || tools.length !== EXPECTED_TOOLS.length) {
  throw new Error(`unexpected tool list: ${tools.join(', ')}`)
}

/** @param {string} path @returns {{ path: string, size_bytes: number, sha256: string }} */
function fileInfo(path) {
  const abs = join(PACK_DIR, path)
  return { path, size_bytes: statSync(abs).size, sha256: createHash('sha256').update(readFileSync(abs)).digest('hex') }
}

const manifest = {
  schema_version: 1,
  name: 'urjarvis-genoffice-mcp',
  version: cliVersion,
  entry: 'genoffice-mcp.cjs',
  upstream: {
    repository: 'https://github.com/genspark-ai/genoffice.git',
    commit: upstreamCommit,
    spdx_license: 'Apache-2.0',
    excluded: ['ee/'],
    source_files: upstreamOwned.length,
    source_sha256: sourceHash.digest('hex'),
    third_party_packages: noticeRows.length,
    xlsx_sidecar: 'xlsx-sidecar.wasm and xlsx-sidecar-wasi.cjs copied from the --wasm-from directory',
  },
  dropped_tools: DROPPED_TOOLS,
  tools,
  files: [
    'genoffice-mcp.cjs',
    'xlsx-sidecar-wasi.cjs',
    'wasm/xlsx-sidecar.wasm',
    'wasm/pdfium.wasm',
    'THIRD_PARTY_NOTICES.md',
    'LICENSE.genoffice',
    'NOTICE.genoffice',
  ].map(fileInfo),
}
writeFileSync(join(PACK_DIR, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n', 'utf8')
console.log(`[genoffice-mcp] done: ${tools.length} tools, ${(statSync(outBundle).size / 1048576).toFixed(1)} MB bundle`)
