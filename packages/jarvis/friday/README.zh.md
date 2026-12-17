---
description: "「星期五」（Friday）Skydive 桌面随行伴侣：内嵌 Freefall MIT 引擎并通过 Owner HMAC 鉴权 WebSocket 直连（零 MCP），提供三层语音路由、高危确认弹窗与主对话原生控屏工具。"
kind: "package-reference"
---

# @urjarvis/dsh-friday

[English](README.md) | 中文

## 简介

`@urjarvis/dsh-friday` 将 Freefall 的 MIT Python 规划、安全门控与系统键鼠引擎直接内嵌到 `engine/` 目录，彻底去除 MCP 桥接，通过本机回环且经过 Owner HMAC 双向鉴权的 WebSocket（`/v1/session`）直连驱动。插件在侧边栏左上角品牌旁挂载「**星期五**」（Friday）入口：在 Electron 桌面端点击后自动隐藏主窗口并唤起置顶、半透明、防自拍截图的悬浮随行条，同时在贾维斯主对话中注册原生 `friday_*` 控屏工具。

## 目录

- [使用该包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [模型体验](#model-experience)

-----

<a id="use-this-package"></a>
## 使用该包

在 `@urjarvis/dsh-jarvis-bundle` 或自定义配置中挂载 `@urjarvis/dsh-friday` 并搭配 `ctx.speechToText`：

```yaml
- id: friday
  name: '@urjarvis/dsh-friday'
  config:
    defaultMode: drive
    defaultListeningMode: natural
```

<a id="understand-the-implementation"></a>
## 理解实现

`FridayService` 启动由 `ctx.llm`、`ctx.attachments` 与 `ctx.speechToText` 驱动的本机回环代理 `FridayModelProxy`（请求完成后自动清理瞬态截图），拉起嵌入式 `python -u -m freefall.friday_server` 进程并通过双向 HMAC `owner_proof` 建立 `/v1/session` 连接；默认进入「实控（`drive`）」模式并支持在线切换「指路（`guide`）」、通过 `confirm.request` / `confirm.reply` 弹出高危操作确认卡片，并通过第一层规则直达与第二层轻量 JSON 意图路由协同过滤旁人对话、补全指代并返回纯文本中文回复。

## 模型体验

### 原生星期五控屏工具与随行执行

#### 模型可见内容

在 Skydive 桌面随行模式下，确认后的语音与文本指令运行在独立的星期五会话中，不会污染主编程会话的上下文或工具列表；在贾维斯主对话内，原生工具 `friday_observe`、`friday_run_task`、`friday_act` 与 `friday_stop` 直接复用同一内嵌 WebSocket 引擎，多步看屏截图保留在 Freefall 内部消化，不会在主对话历史中堆积瞬态截图。

#### Token 影响

Skydive 随行模式对外层主会话零 Token 增量；明确滚屏/缩放指令零模型调用直达执行，二层意图分流固定使用受控 256-token 的 `reasoning: 'off'` 短请求。

#### KV Cache 影响

独立随行任务对外层 Session 前缀 KV Cache 零影响；贾维斯主对话仅新增四个原生 `friday_*` 工具声明的精简 Schema。
