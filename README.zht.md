<p align="center">
  <a href="https://wukonai.com">
    <img src=".github/assets/urjarvis-logo.png" alt="URJARVIS" width="96" height="96" />
  </a>
</p>
<p align="center"><strong>URJARVIS (賈維斯)</strong> — 開源 AI 程式開發與多電腦協同派活智慧體。</p>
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

**URJARVIS（賈維斯）** 是一款支援 **桌面端（macOS、Windows、Linux）**、**Web 端**與 **CLI / TUI** 的開源 AI 程式開發與跨電腦任務編排平台。基於開源 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 的全外掛化 [Cordis](https://github.com/cordiverse/cordis) 架構打造，從模型供應商、沙箱工具到多機派活皆由模組化外掛組成。

賈維斯開源版採用**純 BYOK（自帶金鑰）**模式，**預設零遙測上報**、**無強制帳號登入視窗**。你可在**設定 → 模型**中直接串接 Anthropic Claude、OpenAI、Google Gemini、DeepSeek 或本地模型（Ollama、vLLM、LM Studio）。

## 快速開始

### 環境需求

- **Node.js** `>= 24.9.0` 與 **pnpm** `>= 11`
- **Git** `>= 2.38`（用於獨立 Git worktree 隔離）
- 選用：**Go** `>= 1.24`（編譯 `jarvis/winbridge`）與 **Docker Compose**（部署 `jarvis/bot`）

### 從原始碼建置與執行

複製儲存庫、安裝相依套件並建置產物：

```sh
git clone https://github.com/wukonai/urjarvis.git
cd urjarvis
pnpm install
pnpm run build
```

啟動桌面應用程式、本機 Web 介面（`http://127.0.0.1:3080`）或無頭 CLI 任務：

```sh
pnpm run start:desktop
pnpm dsh web
pnpm dsh --profile headless "Explain the architecture of this repo"
```

在沙箱外執行自動化操作前，請先閱讀[安全須知](SAFETY.md)。

## 核心亮點

- **100% 模型自主（BYOK）**：在**設定 → 模型**中自由設定 Claude、OpenAI、Gemini、DeepSeek、OpenRouter、Ollama 或 vLLM，API 金鑰僅保存在本機。
- **點對點多電腦派活（`dispatch_to_computer`）**：透過區域網路或 Tailscale / Headscale，使用綁定 RSA-2048 SHA-256 憑證指紋的一次性配對碼配對 macOS、Windows 與 Linux 電腦；遠端任務在獨立 Git worktree 中執行，並可安全借用發送端模型而不外洩金鑰。
- **Git Worktree 平行子智慧體（`delegate_in_worktree`）**：為每個背景子智慧體建立專屬分支與 Git worktree，多工改碼互不覆蓋。
- **議題開工與 PR 審查閉環**：在側邊欄直接瀏覽 GitHub 與 Linear 議題並一鍵建立分支工作區；將失敗的 CI 日誌或未解決的 PR / MR 審查討論直接帶入對話框修復。
- **視覺化設計模式與免下載瀏覽器自動化**：在桌面端預覽瀏覽器點選任意 DOM 元素即可引用其 CSS 選擇器與 React 原始碼位置；直接驅動本機 Chrome 或 Edge，無需額外下載瀏覽器核心。
- **內建 GenOffice 與多智慧體協作堆疊**：透過內建 GenOffice MCP 工具在本機讀寫 `.docx`、`.xlsx`、`.pptx`，並搭配 **URJARVIS Bot**（[`jarvis/bot/`](jarvis/bot/README.md)）與 **WinBridge**（[`jarvis/winbridge/`](jarvis/winbridge/README.md)）跨平台驅動 Windows 專業軟體。

## 架構總覽

| 目錄 | 說明 | 授權條款 |
| --- | --- | --- |
| `apps/desktop` · `apps/web` · `apps/cli` | Electron 桌面端、Web 前端介面與 `dsh` CLI / TUI 啟動器 | MIT |
| [`packages/jarvis/`](packages/jarvis/README.md) | 9 個賈維斯 Cordis 外掛套件：品牌、BYOK 組合包、瀏覽器、GenOffice、worktree 平行 worker、議題開工、審查閉環、設計模式與跨電腦派活 | MIT |
| `packages/*` · `vendor/*` | 核心智慧體迴圈、Session 持久化、沙箱、LSP、MCP、Forge 與 UI 外掛生態 | MIT |
| [`jarvis/bot/`](jarvis/bot/README.md) | 可自託管的多智慧體協作空間與排程伺服器（基於 Rakazo） | Apache-2.0 |
| [`jarvis/winbridge/`](jarvis/winbridge/README.md) | `urj-winbridge`：零相依性的 Windows 工作站 Go MCP 橋接閘道 | MIT |
| [`jarvis/`](jarvis/README.md) | 品牌向量素材、圖示產生腳本與 CI 輔助工具 | MIT |

## 隱私與安全

- **零遙測**：預設關閉 Session OTel 匯出與桌面端產品分析追蹤。
- **本機憑證保存**：API 金鑰儲存在本機 `~/.urjarvis-agent/.credentials.yaml` 或環境變數中，絕不上傳第三方中繼。
- **顯式啟用監聽**：跨電腦派活僅在使用者主動開啟**接受派活**後才於 TCP `47615` 連接埠監聽，並以釘選自簽 TLS 憑證與 256 位元權杖雜湊驗證。

## 參與貢獻

歡迎提交 Issue、Pull Request、外掛提案與多語言翻譯！請先參閱 [貢獻指南](CONTRIBUTING.md)。

## 授權與致謝

- **MIT License** — 核心執行期與賈維斯外掛套件（[LICENSE](LICENSE)），Copyright (c) 2026 DeepSeek & Copyright (c) 2026 WukonAI。
- **DeepSeek Harness** — 建構於開源 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 外掛架構之上（MIT）。
- **Orca** — Worktree 工作流、審查閉環、議題開工與設計模式元素選取器改編自 Lovecast Inc. 開源的 [Orca](https://github.com/stablyai/orca)（[LICENSE-ORCA](LICENSE-ORCA)，MIT）。
- **Rakazo & GenOffice** — `jarvis/bot/` 基於 [Rakazo](https://github.com/elie222/rakazo)（Apache-2.0），`@urjarvis/dsh-genoffice` 內建開源 GenOffice MCP 引擎（Apache-2.0）。完整第三方聲明請見 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。
