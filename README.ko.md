<p align="center">
  <a href="https://wukonai.com">
    <img src=".github/assets/urjarvis-logo.png" alt="URJARVIS" width="96" height="96" />
  </a>
</p>
<p align="center"><strong>URJARVIS (贾维斯)</strong> — 오픈소스 AI 코딩 및 멀티 컴퓨터 오케스트레이션 에이전트.</p>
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

**URJARVIS(贾维斯)** 는 **데스크톱(macOS, Windows, Linux)**, **Web**, 그리고 **CLI / TUI** 환경을 지원하는 오픈소스 AI 코딩 및 다중 컴퓨터 작업 분산 에이전트입니다. 오픈소스 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 기반의 올-플러그인 [Cordis](https://github.com/cordiverse/cordis) 아키텍처로 설계되어 모델 라우팅, 샌드박스 도구, 멀티 머신 작업 지시가 모두 모듈형 플러그인으로 동작합니다.

**순수 BYOK(Bring Your Own Key)** 모드로 제공되며 **원격 측정(Telemetry) 제로** 및 **강제 로그인 없음**을 보장합니다. **Settings → Models** 에서 Anthropic Claude, OpenAI, Google Gemini, DeepSeek 또는 로컬 모델(Ollama, vLLM, LM Studio)을 바로 연결하세요.

## 빠른 시작

### 사전 요구 사항

- **Node.js** `>= 24.9.0` 및 **pnpm** `>= 11`
- **Git** `>= 2.38` (에이전트별 독립 worktree 격리에 사용)
- 선택 사항: **Go** `>= 1.24` (`jarvis/winbridge`), **Docker Compose** (`jarvis/bot`)

### 소스에서 빌드 및 실행

저장소를 클론한 뒤 의존성을 설치하고 아티팩트를 빌드합니다:

```sh
git clone https://github.com/wukonai/urjarvis.git
cd urjarvis
pnpm install
pnpm run build
```

데스크톱 앱, 로컬 Web UI(`http://127.0.0.1:3080`), 또는 헤드리스 CLI 작업을 실행합니다:

```sh
pnpm run start:desktop
pnpm dsh web
pnpm dsh --profile headless "Explain the architecture of this repo"
```

샌드박스 외부에서 자율 명령을 실행하기 전에 [안전 수칙](SAFETY.md)을 확인하세요.

## 주요 기능

- **완전한 모델 선택 자유(BYOK)**: Claude, OpenAI, Gemini, DeepSeek, OpenRouter, Ollama, vLLM 등 원하는 API 키와 엔드포인트를 **Settings → Models** 에 로컬로 설정합니다.
- **P2P 멀티 컴퓨터 작업 지시(`dispatch_to_computer`)**: LAN 또는 Tailscale / Headscale 네트워크에서 RSA-2048 SHA-256 인증서 피닝 기반 일회용 코드로 macOS, Windows, Linux 컴퓨터를 페어링합니다. 원격 컴퓨터는 새 Git worktree에서 세션을 실행하며 API 키 노출 없이 발신 측 모델을 안전하게 대여할 수 있습니다.
- **병렬 Git Worktree 서브에이전트(`delegate_in_worktree`)**: 각 백그라운드 에이전트에 전용 브랜치와 Git worktree를 부여하여 파일 충돌 없이 병렬 코딩을 수행합니다.
- **이슈 착수 및 PR 리뷰 루프**: 사이드바에서 GitHub 및 Linear 이슈를 조회해 원클릭으로 격리된 브랜치 세션을 시작하고, 실패한 CI 로그나 미해결 PR/MR 리뷰 스레드를 채팅 입력창으로 바로 가져와 수정합니다.
- **비주얼 디자인 모드 및 로컬 브라우저 자동화**: 데스크톱 프리뷰 브라우저에서 실제 DOM 요소를 클릭해 CSS 선택자와 React 소스 위치를 인용하고, 별도 브라우저 다운로드 없이 PC에 설치된 Chrome 또는 Edge를 자동 제어합니다.
- **내장 GenOffice 및 멀티 에이전트 Bot 스택**: 번들된 GenOffice MCP 도구로 `.docx`, `.xlsx`, `.pptx` 문서를 로컬에서 생성·편집하고, **URJARVIS Bot**([`jarvis/bot/`](jarvis/bot/README.md)) 및 Windows 워크스테이션 브리지 **WinBridge**([`jarvis/winbridge/`](jarvis/winbridge/README.md))로 상시 협업 환경을 구축합니다.

## 아키텍처

| 디렉터리 | 설명 | 라이선스 |
| --- | --- | --- |
| `apps/desktop` · `apps/web` · `apps/cli` | Electron 데스크톱 앱, Web UI 및 `dsh` CLI / TUI 런처 | MIT |
| [`packages/jarvis/`](packages/jarvis/README.md) | 9개 URJARVIS Cordis 패키지: 브랜드, BYOK 번들, 브라우저, GenOffice, worktree 워커, 이슈 인테이크, 리뷰 루프, 디자인 모드, 원격 워커 | MIT |
| `packages/*` · `vendor/*` | 코어 에이전트 루프, 세션 영속화, 샌드박스, LSP, MCP, Forge 및 UI 플러그인 생태계 | MIT |
| [`jarvis/bot/`](jarvis/bot/README.md) | 셀프 호스팅 멀티 에이전트 협업 및 루틴 서버 (Rakazo 기반) | Apache-2.0 |
| [`jarvis/winbridge/`](jarvis/winbridge/README.md) | `urj-winbridge`: 외부 의존성 없는 Windows 워크스테이션용 Go MCP 게이트웨이 | MIT |
| [`jarvis/`](jarvis/README.md) | 브랜드 벡터 소스, 아이콘 생성 스크립트 및 CI 도구 | MIT |

## 개인정보 보호 및 보안

- **제로 텔레메트리**: 세션 OTel 내보내기와 데스크톱 분석 수집이 기본적으로 비활성화되어 있습니다.
- **로컬 자격 증명**: API 키는 `~/.urjarvis-agent/.credentials.yaml` 또는 환경 변수에만 로컬 보관됩니다.
- **명시적 수신 활성화**: 멀티 컴퓨터 작업 수신(TCP `47615`)은 사용자가 직접 **Accept tasks** 를 켠 경우에만 열리며, 고정된 TLS 인증서 지문과 256비트 토큰 해시로 검증됩니다.

## 기여하기

이슈 제보, Pull Request, 플러그인 제안 및 번역 기여를 환영합니다! 자세한 내용은 [Contributing Guide](CONTRIBUTING.md)를 참고해 주세요.

## 라이선스 및 감사의 글

- **MIT License** — 코어 하네스 및 URJARVIS 패키지([LICENSE](LICENSE)), Copyright (c) 2026 DeepSeek & Copyright (c) 2026 WukonAI.
- **DeepSeek Harness** — 오픈소스 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 플러그인 런타임(MIT)을 기반으로 합니다.
- **Orca** — Worktree 워크플로, 리뷰 루프, 이슈 인테이크 및 디자인 모드 요소 피커는 Lovecast Inc.의 [Orca](https://github.com/stablyai/orca)([LICENSE-ORCA](LICENSE-ORCA), MIT)를 참조·적용했습니다.
- **Rakazo & GenOffice** — `jarvis/bot/` 은 [Rakazo](https://github.com/elie222/rakazo)(Apache-2.0), `@urjarvis/dsh-genoffice` 는 GenOffice MCP 엔진(Apache-2.0)을 사용합니다. 전체 서드파티 고지는 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)에서 확인할 수 있습니다.
