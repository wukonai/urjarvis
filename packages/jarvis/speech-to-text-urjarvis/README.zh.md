---
description: "接入 `ctx.speechToText` 的 OpenAI 兼容云端/自定义网关语音识别提供方（默认 `qwen3-asr-1.7b`）。"
kind: "package-reference"
---

# @urjarvis/dsh-speech-to-text-urjarvis

[English](README.md) | 中文

## 简介

`@urjarvis/dsh-speech-to-text-urjarvis` 向 `ctx.speechToText` 注册兼容 OpenAI `/v1/audio/transcriptions` 协议的语音识别提供方，默认模型为 `qwen3-asr-1.7b`。支持显式配置 `baseURL` + `apiKeyEnv` 网关（如 `https://api.wukonai.cn/v1`），也支持通过 `ctx.urjarvisAccount` 自动复用账号凭证，使 Web/Desktop 语音输入与 `@urjarvis/dsh-friday` 共用同一套远程 ASR 服务。

## 目录

- [使用该包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [模型体验](#model-experience)

-----

<a id="use-this-package"></a>
## 使用该包

与 `@deepseek-ai/dsh-experimental-speech-to-text` 一同挂载，即可提供 `urjarvis-asr`。

```yaml
- id: speech-to-text-urjarvis
  name: '@urjarvis/dsh-speech-to-text-urjarvis'
  config:
    baseURL: https://api.wukonai.cn/v1
    apiKeyEnv: URJARVIS_ASR_API_KEY
    model: qwen3-asr-1.7b
```

当省略 `baseURL` 与 `apiKeyEnv` 时，请求会自动发往 `${urjarvisAccount.origin}/v1/audio/transcriptions` 并携带当前已登录账号凭证。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>内部实现细节 — 点击展开</summary>

[`src/index.ts`](src/index.ts) 使用 `@deepseek-ai/dsh-experimental-speech-to-text/wave` 校验 16 kHz 单声道 PCM16 WAV 音频，将 `multipart/form-data`（`file`、`model` 及可选 `language`、`prompt` 热词偏置）拼装为原始字节缓冲，强制检查 `https://` 或本机回环 `http://` 且禁止 URL 内嵌凭据，并将服务端状态码映射为结构化的 `SpeechTranscriptionError`。

</details>

-----

<a id="model-experience"></a>
## 模型体验

本包不向系统提示词或工具列表注入任何文本，只有用户确认或 Freefall 语音输入得到的转写文本会进入模型对话。
