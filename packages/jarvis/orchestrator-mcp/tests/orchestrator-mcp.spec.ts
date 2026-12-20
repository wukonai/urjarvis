import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import LocalSubprocessRuntime from '@deepseek-ai/dsh-subprocess-local'
import { ExternalAgentsService } from '@urjarvis/dsh-external-agents'
import type { ExternalAgentRunRequest, ExternalAgentRunResult } from '@urjarvis/dsh-external-agents/types'
import { afterEach, describe, expect, it } from 'vitest'
import { OrchestratorMcpService, runOrchestratorCli } from '../src/index.ts'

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

async function callMcp(
  url: string,
  token: string,
  method: string,
  params?: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const response = await fetch(url, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  })
  expect(response.status).toBe(200)
  return await response.json() as Record<string, unknown>
}

describe('@urjarvis/dsh-orchestrator-mcp', () => {
  it('supports MCP tool discovery, parallel workers, multi-turn resume, ask/answer escalation, task DAG, and CLI bridge', async () => {
    const workspaceDir = await makeTempDir('urjarvis-orch-e2e-')
    const ctx = new Context()
    await ctx.plugin(LocalSubprocessRuntime)

    const mockRun = async (_descriptor: unknown, req: ExternalAgentRunRequest): Promise<ExternalAgentRunResult> => {
      if (req.prompt.includes('ASK_FIRST') && req.onPermissionRequest !== undefined) {
        const decision = await req.onPermissionRequest({
          agentId: req.agentId,
          toolKind: 'delete',
          title: 'Remove obsolete cache',
        })
        return {
          answer: `perm=${decision}`,
          nativeSessionId: `native-${req.workerId ?? 'x'}`,
          stopReason: 'completed',
        }
      }

      if (req.prompt.includes('FOLLOW_UP')) {
        return {
          answer: `resumed:${req.resumeSessionId ?? 'none'}:${req.prompt}`,
          nativeSessionId: req.resumeSessionId ?? `native-${req.workerId ?? 'x'}`,
          stopReason: 'completed',
        }
      }

      return {
        answer: `done:${req.agentId}:${req.prompt}`,
        nativeSessionId: `native-${req.workerId ?? 'x'}`,
        stopReason: 'completed',
      }
    }

    class MockExternalAgentsService extends ExternalAgentsService {
      constructor(serviceCtx: Context) {
        super(serviceCtx, {}, {
          discoveryOptions: {
            oarRuntimes: [],
            pathExists: () => false,
            resolveCommand: async cmd => (cmd === 'mock-a' || cmd === 'mock-b' ? `/usr/local/bin/${cmd}` : undefined),
            customAgents: [
              { id: 'worker-a', name: 'Worker A', command: 'mock-a', protocol: 'acp', category: 'coding' },
              { id: 'worker-b', name: 'Worker B', command: 'mock-b', protocol: 'pty', category: 'office' },
            ],
          },
          runAcp: async (_sub, desc, req) => await mockRun(desc, req),
          runPty: async (_sub, desc, req) => await mockRun(desc, req),
        })
      }
    }
    await ctx.plugin(MockExternalAgentsService)
    const externalAgents = ctx.urjarvisExternalAgents
    await ctx.plugin(OrchestratorMcpService, { registerBuiltinTools: false })

    try {
      const orch = ctx.urjarvisOrchestrator
      const coordServer = orch.httpServer.mcpServerFor({ role: 'coordinator', cwd: workspaceDir })
      const coordUrl = coordServer.type === 'http' ? coordServer.url : ''
      const token = orch.httpServer.bearerToken

      // 1. Unauthorized call rejected
      const unauth = await fetch(coordUrl, { method: 'POST', body: '{}' })
      expect(unauth.status).toBe(401)

      // 2. MCP initialize & tools/list
      const initRes = await callMcp(coordUrl, token, 'initialize')
      expect((initRes.result as Record<string, unknown>).protocolVersion).toBeTruthy()
      const listRes = await callMcp(coordUrl, token, 'tools/list')
      const toolNames = ((listRes.result as { tools: Array<{ name: string }> }).tools).map(t => t.name)
      expect(toolNames).toContain('spawn_worker')
      expect(toolNames).toContain('wait_workers')
      expect(toolNames).toContain('answer_worker_question')
      expect(toolNames).not.toContain('ask_coordinator')

      // 3. Task DAG blockedBy enforcement
      const task1 = await orch.createTask({ title: 'Design API', writeScopes: ['src/api.ts'] })
      const task2 = await orch.createTask({ title: 'Implement UI', blockedBy: [task1.id], writeScopes: ['src/ui.ts'] })
      expect(task1.ready).toBe(true)
      expect(task2.ready).toBe(false)
      await expect(orch.updateTask({ taskId: task2.id, status: 'in_progress' })).rejects.toThrow(/blocked/)

      // 4. Spawn 2 parallel workers via MCP tools/call
      const spawn1 = await callMcp(coordUrl, token, 'tools/call', {
        name: 'spawn_worker',
        arguments: { agentId: 'worker-a', prompt: 'build backend', cwd: workspaceDir, taskId: task1.id },
      })
      const w1 = JSON.parse(((spawn1.result as { content: Array<{ text: string }> }).content[0]?.text) ?? '{}') as { workerId: string }

      const spawn2 = await callMcp(coordUrl, token, 'tools/call', {
        name: 'spawn_worker',
        arguments: { agentId: 'worker-b', prompt: 'ASK_FIRST cleanup', cwd: workspaceDir },
      })
      const w2 = JSON.parse(((spawn2.result as { content: Array<{ text: string }> }).content[0]?.text) ?? '{}') as { workerId: string }

      // 5. Event-driven wait_workers wakes on completion / pending permission question
      const wait1 = await orch.waitWorkers([w1.workerId], 5_000)
      expect(wait1.workers[0]?.status).toBe('completed')

      // task1 completed automatically -> task2 is now ready
      const tasksAfter = await orch.listTasks()
      expect(tasksAfter.find(t => t.id === task1.id)?.status).toBe('completed')
      expect(tasksAfter.find(t => t.id === task2.id)?.ready).toBe(true)

      // w2 raised a permission question -> wait_workers wakes with pendingQuestions
      const wait2 = await orch.waitWorkers([w2.workerId], 5_000)
      expect(wait2.pendingQuestions).toHaveLength(1)
      expect(wait2.pendingQuestions[0]?.workerId).toBe(w2.workerId)

      // Answer w2's permission escalation and wait for completion
      orch.answerWorkerQuestion(w2.workerId, 'allow')
      const wait2Done = await orch.waitWorkers([w2.workerId], 5_000)
      expect(wait2Done.workers[0]?.status).toBe('completed')
      expect(wait2Done.workers[0]?.lastSummary).toBe('perm=allow')

      // 6. Multi-turn send_to_worker resumes nativeSessionId
      await orch.sendToWorker(w1.workerId, 'FOLLOW_UP add tests')
      const waitFollowUp = await orch.waitWorkers([w1.workerId], 5_000)
      expect(waitFollowUp.workers[0]?.status).toBe('completed')
      expect(waitFollowUp.workers[0]?.lastSummary).toContain(`resumed:native-${w1.workerId}:FOLLOW_UP`)

      // 7. Worker MCP ask_coordinator + CLI bridge execution
      const workerServer = orch.httpServer.mcpServerFor({ role: 'worker', workerId: w1.workerId, cwd: workspaceDir })
      const workerUrl = workerServer.type === 'http' ? workerServer.url : ''
      const workerToolsRes = await callMcp(workerUrl, token, 'tools/list')
      const workerToolNames = ((workerToolsRes.result as { tools: Array<{ name: string }> }).tools).map(t => t.name)
      expect(workerToolNames).toContain('ask_coordinator')
      expect(workerToolNames).not.toContain('spawn_worker')

      const cliAgents = await runOrchestratorCli(['list-agents', '--available-only'], {
        URJARVIS_ORCHESTRATOR_URL: orch.httpServer.baseUrl,
        URJARVIS_ORCHESTRATOR_TOKEN: token,
        URJARVIS_ORCHESTRATOR_ROLE: 'coordinator',
        URJARVIS_ORCHESTRATOR_CWD: workspaceDir,
      }) as Array<{ id: string }>
      expect(cliAgents.map(a => a.id).sort()).toEqual(['worker-a', 'worker-b'])

      expect((await externalAgents.listAgents()).filter(a => a.available)).toHaveLength(2)
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('returns HTTP 405 with Allow: POST on GET /mcp per Streamable HTTP spec', async () => {
    const workspaceDir = await makeTempDir('urjarvis-orch-405-')
    const ctx = new Context()
    await ctx.plugin(LocalSubprocessRuntime)
    class MockExternalAgentsService extends ExternalAgentsService {
      constructor(serviceCtx: Context) {
        super(serviceCtx, {}, {
          discoveryOptions: { oarRuntimes: [], pathExists: () => false, resolveCommand: async () => undefined },
        })
      }
    }
    await ctx.plugin(MockExternalAgentsService)
    await ctx.plugin(OrchestratorMcpService, { registerBuiltinTools: false })
    try {
      const orch = ctx.urjarvisOrchestrator
      const coordServer = orch.httpServer.mcpServerFor({ role: 'coordinator', cwd: workspaceDir })
      const coordUrl = coordServer.type === 'http' ? coordServer.url : ''
      const token = orch.httpServer.bearerToken

      const getRes = await fetch(coordUrl, {
        method: 'GET',
        headers: {
          authorization: `Bearer ${token}`,
          accept: 'text/event-stream',
        },
      })
      expect(getRes.status).toBe(405)
      expect(getRes.headers.get('allow')).toBe('POST')
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('honors isolate=false over MCP, keeps cancelled workers cancelled, rejects duplicate questions, and blocks dependency cycles', async () => {
    const workspaceDir = await makeTempDir('urjarvis-orch-edges-')
    const ctx = new Context()
    await ctx.plugin(LocalSubprocessRuntime)
    const held: Array<() => void> = []
    class MockExternalAgentsService extends ExternalAgentsService {
      constructor(serviceCtx: Context) {
        super(serviceCtx, {}, {
          discoveryOptions: {
            oarRuntimes: [],
            pathExists: () => false,
            resolveCommand: async cmd => (cmd === 'mock-a' ? '/usr/local/bin/mock-a' : undefined),
            customAgents: [{ id: 'worker-a', name: 'Worker A', command: 'mock-a', protocol: 'pty', category: 'coding' }],
          },
          runPty: async (_sub, _desc, req) => await new Promise<ExternalAgentRunResult>((resolve, reject) => {
            if (req.prompt.includes('HANG')) {
              const abort = (): void => { reject(new Error('aborted')) }
              if (req.signal?.aborted) abort()
              else req.signal?.addEventListener('abort', abort, { once: true })
              return
            }
            held.push(() => { resolve({ answer: 'done', nativeSessionId: 'native-x', stopReason: 'completed' }) })
          }),
        })
      }
    }
    await ctx.plugin(MockExternalAgentsService)
    await ctx.plugin(OrchestratorMcpService, { registerBuiltinTools: false })
    try {
      const orch = ctx.urjarvisOrchestrator
      const coordServer = orch.httpServer.mcpServerFor({ role: 'coordinator', cwd: workspaceDir })
      const coordUrl = coordServer.type === 'http' ? coordServer.url : ''
      const token = orch.httpServer.bearerToken

      const spawned = await callMcp(coordUrl, token, 'tools/call', {
        name: 'spawn_worker',
        arguments: { agentId: 'worker-a', prompt: 'plain', cwd: workspaceDir, isolate: false },
      })
      const plain = JSON.parse(((spawned.result as { content: Array<{ text: string }> }).content[0]?.text) ?? '{}') as { workerId: string; cwd: string }
      expect(plain.cwd).toBe(workspaceDir)

      // A second pending question on the same worker must fail instead of overwriting the first promise.
      const first = orch.manager.askCoordinator(plain.workerId, 'first question')
      await expect(orch.manager.askCoordinator(plain.workerId, 'second question')).rejects.toThrow(/already has a pending question/)
      orch.answerWorkerQuestion(plain.workerId, 'ok')
      expect(await first).toBe('ok')

      const hanging = await orch.spawnWorker({ agentId: 'worker-a', prompt: 'HANG forever', cwd: workspaceDir, isolate: false })
      expect(orch.cancelWorker(hanging.workerId).status).toBe('cancelled')
      await new Promise(resolve => setTimeout(resolve, 50))
      expect(orch.getWorker(hanging.workerId)?.status).toBe('cancelled')

      const taskA = await orch.createTask({ title: 'Task A' })
      const taskB = await orch.createTask({ title: 'Task B', blockedBy: [taskA.id] })
      await expect(orch.updateTask({ taskId: taskA.id, blockedBy: [taskB.id] })).rejects.toThrow(/cycle/)
      expect((await orch.listTasks()).find(t => t.id === taskA.id)?.blockedBy).toEqual([])
      await expect(orch.spawnWorker({ agentId: 'worker-a', prompt: 'link', cwd: workspaceDir, isolate: false, taskId: 'missing-task' }))
        .rejects.toThrow(/unknown task/)
    } finally {
      await ctx.fiber.dispose()
    }
  })
})
