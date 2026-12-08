<p align="center">
  <a href="https://wukonai.com">
    <img src=".github/assets/urjarvis-logo.png" alt="URJARVIS" width="96" height="96" />
  </a>
</p>
<p align="center"><strong>URJARVIS (贾维斯)</strong> — Open-source AI coding &amp; multi-computer orchestration agent.</p>
<p align="center">
  <a href="https://github.com/wukonai/urjarvis/releases"><img alt="Release" src="https://img.shields.io/github/v/release/wukonai/urjarvis?style=flat-square&include_prereleases" /></a>
  <a href="LICENSE"><img alt="License: MIT" src="https://img.shields.io/badge/license-MIT-blue?style=flat-square" /></a>
  <a href="https://wukonai.com"><img alt="Website" src="https://img.shields.io/badge/website-wukonai.com-111827?style=flat-square" /></a>
  <a href="https://github.com/wukonai/urjarvis/actions/workflows/ci.yml"><img alt="CI" src="https://img.shields.io/github/actions/workflow/status/wukonai/urjarvis/ci.yml?branch=main&style=flat-square" /></a>
</p>
<p align="center">
  <a href="README.md">English</a> |
  <a href="README.zh.md">简体中文</a> |
  <a href="README.zht.md">繁體中文</a> |
  <a href="README.ja.md">日本語</a> |
  <a href="README.ko.md">한국어</a> |
  <a href="README.de.md">Deutsch</a> |
  <a href="README.es.md">Español</a> |
  <a href="README.fr.md">Français</a> |
  <a href="README.ru.md">Русский</a> |
  <a href="README.br.md">Português (Brasil)</a> |
  <a href="README.ar.md">العربية</a> |
  <a href="README.it.md">Italiano</a>
</p>

---

**URJARVIS (贾维斯)** is an open-source AI coding agent and multi-computer task orchestration platform for **Desktop (macOS, Windows, Linux)**, **Web**, and **CLI / TUI**. Built on an all-plugin [Cordis](https://github.com/cordiverse/cordis) runtime over open-source [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness), every capability—from model providers and sandboxed tools to multi-machine dispatch—is a modular plugin.

URJARVIS ships with **zero telemetry**, **no mandatory startup login**, **full Bring-Your-Own-Key (BYOK) freedom**, and **optional dual-region URJARVIS Cloud** (`wukonai.com` via Google/Microsoft/Apple OAuth 2.0 + PKCE; `wukonai.cn` via Mainland China SMS/phone). Connect Anthropic Claude, OpenAI, Google Gemini, DeepSeek, or local models (Ollama, vLLM, LM Studio) directly in **Settings → Models** for free, or sign into URJARVIS Cloud whenever you want managed access.

## Quick Start

### Prerequisites

- **Node.js** `>= 24.9.0` and **pnpm** `>= 11`
- **Git** `>= 2.38` (used for isolated per-agent worktrees)
- Optional: **Go** `>= 1.24` (for `jarvis/winbridge`) and **Docker Compose** (for `jarvis/bot`)

### Build & Run from Source

Clone the repository, install workspace dependencies, and build artifacts:

```sh
git clone https://github.com/wukonai/urjarvis.git
cd urjarvis
pnpm install
pnpm run build
```

Launch the Desktop app, the local Web UI (`http://127.0.0.1:3080`), or a headless CLI task:

```sh
pnpm run start:desktop
pnpm dsh web
pnpm dsh --profile headless "Explain the architecture of this repo"
```

Before running autonomous commands outside a sandbox, review the [safety notice](SAFETY.md).

## Highlights

- **100% Provider Freedom (BYOK) + Optional Dual-Region Cloud**: Configure API keys and custom endpoints for Claude, OpenAI, Gemini, DeepSeek, OpenRouter, Ollama, or vLLM locally in **Settings → Models**, or optionally sign into URJARVIS Cloud (`wukonai.com` prepaid Global OAuth / `wukonai.cn` Mainland China SMS).
- **Peer-to-Peer Multi-Computer Dispatch (`dispatch_to_computer`)**: Pair macOS, Windows, and Linux workstations over LAN or Tailscale/Headscale using one-time RSA-2048 SHA-256 certificate-pinned pairing codes. Dispatch coding tasks from the sidebar **Multi-computer dispatch** page or chat composer; remote workers run in fresh Git worktrees and can borrow the sender's model without exposing API keys.
- **Parallel Git Worktree Workers (`delegate_in_worktree`)**: Spawn concurrent background subagents on dedicated Git branches and worktrees so parallel agents never overwrite each other's files.
- **Issue Intake & PR Review Loop**: Browse open GitHub and Linear issues inside the sidebar to launch branch-isolated sessions in one click, and send failing CI logs or unresolved PR/MR review threads directly into the agent composer.
- **Visual Design Mode & Zero-Download Browser**: Pick any live element in the Desktop sidebar browser to quote its CSS selector, DOM text, and React component source location; automate your installed Chrome or Edge via Playwright without extra browser downloads.
- **Built-in GenOffice & Companion Multi-Agent Stack**: Create and edit `.docx`, `.xlsx`, and `.pptx` files locally with bundled GenOffice MCP tools, run 24/7 multi-agent spaces with **URJARVIS Bot** ([`jarvis/bot/`](jarvis/bot/README.md)), and bridge Linux agents to Windows desktop/CAD software via **WinBridge** ([`jarvis/winbridge/`](jarvis/winbridge/README.md)).

## Architecture

| Directory | Description | License |
| --- | --- | --- |
| `apps/desktop` · `apps/web` · `apps/cli` | Electron Desktop shell, browser Web UI, and `dsh` CLI / TUI launcher | MIT |
| [`packages/jarvis/`](packages/jarvis/README.md) | 11 URJARVIS Cordis packages: brand, dual-region Cloud account & model route, BYOK bundle, browser, GenOffice, worktree workers, task intake, review loop, design mode, and remote workers | MIT |
| `packages/*` · `vendor/*` | Core agent loop, session persistence, sandbox, LSP, MCP, forge, and UI plugin ecosystem | MIT |
| [`jarvis/bot/`](jarvis/bot/README.md) | Self-hosted multi-agent workspace & routine server (built on Rakazo) | Apache-2.0 |
| [`jarvis/winbridge/`](jarvis/winbridge/README.md) | `urj-winbridge`: zero-dependency Go MCP gateway for Windows workstations | MIT |
| [`jarvis/`](jarvis/README.md) | Brand vector/icon generators and CI helpers | MIT |

## Privacy & Security

- **Zero Telemetry**: Session OTel export and desktop product analytics are disabled in the URJARVIS bundle by default.
- **Local Credentials**: API keys live locally under `~/.urjarvis-agent/.credentials.yaml` (or environment variables) and are never uploaded to third-party relays.
- **Opt-In Peer Listener**: Cross-computer dispatch listens on TCP port `47615` **only** after you explicitly turn on **Accept tasks** on that computer, authenticated via pinned self-signed TLS certificates and 256-bit bearer token hashes.

## Contributing

Contributions, bug reports, plugin ideas, and translations are welcome! Please read the [Contributing Guide](CONTRIBUTING.md) before opening a pull request.

## License & Acknowledgements

- **MIT License** — Core harness and URJARVIS packages ([LICENSE](LICENSE)), Copyright (c) 2026 DeepSeek & Copyright (c) 2026 WukonAI.
- **DeepSeek Harness** — Built upon the open-source [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) plugin runtime (MIT).
- **Orca** — Worktree workflow, review loop, task intake, and design-mode element picker adapt patterns and code from [Orca](https://github.com/stablyai/orca) by Lovecast Inc. ([LICENSE-ORCA](LICENSE-ORCA), MIT).
- **Rakazo & GenOffice** — `jarvis/bot/` builds on [Rakazo](https://github.com/elie222/rakazo) (Apache-2.0), and `@urjarvis/dsh-genoffice` bundles the open-source GenOffice MCP engine (Apache-2.0). Full dependency attributions are listed in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
