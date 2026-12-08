<p align="center">
  <a href="https://wukonai.com">
    <img src=".github/assets/urjarvis-logo.png" alt="URJARVIS" width="96" height="96" />
  </a>
</p>
<p align="center"><strong>URJARVIS (贾维斯)</strong> — ИИ-агент с открытым исходным кодом для программирования и оркестрации задач между компьютерами.</p>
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

**URJARVIS (贾维斯)** — это открытый ИИ-агент для разработки и распределения задач между несколькими компьютерами, доступный на **Desktop (macOS, Windows, Linux)**, в **Web** и через **CLI / TUI**. Проект построен на полностью плагинной архитектуре [Cordis](https://github.com/cordiverse/cordis) поверх [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness).

URJARVIS работает в чистом режиме **BYOK (Bring Your Own Key)** — **без телеметрии** и **без принудительной авторизации**. Подключайте Anthropic Claude, OpenAI, Google Gemini, DeepSeek или локальные модели (Ollama, vLLM, LM Studio) напрямую в разделе **Settings → Models**.

## Быстрый старт

### Требования

- **Node.js** `>= 24.9.0` и **pnpm** `>= 11`
- **Git** `>= 2.38` (для изоляции агентов в отдельных Git worktree)
- Опционально: **Go** `>= 1.24` (для `jarvis/winbridge`) и **Docker Compose** (для `jarvis/bot`)

### Сборка и запуск из исходного кода

Клонируйте репозиторий, установите зависимости и соберите артефакты:

```sh
git clone https://github.com/wukonai/urjarvis.git
cd urjarvis
pnpm install
pnpm run build
```

Запустите настольное приложение, локальный Web-интерфейс (`http://127.0.0.1:3080`) или CLI-задачу:

```sh
pnpm run start:desktop
pnpm dsh web
pnpm dsh --profile headless "Explain the architecture of this repo"
```

Перед запуском автономных команд вне песочницы ознакомьтесь с [правилами безопасности](SAFETY.md).

## Ключевые возможности

- **Полная свобода выбора моделей (BYOK)**: Настраивайте собственные API-ключи и эндпоинты для Claude, OpenAI, Gemini, DeepSeek, OpenRouter, Ollama или vLLM локально в **Settings → Models**.
- **P2P-распределение задач между компьютерами (`dispatch_to_computer`)**: Связывайте компьютеры с macOS, Windows и Linux в локальной сети или через Tailscale / Headscale по одноразовым кодам с закреплением сертификата RSA-2048 SHA-256. Удалённые задачи выполняются в изолированных Git worktree и могут безопасно заимствовать модель отправителя без передачи API-ключей.
- **Параллельные субагенты в Git Worktree (`delegate_in_worktree`)**: Запускайте несколько фоновых агентов одновременно в отдельных ветках и worktree без конфликтов файлов.
- **Работа с задачами и цикл ревью PR**: Открывайте изолированные сессии напрямую из задач GitHub и Linear, а также передавайте логи упавших CI-проверок и нерешённые комментарии PR/MR прямо в чат агента.
- **Визуальный режим дизайна и локальный браузер**: Выбирайте любой DOM-элемент во встроенном браузере Desktop-приложения с привязкой к CSS-селектору и исходному коду React; управляйте установленным Chrome или Edge через Playwright без скачивания лишних бинарников.
- **Встроенный GenOffice и мультиагентный стек Bot**: Создавайте и редактируйте файлы `.docx`, `.xlsx` и `.pptx` локально с помощью GenOffice MCP, а также разворачивайте мультиагентные пространства **URJARVIS Bot** ([`jarvis/bot/`](jarvis/bot/README.md)) и мост для Windows-станций **WinBridge** ([`jarvis/winbridge/`](jarvis/winbridge/README.md)).

## Архитектура

| Каталог | Описание | Лицензия |
| --- | --- | --- |
| `apps/desktop` · `apps/web` · `apps/cli` | Настольное приложение Electron, Web-интерфейс и CLI / TUI лаунчер `dsh` | MIT |
| [`packages/jarvis/`](packages/jarvis/README.md) | 9 пакетов Cordis для URJARVIS: бренд, BYOK-бандл, браузер, GenOffice, worktree-воркеры, импорт задач, цикл ревью, режим дизайна и удалённые воркеры | MIT |
| `packages/*` · `vendor/*` | Ядро цикла агента, хранение сессий, песочница, LSP, MCP, Forge и UI-плагины | MIT |
| [`jarvis/bot/`](jarvis/bot/README.md) | Self-hosted сервер мультиагентной совместной работы и расписаний (на базе Rakazo) | Apache-2.0 |
| [`jarvis/winbridge/`](jarvis/winbridge/README.md) | `urj-winbridge`: Go MCP-шлюз без внешних зависимостей для рабочих станций Windows | MIT |
| [`jarvis/`](jarvis/README.md) | Исходники бренда, генераторы иконок и скрипты CI | MIT |

## Конфиденциальность и безопасность

- **Нулевая телеметрия**: Экспорт OTel-сессий и продуктовая аналитика отключены по умолчанию.
- **Локальное хранение ключей**: API-ключи хранятся только локально в `~/.urjarvis-agent/.credentials.yaml` или в переменных окружения.
- **Приём задач только по явному согласию**: TCP-порт `47615` открывается только после включения переключателя **Accept tasks** и защищён закреплением TLS-сертификата и SHA-256 хешами 256-битных токенов.

## Участие в разработке

Мы рады баг-репортам, Pull Request'ам, новым плагинам и переводам! Перед отправкой изменений ознакомьтесь с [Руководством участника](CONTRIBUTING.md).

## Лицензия и благодарности

- **MIT License** — Ядро и пакеты URJARVIS ([LICENSE](LICENSE)), Copyright (c) 2026 DeepSeek & Copyright (c) 2026 WukonAI.
- **DeepSeek Harness** — Построено на базе открытой плагинной платформы [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) (MIT).
- **Orca** — Сценарии worktree, цикл ревью, импорт задач и выбор DOM-элементов адаптируют решения из [Orca](https://github.com/stablyai/orca) от Lovecast Inc. ([LICENSE-ORCA](LICENSE-ORCA), MIT).
- **Rakazo и GenOffice** — `jarvis/bot/` основан на [Rakazo](https://github.com/elie222/rakazo) (Apache-2.0), а `@urjarvis/dsh-genoffice` включает движок GenOffice MCP (Apache-2.0). Полный перечень сторонних лицензий приведён в [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
