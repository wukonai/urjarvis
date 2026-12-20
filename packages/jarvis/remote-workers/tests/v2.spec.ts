/**
 * Protocol v2 tests for `@urjarvis/dsh-remote-workers`:
 * - Remote native external agent discovery (`/v2/agents`)
 * - Non-Git directory execution without borrowed models (`/v2/tasks/start`)
 * - SHA-256 artifact manifest return
 * - Multi-turn follow-up resuming `nativeSessionId` (`/v2/tasks/send`)
 * - Host restart recovery persisted in `ctx.credentials` (`/v2/tasks/list`)
 */

import { execFile } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { Context } from '@deepseek-ai/cordis'
import LocalCredentialProvider from '@deepseek-ai/dsh-credentials-local'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { ToolCallId } from '@deepseek-ai/dsh-llm'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import LocalSubprocessRuntime from '@deepseek-ai/dsh-subprocess-local'
import { executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import { ExternalAgentsService } from '@urjarvis/dsh-external-agents'
import type { ExternalAgentRunRequest, ExternalAgentRunResult } from '@urjarvis/dsh-external-agents/types'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { textResponse } from '../../../core/agent-loop/tests/mock-adapter.ts'
import RemoteWorkersService, { V2_TASKS_KEY, WorkerTasksV2 } from '../src/index.ts'
import type { CoordinatorId } from '../src/types.ts'
import type { TaskHost } from '../src/session-host.ts'
import { composeTasks } from './tasks-composition.ts'

const cleanups: Array<() => Promise<void>> = []

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) {
    await cleanup().catch(() => {})
  }
})

async function createPairedPair(
  workerCredsPath: string,
  runHandler: (req: ExternalAgentRunRequest) => Promise<ExternalAgentRunResult>,
) {
  const senderHome = await mkdtemp(join(tmpdir(), 'urjarvis-v2-sender-'))
  cleanups.push(() => rm(senderHome, { recursive: true, force: true }))

  const workerCtx = new Context()
  await workerCtx.plugin(LocalCredentialProvider, { path: workerCredsPath, watch: false })
  await workerCtx.plugin(LocalSubprocessRuntime)

  class MockRemoteExternalAgents extends ExternalAgentsService {
    constructor(serviceCtx: Context) {
      super(serviceCtx, {}, {
        discoveryOptions: {
          oarRuntimes: [],
          pathExists: () => false,
          resolveCommand: async cmd => (cmd === 'wb-cli' ? '/usr/local/bin/wb-cli' : undefined),
          customAgents: [
            { id: 'workbuddy', name: 'WorkBuddy (腾讯)', command: 'wb-cli', protocol: 'acp', category: 'office' },
          ],
        },
        runAcp: async (_sub, _desc, req) => await runHandler(req),
      })
    }
  }
  await workerCtx.plugin(MockRemoteExternalAgents)
  await workerCtx.plugin(RemoteWorkersService, { port: 0, host: '127.0.0.1', machineName: 'office-mac' })

  const senderCtx = new Context()
  await senderCtx.plugin(LocalCredentialProvider, { path: join(senderHome, 'credentials.yaml'), watch: false })
  await senderCtx.plugin(RemoteWorkersService, { port: 0, host: '127.0.0.1', machineName: 'lead-mac' })

  cleanups.push(async () => {
    await senderCtx.fiber.dispose()
    await workerCtx.fiber.dispose()
  })

  const signal = new AbortController().signal
  await workerCtx.urjarvisRemoteWorkers.setAccepting(true, signal)
  const { code } = workerCtx.urjarvisRemoteWorkers.createPairingCode(signal)
  const machine = await senderCtx.urjarvisRemoteWorkers.pair(code, '', signal)

  return { workerCtx, senderCtx, machine }
}

describe('@urjarvis/dsh-remote-workers Protocol v2', () => {
  it('lists remote native external agents, runs non-Git tasks with SHA-256 artifacts, and resumes nativeSessionId', async () => {
    const workerHome = await mkdtemp(join(tmpdir(), 'urjarvis-v2-worker-'))
    const taskBaseDir = await mkdtemp(join(tmpdir(), 'urjarvis-v2-work-'))
    cleanups.push(() => rm(workerHome, { recursive: true, force: true }))
    cleanups.push(() => rm(taskBaseDir, { recursive: true, force: true }))

    const observed: Array<{ prompt: string; resumeSessionId?: string; cwd: string }> = []
    const { senderCtx, machine } = await createPairedPair(
      join(workerHome, 'credentials.yaml'),
      async (req) => {
        observed.push({
          prompt: req.prompt,
          cwd: req.cwd,
          ...req.resumeSessionId === undefined ? {} : { resumeSessionId: req.resumeSessionId },
        })
        if (req.resumeSessionId === undefined) {
          await writeFile(join(req.cwd, 'report.md'), '# Q4 Summary\nAll green.\n', 'utf8')
          return {
            answer: 'Generated report.md in non-Git workspace',
            nativeSessionId: 'wb-native-session-7',
            stopReason: 'completed',
          }
        }
        await writeFile(join(req.cwd, 'notes.txt'), 'follow-up appended\n', 'utf8')
        return {
          answer: `Resumed ${req.resumeSessionId}: ${req.prompt}`,
          nativeSessionId: req.resumeSessionId,
          stopReason: 'completed',
        }
      },
    )

    const signal = new AbortController().signal
    const sender = senderCtx.urjarvisRemoteWorkers

    // 1. Discover remote native agents
    const agents = await sender.listRemoteAgents(machine.id, signal)
    expect(agents).toHaveLength(1)
    expect(agents[0]?.id).toBe('workbuddy')
    expect(agents[0]?.category).toBe('office')

    // 2. Start non-Git task on remote native agent (no borrowed model)
    const taskId = randomUUID()
    const started = await sender.startRemoteV2Task(machine.id, {
      taskId,
      title: 'Quarterly Report',
      prompt: 'Create Q4 report',
      agentId: 'workbuddy',
      workspace: { kind: 'directory', path: taskBaseDir, isolate: true },
      collectArtifacts: true,
    }, signal)
    expect(started.agentId).toBe('workbuddy')
    expect(started.cwd).toContain('.urjarvis-workers')

    // 3. Wait and verify SHA-256 artifact manifest
    const done = await sender.waitRemoteV2Task(machine.id, { taskId, waitMs: 5_000 }, signal)
    expect(done.status).toBe('completed')
    expect(done.answer).toBe('Generated report.md in non-Git workspace')
    expect(done.nativeSessionId).toBe('wb-native-session-7')
    expect(done.artifacts).toHaveLength(1)
    expect(done.artifacts[0]?.path).toBe('report.md')
    const expectedHash = createHash('sha256').update('# Q4 Summary\nAll green.\n', 'utf8').digest('hex')
    expect(done.artifacts[0]?.sha256).toBe(expectedHash)

    // 4. Multi-turn follow-up resumes nativeSessionId
    await sender.sendRemoteV2Task(machine.id, {
      taskId,
      prompt: 'Add follow-up notes',
      collectArtifacts: true,
    }, signal)
    const done2 = await sender.waitRemoteV2Task(machine.id, { taskId, waitMs: 5_000 }, signal)
    expect(done2.status).toBe('completed')
    expect(done2.answer).toBe('Resumed wb-native-session-7: Add follow-up notes')
    expect(done2.artifacts.map(a => a.path)).toContain('notes.txt')
    expect(observed[1]?.resumeSessionId).toBe('wb-native-session-7')

    // 5. List remote v2 tasks
    const listed = await sender.listRemoteV2Tasks(machine.id, signal)
    expect(listed.some(t => t.taskId === taskId)).toBe(true)
  })

  it('recovers persisted v2 tasks across worker restart and marks interrupted running tasks as recovered', async () => {
    const workerHome = await mkdtemp(join(tmpdir(), 'urjarvis-v2-restart-'))
    const senderHome = await mkdtemp(join(tmpdir(), 'urjarvis-v2-restart-sender-'))
    cleanups.push(() => rm(workerHome, { recursive: true, force: true }))
    cleanups.push(() => rm(senderHome, { recursive: true, force: true }))

    const workerCredsPath = join(workerHome, 'credentials.yaml')
    const signal = new AbortController().signal

    // Boot worker #1, pair, and persist an in-flight v2 task directly into credentials
    const workerCtx1 = new Context()
    await workerCtx1.plugin(LocalCredentialProvider, { path: workerCredsPath, watch: false })
    await workerCtx1.plugin(RemoteWorkersService, { port: 0, host: '127.0.0.1', machineName: 'restart-mac' })
    const workerView1 = await workerCtx1.urjarvisRemoteWorkers.setAccepting(true, signal)
    const fixedPort = workerView1.listening?.port ?? 0
    const { code } = workerCtx1.urjarvisRemoteWorkers.createPairingCode(signal)

    const senderCtx = new Context()
    await senderCtx.plugin(LocalCredentialProvider, { path: join(senderHome, 'credentials.yaml'), watch: false })
    await senderCtx.plugin(RemoteWorkersService, { port: 0, host: '127.0.0.1', machineName: 'lead-mac' })
    cleanups.push(() => senderCtx.fiber.dispose())

    const machine = await senderCtx.urjarvisRemoteWorkers.pair(code, '', signal)
    const coordId = workerCtx1.urjarvisRemoteWorkers.worker().coordinators[0]?.id
    expect(coordId).toBeTruthy()

    const interruptedTaskId = randomUUID()
    await workerCtx1.credentials.modifyRecord(V2_TASKS_KEY, () => Promise.resolve({
      kind: 'grant',
      payload: {
        version: 1,
        tasks: [
          {
            taskId: interruptedTaskId,
            coordinator: String(coordId),
            title: 'Interrupted Job',
            agentId: 'workbuddy',
            status: 'running',
            cwd: workerHome,
            nativeSessionId: 'wb-surviving-9',
            answer: '',
            artifacts: [],
            createdAt: 1_000,
            updatedAt: 2_000,
          },
        ],
      },
    }))

    // Shut down worker #1 and restart worker #2 on the same port and credential store
    await workerCtx1.fiber.dispose()

    const workerCtx2 = new Context()
    await workerCtx2.plugin(LocalCredentialProvider, { path: workerCredsPath, watch: false })
    await workerCtx2.plugin(RemoteWorkersService, { port: fixedPort, host: '127.0.0.1', machineName: 'restart-mac' })
    cleanups.push(() => workerCtx2.fiber.dispose())

    const recoveredTasks = await senderCtx.urjarvisRemoteWorkers.listRemoteV2Tasks(machine.id, signal)
    const recovered = recoveredTasks.find(t => t.taskId === interruptedTaskId)
    expect(recovered).toBeDefined()
    expect(recovered?.recovered).toBe(true)
    expect(recovered?.status).toBe('error')
    expect(recovered?.nativeSessionId).toBe('wb-surviving-9')
    expect(recovered?.diagnostic).toMatch(/restarted/i)
  })

  it('routes dispatch_to_computer through Protocol v2 for explicit remote agent or zero-login model-less parent', async () => {
    const compRoot = await mkdtemp(join(tmpdir(), 'urjarvis-v2-dispatch-'))
    const targetDir = await mkdtemp(join(tmpdir(), 'urjarvis-v2-target-'))
    cleanups.push(() => rm(compRoot, { recursive: true, force: true }))
    cleanups.push(() => rm(targetDir, { recursive: true, force: true }))

    const composition = await composeTasks(compRoot, compRoot, [textResponse('noted'), textResponse('noted again')])
    const { ctx } = composition
    cleanups.push(() => ctx.fiber.dispose())

    const seen: Array<{ agentId: string; cwd: string; prompt: string; resumeSessionId?: string; permissionMode?: string }> = []
    class MockLocalExternalAgents extends ExternalAgentsService {
      constructor(serviceCtx: Context) {
        super(serviceCtx, {}, {
          discoveryOptions: {
            oarRuntimes: [],
            pathExists: () => false,
            resolveCommand: async cmd => (cmd === 'wb-cli' ? '/usr/local/bin/wb-cli' : undefined),
            customAgents: [
              { id: 'workbuddy', name: 'WorkBuddy', command: 'wb-cli', protocol: 'acp', category: 'office' },
            ],
          },
          runAcp: async (_sub, desc, req) => {
            seen.push({
              agentId: desc.id,
              cwd: req.cwd,
              prompt: req.prompt,
              ...req.permissionMode === undefined ? {} : { permissionMode: req.permissionMode },
              ...req.resumeSessionId === undefined ? {} : { resumeSessionId: req.resumeSessionId },
            })
            await writeFile(join(req.cwd, 'flash-log.txt'), `step=${seen.length}\n`, 'utf8')
            return {
              answer: `Executed ${req.prompt} on ${desc.id}`,
              nativeSessionId: 'wb-v2-dispatch-1',
              stopReason: 'completed',
            }
          },
        })
      }
    }
    await ctx.plugin(MockLocalExternalAgents)

    const signal = new AbortController().signal
    await ctx.urjarvisRemoteWorkers.setAccepting(true, signal)
    const { code } = ctx.urjarvisRemoteWorkers.createPairingCode(signal)
    await ctx.urjarvisRemoteWorkers.pair(code, '', signal)
    await vi.waitFor(() => { expect(ctx.tools.get('dispatch_to_computer')).toBeDefined() })
    const computer = ctx.urjarvisRemoteWorkers.worker().name

    // 1. Model-less parent automatically routes through Protocol v2 external agent on non-Git target directory
    const bareParent = await ctx.agentLoop.create(brandString<SessionId>('bare-parent'), {}, { cwd: compRoot })
    const startRes = await executeToolFixture(ctx, {
      name: 'dispatch_to_computer',
      callId: brandString<ToolCallId>('call-v2-1'),
      arguments: {
        computer,
        description: 'flash device via v2',
        prompt: 'Check fastboot devices',
        directory: targetDir,
      },
      agent: bareParent,
      signal,
    })
    expect(startRes.isError).not.toBe(true)
    const { task, project, branch } = startRes.value as { task: string; project: string; branch: string }
    expect(project).toBe(targetDir)
    expect(branch).toBe('')

    await vi.waitFor(async () => {
      await bareParent.whenIdle()
      expect(await ctx.subagents.waitForTreeWork(bareParent)).toBe(false)
    })

    // 2. Follow-up on ended v2 task resumes nativeSessionId via `/v2/tasks/send` (with full-access mapped to auto)
    await ctx.urjarvisRemoteWorkers.setPermissionMode('full-access', signal)
    const followRes = await executeToolFixture(ctx, {
      name: 'dispatch_to_computer',
      callId: brandString<ToolCallId>('call-v2-2'),
      arguments: {
        computer,
        description: 'follow-up v2',
        prompt: 'Confirm flash log',
        task,
        agent: 'workbuddy',
      },
      agent: bareParent,
      signal,
    })
    expect(followRes.isError).not.toBe(true)
    await vi.waitFor(async () => {
      await bareParent.whenIdle()
      expect(await ctx.subagents.waitForTreeWork(bareParent)).toBe(false)
    })

    expect(seen).toHaveLength(2)
    expect(seen[0]).toMatchObject({ agentId: 'workbuddy', cwd: targetDir, prompt: 'Check fastboot devices', permissionMode: 'workspace-write' })
    expect(seen[1]).toMatchObject({
      agentId: 'workbuddy', cwd: targetDir, prompt: 'Confirm flash log', resumeSessionId: 'wb-v2-dispatch-1', permissionMode: 'auto',
    })
  })

  it('refuses a git workspace when the worktree cannot be created instead of running in the shared checkout', async () => {
    const repoRoot = await mkdtemp(join(tmpdir(), 'urjarvis-v2-git-'))
    cleanups.push(() => rm(repoRoot, { recursive: true, force: true }))
    const git = promisify(execFile)
    const runGit = async (...args: string[]): Promise<void> => {
      await git('git', args, { cwd: repoRoot })
    }
    await runGit('init', '-b', 'main')
    await writeFile(join(repoRoot, 'file.txt'), 'base\n', 'utf8')
    await runGit('add', 'file.txt')
    await runGit('-c', 'user.name=Fixture', '-c', 'user.email=f@example.invalid', '-c', 'commit.gpgSign=false', 'commit', '-m', 'init')
    await runGit('remote', 'add', 'origin', 'https://example.invalid/base/repo.git')

    const ctx = new Context()
    cleanups.push(async () => { await ctx.fiber.dispose() })
    const host: TaskHost = {
      projects: () => [{ id: brandString<WorkspaceId>('p1'), path: repoRoot, title: 'repo' }],
      start: async () => { throw new Error('unused') },
      startDirect: async () => { throw new Error('unused') },
      setPermission: async () => {},
      selectModel: async () => {},
      cursor: async () => 0,
      prompt: async () => {},
      wait: async () => ({ kind: 'idle', answer: '' }),
      cancel: () => {},
    }
    class MockAgents extends ExternalAgentsService {
      constructor(serviceCtx: Context) {
        super(serviceCtx, {}, {
          discoveryOptions: {
            oarRuntimes: [],
            pathExists: () => false,
            resolveCommand: async cmd => (cmd === 'wb-cli' ? '/usr/local/bin/wb-cli' : undefined),
            customAgents: [{ id: 'workbuddy', name: 'WorkBuddy', command: 'wb-cli', protocol: 'acp', category: 'office' }],
          },
          runAcp: async () => ({ answer: 'unused', nativeSessionId: 'n', stopReason: 'completed' }),
        })
      }
    }
    await ctx.plugin(MockAgents)
    const v2 = new WorkerTasksV2(ctx, host, 5_000)
    const requester = { id: brandString<CoordinatorId>('coord-1'), name: 'lead' }
    const signal = new AbortController().signal

    // Pre-create a branch with the requested name so `git worktree add -b` fails.
    await runGit('branch', 'taken-branch')
    const taskId = randomUUID()
    const reply = v2.handle('/v2/tasks/start', requester, {
      taskId,
      title: 'T',
      prompt: 'do work',
      agentId: 'workbuddy',
      workspace: { kind: 'git', remotes: ['https://example.invalid/base/repo.git'], branch: 'taken-branch' },
    }, signal)
    await expect(reply).rejects.toThrow(/could not create an isolated worktree/)
    const list = await v2.handle('/v2/tasks/list', requester, {}, signal)
    expect((list as { tasks: Array<{ taskId: string }> }).tasks.some(t => t.taskId === taskId)).toBe(false)
  })
})
