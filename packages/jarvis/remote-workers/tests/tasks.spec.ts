/**
 * Sending tasks between paired computers through a real Loader composition paired with itself: the tool appears with
 * the first pairing, a task runs as an agent turn in a new worktree of the matching project, its answer and commits
 * reach the parent, a follow-up continues it, and stopping the child cancels it there.
 */

import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { ToolCallId } from '@deepseek-ai/dsh-llm'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import type { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import type { RemoteWorkersView } from '../src/types.ts'
import { textResponse, toolCallResponse } from '../../../core/agent-loop/tests/mock-adapter.ts'
import { remoteDirectTaskPrompt, remoteTaskPrompt } from '../src/worker-tasks.ts'
import { composeTasks, gitIn, repositories } from './tasks-composition.ts'
import type { TaskComposition } from './tasks-composition.ts'

let root: string | undefined
let composition: TaskComposition | undefined

afterEach(async () => {
  await composition?.ctx.fiber.dispose()
  composition = undefined
  if (root !== undefined) await rm(root, { recursive: true, force: true })
  root = undefined
})

const signal = new AbortController().signal

/** Boot, open the worker's Workspace, and pair the composition with itself. */
async function paired(script: Parameters<typeof composeTasks>[2], config: readonly string[] = []) {
  root = await realpath(await mkdtemp(join(tmpdir(), 'jarvis-remote-tasks-')))
  const repos = await repositories(root)
  composition = await composeTasks(root, repos.sender, script, config)
  const { ctx, workspaces } = composition
  workspaces.workspaces.push({ id: brandString<WorkspaceId>('workspace-1'), path: repos.worker, title: 'worker-project' })
  await ctx.urjarvisRemoteWorkers.setAccepting(true, signal)
  const { code } = ctx.urjarvisRemoteWorkers.createPairingCode(signal)
  await ctx.urjarvisRemoteWorkers.pair(code, '', signal)
  await vi.waitFor(() => { expect(ctx.tools.get('dispatch_to_computer')).toBeDefined() })
  return { ...composition, repos }
}

function dispatch(ctx: Context, parent: Agent, args: Record<string, string>) {
  return executeToolFixture(ctx, {
    name: 'dispatch_to_computer', callId: brandString<ToolCallId>(`dispatch-${Math.random()}`), arguments: args, agent: parent, signal,
  })
}

async function settle(ctx: Context, parent: Agent): Promise<void> {
  do {
    await parent.whenIdle()
  } while (await ctx.subagents.waitForTreeWork(parent))
}

/** Before the worker agent's first step, commit a file in its worktree and push the branch. */
function commitOnFirstStep(ctx: Context, parent: Agent, push: boolean) {
  ctx.on('agent/pre-step', async ({ agent, step }, next) => {
    if (agent === parent || step !== 1) return await next()
    const cwd = ctx.workingDirectory.get(agent.session)
    const git = gitIn(cwd)
    await writeFile(join(cwd, 'remote.txt'), 'from the worker\n')
    await git('add', 'remote.txt')
    await git('commit', '-m', 'add remote file')
    if (push) await git('push', '-u', 'origin', 'HEAD')
    return await next()
  }, { prepend: true })
}

describe('dispatch_to_computer through a real Loader composition', () => {
  it('registers the tool only while a computer is paired, naming the computers', async () => {
    root = await realpath(await mkdtemp(join(tmpdir(), 'jarvis-remote-tasks-')))
    composition = await composeTasks(root, root, [], ['machineName: studio'])
    const { ctx } = composition
    await new Promise(resolve => setTimeout(resolve, 50))
    expect(ctx.tools.get('dispatch_to_computer')).toBeUndefined()

    await ctx.urjarvisRemoteWorkers.setAccepting(true, signal)
    await ctx.urjarvisRemoteWorkers.pair(ctx.urjarvisRemoteWorkers.createPairingCode(signal).code, '', signal)
    await vi.waitFor(() => { expect(ctx.tools.get('dispatch_to_computer')?.description).toContain('Paired computers: studio.') })

    const [machine] = await ctx.urjarvisRemoteWorkers.machines()
    await ctx.urjarvisRemoteWorkers.removeMachine(machine!.id, signal)
    await vi.waitFor(() => { expect(ctx.tools.get('dispatch_to_computer')).toBeUndefined() })
  })

  it('runs a task in a new worktree of the matching project and reports its answer and pushed commits', async () => {
    const { ctx, parent, adapter, sessions, ended, repos } = await paired(
      [textResponse('Added remote.txt.'), textResponse('noted')], ['machineName: studio'],
    )
    commitOnFirstStep(ctx, parent, true)

    const result = await dispatch(ctx, parent, {
      computer: 'Studio', description: 'add a file', prompt: 'Add remote.txt.', branch: 'add-file', base: 'main',
    })
    expect(result.isError).not.toBe(true)
    expect(result.value).toMatchObject({ computer: 'studio', project: 'worker-project', branch: 'add-file' })
    const definition = ctx.tools.get('dispatch_to_computer')!
    expect(definition.output?.render?.({}, { task: 't' })).toEqual([{ type: 'text', text: '{"task":"t"}' }])
    const args = { computer: 'studio', description: 'd', prompt: 'p' }
    expect(definition.isConcurrencySafe?.(args)).toBe(true)
    expect(definition.presentCall?.(args)).toEqual({ card: 'generic', title: 'dispatch_to_computer', rawInput: args })
    await settle(ctx, parent)

    const [sessionId] = sessions.agents.keys()
    expect(sessions.titles.get(sessionId!)).toBe('add a file')
    // The worker's Session ran on the sender's model, through the route of the computer that lent it.
    const coordinator = ctx.urjarvisRemoteWorkers.worker().coordinators[0]!
    const route = `remote-computer:${coordinator.id}`
    expect(sessions.agents.get(sessionId!)!.session.requestHeader()?.config).toMatchObject({ provider: route, model: 'mock' })
    expect(ctx.llm.listProviders()).toContainEqual({ id: route, name: 'studio (paired computer)' })
    expect(adapter.requests[0]).toMatchObject({ provider: 'mock', model: 'mock', sessionId })
    const worktree = join(repos.worker, '.agents/worktrees/add-file')
    const first = JSON.stringify(adapter.requests[0]!.messages)
    expect(first).toContain(JSON.stringify(remoteTaskPrompt('studio', 'add-file', 'origin', 'Add remote.txt.')).slice(1, -1))
    expect(first).toContain(JSON.stringify(JSON.stringify(worktree)).slice(2, -2))
    expect(await gitIn(repos.remote)('log', '--format=%s', 'add-file')).toContain('add remote file')

    expect(ended).toHaveLength(1)
    expect(ended[0]!.stopReason).toBe('completed')
    const notice = JSON.stringify(ended[0]!.lastAssistantMessage)
    expect(notice).toContain('Added remote.txt.')
    expect(notice).toContain('branch add-file: pushed to its remote origin')
    expect(notice).toContain('add remote file')
    expect(notice).toContain('remote.txt | 1 +')
  })

  it('continues an ended task with a follow-up in the same Session and refuses one while it runs', async () => {
    const { ctx, parent, sessions, ended } = await paired([
      textResponse('First answer.'), textResponse('noted'), textResponse('Second answer.'), textResponse('noted again'),
    ])
    const first = await dispatch(ctx, parent, { computer: sessionsName(ctx), description: 'task', prompt: 'Do it.' })
    const { task, branch } = first.value as { task: string; branch: string }
    expect(branch).toBe(`remote-${task.slice(0, 8)}`)
    const running = await dispatch(ctx, parent, { computer: sessionsName(ctx), description: 'more', prompt: 'And more.', task })
    expect(running.isError && running.error.message).toContain('is still running')
    await settle(ctx, parent)

    const followUp = await dispatch(ctx, parent, { computer: sessionsName(ctx), description: 'more', prompt: 'And more.', task })
    expect(followUp.value).toMatchObject({ task, branch })
    await settle(ctx, parent)

    expect(sessions.agents.size).toBe(1)
    expect(ended.map(info => info.stopReason)).toEqual(['completed', 'completed'])
    // The answer of a follow-up is its own; neither turn committed anything.
    const notice = JSON.stringify(ended[1]!.lastAssistantMessage)
    expect(notice).toContain('Second answer.')
    expect(notice).not.toContain('First answer.')
    expect(notice).toContain('No commits.')
  })

  it('auto-creates and reuses a matching peer workspace when sender is not in a Git checkout and supports follow-ups', async () => {
    root = await realpath(await mkdtemp(join(tmpdir(), 'jarvis-remote-nongit-')))
    const plainSender = join(root, 'sender-plain')
    const plainWorker = join(root, 'worker-plain')
    await mkdir(plainSender, { recursive: true })
    await mkdir(plainWorker, { recursive: true })

    composition = await composeTasks(root, plainSender, [
      textResponse('Flashed device via fastboot.'),
      textResponse('noted'),
      textResponse('Verified bootloader unlock.'),
      textResponse('noted again'),
    ], ['machineName: cathy'])
    const { ctx, parent, adapter, sessions, workspaces, ended } = composition
    workspaces.workspaces.push({ id: brandString<WorkspaceId>('workspace-ops'), path: plainWorker, title: 'ops-workspace' })
    await ctx.urjarvisRemoteWorkers.setAccepting(true, signal)
    await ctx.urjarvisRemoteWorkers.pair(ctx.urjarvisRemoteWorkers.createPairingCode(signal).code, '', signal)
    await vi.waitFor(() => { expect(ctx.tools.get('dispatch_to_computer')).toBeDefined() })

    const first = await dispatch(ctx, parent, { computer: 'cathy', description: 'flash device', prompt: 'Check fastboot devices.' })
    expect(first.isError).not.toBe(true)
    const { task, branch, project } = first.value as { task: string; branch: string; project: string }
    expect(project).toBe('sender-plain')
    expect(branch).toBe('')
    await settle(ctx, parent)

    const peerDir = join(root, 'remote-workspaces', 'sender-plain')
    expect(workspaces.list().some(w => w.title === 'sender-plain' && w.path === peerDir)).toBe(true)
    expect(ended).toHaveLength(1)
    expect(ended[0]!.stopReason).toBe('completed')
    const firstMsg = JSON.stringify(ended[0]!.lastAssistantMessage)
    expect(firstMsg).toContain('Flashed device via fastboot.')
    expect(firstMsg).toContain('(workspace sender-plain).')
    expect(firstMsg).not.toContain('not pushed')
    expect(firstMsg).not.toContain('No commits.')
    expect(JSON.stringify(adapter.requests[0]!.messages)).toContain(
      JSON.stringify(remoteDirectTaskPrompt('cathy', peerDir, 'Check fastboot devices.')).slice(1, -1),
    )

    const followUp = await dispatch(ctx, parent, { computer: 'cathy', description: 'verify device', prompt: 'Verify boot state.', task })
    expect(followUp.isError).not.toBe(true)
    expect(followUp.value).toMatchObject({ task, project: 'sender-plain', branch: '' })
    await settle(ctx, parent)

    expect(sessions.agents.size).toBe(1)
    expect(ended.map(info => info.stopReason)).toEqual(['completed', 'completed'])
    expect(JSON.stringify(ended[1]!.lastAssistantMessage)).toContain('Verified bootloader unlock.')
  })

  it('auto-creates a peer workspace when Git remote is unmatched and base is omitted, and supports explicit absolute directory', async () => {
    root = await realpath(await mkdtemp(join(tmpdir(), 'jarvis-remote-fallback-')))
    const repos = await repositories(root)
    const explicitDir = join(root, 'explicit-urmobile')

    composition = await composeTasks(root, repos.sender, [
      textResponse('Checked local tools.'),
      textResponse('noted'),
      textResponse('Ran inside explicit path.'),
      textResponse('noted again'),
    ], ['machineName: lab-pc'])
    const { ctx, parent, workspaces, ended } = composition
    await ctx.urjarvisRemoteWorkers.setAccepting(true, signal)
    await ctx.urjarvisRemoteWorkers.pair(ctx.urjarvisRemoteWorkers.createPairingCode(signal).code, '', signal)
    await vi.waitFor(() => { expect(ctx.tools.get('dispatch_to_computer')).toBeDefined() })

    const result = await dispatch(ctx, parent, { computer: 'lab-pc', description: 'check tools', prompt: 'Check adb and fastboot.' })
    expect(result.isError).not.toBe(true)
    expect(result.value).toMatchObject({ computer: 'lab-pc', project: 'sender', branch: '' })
    await settle(ctx, parent)
    expect(ended[0]!.stopReason).toBe('completed')

    const explicit = await dispatch(ctx, parent, {
      computer: 'lab-pc', description: 'explicit dir', prompt: 'Run in explicit folder.', directory: explicitDir,
    })
    expect(explicit.isError).not.toBe(true)
    expect(explicit.value).toMatchObject({ computer: 'lab-pc', project: 'explicit-urmobile', branch: '' })
    await settle(ctx, parent)
    expect(workspaces.list().some(w => w.path === explicitDir)).toBe(true)
    expect(ended[1]!.stopReason).toBe('completed')
  })

  it('applies worker permissionMode to remote v1 Sessions (workspace-write vs full-access)', async () => {
    const { ctx, parent, sessions } = await paired([
      textResponse('safe mode ok'), textResponse('noted'),
      textResponse('unattended ok'), textResponse('noted again'),
    ], ['machineName: win-rig'])

    const safe = await dispatch(ctx, parent, { computer: 'win-rig', description: 'safe task', prompt: 'Do safe task.' })
    expect(safe.isError).not.toBe(true)
    await settle(ctx, parent)

    await ctx.urjarvisRemoteWorkers.setPermissionMode('full-access', signal)
    const full = await dispatch(ctx, parent, { computer: 'win-rig', description: 'flash task', prompt: 'Flash phone.' })
    expect(full.isError).not.toBe(true)
    await settle(ctx, parent)

    const sessionList = [...sessions.agents.values()]
    expect(sessionList).toHaveLength(2)
    expect(sessionList[0]!.session.ownEvents()).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: 'sandbox/mode', data: { mode: 'workspace-write' } }),
      expect.objectContaining({ type: 'approval/policy', data: { policy: 'ask' } }),
    ]))
    expect(sessionList[1]!.session.ownEvents()).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: 'sandbox/mode', data: { mode: 'danger-full-access' } }),
      expect.objectContaining({ type: 'approval/policy', data: { policy: 'never' } }),
    ]))
  })

  it('relays worker approval/request prompts to coordinator and resolves allowed-once, rejected, and local UI answers', async () => {
    const { ctx, parent, sessions, ended } = await paired([
      toolCallResponse('call-1', 'probe_approval', { reason: 'Needs escalation #1' }),
      textResponse('Approved step finished.'),
      textResponse('noted allow'),
      toolCallResponse('call-2', 'probe_approval', { reason: 'Needs escalation #2' }),
      textResponse('Denied step handled.'),
      textResponse('noted reject'),
      toolCallResponse('call-3', 'probe_approval', { reason: 'Needs escalation #3' }),
      textResponse('Local UI decided.'),
      textResponse('noted local'),
    ], ['machineName: cathy'])

    const stopWatch = new AbortController()
    const frames = ctx.urjarvisRemoteWorkers.watch(stopWatch.signal)[Symbol.asyncIterator]()
    const nextPending = async (): Promise<RemoteWorkersView['pendingApprovals']> => {
      for (;;) {
        const frame = await frames.next()
        if (frame.done) throw new Error('watch stream ended early')
        if (frame.value.pendingApprovals.length > 0) return frame.value.pendingApprovals
      }
    }

    const approvalOutcomes: string[] = []
    const unregisterTool = ctx.tools.register(defineTool({
      name: 'probe_approval',
      description: 'Test tool requesting approval during an open worker turn.',
      parameters: { reason: { type: 'string', description: 'Approval reason', required: true } },
      output: {
        schema: { type: 'object', additionalProperties: false, properties: { outcome: { type: 'string', required: true } } } as const,
        render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
      },
      async execute(args: { readonly reason: string }, exec) {
        const outcome = await ctx.approval.request({
          agent: exec.agent!,
          toolName: 'bash',
          reason: args.reason,
          signal: exec.signal,
        })
        approvalOutcomes.push(outcome)
        return { outcome }
      },
    }))

    try {
      // 1. Coordinator allows
      await dispatch(ctx, parent, { computer: 'cathy', description: 'approval allow', prompt: 'Need permission 1' })
      const allowList = await nextPending()
      expect(allowList[0]).toMatchObject({
        machineName: 'cathy',
        taskTitle: 'approval allow',
        toolName: 'bash',
        reason: 'Needs escalation #1',
      })
      await ctx.urjarvisRemoteWorkers.decideApproval(allowList[0]!.id, 'allow', signal)
      await settle(ctx, parent)
      expect(approvalOutcomes[0]).toBe('allowed-once')
      expect(ctx.urjarvisRemoteWorkers.pendingApprovals()).toEqual([])

      // 2. Coordinator rejects
      await dispatch(ctx, parent, { computer: 'cathy', description: 'approval reject', prompt: 'Need permission 2' })
      const rejectList = await nextPending()
      await ctx.urjarvisRemoteWorkers.decideApproval(rejectList[0]!.id, 'reject', signal)
      await settle(ctx, parent)
      expect(approvalOutcomes[1]).toBe('rejected')

      // 3. Local worker UI decides before coordinator clicks, clearing coordinator queue
      const localOff = ctx.on('approval/request', async () => {
        await new Promise(resolve => setTimeout(resolve, 25))
        return 'allowed-once'
      })
      await dispatch(ctx, parent, { computer: 'cathy', description: 'approval local', prompt: 'Need permission 3' })
      await settle(ctx, parent)
      localOff()
      expect(approvalOutcomes[2]).toBe('allowed-once')
      expect(sessions.agents.size).toBe(3)
      expect(ended).toHaveLength(3)
    } finally {
      unregisterTool()
      stopWatch.abort()
    }
  })
})

function sessionsName(ctx: Context): string {
  return ctx.urjarvisRemoteWorkers.worker().name
}
