<p align="center">
  <a href="https://wukonai.com">
    <img src=".github/assets/urjarvis-logo.png" alt="URJARVIS" width="96" height="96" />
  </a>
</p>
<p align="center"><strong>URJARVIS (贾维斯)</strong> — Open-Source-KI-Coding- &amp; Multi-Computer-Orchestrierungs-Agent.</p>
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

**URJARVIS (贾维斯)** ist ein Open-Source-KI-Coding-Agent und eine Plattform zur rechnerübergreifenden Aufgabenorchestrierung für **Desktop (macOS, Windows, Linux)**, **Web** und **CLI / TUI**. Aufgebaut auf einer durchgängigen [Cordis](https://github.com/cordiverse/cordis)-Plugin-Architektur über [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness), ist jede Funktion modular erweiterbar.

URJARVIS arbeitet im reinen **Bring-Your-Own-Key-(BYOK)**-Modus – **ohne Telemetrie** und **ohne erzwungene Kontoanmeldung**. Verbinden Sie Anthropic Claude, OpenAI, Google Gemini, DeepSeek oder lokale Modelle (Ollama, vLLM, LM Studio) direkt unter **Settings → Models**.

## Schnellstart

### Voraussetzungen

- **Node.js** `>= 24.9.0` und **pnpm** `>= 11`
- **Git** `>= 2.38` (für isolierte Git-Worktrees pro Agent)
- Optional: **Go** `>= 1.24` (für `jarvis/winbridge`) und **Docker Compose** (für `jarvis/bot`)

### Aus dem Quellcode bauen & starten

Repository klonen, Abhängigkeiten installieren und Artefakte bauen:

```sh
git clone https://github.com/wukonai/urjarvis.git
cd urjarvis
pnpm install
pnpm run build
```

Desktop-App, lokale Web-Oberfläche (`http://127.0.0.1:3080`) oder Headless-CLI starten:

```sh
pnpm run start:desktop
pnpm dsh web
pnpm dsh --profile headless "Explain the architecture of this repo"
```

Bitte lesen Sie vor der Ausführung außerhalb einer Sandbox die [Sicherheitshinweise](SAFETY.md).

## Highlights

- **100 % Provider-Freiheit (BYOK)**: Eigene API-Schlüssel und Endpunkte für Claude, OpenAI, Gemini, DeepSeek, OpenRouter, Ollama oder vLLM lokal in **Settings → Models** hinterlegen.
- **Peer-to-Peer Multi-Computer-Dispatch (`dispatch_to_computer`)**: Koppeln Sie macOS-, Windows- und Linux-Rechner im LAN oder über Tailscale / Headscale mittels einmaliger, per RSA-2048-SHA-256-Zertifikat gepinnter Codes. Remote-Worker arbeiten in isolierten Git-Worktrees und können das Modell des Senders nutzen, ohne API-Schlüssel preiszugeben.
- **Parallele Git-Worktree-Subagenten (`delegate_in_worktree`)**: Starten Sie mehrere Hintergrund-Agenten gleichzeitig auf eigenen Branches und Worktrees ohne Dateikonflikte.
- **Issue-Intake & PR-Review-Loop**: Starten Sie Sessions direkt aus offenen GitHub- oder Linear-Issues und übergeben Sie fehlgeschlagene CI-Logs oder offene PR-/MR-Kommentare mit einem Klick an den Agenten.
- **Visueller Design-Modus & lokaler Browser**: Klicken Sie Elemente in der Desktop-Browservorschau an, um CSS-Selektor und React-Quellcodeposition zu zitieren, und automatisieren Sie Ihr installiertes Chrome oder Edge ohne zusätzlichen Browser-Download.
- **Integriertes GenOffice & Multi-Agent-Bot-Stack**: Erstellen und bearbeiten Sie `.docx`-, `.xlsx`- und `.pptx`-Dateien lokal per GenOffice-MCP und betreiben Sie Multi-Agent-Workspaces mit **URJARVIS Bot** ([`jarvis/bot/`](jarvis/bot/README.md)) sowie **WinBridge** ([`jarvis/winbridge/`](jarvis/winbridge/README.md)).

## Architektur

| Verzeichnis | Beschreibung | Lizenz |
| --- | --- | --- |
| `apps/desktop` · `apps/web` · `apps/cli` | Electron-Desktop-App, Web-UI und `dsh`-CLI/TUI-Launcher | MIT |
| [`packages/jarvis/`](packages/jarvis/README.md) | 9 URJARVIS-Cordis-Pakete: Marke, BYOK-Bundle, Browser, GenOffice, Worktree-Worker, Task-Intake, Review-Loop, Design-Modus und Remote-Worker | MIT |
| `packages/*` · `vendor/*` | Agent-Loop, Session-Persistenz, Sandbox, LSP, MCP, Forge und UI-Plugin-Ökosystem | MIT |
| [`jarvis/bot/`](jarvis/bot/README.md) | Selbstgehosteter Multi-Agenten- & Routine-Server (basierend auf Rakazo) | Apache-2.0 |
| [`jarvis/winbridge/`](jarvis/winbridge/README.md) | `urj-winbridge`: abhängigkeitsfreies Go-MCP-Gateway für Windows-Workstations | MIT |
| [`jarvis/`](jarvis/README.md) | Marken-Assets, Icon-Generatoren und CI-Hilfsskripte | MIT |

## Datenschutz & Sicherheit

- **Keine Telemetrie**: OTel-Session-Export und Produktanalysen sind standardmäßig deaktiviert.
- **Lokale Zugangsdaten**: API-Schlüssel verbleiben lokal in `~/.urjarvis-agent/.credentials.yaml` oder in Umgebungsvariablen.
- **Opt-in-Netzwerkdienst**: Der Port `47615` wird erst geöffnet, wenn Sie **Accept tasks** aktivieren, geschützt durch Zertifikats-Pinning und 256-Bit-Token-Hashes.

## Mitwirken

Issues, Pull Requests, Plugins und Übersetzungen sind herzlich willkommen! Details finden Sie im [Contributing Guide](CONTRIBUTING.md).

## Lizenz & Danksagungen

- **MIT License** — Kern-Harness und URJARVIS-Pakete ([LICENSE](LICENSE)), Copyright (c) 2026 DeepSeek & Copyright (c) 2026 WukonAI.
- **DeepSeek Harness** — Basiert auf der Open-Source-Laufzeitumgebung [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) (MIT).
- **Orca** — Worktree-Workflows, Review-Loop, Task-Intake und Design-Modus adaptieren Konzepte und Code aus [Orca](https://github.com/stablyai/orca) von Lovecast Inc. ([LICENSE-ORCA](LICENSE-ORCA), MIT).
- **Rakazo & GenOffice** — `jarvis/bot/` basiert auf [Rakazo](https://github.com/elie222/rakazo) (Apache-2.0), `@urjarvis/dsh-genoffice` bündelt GenOffice MCP (Apache-2.0). Weitere Hinweise siehe [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
