---
description: "Browser tools for the URJARVIS (贾维斯) edition: DeepSeek Harness's Playwright provider on the Edge or Chrome the computer already has."
kind: "package-reference"
---

# @urjarvis/dsh-browser-urjarvis

English | [中文](README.zh.md)

## Summary

This plugin mounts DeepSeek Harness's Playwright provider (`@deepseek-ai/dsh-experimental-browser-use-playwright-mcp`, unchanged) on the Chromium-family browser the computer already has, so no browser is downloaded. It looks for Microsoft Edge first on Windows and Chrome first on macOS and Linux. Without such a browser, the provider is not mounted and no browser tools are offered. `@urjarvis/dsh-jarvis-bundle` mounts it beside `@deepseek-ai/dsh-browser-use`.

## Table of Contents

- [Use this package](#use-this-package)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

| Config | Default | Meaning |
|:--|:--|:--|
| `headless` | `true` | Run the browser without a window. |
| `toolCallTimeoutMs` | absent | Per-call timeout of one browser tool; the MCP client default when absent. |

`findBrowser()` returns the first installed executable from `browserCandidates()`: on Windows, Edge then Chrome under `ProgramFiles(x86)`, `ProgramFiles` and `LOCALAPPDATA`; on macOS, Chrome, Edge, then Chromium under `/Applications` and `~/Applications`; on Linux, Chrome, Chromium, then Edge under `/usr/bin`.

-----

<a id="model-experience"></a>
## Model Experience

Indirectly, through the Playwright provider, whose browser tools, server instructions and screenshots reach the model unchanged.

#### KV Cache effect

Mounting or not mounting the provider decides whether its tool definitions are in the request; the provider's own README describes the effect of its tools.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Fixed install locations.** Only the standard install folders are searched; a browser installed elsewhere is not found, and no setting names one.
- **Found at load.** The browser is looked up when the plugin loads; one installed later is used after the next restart.

-----

<a id="dev-note"></a>
### Dev Note

`tests/browser.spec.ts` checks the candidate paths of each platform and that the provider is mounted only when a browser is found.
