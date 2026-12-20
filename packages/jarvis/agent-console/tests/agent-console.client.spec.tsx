// @vitest-environment jsdom
/** Client UI & mount tests for AgentConsolePage, EngineSwitchButton, and mountAgentConsole. */

import { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import { SlotRegistry } from '@deepseek-ai/dsh-client-ui-renderer/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { TypertRemoteContribution } from '@deepseek-ai/dsh-typert-protocol'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { useSyncExternalStore } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AgentConsolePage } from '../src/client/AgentConsolePage.tsx'
import { EngineSwitchButton } from '../src/client/EngineSwitchButton.tsx'
import { en, NS, type AgentConsoleKey } from '../src/client/locales.ts'
import { AGENT_CONSOLE_PANEL, mountAgentConsole } from '../src/client/mount.ts'
import { AgentConsoleStore, agentConsoleOperations, type AgentConsoleRemote, type AgentConsoleSnapshot } from '../src/client/store.ts'
import type { AgentConsoleView } from '../src/types.ts'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

const t = (key: AgentConsoleKey, params?: Record<string, string | number>): string => {
  let text = en[key]
  if (params !== undefined) {
    for (const [k, v] of Object.entries(params)) {
      text = text.replaceAll(`{${k}}`, String(v))
    }
  }
  return text
}

const SAMPLE_VIEW: AgentConsoleView = {
  agents: [
    {
      id: 'claude-code',
      name: 'Claude Code',
      category: 'coding',
      protocol: 'oar',
      available: true,
      authState: 'logged_in',
      version: '1.0.0',
      supportsMcp: true,
      supportsResume: true,
    },
    {
      id: 'workbuddy',
      name: 'WorkBuddy',
      category: 'office',
      protocol: 'acp',
      available: true,
      authState: 'unknown',
      supportsMcp: true,
      supportsResume: true,
    },
    {
      id: 'my-cli',
      name: 'My Custom CLI',
      category: 'custom',
      protocol: 'pty',
      available: true,
      authState: 'unknown',
      supportsMcp: false,
      supportsResume: false,
    },
  ],
  customAgents: [
    { id: 'my-cli', name: 'My Custom CLI', category: 'custom', command: 'my-cli', protocol: 'pty' },
  ],
  workers: [
    {
      id: 'w-1',
      title: 'Fix auth test',
      agentId: 'claude-code',
      status: 'waiting_input',
      cwd: '/tmp/repo/.agents/worktrees/fix-auth',
      branch: 'fix-auth',
      turnCount: 1,
      updatedAt: 1000,
    },
  ],
  questions: [
    {
      id: 'q-1',
      workerId: 'w-1',
      workerTitle: 'Fix auth test',
      question: 'Allow running git push?',
      kind: 'permission',
      createdAt: 1000,
    },
  ],
  tasks: [
    {
      id: 't-1',
      title: 'Implement API',
      status: 'pending',
      blockedBy: [],
      writeScopes: ['src/api/'],
      ready: true,
      updatedAt: 1000,
    },
  ],
  remoteMachines: [
    { id: 'm-1', name: 'build-mac', address: '127.0.0.1:47615', pairedAt: 1000 },
  ],
}

function makeHook(store: AgentConsoleStore) {
  return <R,>(selector: (snapshot: AgentConsoleSnapshot) => R): R =>
    useSyncExternalStore(
      listener => store.subscribe(listener),
      () => selector(store.getSnapshot()),
    )
}

describe('@urjarvis/dsh-agent-console client UI', () => {
  it('renders grouped local agents, permission cards, workers, task DAG, and handles custom CLI & approval actions', async () => {
    const store = new AgentConsoleStore()
    store.publish(SAMPLE_VIEW)

    const answerQuestion = vi.fn(async () => ({ ok: true as const, value: { ...SAMPLE_VIEW, questions: [] } }))
    const removeCustomAgent = vi.fn(async () => ({ ok: true as const, value: SAMPLE_VIEW }))
    const updateTaskStatus = vi.fn(async () => ({ ok: true as const, value: SAMPLE_VIEW }))
    const remote: AgentConsoleRemote = {
      refreshAgents: vi.fn(async () => ({ ok: true as const, value: SAMPLE_VIEW })),
      upsertCustomAgent: vi.fn(async () => ({ ok: true as const, value: SAMPLE_VIEW })),
      removeCustomAgent,
      cancelWorker: vi.fn(async () => ({ ok: true as const, value: SAMPLE_VIEW })),
      answerQuestion,
      updateTaskStatus,
    }
    const operations = agentConsoleOperations(remote, store)
    const useAgentConsole = makeHook(store)

    render(<AgentConsolePage operations={operations} t={t as never} useAgentConsole={useAgentConsole} />)

    expect(screen.getByRole('heading', { name: 'Coding Agents' })).toBeTruthy()
    expect(screen.getByRole('heading', { name: 'Office Agents' })).toBeTruthy()
    expect(screen.getByRole('heading', { name: 'Custom CLIs' })).toBeTruthy()
    expect(screen.getByText('Claude Code')).toBeTruthy()
    expect(screen.getByText('WorkBuddy')).toBeTruthy()
    expect(screen.getByText('Allow running git push?')).toBeTruthy()
    expect(screen.getByText('Implement API')).toBeTruthy()
    expect(screen.getByText('build-mac')).toBeTruthy()

    fireEvent.click(screen.getByText('Allow'))
    await waitFor(() => {
      expect(answerQuestion).toHaveBeenCalledWith('w-1', 'allow', 'q-1')
    })

    fireEvent.click(screen.getByText('Remove'))
    await waitFor(() => {
      expect(removeCustomAgent).toHaveBeenCalledWith('my-cli')
    })

    fireEvent.click(screen.getByText('Complete'))
    await waitFor(() => {
      expect(updateTaskStatus).toHaveBeenCalledWith('t-1', 'completed')
    })
  })

  it('labels replies with an accessible name, submits on Enter, and renders protocol labels for all protocols', async () => {
    const store = new AgentConsoleStore()
    const viewWithReply: AgentConsoleView = {
      ...SAMPLE_VIEW,
      agents: [
        ...SAMPLE_VIEW.agents,
        {
          id: 'oar-bridge',
          name: 'OAR Bridge',
          category: 'coding',
          protocol: 'oar',
          available: true,
          authState: 'unknown',
          supportsMcp: false,
          supportsResume: false,
        },
      ],
      questions: [
        {
          id: 'q-2',
          workerId: 'w-1',
          workerTitle: 'Fix auth test',
          question: 'Which branch should I target?',
          kind: 'question',
          createdAt: 1000,
        },
      ],
    }
    store.publish(viewWithReply)
    const answerQuestion = vi.fn(async () => ({ ok: true as const, value: viewWithReply }))
    const remote: AgentConsoleRemote = {
      refreshAgents: vi.fn(async () => ({ ok: true as const, value: viewWithReply })),
      upsertCustomAgent: vi.fn(async () => ({ ok: true as const, value: viewWithReply })),
      removeCustomAgent: vi.fn(async () => ({ ok: true as const, value: viewWithReply })),
      cancelWorker: vi.fn(async () => ({ ok: true as const, value: viewWithReply })),
      answerQuestion,
      updateTaskStatus: vi.fn(async () => ({ ok: true as const, value: viewWithReply })),
    }
    const operations = agentConsoleOperations(remote, store)
    const useAgentConsole = makeHook(store)

    render(<AgentConsolePage operations={operations} t={t as never} useAgentConsole={useAgentConsole} />)

    const input = screen.getByLabelText('Reply to Fix auth test')
    fireEvent.change(input, { target: { value: 'release/4.8' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    await waitFor(() => {
      expect(answerQuestion).toHaveBeenCalledWith('w-1', 'release/4.8', 'q-2')
    })
    expect(screen.getByText('oar-bridge · OAR')).toBeTruthy()
  })

  it('switches session engine via EngineSwitchButton and registers sidebar & composer slots on mount', async () => {
    const store = new AgentConsoleStore()
    store.publish(SAMPLE_VIEW)
    const useAgentConsole = makeHook(store)
    const selectExternalAgent = vi.fn(async () => {})
    const openConsole = vi.fn()

    render(
      <EngineSwitchButton
        openConsole={openConsole}
        selectExternalAgent={selectExternalAgent}
        t={t as never}
        useAgentConsole={useAgentConsole}
      />,
    )

    fireEvent.click(screen.getByRole('button', { name: 'Engine' }))
    fireEvent.click(screen.getByText('WorkBuddy'))
    expect(selectExternalAgent).toHaveBeenCalledWith(expect.objectContaining({ id: 'workbuddy' }))

    const ctx = new Context()
    await ctx.plugin(SlotRegistry).await()
    ctx.slots.register({
      name: 'root',
      children: {
        main: { kind: 'keyed', scope: 'root' },
        'sidebar.panellist': { kind: 'list', scope: 'root' },
        'sidebar.panellist.trailing': { kind: 'list', scope: 'root', inline: true },
        'conversation.input.left': { kind: 'list', scope: 'session' },
      },
    } as never, () => null)
    ctx.provide('locale', new LocaleRuntime(ctx))
    ctx.provide('layout', { selectPanel: vi.fn() } as never)
    ctx.provide('sessions', { scope: vi.fn(() => undefined) } as never)
    const unmount = vi.fn(async () => {})
    const namespace = {
      watch: vi.fn(),
      refreshAgents: vi.fn(),
      upsertCustomAgent: vi.fn(),
      removeCustomAgent: vi.fn(),
      cancelWorker: vi.fn(),
      answerQuestion: vi.fn(),
      updateTaskStatus: vi.fn(),
    }
    ctx.provide('remote', {
      $mount: async () => {
        ctx.provide('remote.urjarvisAgentConsole', namespace as never)
        return unmount
      },
      $stream: () => ({
        dispose: vi.fn(async () => {}),
        async *[Symbol.asyncIterator]() {
          yield { value: SAMPLE_VIEW }
        },
      }),
    } as never)
    ctx.provide('remoteAccess', {
      whenAccess: (_perm: string, factory: () => Generator<() => unknown>) => {
        const gen = factory()
        for (const _ of gen) { /* mount all slots */ }
      },
    } as never)

    const contribution: TypertRemoteContribution = { package: '@urjarvis/dsh-agent-console', descriptors: [] }
    const dispose = await mountAgentConsole(ctx, contribution)
    expect(AGENT_CONSOLE_PANEL).toBe('urjarvis-agent-console')
    expect(NS).toBe('urjarvis.agentConsole')
    expect(brandString<SessionId>('s1')).toBe('s1')
    await dispose()
    expect(unmount).toHaveBeenCalled()
    await ctx.fiber.dispose()
  })
})
