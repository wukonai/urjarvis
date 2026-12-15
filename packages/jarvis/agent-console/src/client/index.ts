/**
 * Unified Agent Console, browser half: sidebar panel for local external agents,
 * custom CLI management, orchestrated workers, task DAG board, and composer engine switcher.
 */

import type { Context } from '@deepseek-ai/cordis'
import agentConsoleRemote from '@urjarvis/dsh-agent-console/remote'
import { mountAgentConsole } from './mount.ts'

export { AGENT_CONSOLE_PANEL, inject, mountAgentConsole } from './mount.ts'
export { AgentConsoleNavCount, AgentConsoleNavIcon } from './AgentConsoleNav.tsx'
export type { AgentConsoleNavCountInjected, AgentConsoleNavCountProps } from './AgentConsoleNav.tsx'
export { AgentConsolePage } from './AgentConsolePage.tsx'
export type { AgentConsolePageInjected, AgentConsolePageProps } from './AgentConsolePage.tsx'
export { EngineSwitchButton } from './EngineSwitchButton.tsx'
export type { EngineSwitchButtonInjected, EngineSwitchButtonProps } from './EngineSwitchButton.tsx'
export { AgentConsoleStore, agentConsoleOperations } from './store.ts'
export type { AgentConsoleOperations, AgentConsoleRemote, AgentConsoleSnapshot, ConsoleOutcome } from './store.ts'
export { de, en, es, fr, ja, NS, pt, ru, zh } from './locales.ts'
export type { AgentConsoleKey } from './locales.ts'

export async function apply(ctx: Context): Promise<() => Promise<void>> {
  return await mountAgentConsole(ctx, agentConsoleRemote)
}
