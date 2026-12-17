import { Context } from '@deepseek-ai/cordis'
import { describe, expect, it, vi } from 'vitest'
import { registerJarvisFridayTools } from '../src/jarvis-tools.ts'

describe('jarvis-tools', () => {
  it('registers native friday_* tools into ctx.tools without MCP and disposes cleanly', async () => {
    const registered = new Map<string, { name: string; execute: (args: unknown, exec: { signal: AbortSignal }) => Promise<unknown> }>()
    const ctx = new Context()
    ctx.provide('tools', {
      register(def: { name: string; execute: (args: unknown, exec: { signal: AbortSignal }) => Promise<unknown> }) {
        registered.set(def.name, def)
        return () => { registered.delete(def.name) }
      },
    } as never)

    const backend = {
      observeForTool: vi.fn(async () => ({
        jpegBase64: Buffer.from('jpg').toString('base64'),
        seq: 3,
        width: 1024,
        height: 640,
        mode: 'drive' as const,
        modes: ['dry-run', 'guide', 'drive'] as const,
        killswitch: 'esc_x2',
      })),
      runTaskForTool: vi.fn(async (text: string) => ({
        taskId: 9,
        state: 'done',
        notes: [`instant: scroll 512 320 0 240 (${text})`],
        reply: '✓ 已向下滚动',
      })),
      actForTool: vi.fn(async () => ({
        results: ['click 100 200 (ok)'],
        changed: true,
      })),
      stopForTool: vi.fn(async () => ({ stopped: true })),
    }

    const dispose = registerJarvisFridayTools(ctx, backend)
    expect([...registered.keys()].sort()).toEqual([
      'friday_act',
      'friday_observe',
      'friday_run_task',
      'friday_stop',
    ])

    const signal = new AbortController().signal
    const obs = await registered.get('friday_observe')?.execute({}, { signal })
    expect(obs).toMatchObject({ seq: 3, width: 1024, height: 640, mode: 'drive' })

    const runRes = await registered.get('friday_run_task')?.execute({ text: '往下滚动两下' }, { signal })
    expect(runRes).toMatchObject({ taskId: 9, state: 'done', reply: '✓ 已向下滚动' })

    const actRes = await registered.get('friday_act')?.execute({ lines: ['click 100 200'] }, { signal })
    expect(actRes).toMatchObject({ results: ['click 100 200 (ok)'], changed: true })

    const stopRes = await registered.get('friday_stop')?.execute({}, { signal })
    expect(stopRes).toEqual({ stopped: true })

    dispose()
    expect(registered.size).toBe(0)
  })
})
