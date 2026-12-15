/** Host tests for AgentConsoleService snapshot aggregation, custom CLI CRUD, worker/question actions, and task updates. */

import { Context } from '@deepseek-ai/cordis'
import { OrchestratorMcpService } from '@urjarvis/dsh-orchestrator-mcp'
import { afterEach, describe, expect, it, vi } from 'vitest'
import AgentConsoleService from '../src/index.ts'
import type { ConsoleCustomAgentInput } from '../src/types.ts'

const cleanups: Array<() => Promise<void> | void> = []

afterEach(async () => {
  while (cleanups.length > 0) {
    const fn = cleanups.pop()
    await fn?.()
  }
})

describe('@urjarvis/dsh-agent-console host service', () => {
  it('aggregates only available local agents + custom CLIs, tasks, and supports custom CLI CRUD', async () => {
    const ctx = new Context()
    const customAgents: ConsoleCustomAgentInput[] = []

    const externalMock = {
      listAgents: vi.fn(async () => [
        {
          id: 'claude',
          name: 'Claude Code',
          category: 'coding' as const,
          protocol: 'oar' as const,
          available: true,
          authState: 'logged_in' as const,
          version: '1.2.3',
          capabilities: { mcp: true, resume: true, streaming: true, approvals: true },
        },
        {
          id: 'doubao-office',
          name: '豆包办公',
          category: 'office' as const,
          protocol: 'pty' as const,
          available: false,
          authState: 'unknown' as const,
          capabilities: { mcp: false, resume: false, streaming: true, approvals: false },
        },
        ...customAgents.map(c => ({
          id: c.id,
          name: c.name,
          category: 'custom' as const,
          protocol: c.protocol,
          available: false,
          authState: 'unknown' as const,
          command: c.command,
          capabilities: { mcp: c.protocol === 'acp', resume: Boolean(c.resumeFlag), streaming: true, approvals: false },
        })),
      ]),
      listCustomAgents: vi.fn(async () => [...customAgents]),
      listSessions: vi.fn(async () => []),
      refreshAgents: vi.fn(async () => []),
      upsertCustomAgent: vi.fn(async (input: ConsoleCustomAgentInput) => {
        const idx = customAgents.findIndex(c => c.id === input.id)
        if (idx >= 0) customAgents[idx] = input
        else customAgents.push(input)
        return input
      }),
      removeCustomAgent: vi.fn(async (id: string) => {
        const idx = customAgents.findIndex(c => c.id === id)
        if (idx >= 0) {
          customAgents.splice(idx, 1)
          return true
        }
        return false
      }),
    }

    ctx.provide('urjarvisExternalAgents' as never, externalMock as never)
    await ctx.plugin(OrchestratorMcpService, { registerBuiltinTools: false, autoInjectMcp: false })
    await ctx.plugin(AgentConsoleService)
    cleanups.push(() => ctx.fiber.dispose())

    const initial = await ctx.urjarvisAgentConsole.snapshot()
    // Unavailable built-in office agent is filtered out; available claude is shown
    expect(initial.agents.map(a => a.id)).toEqual(['claude'])
    expect(initial.customAgents).toEqual([])

    const afterAdd = await ctx.urjarvisAgentConsole.upsertCustomAgent({
      id: 'my-office-cli',
      name: 'My Office CLI',
      category: 'office',
      command: 'my-office',
      protocol: 'pty',
    })
    expect(afterAdd.customAgents.map(c => c.id)).toEqual(['my-office-cli'])
    expect(afterAdd.agents.map(a => a.id)).toEqual(['claude', 'my-office-cli'])

    const createdTask = await ctx.urjarvisOrchestrator.createTask({
      title: 'Draft release notes',
      writeScopes: ['docs/'],
    })
    const withTask = await ctx.urjarvisAgentConsole.snapshot()
    expect(withTask.tasks.some(t => t.id === createdTask.id && t.title === 'Draft release notes')).toBe(true)

    const afterComplete = await ctx.urjarvisAgentConsole.updateTaskStatus(createdTask.id, 'completed')
    expect(afterComplete.tasks.find(t => t.id === createdTask.id)?.status).toBe('completed')

    const afterRemove = await ctx.urjarvisAgentConsole.removeCustomAgent('my-office-cli')
    expect(afterRemove.customAgents).toEqual([])
  })
})
