<p align="center">
  <a href="https://wukonai.com">
    <img src=".github/assets/urjarvis-logo.png" alt="URJARVIS" width="96" height="96" />
  </a>
</p>
<p align="center"><strong>URJARVIS (贾维斯)</strong> — Agente open source de codificação com IA e orquestração entre múltiplos computadores.</p>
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

**URJARVIS (贾维斯)** é um agente de codificação com IA e uma plataforma open source de orquestração de tarefas entre múltiplos computadores para **Desktop (macOS, Windows, Linux)**, **Web** e **CLI / TUI**. Construído sobre uma arquitetura 100% baseada em plugins [Cordis](https://github.com/cordiverse/cordis) acima do [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness), cada recurso funciona como um módulo independente.

O URJARVIS opera em modo **BYOK (Bring Your Own Key)** puro, com **zero telemetria** e **sem login obrigatório**. Conecte Anthropic Claude, OpenAI, Google Gemini, DeepSeek ou modelos locais (Ollama, vLLM, LM Studio) diretamente em **Settings → Models**.

## Início Rápido

### Pré-requisitos

- **Node.js** `>= 24.9.0` e **pnpm** `>= 11`
- **Git** `>= 2.38` (usado para isolar agentes em Git worktrees dedicados)
- Opcional: **Go** `>= 1.24` (para `jarvis/winbridge`) e **Docker Compose** (para `jarvis/bot`)

### Compilar e executar a partir do código-fonte

Clone o repositório, instale as dependências e gere os artefatos:

```sh
git clone https://github.com/wukonai/urjarvis.git
cd urjarvis
pnpm install
pnpm run build
```

Inicie o aplicativo Desktop, a interface Web local (`http://127.0.0.1:3080`) ou uma tarefa via CLI:

```sh
pnpm run start:desktop
pnpm dsh web
pnpm dsh --profile headless "Explain the architecture of this repo"
```

Antes de executar comandos autônomos fora do sandbox, leia o [aviso de segurança](SAFETY.md).

## Destaques

- **Liberdade total de provedores (BYOK)**: Configure suas próprias chaves de API e endpoints para Claude, OpenAI, Gemini, DeepSeek, OpenRouter, Ollama ou vLLM localmente em **Settings → Models**.
- **Despacho P2P entre computadores (`dispatch_to_computer`)**: Pareie máquinas macOS, Windows e Linux via LAN ou Tailscale / Headscale usando códigos descartáveis com fixação de certificado RSA-2048 SHA-256. As tarefas remotas rodam em novos Git worktrees e podem emprestar o modelo do computador remetente sem expor chaves de API.
- **Subagentes paralelos em Git Worktrees (`delegate_in_worktree`)**: Execute vários agentes em segundo plano em branches e worktrees separados sem conflito de arquivos.
- **Entrada de Issues e ciclo de revisão de PR**: Inicie sessões isoladas a partir de issues do GitHub ou Linear com um clique e envie logs de CI com falha ou comentários de PR/MR direto para o chat do agente.
- **Modo Design visual e navegador local**: Clique em qualquer elemento DOM no navegador lateral do Desktop para citar seu seletor CSS e origem no código React; automatize o Chrome ou Edge já instalado sem downloads extras.
- **GenOffice integrado e stack multiagente Bot**: Crie e edite arquivos `.docx`, `.xlsx` e `.pptx` localmente com ferramentas GenOffice MCP, além de operar espaços multiagentes com **URJARVIS Bot** ([`jarvis/bot/`](jarvis/bot/README.md)) e **WinBridge** ([`jarvis/winbridge/`](jarvis/winbridge/README.md)).

## Arquitetura

| Diretório | Descrição | Licença |
| --- | --- | --- |
| `apps/desktop` · `apps/web` · `apps/cli` | Aplicativo Desktop Electron, Web UI e inicializador `dsh` CLI / TUI | MIT |
| [`packages/jarvis/`](packages/jarvis/README.md) | 9 pacotes Cordis do URJARVIS: marca, bundle BYOK, navegador, GenOffice, worktree workers, task intake, review loop, modo design e remote workers | MIT |
| `packages/*` · `vendor/*` | Loop principal do agente, persistência de sessão, sandbox, LSP, MCP, Forge e ecossistema UI | MIT |
| [`jarvis/bot/`](jarvis/bot/README.md) | Servidor self-hosted de colaboração multiagente e rotinas (baseado em Rakazo) | Apache-2.0 |
| [`jarvis/winbridge/`](jarvis/winbridge/README.md) | `urj-winbridge`: gateway Go MCP sem dependências externas para estações Windows | MIT |
| [`jarvis/`](jarvis/README.md) | Recursos visuais da marca, geradores de ícones e scripts auxiliares de CI | MIT |

## Privacidade e Segurança

- **Zero telemetria**: A exportação OTel de sessões e a telemetria de produto ficam desativadas por padrão.
- **Credenciais locais**: Suas chaves de API permanecem somente em `~/.urjarvis-agent/.credentials.yaml` ou em variáveis de ambiente locais.
- **Escuta sob ativação explícita**: A porta TCP `47615` só aceita conexões quando você ativa **Accept tasks**, protegida por certificado TLS autoassinado fixado e hashes SHA-256 de tokens de 256 bits.

## Como Contribuir

Contribuições, relatos de bugs, ideias de plugins e traduções são muito bem-vindos! Leia o [Guia de Contribuição](CONTRIBUTING.md).

## Licença e Agradecimentos

- **MIT License** — Núcleo e pacotes URJARVIS ([LICENSE](LICENSE)), Copyright (c) 2026 DeepSeek & Copyright (c) 2026 WukonAI.
- **DeepSeek Harness** — Construído sobre o runtime open source [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) (MIT).
- **Orca** — Fluxos de worktree, ciclo de revisão, entrada de tarefas e modo design adaptam padrões do [Orca](https://github.com/stablyai/orca) da Lovecast Inc. ([LICENSE-ORCA](LICENSE-ORCA), MIT).
- **Rakazo & GenOffice** — `jarvis/bot/` utiliza [Rakazo](https://github.com/elie222/rakazo) (Apache-2.0) e `@urjarvis/dsh-genoffice` empacota o motor GenOffice MCP (Apache-2.0). Veja todos os avisos em [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
