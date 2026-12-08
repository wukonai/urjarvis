---
description: "GenOffice, the Office engine built into the URJARVIS (贾维斯) edition: tools that create, read, edit and check .docx, .xlsx and .pptx files on this computer."
kind: "package-reference"
---

# @urjarvis/dsh-genoffice

English | [中文](README.zh.md)

## Summary

This plugin registers GenOffice, the Office engine built into the URJARVIS (贾维斯) edition, as the MCP server `genoffice`. Its tools create, read, edit and check .docx, .xlsx and .pptx files, build a presentation page by page, read PDFs and merge documents. The server is the pack in `pack/`, built from GenOffice (Apache-2.0), and runs on stdio under the current executable, so everything stays on the computer. The plugin also adds a system prompt section that points the model at the tools.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

The plugin injects `mcpManager` and `systemPrompt`; `@urjarvis/dsh-jarvis-bundle` mounts it as `genoffice`.

| Config | Default | Meaning |
|:--|:--|:--|
| `toolLoading` | `on-demand` | `on-demand` keeps GenOffice's tools out of each agent's tool list until it loads them; `eager` sends all of them. |
| `compactSchemas` | `false` | Advertise op parameters as plain arrays instead of the typed per-op schema, for a small context budget. |
| `toolCallTimeoutMs` | absent | Per-call timeout of one GenOffice tool; the MCP client default when absent. |
| `packDirectory` | `''` | Directory holding the pack; empty means the pack shipped with this package. |

The 23 tools are named `mcp__genoffice__<tool>`: `convert`, `create_docx`, `create_pptx`, `create_xlsx`, `deck_build`, `deck_page`, `deck_replace`, `deck_start`, `docs_apply`, `docs_check`, `docs_read`, `guide`, `info`, `merge`, `pdf_read`, `sheet_apply`, `sheet_check`, `sheet_read`, `slides_apply`, `slides_audit`, `slides_check`, `slides_read` and `slides_replace`. DeepSeek Harness's own `office_render`, `office_convert` and `office_recalculate` are unchanged and remain the way to look at pages and to convert to PDF.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

`jarvis/scripts/build-genoffice-pack.mjs` builds `pack/` from GenOffice without its `ee/` directory and writes `pack/manifest.json` with each file's size and SHA-256 and the tool list. `serverEntry()` runs `pack/genoffice-mcp.cjs` with `ELECTRON_RUN_AS_NODE=1`, so the desktop app's executable runs it as Node, and with `GENOFFICE_AUDIT_LOG=off`, because the Session already records every tool call.

-----

<a id="model-experience"></a>
## Model Experience

### GenOffice system prompt section

#### What the model sees

Every system prompt carries the section `genoffice` at the order of the MCP server sections, while the plugin is loaded and the pack exists.

##### GenOffice guidance

```markdown
Tools named `mcp__genoffice__*` come from GenOffice, the Office engine built into URJARVIS (贾维斯); call it GenOffice in replies, not MCP. Prefer them to writing Python for .docx, .xlsx and .pptx files: a create_* tool for a new file, the matching *_read tool then *_apply to edit one, and deck_start, deck_page and deck_build for a longer presentation someone will present. Call `guide` for the op reference before writing ops, and give absolute paths. To look at the pages, or to convert to PDF, use office_render and office_convert; load the office skill when they are not in your tools.
```

#### Token effect

The section adds one fixed paragraph to every system prompt.

#### KV Cache effect

The section is stable while the plugin stays loaded; loading or unloading the plugin changes the system prompt and may invalidate prefix reuse.

### GenOffice tools

#### What the model sees

With the default `on-demand` loading, the tools are listed by name until the agent loads them; a loaded tool carries GenOffice's own description and JSON schema under `mcp__genoffice__<tool>`. Results are GenOffice's text through the normal tool-result pipeline.

#### Token effect

Loaded tool definitions add their schemas to each request; `compactSchemas` makes op parameters plain arrays to shorten them. Calls add their arguments and results to the history.

#### KV Cache effect

Loading a tool changes the tool list once; an unchanged list keeps its prefix. Results append to the history.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Pack built separately.** A checkout without a built pack registers nothing and logs a warning; `jarvis/scripts/build-genoffice-pack.mjs` builds it.
- **Tools left out.** The pack is built without GenOffice's `ee/` directory and drops the tools listed under `dropped_tools` in `pack/manifest.json`, including `create_pdf`, `render`, `slides_render` and `search`.
- **Generic tool cards.** The client shows GenOffice calls as generic MCP tool cards.

-----

<a id="dev-note"></a>
### Dev Note

`tests/genoffice.spec.ts` checks the server entry and the manifest against the pack's files, then runs the pack on the MCP manager: it writes and reads back a Word document and a workbook, builds and audits a deck, and checks that the tools and the guidance go away with the plugin and that a missing pack offers nothing.
