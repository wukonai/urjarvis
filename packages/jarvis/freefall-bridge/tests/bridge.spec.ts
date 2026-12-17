import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { Context, Service } from '@deepseek-ai/cordis'
import LlmRuntime from '@deepseek-ai/dsh-llm'
import type { McpServerRegistration } from '@deepseek-ai/dsh-mcp-manager'
import { resolveFreefallBinary } from '../src/discovery.ts'
import FreefallBridgeService from '../src/index.ts'

const SERVER_NAME = 'freefall'

class MockMcpManager extends Service {
  readonly registered = new Map<string, McpServerRegistration>()
  disposed: string[] = []

  constructor(ctx: Context) {
    super(ctx, 'mcpManager')
  }

  register(name: string, registration: McpServerRegistration): () => void {
    this.registered.set(name, registration)
    return () => {
      this.registered.delete(name)
      this.disposed.push(name)
    }
  }
}

class MockSystemPrompt extends Service {
  readonly registered = new Map<string, { name: string; order: number; text: string }>()
  disposed: string[] = []

  constructor(ctx: Context) {
    super(ctx, 'systemPrompt')
  }

  getSectionOrder(name: string): number {
    return name === 'MCP_SERVERS' ? 3100 : 1000
  }

  section(entry: { name: string; order: number; text: string }): () => void {
    this.registered.set(entry.name, entry)
    return () => {
      this.registered.delete(entry.name)
      this.disposed.push(entry.name)
    }
  }
}

describe('FreefallBridgeService', () => {
  it('discovers freefall binary in priority order and skips non-executable files', () => {
    const dir = mkdtempSync(join(tmpdir(), 'freefall-discovery-'))
    try {
      const binDir = join(dir, 'bin')
      const customBin = join(dir, 'custom-freefall')
      const nonExec = join(dir, 'not-exec')
      writeFileSync(customBin, '#!/bin/sh\nexit 0\n')
      chmodSync(customBin, 0o755)
      writeFileSync(nonExec, '#!/bin/sh\nexit 0\n')
      chmodSync(nonExec, 0o644)

      expect(resolveFreefallBinary(customBin, {}, [binDir])).toBe(customBin)
      expect(resolveFreefallBinary('', { FREEFALL_BIN: customBin }, [binDir])).toBe(customBin)
      expect(resolveFreefallBinary(nonExec, { PATH: '' }, [])).toBeUndefined()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('stays dormant without failing Host when the binary is absent', async () => {
    const ctx = new Context()
    await ctx.plugin(LlmRuntime)
    await ctx.plugin(MockSystemPrompt)
    await ctx.plugin(MockMcpManager)
    await ctx.plugin(FreefallBridgeService, {
      freefallBin: '/nonexistent/path/to/freefall',
      searchDirs: [],
    })
    try {
      const status = ctx.urjarvisFreefallBridge.status()
      expect(status.ready).toBe(false)
      expect(status.proxyUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/v1$/)
      expect(status.reason).toContain('not found')
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('registers freefall mcp with safe background defaults and disposes cleanly', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'freefall-bridge-'))
    const fakeBin = join(dir, 'freefall')
    writeFileSync(fakeBin, '#!/bin/sh\nexit 0\n')
    chmodSync(fakeBin, 0o755)

    const ctx = new Context()
    await ctx.plugin(LlmRuntime)
    await ctx.plugin(MockSystemPrompt)
    await ctx.plugin(MockMcpManager)
    await ctx.plugin(FreefallBridgeService, {
      freefallBin: fakeBin,
      stt: 'urjarvis-local:sensevoice',
      sttLanguage: 'zh',
    })

    let disposed = false
    try {
      const bridge = ctx.urjarvisFreefallBridge
      const status = bridge.status()
      expect(status.ready).toBe(true)
      expect(status.binaryPath).toBe(fakeBin)
      expect(status.mode).toBe('background')
      expect(status.proxyUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/v1$/)

      const mcp = ctx.get('mcpManager')
      expect(mcp).toBeDefined()
      if (!(mcp instanceof MockMcpManager)) {
        throw new Error('expected MockMcpManager')
      }
      const entry = mcp.registered.get(SERVER_NAME)
      expect(entry).toBeDefined()
      expect(entry?.transport).toBe('stdio')
      if (entry?.transport === 'stdio') {
        expect(entry.command).toBe(fakeBin)
        expect(entry.args).toEqual(['mcp'])
        expect(entry.env?.FREEFALL_URJARVIS_BASE_URL).toBe(status.proxyUrl)
        expect(entry.env?.FREEFALL_URJARVIS_TOKEN).toMatch(/^[0-9a-f]{64}$/)
        expect(entry.env?.FREEFALL_PROVIDER).toBe('urjarvis:default')
        expect(entry.env?.FREEFALL_DECIDER).toBe('local')
        expect(entry.env?.FREEFALL_MODE).toBe('background')
        expect(entry.env?.FREEFALL_STT).toBe('urjarvis-local:sensevoice')
        expect(entry.env?.FREEFALL_STT_LANGUAGE).toBe('zh')
        expect(entry.env?.FREEFALL_LOCAL_LIVE).toBeUndefined()
      }

      const prompt = ctx.get('systemPrompt')
      if (!(prompt instanceof MockSystemPrompt)) {
        throw new Error('expected MockSystemPrompt')
      }
      expect(prompt.registered.has(SERVER_NAME)).toBe(true)

      const proxyUrl = status.proxyUrl!
      await ctx.fiber.dispose()
      disposed = true

      expect(mcp.disposed).toContain(SERVER_NAME)
      expect(prompt.disposed).toContain(SERVER_NAME)
      expect(bridge.proxyInfo()).toBeUndefined()
      await expect(fetch(`${proxyUrl}/models`)).rejects.toThrow()
    } finally {
      if (!disposed) await ctx.fiber.dispose()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('passes FREEFALL_LOCAL_LIVE=1 only when allowLocalDrive is true while keeping FREEFALL_MODE=background', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'freefall-local-drive-'))
    const fakeBin = join(dir, 'freefall')
    writeFileSync(fakeBin, '#!/bin/sh\nexit 0\n')
    chmodSync(fakeBin, 0o755)

    const ctx = new Context()
    await ctx.plugin(LlmRuntime)
    await ctx.plugin(MockSystemPrompt)
    await ctx.plugin(MockMcpManager)
    await ctx.plugin(FreefallBridgeService, {
      freefallBin: fakeBin,
      allowLocalDrive: true,
    })

    try {
      const mcp = ctx.get('mcpManager')
      if (!(mcp instanceof MockMcpManager)) {
        throw new Error('expected MockMcpManager')
      }
      const entry = mcp.registered.get(SERVER_NAME)
      expect(entry?.transport).toBe('stdio')
      if (entry?.transport === 'stdio') {
        expect(entry.env?.FREEFALL_LOCAL_LIVE).toBe('1')
        expect(entry.env?.FREEFALL_MODE).toBe('background')
      }
    } finally {
      await ctx.fiber.dispose()
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
