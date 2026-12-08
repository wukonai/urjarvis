<p align="center">
  <a href="https://wukonai.com">
    <img src=".github/assets/urjarvis-logo.png" alt="URJARVIS" width="96" height="96" />
  </a>
</p>
<p align="center"><strong>URJARVIS (贾维斯)</strong> — Agente de programación con IA y orquestación multicomputadora de código abierto.</p>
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

**URJARVIS (贾维斯)** es un agente de programación con IA y una plataforma de orquestación de tareas entre múltiples computadoras de código abierto para **Escritorio (macOS, Windows, Linux)**, **Web** y **CLI / TUI**. Construido sobre una arquitectura integral de plugins [Cordis](https://github.com/cordiverse/cordis) encima de [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness), cada capacidad es modular y extensible.

URJARVIS funciona en modo **BYOK (Bring Your Own Key)** puro, con **cero telemetría** y **sin inicio de sesión obligatorio**. Conecta Anthropic Claude, OpenAI, Google Gemini, DeepSeek o modelos locales (Ollama, vLLM, LM Studio) directamente en **Settings → Models**.

## Inicio Rápido

### Requisitos previos

- **Node.js** `>= 24.9.0` y **pnpm** `>= 11`
- **Git** `>= 2.38` (para aislar cada agente en su propio Git worktree)
- Opcional: **Go** `>= 1.24` (para `jarvis/winbridge`) y **Docker Compose** (para `jarvis/bot`)

### Compilar y ejecutar desde el código fuente

Clona el repositorio, instala las dependencias y compila los artefactos:

```sh
git clone https://github.com/wukonai/urjarvis.git
cd urjarvis
pnpm install
pnpm run build
```

Inicia la aplicación de escritorio, la interfaz Web local (`http://127.0.0.1:3080`) o una tarea por CLI:

```sh
pnpm run start:desktop
pnpm dsh web
pnpm dsh --profile headless "Explain the architecture of this repo"
```

Antes de ejecutar tareas autónomas fuera de un entorno aislado, consulta el [aviso de seguridad](SAFETY.md).

## Características Principales

- **Libertad total de proveedores (BYOK)**: Configura tus propias claves API y endpoints para Claude, OpenAI, Gemini, DeepSeek, OpenRouter, Ollama o vLLM localmente en **Settings → Models**.
- **Despacho P2P entre computadoras (`dispatch_to_computer`)**: Vincula equipos macOS, Windows y Linux en LAN o Tailscale / Headscale mediante códigos de un solo uso fijados con certificados RSA-2048 SHA-256. Las tareas remotas se ejecutan en Git worktrees aislados y pueden tomar prestado el modelo del emisor sin exponer claves API.
- **Subagentes paralelos en Git Worktrees (`delegate_in_worktree`)**: Ejecuta múltiples agentes en segundo plano sobre ramas y worktrees independientes sin conflictos de archivos.
- **Admisión de Issues y ciclo de revisión de PR**: Inicia sesiones aisladas directamente desde issues de GitHub o Linear, y envía registros de CI fallidos o hilos de revisión de PR/MR directamente al chat del agente.
- **Modo Diseño visual y navegador local**: Haz clic en cualquier elemento DOM dentro del navegador lateral de escritorio para citar su selector CSS y ubicación en código React; automatiza tu Chrome o Edge instalado sin descargas adicionales.
- **GenOffice integrado y pila multiagente Bot**: Genera y edita archivos `.docx`, `.xlsx` y `.pptx` localmente mediante GenOffice MCP, y despliega espacios multiagente con **URJARVIS Bot** ([`jarvis/bot/`](jarvis/bot/README.md)) y **WinBridge** ([`jarvis/winbridge/`](jarvis/winbridge/README.md)).

## Arquitectura

| Directorio | Descripción | Licencia |
| --- | --- | --- |
| `apps/desktop` · `apps/web` · `apps/cli` | Aplicación Electron de escritorio, interfaz Web y lanzador `dsh` CLI / TUI | MIT |
| [`packages/jarvis/`](packages/jarvis/README.md) | 9 paquetes Cordis de URJARVIS: marca, bundle BYOK, navegador, GenOffice, worktree workers, task intake, review loop, modo diseño y remote workers | MIT |
| `packages/*` · `vendor/*` | Bucle central del agente, persistencia de sesiones, sandbox, LSP, MCP, Forge y ecosistema UI | MIT |
| [`jarvis/bot/`](jarvis/bot/README.md) | Servidor autohospedado de colaboración multiagente y rutinas (basado en Rakazo) | Apache-2.0 |
| [`jarvis/winbridge/`](jarvis/winbridge/README.md) | `urj-winbridge`: pasarela Go MCP sin dependencias para estaciones Windows | MIT |
| [`jarvis/`](jarvis/README.md) | Recursos de marca, generadores de iconos y utilidades de CI | MIT |

## Privacidad y Seguridad

- **Cero telemetría**: La exportación OTel de sesiones y la analítica de escritorio están desactivadas por defecto.
- **Credenciales locales**: Las claves API se guardan únicamente en `~/.urjarvis-agent/.credentials.yaml` o en variables de entorno locales.
- **Escucha bajo consentimiento explícito**: El puerto TCP `47615` solo escucha cuando activas **Accept tasks**, protegido con fijación de certificados TLS autofirmados y hashes de token de 256 bits.

## Contribuir

¡Las contribuciones, reportes de errores, nuevos plugins y traducciones son bienvenidos! Consulta la [Guía de Contribución](CONTRIBUTING.md).

## Licencia y Agradecimientos

- **MIT License** — Núcleo y paquetes URJARVIS ([LICENSE](LICENSE)), Copyright (c) 2026 DeepSeek & Copyright (c) 2026 WukonAI.
- **DeepSeek Harness** — Construido sobre el runtime de plugins de código abierto [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) (MIT).
- **Orca** — Los flujos de worktree, ciclo de revisión, admisión de tareas y modo diseño adaptan patrones de [Orca](https://github.com/stablyai/orca) de Lovecast Inc. ([LICENSE-ORCA](LICENSE-ORCA), MIT).
- **Rakazo y GenOffice** — `jarvis/bot/` se basa en [Rakazo](https://github.com/elie222/rakazo) (Apache-2.0) y `@urjarvis/dsh-genoffice` integra GenOffice MCP (Apache-2.0). Consulta [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) para ver todos los avisos de terceros.
