<p align="center">
  <a href="https://wukonai.com">
    <img src=".github/assets/urjarvis-logo.png" alt="URJARVIS" width="96" height="96" />
  </a>
</p>
<p align="center"><strong>URJARVIS (贾维斯)</strong> — Agente IA open source per il coding e l’orchestrazione multi-computer.</p>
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

**URJARVIS (贾维斯)** è un agente di programmazione IA e una piattaforma open source di orchestrazione multi-computer per **Desktop (macOS, Windows, Linux)**, **Web** e **CLI / TUI**. Basato su un’architettura interamente a plugin [Cordis](https://github.com/cordiverse/cordis) sopra [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness), ogni funzionalità è modulare ed estensibile.

URJARVIS opera in modalità **BYOK (Bring Your Own Key)** pura, con **zero telemetria** e **nessun login obbligatorio**. Collega Anthropic Claude, OpenAI, Google Gemini, DeepSeek o modelli locali (Ollama, vLLM, LM Studio) direttamente in **Settings → Models**.

## Avvio Rapido

### Prerequisiti

- **Node.js** `>= 24.9.0` e **pnpm** `>= 11`
- **Git** `>= 2.38` (per isolare gli agenti in Git worktree dedicati)
- Opzionale: **Go** `>= 1.24` (per `jarvis/winbridge`) e **Docker Compose** (per `jarvis/bot`)

### Compilazione ed esecuzione dai sorgenti

Clona il repository, installa le dipendenze e compila gli artefatti:

```sh
git clone https://github.com/wukonai/urjarvis.git
cd urjarvis
pnpm install
pnpm run build
```

Avvia l’app Desktop, l’interfaccia Web locale (`http://127.0.0.1:3080`) o un task CLI headless:

```sh
pnpm run start:desktop
pnpm dsh web
pnpm dsh --profile headless "Explain the architecture of this repo"
```

Prima di eseguire comandi autonomi fuori dalla sandbox, consulta l’[informativa sulla sicurezza](SAFETY.md).

## Punti di Forza

- **Massima libertà di provider (BYOK)**: Configura localmente chiavi API ed endpoint personalizzati per Claude, OpenAI, Gemini, DeepSeek, OpenRouter, Ollama o vLLM in **Settings → Models**.
- **Dispatch P2P multi-computer (`dispatch_to_computer`)**: Abbina macchine macOS, Windows e Linux su LAN o Tailscale / Headscale tramite codici monouso con certificate pinning RSA-2048 SHA-256. I task remoti girano in Git worktree isolati e possono prendere in prestito il modello del mittente senza esporre chiavi API.
- **Sub-agenti paralleli su Git Worktree (`delegate_in_worktree`)**: Avvia più agenti in background su branch e worktree separati senza conflitti sui file.
- **Issue Intake & PR Review Loop**: Apri sessioni isolate direttamente da issue GitHub o Linear con un clic e invia log CI falliti o discussioni PR/MR irrisolte direttamente nella chat dell’agente.
- **Design Mode visuale & browser locale**: Seleziona qualsiasi elemento DOM nel browser integrato Desktop per citarne selettore CSS e posizione nel codice React; automatizza Chrome o Edge installati localmente senza download aggiuntivi.
- **GenOffice integrato & stack multi-agente Bot**: Crea e modifica file `.docx`, `.xlsx` e `.pptx` in locale tramite GenOffice MCP, ed esegui spazi multi-agente self-hosted con **URJARVIS Bot** ([`jarvis/bot/`](jarvis/bot/README.md)) e **WinBridge** ([`jarvis/winbridge/`](jarvis/winbridge/README.md)).

## Architettura

| Directory | Descrizione | Licenza |
| --- | --- | --- |
| `apps/desktop` · `apps/web` · `apps/cli` | App Desktop Electron, Web UI e launcher `dsh` CLI / TUI | MIT |
| [`packages/jarvis/`](packages/jarvis/README.md) | 9 pacchetti Cordis URJARVIS: brand, bundle BYOK, browser, GenOffice, worktree workers, task intake, review loop, design mode e remote workers | MIT |
| `packages/*` · `vendor/*` | Agent loop, persistenza sessioni, sandbox, LSP, MCP, Forge ed ecosistema plugin UI | MIT |
| [`jarvis/bot/`](jarvis/bot/README.md) | Server self-hosted per collaborazione multi-agente e routine (basato su Rakazo) | Apache-2.0 |
| [`jarvis/winbridge/`](jarvis/winbridge/README.md) | `urj-winbridge`: gateway Go MCP senza dipendenze esterne per workstation Windows | MIT |
| [`jarvis/`](jarvis/README.md) | Risorse grafiche del brand, generatori di icone e script di supporto CI | MIT |

## Privacy e Sicurezza

- **Zero telemetria**: L’esportazione OTel delle sessioni e le analisi prodotto sono disattivate per impostazione predefinita.
- **Credenziali locali**: Le chiavi API restano memorizzate solo localmente in `~/.urjarvis-agent/.credentials.yaml` o nelle variabili d’ambiente.
- **Listener di rete Opt-in**: La porta TCP `47615` entra in ascolto solo dopo aver attivato esplicitamente **Accept tasks**, protetta da pinning del certificato TLS autofirmato e hash SHA-256 di token a 256 bit.

## Contribuire

Contributi, segnalazioni di bug, nuovi plugin e traduzioni sono i benvenuti! Leggi la [Guida ai contributi](CONTRIBUTING.md).

## Licenza e Riconoscimenti

- **MIT License** — Runtime principale e pacchetti URJARVIS ([LICENSE](LICENSE)), Copyright (c) 2026 DeepSeek & Copyright (c) 2026 WukonAI.
- **DeepSeek Harness** — Basato sul runtime open source [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) (MIT).
- **Orca** — I flussi worktree, il ciclo di revisione, l’importazione issue e il selettore DOM adattano pattern e codice da [Orca](https://github.com/stablyai/orca) di Lovecast Inc. ([LICENSE-ORCA](LICENSE-ORCA), MIT).
- **Rakazo & GenOffice** — `jarvis/bot/` è basato su [Rakazo](https://github.com/elie222/rakazo) (Apache-2.0) e `@urjarvis/dsh-genoffice` include il motore GenOffice MCP (Apache-2.0). Vedi [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) per tutte le informative di terze parti.
