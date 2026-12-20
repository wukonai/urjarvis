/**
 * Environment variables and concise skill guidance for PTY / non-MCP external agents
 * so they can call the local URJARVIS orchestrator via the bundled CLI bridge.
 */

import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { LocalOrchestratorHttpServer } from './mcp-server.ts'

/**
 * Resolve the runnable path of the bundled orchestrator CLI script (`cli.js` or `cli.ts`).
 * @returns absolute path of the CLI entry point.
 */
export function resolveOrchestratorCliPath(): string {
  const here = dirname(fileURLToPath(import.meta.url))
  const jsCandidate = join(here, 'cli.js')
  if (existsSync(jsCandidate)) return jsCandidate
  return join(here, 'cli.ts')
}

/**
 * Build the environment variables injected into external agent processes for CLI bridge calls.
 * @param server - running local orchestrator HTTP server supplying URL and token.
 * @param options - caller role, optional worker id, and working directory.
 * @returns environment variable map for the CLI bridge.
 */
export function buildCliBridgeEnv(
  server: LocalOrchestratorHttpServer,
  options: { readonly role: 'coordinator' | 'worker'; readonly workerId?: string; readonly cwd: string },
): Record<string, string> {
  return {
    URJARVIS_ORCHESTRATOR_URL: server.baseUrl,
    URJARVIS_ORCHESTRATOR_TOKEN: server.bearerToken,
    URJARVIS_ORCHESTRATOR_ROLE: options.role,
    URJARVIS_ORCHESTRATOR_CWD: options.cwd,
    URJARVIS_ORCHESTRATOR_CLI: resolveOrchestratorCliPath(),
    ...options.workerId === undefined ? {} : { URJARVIS_WORKER_ID: options.workerId },
  }
}

/**
 * Concise orchestration prompt injected for PTY / non-MCP agents.
 * @param role - whether the agent acts as coordinator or worker.
 * @returns instruction text appended to the agent prompt.
 */
export function buildCliSkillInstruction(role: 'coordinator' | 'worker'): string {
  if (role === 'worker') {
    return [
      'You are running as a URJARVIS orchestrated worker.',
      'If you need coordinator guidance or approval, run: node "$URJARVIS_ORCHESTRATOR_CLI" ask --question "<your question>"',
      'To update a task on the shared board, run: node "$URJARVIS_ORCHESTRATOR_CLI" update-task --task-id "<id>" --status completed --summary "<summary>"',
    ].join('\n')
  }
  return [
    'You are the URJARVIS multi-agent coordinator. You can delegate work to other local agents via the orchestrator CLI:',
    '- List local agents: node "$URJARVIS_ORCHESTRATOR_CLI" list-agents',
    '- Spawn worker: node "$URJARVIS_ORCHESTRATOR_CLI" spawn --agent <id> --prompt "<task>"',
    '- Wait asynchronously (no polling): node "$URJARVIS_ORCHESTRATOR_CLI" wait',
    '- Follow up on worker: node "$URJARVIS_ORCHESTRATOR_CLI" send --worker-id <id> --prompt "<message>"',
    '- Answer worker question: node "$URJARVIS_ORCHESTRATOR_CLI" answer --worker-id <id> --answer "<reply>"',
  ].join('\n')
}
