<p align="center">
  <a href="https://wukonai.com">
    <img src=".github/assets/urjarvis-logo.png" alt="URJARVIS" width="96" height="96" />
  </a>
</p>
<p align="center"><strong>URJARVIS (贾维斯)</strong> — 开源 AI 编程与多电脑协同派活智能体。</p>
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

**URJARVIS（贾维斯）** 是一款面向 **桌面端（macOS、Windows、Linux）**、**Web 端**与 **CLI / TUI** 的开源 AI 编程与多电脑协同派活智能体。项目采用全插件化 [Cordis](https://github.com/cordiverse/cordis) 运行时架构，构建于开源 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 之上，从模型路由、沙箱工具到跨设备任务派发均由模块化插件组成。

贾维斯开源版采用 **OpenCode 同款架构**：**默认零遥测上报**、**无强制启动登录弹窗**、**100% BYOK（自带密钥）永久免费**，同时内置**可选双区贾维斯云端**（国际区 `wukonai.com` 支持 Google / Microsoft / Apple OAuth 2.0 + PKCE 预充值登录；中国大陆区 `wukonai.cn` 支持手机号短信登录）。你可以在**设置 → 模型**中免费直连 Anthropic Claude、OpenAI、Google Gemini、DeepSeek 或本地大模型（Ollama、vLLM、LM Studio），也可按需登录贾维斯云端使用官方模型。

## 快速开始

### 环境要求

- **Node.js** `>= 24.9.0` 与 **pnpm** `>= 11`
- **Git** `>= 2.38`（用于多智能体独立 worktree 隔离）
- 可选：**Go** `>= 1.24`（用于编译 `jarvis/winbridge`）与 **Docker Compose**（用于部署 `jarvis/bot`）

### 从源码构建与运行

克隆仓库、安装工作区依赖并完成构建：

```sh
git clone https://github.com/wukonai/urjarvis.git
cd urjarvis
pnpm install
pnpm run build
```

启动桌面客户端、本地 Web 界面（`http://127.0.0.1:3080`）或命令行无头任务：

```sh
pnpm run start:desktop
pnpm dsh web
pnpm dsh --profile headless "Explain the architecture of this repo"
```

在沙箱外执行自动化任务前，请先阅读[安全须知](SAFETY.zh.md)。

## 核心特性

- **100% 模型自主（BYOK）+ 可选双区云端**：在**设置 → 模型**中免费配置 Claude、OpenAI、Gemini、DeepSeek、OpenRouter、Ollama 或 vLLM 等任意兼容接口（密钥仅保存在本机），或按需登录双区贾维斯云端（`wukonai.com` / `wukonai.cn`）。
- **点对点多电脑派活（`dispatch_to_computer`）**：支持在局域网或 Tailscale / Headscale 组网下，通过带 RSA-2048 SHA-256 证书指纹锁定的单次配对码连接 macOS、Windows 与 Linux 电脑。可从左侧栏**多电脑派活**页面或聊天输入框一键派发任务；远端电脑在独立 Git worktree 中运行，并可在不暴露 API Key 的前提下安全借用主控端模型。
- **Git Worktree 并行子智能体（`delegate_in_worktree`）**：为每个后台子智能体自动创建独立 Git 分支与 worktree，多智能体并行改码互不冲突。
- **议题一键开工与 PR 审查闭环**：侧边栏直接浏览 GitHub 与 Linear 未关闭议题并自动拉起独立分支会话；PR / MR 卡片一键将失败的 CI 日志或未解决评审意见送回对话框修复。
- **可视化设计模式与免下载本机浏览器**：在桌面端右侧预览浏览器中点击任意网页元素，即可将其 CSS 选择器、文本与 React 源码位置引用进输入框；直接复用本机已安装的 Chrome 或 Edge 执行 Playwright 自动化。
- **内置 GenOffice 与多智能体协同栈**：内置 GenOffice 本地 MCP 引擎直接读写 `.docx`、`.xlsx`、`.pptx` 文档；配套提供 **URJARVIS Bot**（[`jarvis/bot/`](jarvis/bot/README.md)）多智能体空间与 **WinBridge**（[`jarvis/winbridge/`](jarvis/winbridge/README.md)）Windows 专业工作站 MCP 桥接器。

## 架构概览

| 目录 | 说明 | 许可证 |
| --- | --- | --- |
| `apps/desktop` · `apps/web` · `apps/cli` | Electron 桌面端外壳、Web 前端界面与 `dsh` CLI / TUI 启动器 | MIT |
| [`packages/jarvis/`](packages/jarvis/README.zh.md) | 11 个贾维斯 Cordis 插件包：品牌、双区云端账号与模型路由、BYOK 组合包、本机浏览器、GenOffice、worktree 并行 worker、议题接入、审查闭环、设计模式与跨电脑派活 | MIT |
| `packages/*` · `vendor/*` | 核心智能体循环、会话持久化、进程沙箱、LSP、MCP、Forge 与客户端 UI 插件生态 | MIT |
| [`jarvis/bot/`](jarvis/bot/README.md) | 支持自托管的多智能体协作空间与定时巡检服务（基于 Rakazo） | Apache-2.0 |
| [`jarvis/winbridge/`](jarvis/winbridge/README.md) | `urj-winbridge`：零第三方依赖的 Windows 工作站 Go MCP 桥接网关 | MIT |
| [`jarvis/`](jarvis/README.md) | 品牌矢量素材、图标生成脚本与 CI 辅助工具 | MIT |

## 隐私与安全

- **默认零遥测**：贾维斯组合包默认关闭会话 OTel 日志导出与桌面产品埋点上报。
- **凭据本地存储**：API Key 保存在本机 `~/.urjarvis-agent/.credentials.yaml`（或环境变量）中，不经过任何第三方中继服务器。
- **显式开启的派活监听**：跨电脑派活仅在你主动开启**接受派活**开关后才在 TCP `47615` 端口监听，并采用锁定自签名 TLS 证书指纹与 256 位令牌哈希双重校验。

## 参与贡献

欢迎提交 Issue、Pull Request、新插件或文档翻译！提交代码前请阅读[贡献指南](CONTRIBUTING.zh.md)。

## 许可证与致谢

- **MIT 许可证** — 核心运行时与贾维斯插件包采用 MIT 许可（[LICENSE](LICENSE)），Copyright (c) 2026 DeepSeek & Copyright (c) 2026 WukonAI。
- **DeepSeek Harness** — 构建于开源 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 插件化运行时之上（MIT）。
- **Orca** — Worktree 协作流、审查闭环、议题开工与设计模式元素拾取参考并改编自 Lovecast Inc. 开源的 [Orca](https://github.com/stablyai/orca)（[LICENSE-ORCA](LICENSE-ORCA)，MIT）。
- **Rakazo 与 GenOffice** — `jarvis/bot/` 基于 [Rakazo](https://github.com/elie222/rakazo)（Apache-2.0），`@urjarvis/dsh-genoffice` 集成了开源 GenOffice MCP 引擎（Apache-2.0）。完整第三方依赖声明见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。
