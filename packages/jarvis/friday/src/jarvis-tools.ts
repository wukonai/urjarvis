/** Native Cordis tools exposing Friday's embedded desktop engine directly inside Jarvis conversations (zero MCP). */

import { Buffer } from 'node:buffer'
import type { Context } from '@deepseek-ai/cordis'
import type { ImageAttachmentRef } from '@deepseek-ai/dsh-attachment'
import type { ContentBlock } from '@deepseek-ai/dsh-llm'
import { defineTool } from '@deepseek-ai/dsh-tools'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import type { FridayActResult, FridayExecutionMode, FridayObserveResult } from './types.ts'

/** Minimal host operations delegated by {@link registerJarvisFridayTools} to `FridayService`. */
export interface FridayToolBackend {
  observeForTool(signal: AbortSignal): Promise<FridayObserveResult>
  runTaskForTool(
    text: string,
    mode: FridayExecutionMode | undefined,
    waitSeconds: number,
    signal: AbortSignal,
  ): Promise<{ readonly taskId?: number; readonly state: string; readonly notes: readonly string[]; readonly reply: string }>
  actForTool(
    lines: readonly string[],
    observe: boolean,
    settleMs: number,
    signal: AbortSignal,
  ): Promise<FridayActResult>
  stopForTool(): Promise<{ readonly stopped: boolean }>
}

const VALID_MODES = new Set<FridayExecutionMode>(['drive', 'guide', 'dry-run'])

function extractAttachment(value: JsonValue): ImageAttachmentRef | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined
  const candidate = value.attachment
  if (typeof candidate !== 'object' || candidate === null || Array.isArray(candidate)) return undefined
  const id = candidate.attachmentId
  const mediaType = candidate.mediaType
  const width = candidate.width
  const height = candidate.height
  const bytes = candidate.bytes
  if (
    typeof id !== 'string'
    || (mediaType !== 'image/jpeg' && mediaType !== 'image/png' && mediaType !== 'image/webp')
    || typeof width !== 'number'
    || typeof height !== 'number'
    || typeof bytes !== 'number'
  ) {
    return undefined
  }
  return {
    attachmentId: id as ImageAttachmentRef['attachmentId'],
    mediaType,
    width,
    height,
    bytes,
    ...typeof candidate.name === 'string' ? { name: candidate.name } : {},
  }
}

function renderMetadataAndOptionalImage(_args: unknown, value: JsonValue): ContentBlock[] {
  const attachment = extractAttachment(value)
  if (attachment === undefined || typeof value !== 'object' || value === null || Array.isArray(value)) {
    return [{ type: 'text', text: JSON.stringify(value) }]
  }
  const metadata = Object.fromEntries(Object.entries(value).filter(([key]) => key !== 'attachment'))
  return [{ type: 'text', text: JSON.stringify(metadata) }, { type: 'image', attachment }]
}

async function admitJpegAttachment(
  ctx: Context,
  jpegBase64: string,
  name: string,
): Promise<{ readonly [key: string]: JsonValue } | undefined> {
  const attachments = ctx.get('attachments')
  if (attachments === undefined || jpegBase64.length === 0) return undefined
  const bytes = Buffer.from(jpegBase64, 'base64')
  const [saved] = await attachments.saveImages([
    {
      data: new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength),
      mediaType: 'image/jpeg',
      name,
    },
  ])
  if (saved === undefined) return undefined
  return {
    attachmentId: saved.attachmentId,
    mediaType: saved.mediaType,
    width: saved.width,
    height: saved.height,
    bytes: saved.bytes,
    ...saved.name === undefined ? {} : { name: saved.name },
  }
}

/**
 * Register native `friday_observe`, `friday_run_task`, `friday_act`, and `friday_stop` tools
 * into `ctx.tools` (reusing the embedded Friday WebSocket engine instead of MCP).
 * @param ctx - Cordis context hosting optional `tools` and `attachments` services.
 * @param backend - `FridayService` host adapter.
 * @returns disposer unregistering the tools, or no-op if `ctx.tools` is unavailable.
 */
export function registerJarvisFridayTools(ctx: Context, backend: FridayToolBackend): () => void {
  const tools = ctx.get('tools')
  if (tools === undefined) {
    return () => {}
  }

  const disposers = [
    tools.register(defineTool({
      name: 'friday_observe',
      description: 'Capture the current desktop screen through Friday and report active mode (`drive`, `guide`, `dry-run`), killswitch (`esc_x2`), and JPEG dimensions.',
      parameters: {},
      output: {
        schema: {
          type: 'object',
          additionalProperties: true,
          properties: {
            seq: { type: 'number', required: true },
            width: { type: 'number', required: true },
            height: { type: 'number', required: true },
            mode: { type: 'string', required: true },
            modes: { type: 'array', items: { type: 'string' }, required: true },
            killswitch: { type: 'string' },
          },
        },
        render: renderMetadataAndOptionalImage,
      },
      execute: async (_args, exec) => {
        const obs = await backend.observeForTool(exec.signal)
        const attachment = await admitJpegAttachment(ctx, obs.jpegBase64, `friday-observe-${obs.seq}.jpg`)
        return {
          seq: obs.seq,
          width: obs.width,
          height: obs.height,
          mode: obs.mode,
          modes: [...obs.modes],
          ...obs.killswitch === null ? {} : { killswitch: obs.killswitch },
          ...attachment === undefined ? {} : { attachment },
        }
      },
      presentCall: () => ({ card: 'generic', title: 'friday_observe', rawInput: {} }),
    })),

    tools.register(defineTool({
      name: 'friday_run_task',
      description: 'Ask Friday to operate the desktop or answer a visual screen task directly via its internal WebSocket vision loop (zero outer screenshot bloat; simple scroll/zoom/shortcut commands complete in milliseconds).',
      parameters: {
        text: { type: 'string', description: 'Instruction for Friday (e.g. "把左边的反重力软件最小化" or "往下滚动两下").', required: true },
        mode: { type: 'string', description: 'Optional override: "drive", "guide", or "dry-run". Defaults to the active Friday mode.' },
        waitSeconds: { type: 'number', description: 'Seconds to wait inline for completion before returning current status (default 20).' },
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            taskId: { type: 'number' },
            state: { type: 'string', required: true },
            notes: { type: 'array', items: { type: 'string' }, required: true },
            reply: { type: 'string', required: true },
          },
        },
        render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
      },
      execute: async (args, exec) => {
        const record = args as { text?: unknown; mode?: unknown; waitSeconds?: unknown }
        const text = typeof record.text === 'string' ? record.text.trim() : ''
        if (!text) throw new Error('friday_run_task requires non-empty text')
        const mode = typeof record.mode === 'string' && VALID_MODES.has(record.mode as FridayExecutionMode)
          ? (record.mode as FridayExecutionMode)
          : undefined
        const waitSeconds = typeof record.waitSeconds === 'number' && Number.isFinite(record.waitSeconds)
          ? Math.max(0.2, Math.min(60, record.waitSeconds))
          : 20
        const res = await backend.runTaskForTool(text, mode, waitSeconds, exec.signal)
        return {
          ...res.taskId === undefined ? {} : { taskId: res.taskId },
          state: res.state,
          notes: [...res.notes],
          reply: res.reply,
        }
      },
      presentCall: args => ({ card: 'generic', title: 'friday_run_task', rawInput: args }),
    })),

    tools.register(defineTool({
      name: 'friday_act',
      description: 'Execute validated Freefall coordinate/key/scroll lines (`move X Y`, `click X Y`, `double X Y`, `drag X1 Y1 X2 Y2`, `scroll X Y DX DY`, `press KEY`, `type "text"`, `wait MS`) through SafetyGate.',
      parameters: {
        lines: { type: 'array', items: { type: 'string' }, description: 'Ordered command lines in JPEG coordinates from friday_observe.', required: true },
        observe: { type: 'boolean', description: 'When true, capture and attach the settled post-action screenshot.' },
        settleMs: { type: 'number', description: 'Milliseconds to wait for screen settle when observe is true (0-2000, default 300).' },
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: true,
          properties: {
            results: { type: 'array', items: { type: 'string' }, required: true },
            changed: { type: 'boolean' },
            seq: { type: 'number' },
            width: { type: 'number' },
            height: { type: 'number' },
          },
        },
        render: renderMetadataAndOptionalImage,
      },
      execute: async (args, exec) => {
        const record = args as { lines?: unknown; observe?: unknown; settleMs?: unknown }
        const lines = Array.isArray(record.lines)
          ? record.lines.filter((line): line is string => typeof line === 'string')
          : []
        if (lines.length === 0) throw new Error('friday_act requires at least one command line')
        const observe = record.observe === true
        const settleMs = typeof record.settleMs === 'number' && Number.isFinite(record.settleMs)
          ? Math.max(0, Math.min(2000, Math.round(record.settleMs)))
          : 300
        const res = await backend.actForTool(lines, observe, settleMs, exec.signal)
        const attachment = res.observation === undefined
          ? undefined
          : await admitJpegAttachment(ctx, res.observation.jpegBase64, `friday-act-${res.observation.seq}.jpg`)
        return {
          results: [...res.results],
          ...res.changed === undefined ? {} : { changed: res.changed },
          ...res.observation === undefined ? {} : {
            seq: res.observation.seq,
            width: res.observation.width,
            height: res.observation.height,
          },
          ...attachment === undefined ? {} : { attachment },
        }
      },
      presentCall: args => ({ card: 'generic', title: 'friday_act', rawInput: args }),
    })),

    tools.register(defineTool({
      name: 'friday_stop',
      description: 'Stop any active Friday desktop task immediately.',
      parameters: {},
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            stopped: { type: 'boolean', required: true },
          },
        },
        render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
      },
      execute: async () => await backend.stopForTool(),
      presentCall: () => ({ card: 'generic', title: 'friday_stop', rawInput: {} }),
    })),
  ]

  return () => {
    for (const dispose of disposers) dispose()
  }
}
