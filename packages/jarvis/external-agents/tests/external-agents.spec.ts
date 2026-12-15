import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { LlmRuntime } from '@deepseek-ai/dsh-llm'
import LocalSubprocessRuntime from '@deepseek-ai/dsh-subprocess-local'
import { afterEach, describe, expect, it } from 'vitest'
import {
  discoverExternalAgents,
  ExternalAgentLlmAdapter,
  ExternalAgentsService,
  ExternalAgentsStore,
  runAcpAgent,
  runPtyOrStreamJsonAgent,
  stripAnsi,
  type ExternalAgentDelta,
  type ExternalAgentDescriptor,
} from '../src/index.ts'

const tempDirs: string[] = []

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir !== undefined) await rm(dir, { recursive: true, force: true }).catch(() => {})
  }
})

describe('@urjarvis/dsh-external-agents', () => {
  it('discovers WorkBuddy bundled CLI, Gemini CLI, office CLIs, and custom CLI agents', async () => {
    const wbEntry = '/Applications/WorkBuddy.app/Contents/Resources/app.asar.unpacked/cli/dist/codebuddy-lite-wb.mjs'
    const agents = await discoverExternalAgents({
      oarRuntimes: [],
      platform: 'darwin',
      homeDir: '/Users/tester',
      env: { PATH: '/usr/local/bin' },
      pathExists: filePath => filePath === wbEntry || filePath === '/Users/tester/.codebuddy' || filePath === '/Users/tester/.gemini/oauth_creds.json',
      resolveCommand: async (command) => {
        if (command === 'gemini') return '/usr/local/bin/gemini'
        if (command === 'doubao') return '/usr/local/bin/doubao'
        if (command === 'my-cli') return '/usr/local/bin/my-cli'
        return undefined
      },
      readVersion: async (_cmd, args) => {
        if (args[0] === wbEntry) return '2.181.0'
        return '1.2.3'
      },
      customAgents: [
        {
          id: 'my-custom',
          name: 'My Custom CLI',
          command: 'my-cli',
          protocol: 'pty',
          promptFlag: '-p',
          category: 'custom',
        },
      ],
    })

    const byId = new Map(agents.map(a => [a.id, a]))
    const wb = byId.get('workbuddy')
    expect(wb?.available).toBe(true)
    expect(wb?.command).toBe(process.execPath)
    expect(wb?.protocol).toBe('stream-json')
    expect(wb?.prefixArgs).toEqual([wbEntry])
    expect(wb?.launchArgs).toEqual(['-p', '--output-format', 'stream-json'])
    expect(wb?.mcpConfigFlag).toBe('--mcp-config')
    expect(wb?.version).toBe('2.181.0')
    expect(wb?.authState).toBe('logged_in')

    const gemini = byId.get('gemini')
    expect(gemini?.available).toBe(true)
    expect(gemini?.authState).toBe('logged_in')

    const doubao = byId.get('doubao-work')
    expect(doubao?.available).toBe(true)
    expect(doubao?.protocol).toBe('pty')

    const qianwen = byId.get('qianwen-work')
    expect(qianwen?.available).toBe(false)

    const custom = byId.get('my-custom')
    expect(custom?.available).toBe(true)
    expect(custom?.source).toBe('custom')
    expect(custom?.command).toBe('/usr/local/bin/my-cli')
  })

  it('persists custom CLI registrations and lightweight session mappings in ExternalAgentsStore', async () => {
    const ctx = new Context()
    const store = new ExternalAgentsStore(ctx)

    const saved = await store.upsertCustomAgent({
      id: 'local-helper',
      name: 'Local Helper',
      command: '/usr/local/bin/helper',
      protocol: 'pty',
      promptFlag: '-p',
    })
    expect(saved.id).toBe('local-helper')
    expect(await store.listCustomAgents()).toHaveLength(1)

    await store.saveSession({
      id: 'main:sess-1',
      role: 'coordinator',
      agentId: 'local-helper',
      protocol: 'pty',
      nativeSessionId: 'native-42',
      cwd: '/tmp/project',
      status: 'idle',
      createdAt: 100,
      updatedAt: 200,
    })
    const loaded = await store.getSession('main:sess-1')
    expect(loaded?.nativeSessionId).toBe('native-42')

    expect(await store.removeCustomAgent('local-helper')).toBe(true)
    expect(await store.listCustomAgents()).toHaveLength(0)
    expect(await store.deleteSession('main:sess-1')).toBe(true)
    await ctx.fiber.dispose()
  })

  it('runs PTY and stream-json agents with ANSI stripping and session id capture', async () => {
    const dir = await makeTempDir('urjarvis-ext-pty-')
    const ptyScript = join(dir, 'mock-pty.mjs')
    const streamScript = join(dir, 'mock-stream.mjs')

    await writeFile(ptyScript, `
const args = process.argv.slice(2);
const idx = args.indexOf('-p');
const prompt = idx >= 0 ? args[idx + 1] : '';
process.stdout.write('\\u001b[32mPTY_OK:' + prompt + '\\u001b[0m\\n');
`, 'utf8')

    await writeFile(streamScript, `
const args = process.argv.slice(2);
const resumeIdx = args.indexOf('--resume');
const sessionId = resumeIdx >= 0 ? args[resumeIdx + 1] : 'stream-sess-1';
console.log(JSON.stringify({ type: 'text_delta', session_id: sessionId, text: 'Hello ' }));
console.log(JSON.stringify({ type: 'text_delta', session_id: sessionId, text: 'Stream!' }));
`, 'utf8')

    const ctx = new Context()
    await ctx.plugin(LocalSubprocessRuntime)

    try {
      expect(stripAnsi('\u001B[31mred\u001B[0m')).toBe('red')

      const ptyDescriptor: ExternalAgentDescriptor = {
        id: 'mock-pty',
        name: 'Mock PTY',
        category: 'custom',
        protocol: 'pty',
        available: true,
        authState: 'unknown',
        command: process.execPath,
        prefixArgs: [ptyScript],
        promptFlag: '-p',
        source: 'custom',
        capabilities: { resume: false, mcp: false, worktree: true, structuredStream: false },
      }

      const ptyDeltas: ExternalAgentDelta[] = []
      const ptyResult = await runPtyOrStreamJsonAgent(ctx.subprocess, ptyDescriptor, {
        agentId: 'mock-pty',
        prompt: 'build docs',
        cwd: dir,
        signal: new AbortController().signal,
        onDelta: d => ptyDeltas.push(d),
      })
      expect(ptyResult.stopReason).toBe('completed')
      expect(ptyResult.answer).toBe('PTY_OK:build docs')
      expect(ptyDeltas.some(d => d.kind === 'terminal')).toBe(true)

      const streamDescriptor: ExternalAgentDescriptor = {
        id: 'mock-stream',
        name: 'Mock Stream',
        category: 'custom',
        protocol: 'stream-json',
        available: true,
        authState: 'unknown',
        command: process.execPath,
        prefixArgs: [streamScript],
        resumeFlag: '--resume',
        source: 'custom',
        capabilities: { resume: true, mcp: false, worktree: true, structuredStream: true },
      }
      const streamResult = await runPtyOrStreamJsonAgent(ctx.subprocess, streamDescriptor, {
        agentId: 'mock-stream',
        prompt: 'ping',
        cwd: dir,
        signal: new AbortController().signal,
      })
      expect(streamResult.stopReason).toBe('completed')
      expect(streamResult.answer).toBe('Hello Stream!')
      expect(streamResult.nativeSessionId).toBe('stream-sess-1')
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('runs ACP agent with MCP config injection, tiered permission callback, and session resume', async () => {
    const dir = await makeTempDir('urjarvis-ext-acp-')
    const acpScript = join(dir, 'mock-acp.mjs')

    await writeFile(acpScript, `
import { readFileSync } from 'node:fs';
import * as readline from 'node:readline';

const args = process.argv.slice(2);
const mcpIdx = args.indexOf('--mcp-config');
let mcpNames = [];
if (mcpIdx >= 0 && args[mcpIdx + 1]) {
  const cfg = JSON.parse(readFileSync(args[mcpIdx + 1], 'utf8'));
  mcpNames = Object.keys(cfg.mcpServers || {});
}

const rl = readline.createInterface({ input: process.stdin });
function send(msg) {
  process.stdout.write(JSON.stringify(msg) + '\\n');
}

let activeSession = 'acp-native-1';
let pendingPerm = null;

rl.on('line', (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.method === 'initialize') {
    send({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: msg.params.protocolVersion, agentCapabilities: {} } });
    return;
  }
  if (msg.method === 'session/new') {
    activeSession = 'acp-native-1';
    send({ jsonrpc: '2.0', id: msg.id, result: { sessionId: activeSession } });
    return;
  }
  if (msg.method === 'session/resume') {
    activeSession = msg.params.sessionId;
    send({ jsonrpc: '2.0', id: msg.id, result: {} });
    return;
  }
  if (msg.method === 'session/prompt') {
    const promptText = msg.params.prompt.map(p => p.text || '').join('');
    pendingPerm = { id: msg.id, promptText };
    send({
      jsonrpc: '2.0',
      id: 999,
      method: 'session/request_permission',
      params: {
        sessionId: activeSession,
        toolCall: { toolCallId: 'tc-1', kind: 'delete', title: 'Delete temp file' },
        options: [
          { optionId: 'allow-1', name: 'Allow', kind: 'allow_once' },
          { optionId: 'deny-1', name: 'Deny', kind: 'reject_once' },
        ],
      },
    });
    return;
  }
  if (msg.id === 999 && pendingPerm) {
    const allowed = msg.result?.outcome?.outcome === 'selected';
    send({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId: activeSession,
        update: {
          sessionUpdate: 'agent_message_chunk',
          content: {
            type: 'text',
            text: 'ACP(' + activeSession + '):' + pendingPerm.promptText + '|mcp=' + mcpNames.join(',') + '|perm=' + (allowed ? 'allow' : 'deny'),
          },
        },
      },
    });
    send({ jsonrpc: '2.0', id: pendingPerm.id, result: { stopReason: 'end_turn' } });
    pendingPerm = null;
  }
});
`, 'utf8')

    const ctx = new Context()
    await ctx.plugin(LocalSubprocessRuntime)

    try {
      const descriptor: ExternalAgentDescriptor = {
        id: 'mock-acp',
        name: 'Mock ACP',
        category: 'office',
        protocol: 'acp',
        available: true,
        authState: 'logged_in',
        command: process.execPath,
        prefixArgs: [acpScript],
        launchArgs: ['--acp'],
        mcpConfigFlag: '--mcp-config',
        source: 'builtin',
        capabilities: { resume: true, mcp: true, worktree: true, structuredStream: true },
      }

      const permRequests: string[] = []
      const turn1 = await runAcpAgent(ctx.subprocess, descriptor, {
        agentId: 'mock-acp',
        prompt: 'first task',
        cwd: dir,
        mcpServers: [{ name: 'urjarvis_orchestrator', type: 'http', url: 'http://127.0.0.1:9999/mcp' }],
        permissionMode: 'workspace-write',
        signal: new AbortController().signal,
        onPermissionRequest: async (req) => {
          permRequests.push(`${req.toolKind}:${req.title}`)
          return 'allow'
        },
      })

      expect(turn1.stopReason).toBe('completed')
      expect(turn1.nativeSessionId).toBe('acp-native-1')
      expect(turn1.answer).toBe('ACP(acp-native-1):first task|mcp=urjarvis_orchestrator|perm=allow')
      expect(permRequests).toEqual(['delete:Delete temp file'])

      const turn2 = await runAcpAgent(ctx.subprocess, descriptor, {
        agentId: 'mock-acp',
        prompt: 'follow up',
        cwd: dir,
        ...turn1.nativeSessionId === undefined ? {} : { resumeSessionId: turn1.nativeSessionId },
        permissionMode: 'ask',
        signal: new AbortController().signal,
        onPermissionRequest: () => Promise.resolve('deny'),
      })
      expect(turn2.stopReason).toBe('completed')
      expect(turn2.nativeSessionId).toBe('acp-native-1')
      expect(turn2.answer).toContain('follow up')
      expect(turn2.answer).toContain('perm=deny')
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('streams via ExternalAgentLlmAdapter and resumes nativeSessionId across turns', async () => {
    const ctx = new Context()
    await ctx.plugin(LlmRuntime)
    const calls: Array<{ prompt: string; resumeSessionId?: string }> = []

    const fakeAgent: ExternalAgentDescriptor = {
      id: 'claude',
      name: 'Claude Code',
      category: 'coding',
      protocol: 'oar',
      available: true,
      authState: 'logged_in',
      version: '2.1.0',
      source: 'builtin',
      capabilities: { resume: true, mcp: true, worktree: true, structuredStream: true },
    }

    const service = new ExternalAgentsService(ctx, {}, {
      discoveryOptions: {
        oarRuntimes: [],
        pathExists: () => false,
        resolveCommand: async () => undefined,
        customAgents: [],
      },
    })

    try {
      const adapter = new ExternalAgentLlmAdapter(ctx, {
        listAgents: async () => [fakeAgent],
        getAgent: async id => (id === 'claude' ? fakeAgent : undefined),
        getSession: id => service.getSession(id),
        saveSession: mapping => service.saveSession(mapping),
        run: async (req) => {
          calls.push({
            prompt: req.prompt,
            ...req.resumeSessionId === undefined ? {} : { resumeSessionId: req.resumeSessionId },
          })
          req.onDelta?.({ kind: 'text', text: `echo:${req.prompt}` })
          return {
            answer: `echo:${req.prompt}`,
            nativeSessionId: 'native-claude-99',
            stopReason: 'completed',
          }
        },
      })

      const models = await adapter.listModels('external-agent')
      expect(models).toHaveLength(1)
      expect(models[0]?.id).toBe('claude')

      const sessionId = 'session-abc' as never
      const chunks1: string[] = []
      for await (const chunk of adapter.stream({
        provider: 'external-agent',
        model: 'claude',
        sessionId,
        messages: [{ role: 'user', content: [{ type: 'text', text: 'Turn 1' }] }],
      })) {
        if (chunk.type === 'text-delta') chunks1.push(chunk.text)
      }
      expect(chunks1.join('')).toBe('echo:Turn 1')

      const chunks2: string[] = []
      for await (const chunk of adapter.stream({
        provider: 'external-agent',
        model: 'claude',
        sessionId,
        messages: [
          { role: 'user', content: [{ type: 'text', text: 'Turn 1' }] },
          { role: 'user', content: [{ type: 'text', text: 'Turn 2' }] },
        ],
      })) {
        if (chunk.type === 'text-delta') chunks2.push(chunk.text)
      }
      expect(chunks2.join('')).toBe('echo:Turn 2')
      expect(calls).toEqual([
        { prompt: 'Turn 1' },
        { prompt: 'Turn 2', resumeSessionId: 'native-claude-99' },
      ])
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('surfaces stream-json result errors even when process exits 0', async () => {
    const dir = await makeTempDir('urjarvis-stream-err-')
    const script = join(dir, 'stream-json-err.mjs')
    await writeFile(script, `
process.stdout.write(JSON.stringify({ type: 'system', subtype: 'init', session_id: 'wb-sess-1' }) + '\\n');
process.stdout.write(JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'Authentication required.' }] } }) + '\\n');
process.stdout.write(JSON.stringify({ type: 'result', subtype: 'error_during_execution', is_error: true, errors: ['Authentication required.'], session_id: 'wb-sess-1' }) + '\\n');
`, 'utf8')

    const ctx = new Context()
    await ctx.plugin(LocalSubprocessRuntime)
    try {
      const descriptor: ExternalAgentDescriptor = {
        id: 'wb-mock',
        name: 'WB Mock',
        category: 'office',
        protocol: 'stream-json',
        available: true,
        authState: 'unknown',
        command: process.execPath,
        prefixArgs: [script],
        source: 'builtin',
        capabilities: { resume: true, mcp: true, worktree: true, structuredStream: true },
      }
      const res = await runPtyOrStreamJsonAgent(ctx.subprocess, descriptor, {
        agentId: 'wb-mock',
        prompt: 'hello',
        cwd: dir,
      })
      expect(res.stopReason).toBe('error')
      expect(res.nativeSessionId).toBe('wb-sess-1')
      expect(res.diagnostic).toContain('Authentication required.')
      expect(res.answer).toBe('Authentication required.')
    } finally {
      await ctx.fiber.dispose()
    }
  })
})
