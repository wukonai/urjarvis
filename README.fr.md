<p align="center">
  <a href="https://wukonai.com">
    <img src=".github/assets/urjarvis-logo.png" alt="URJARVIS" width="96" height="96" />
  </a>
</p>
<p align="center"><strong>URJARVIS (贾维斯)</strong> — Agent open source de programmation IA et d’orchestration multi-ordinateurs.</p>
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

**URJARVIS (贾维斯)** est un agent de programmation IA et une plateforme d’orchestration de tâches multi-ordinateurs open source pour **Desktop (macOS, Windows, Linux)**, **Web** et **CLI / TUI**. Conçu sur une architecture entièrement modulaire propulsée par [Cordis](https://github.com/cordiverse/cordis) au-dessus de [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness), chaque fonctionnalité est un plugin indépendant.

URJARVIS fonctionne en mode **BYOK (Bring Your Own Key)** pur, avec **zéro télémétrie** et **aucune connexion de compte imposée**. Configurez directement Anthropic Claude, OpenAI, Google Gemini, DeepSeek ou vos modèles locaux (Ollama, vLLM, LM Studio) dans **Settings → Models**.

## Démarrage Rapide

### Prérequis

- **Node.js** `>= 24.9.0` et **pnpm** `>= 11`
- **Git** `>= 2.38` (pour l’isolation par Git worktree)
- Optionnel : **Go** `>= 1.24` (pour `jarvis/winbridge`) et **Docker Compose** (pour `jarvis/bot`)

### Compiler et lancer depuis les sources

Clonez le dépôt, installez les dépendances et compilez les artefacts :

```sh
git clone https://github.com/wukonai/urjarvis.git
cd urjarvis
pnpm install
pnpm run build
```

Lancez l’application Desktop, l’interface Web locale (`http://127.0.0.1:3080`) ou une tâche CLI :

```sh
pnpm run start:desktop
pnpm dsh web
pnpm dsh --profile headless "Explain the architecture of this repo"
```

Avant d’exécuter des commandes autonomes hors bac à sable, consultez la [notice de sécurité](SAFETY.md).

## Points Forts

- **Liberté totale de modèles (BYOK)** : Configurez vos propres clés API et points de terminaison pour Claude, OpenAI, Gemini, DeepSeek, OpenRouter, Ollama ou vLLM localement dans **Settings → Models**.
- **Dispatch P2P multi-ordinateurs (`dispatch_to_computer`)** : Appairez des machines macOS, Windows et Linux sur votre LAN ou via Tailscale / Headscale grâce à des codes à usage unique épinglant le certificat RSA-2048 SHA-256. Les tâches distantes s’exécutent dans des Git worktrees isolés et peuvent emprunter le modèle de l’émetteur sans jamais exposer vos clés API.
- **Sous-agents parallèles en Git Worktrees (`delegate_in_worktree`)** : Lancez plusieurs agents en arrière-plan sur des branches et worktrees distincts sans conflit de fichiers.
- **Prise en charge d’Issues & boucle de revue PR** : Démarrez une session isolée en un clic depuis une issue GitHub ou Linear, et injectez les journaux CI en échec ou les discussions PR/MR non résolues directement dans le compositeur.
- **Mode Design visuel & navigateur local sans téléchargement** : Cliquez sur n’importe quel élément DOM dans l’aperçu navigateur Desktop pour citer son sélecteur CSS et son composant React, et pilotez votre Chrome ou Edge local via Playwright.
- **GenOffice intégré & pile multi-agents Bot** : Créez et modifiez localement des documents `.docx`, `.xlsx` et `.pptx` via GenOffice MCP, et déployez des espaces multi-agents avec **URJARVIS Bot** ([`jarvis/bot/`](jarvis/bot/README.md)) et **WinBridge** ([`jarvis/winbridge/`](jarvis/winbridge/README.md)).

## Architecture

| Répertoire | Description | Licence |
| --- | --- | --- |
| `apps/desktop` · `apps/web` · `apps/cli` | Application Desktop Electron, interface Web et lanceur `dsh` CLI / TUI | MIT |
| [`packages/jarvis/`](packages/jarvis/README.md) | 9 paquets Cordis URJARVIS : marque, bundle BYOK, navigateur, GenOffice, worktree workers, task intake, review loop, design mode et remote workers | MIT |
| `packages/*` · `vendor/*` | Boucle d’agent, persistance des sessions, sandbox, LSP, MCP, Forge et plugins UI | MIT |
| [`jarvis/bot/`](jarvis/bot/README.md) | Serveur auto-hébergé d’espaces multi-agents et de routines (basé sur Rakazo) | Apache-2.0 |
| [`jarvis/winbridge/`](jarvis/winbridge/README.md) | `urj-winbridge` : passerelle Go MCP sans dépendance externe pour postes Windows | MIT |
| [`jarvis/`](jarvis/README.md) | Sources graphiques de la marque, générateurs d’icônes et scripts CI | MIT |

## Confidentialité et Sécurité

- **Zéro télémétrie** : L’export OTel des sessions et l’analytique produit sont désactivés par défaut.
- **Identifiants locaux** : Les clés API restent stockées localement dans `~/.urjarvis-agent/.credentials.yaml` ou dans vos variables d’environnement.
- **Écoute réseau explicite (Opt-in)** : Le port TCP `47615` n’est ouvert que lorsque vous activez **Accept tasks**, sécurisé par épinglage de certificat TLS auto-signé et hachage SHA-256 de jetons 256 bits.

## Contribuer

Les contributions, rapports de bugs, idées de plugins et traductions sont les bienvenus ! Consultez le [Guide de contribution](CONTRIBUTING.md).

## Licence et Remerciements

- **MIT License** — Cœur du runtime et paquets URJARVIS ([LICENSE](LICENSE)), Copyright (c) 2026 DeepSeek & Copyright (c) 2026 WukonAI.
- **DeepSeek Harness** — Construit sur le runtime open source [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) (MIT).
- **Orca** — Les flux worktree, la boucle de revue, la prise d’issues et le sélecteur d’éléments adaptent des travaux d’[Orca](https://github.com/stablyai/orca) par Lovecast Inc. ([LICENSE-ORCA](LICENSE-ORCA), MIT).
- **Rakazo & GenOffice** — `jarvis/bot/` s’appuie sur [Rakazo](https://github.com/elie222/rakazo) (Apache-2.0) et `@urjarvis/dsh-genoffice` embarque GenOffice MCP (Apache-2.0). Voir [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) pour l’ensemble des notices tierces.
