<p align="center">
  <a href="https://wukonai.com">
    <img src=".github/assets/urjarvis-logo.png" alt="URJARVIS" width="96" height="96" />
  </a>
</p>
<p align="center"><strong>URJARVIS (贾维斯)</strong> — オープンソースの AI コーディング &amp; マルチマシン・オーケストレーションエージェント。</p>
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

**URJARVIS（贾维斯）** は、**デスクトップ（macOS / Windows / Linux）**、**Web**、および **CLI / TUI** で動作するオープンソースの AI コーディング＆マルチコンピュータ・タスク分散エージェントです。[DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 上の完全プラグイン型 [Cordis](https://github.com/cordiverse/cordis) アーキテクチャを基盤とし、モデルプロバイダーからサンドボックスツール、PC 間タスク配信までがモジュラーなプラグインで構成されています。

**完全 BYOK（Bring Your Own Key）** モードで提供され、**テレメトリ送信ゼロ**・**アカウント登録強制なし**で動作します。**Settings → Models** から Anthropic Claude、OpenAI、Google Gemini、DeepSeek、またはローカル LLM（Ollama、vLLM、LM Studio）を直接設定できます。

## クイックスタート

### 必要環境

- **Node.js** `>= 24.9.0` および **pnpm** `>= 11`
- **Git** `>= 2.38`（エージェントごとの独立 worktree 分離に使用）
- 任意：**Go** `>= 1.24`（`jarvis/winbridge` 用）、**Docker Compose**（`jarvis/bot` 用）

### ソースからビルドして起動

リポジトリをクローンし、依存関係のインストールとビルドを実行します：

```sh
git clone https://github.com/wukonai/urjarvis.git
cd urjarvis
pnpm install
pnpm run build
```

デスクトップアプリ、ローカル Web UI（`http://127.0.0.1:3080`）、またはヘッドレス CLI を起動します：

```sh
pnpm run start:desktop
pnpm dsh web
pnpm dsh --profile headless "Explain the architecture of this repo"
```

サンドボックス外で自律タスクを実行する前に、[安全に関する注意](SAFETY.md)をご確認ください。

## 主な特徴

- **100% プロバイダー自由（BYOK）**：Claude、OpenAI、Gemini、DeepSeek、OpenRouter、Ollama、vLLM などの API キーやカスタムエンドポイントを **Settings → Models** でローカル設定可能。
- **P2P マルチマシン・タスク配信（`dispatch_to_computer`）**：LAN や Tailscale / Headscale 経由で、RSA-2048 SHA-256 証明書ピンニング付きのワンタイムコードにより macOS・Windows・Linux マシンをペアリング。リモートワーカーは新しい Git worktree で動作し、API キーを渡さずに送信側のモデルを安全に借用できます。
- **並列 Git Worktree サブエージェント（`delegate_in_worktree`）**：各バックグラウンド・サブエージェントに専用ブランチと worktree を割り当て、ファイル競合なしで並列開発を実行。
- **Issue 着手 & PR レビューループ**：サイドバーから GitHub / Linear の Issue を選んでワンクリックで専用 worktree セッションを開始。失敗した CI ログや未解決のレビューコメントをそのままチャット入力へ引用して修正可能。
- **ビジュアル・デザインモード & ローカルブラウザ活用**：デスクトップ内蔵プレビュー上の任意の DOM 要素をクリックし、CSS セレクタと React ソース位置を引用。追加ダウンロードなしでインストール済みの Chrome / Edge を Playwright で自動操作。
- **GenOffice 内蔵 & マルチエージェント Bot スタック**：同梱の GenOffice MCP ツールで `.docx`・`.xlsx`・`.pptx` をローカル編集。さらに **URJARVIS Bot**（[`jarvis/bot/`](jarvis/bot/README.md)）と Windows ワークステーション用 MCP ブリッジ **WinBridge**（[`jarvis/winbridge/`](jarvis/winbridge/README.md)）を同梱。

## アーキテクチャ

| ディレクトリ | 概要 | ライセンス |
| --- | --- | --- |
| `apps/desktop` · `apps/web` · `apps/cli` | Electron デスクトップシェル、Web UI、および `dsh` CLI / TUI ランチャー | MIT |
| [`packages/jarvis/`](packages/jarvis/README.md) | 9 個の URJARVIS Cordis パッケージ（ブランド、BYOK バンドル、ブラウザ、GenOffice、worktree ワーカー、Issue 連携、レビューループ、デザインモード、リモートワーカー） | MIT |
| `packages/*` · `vendor/*` | コアエージェントループ、セッション永続化、サンドボックス、LSP、MCP、Forge、UI プラグイン群 | MIT |
| [`jarvis/bot/`](jarvis/bot/README.md) | セルフホスト型マルチエージェント協業サーバー（Rakazo ベース） | Apache-2.0 |
| [`jarvis/winbridge/`](jarvis/winbridge/README.md) | `urj-winbridge`：標準ライブラリのみで実装された Windows 向け Go MCP ゲートウェイ | MIT |
| [`jarvis/`](jarvis/README.md) | ブランドアセット、アイコン生成スクリプト、CI ヘルパー | MIT |

## プライバシーとセキュリティ

- **ゼロテレメトリ**：OTel セッションエクスポートおよび製品アナリティクスはデフォルトで無効化されています。
- **ローカル認証情報**：API キーは `~/.urjarvis-agent/.credentials.yaml` または環境変数としてローカルにのみ保存されます。
- **オプトイン方式のリスナー**：PC 間タスク配信の TCP ポート `47615` は、ユーザーが明示的に **Accept tasks** を有効にした場合にのみ待受を開始し、証明書ピンニングと 256 ビットトークンハッシュで認証されます。

## コントリビューション

Issue 報告、Pull Request、プラグイン開発、翻訳への貢献を歓迎します！詳細は [Contributing Guide](CONTRIBUTING.md) をご覧ください。

## ライセンスと謝辞

- **MIT License** — コアランタイムおよび URJARVIS パッケージ（[LICENSE](LICENSE)）、Copyright (c) 2026 DeepSeek & Copyright (c) 2026 WukonAI。
- **DeepSeek Harness** — オープンソースの [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)（MIT）を基盤としています。
- **Orca** — Worktree ワークフロー、レビューループ、タスクインテーク、デザインモードは Lovecast Inc. の [Orca](https://github.com/stablyai/orca)（[LICENSE-ORCA](LICENSE-ORCA)、MIT）に基づいています。
- **Rakazo & GenOffice** — `jarvis/bot/` は [Rakazo](https://github.com/elie222/rakazo)（Apache-2.0）、`@urjarvis/dsh-genoffice` は GenOffice MCP エンジン（Apache-2.0）を使用しています。サードパーティ通知の詳細は [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) を参照してください。
