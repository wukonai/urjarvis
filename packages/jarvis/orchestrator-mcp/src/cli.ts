#!/usr/bin/env node
/**
 * Standalone orchestrator CLI bridge for PTY / non-MCP external agents.
 * Reads `URJARVIS_ORCHESTRATOR_URL`, `URJARVIS_ORCHESTRATOR_TOKEN`, `URJARVIS_ORCHESTRATOR_ROLE`,
 * `URJARVIS_ORCHESTRATOR_CWD`, and `URJARVIS_WORKER_ID` from the environment and invokes
 * the local loopback bridge at `/api/cli`.
 */

import { argv, env, exit, stderr, stdout } from 'node:process'

interface CliInvocation {
  readonly tool: string
  readonly args: Record<string, unknown>
}

function parseFlags(tokens: readonly string[]): Record<string, string | boolean> {
  const flags: Record<string, string | boolean> = {}
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]
    if (token === undefined || !token.startsWith('--')) continue
    const eq = token.indexOf('=')
    if (eq > 2) {
      flags[token.slice(2, eq)] = token.slice(eq + 1)
      continue
    }
    const key = token.slice(2)
    const next = tokens[i + 1]
    if (next !== undefined && !next.startsWith('--')) {
      flags[key] = next
      i += 1
    } else {
      flags[key] = true
    }
  }
  return flags
}

function splitCsv(value: string | boolean | undefined): string[] | undefined {
  if (typeof value !== 'string' || value.trim().length === 0) return undefined
  return value.split(',').map(s => s.trim()).filter(s => s.length > 0)
}

/**
 * Translate CLI subcommand & flags into an orchestrator bridge tool invocation.
 * @param args - CLI arguments after the script name.
 * @returns tool name and arguments for the orchestrator HTTP API.
 */
export function parseCliCommand(args: readonly string[]): CliInvocation {
  const [command, ...rest] = args
  const flags = parseFlags(rest)
  switch (command) {
    case 'list-agents':
      return { tool: 'list_agents', args: flags['available-only'] === true ? { availableOnly: true } : {} }
    case 'spawn':
      return {
        tool: 'spawn_worker',
        args: {
          agentId: flags.agent,
          prompt: flags.prompt,
          ...typeof flags.cwd === 'string' ? { cwd: flags.cwd } : {},
          ...typeof flags.name === 'string' ? { name: flags.name } : {},
          ...typeof flags['task-id'] === 'string' ? { taskId: flags['task-id'] } : {},
          ...flags['no-isolate'] === true ? { isolate: false } : {},
        },
      }
    case 'send':
      return {
        tool: 'send_to_worker',
        args: { workerId: flags['worker-id'], prompt: flags.prompt },
      }
    case 'list-workers':
      return { tool: 'list_workers', args: {} }
    case 'wait':
      return {
        tool: 'wait_workers',
        args: {
          ...splitCsv(flags['worker-ids']) === undefined ? {} : { workerIds: splitCsv(flags['worker-ids']) },
          ...typeof flags['timeout-ms'] === 'string' ? { timeoutMs: Number(flags['timeout-ms']) } : {},
        },
      }
    case 'answer':
      return {
        tool: 'answer_worker_question',
        args: {
          workerId: flags['worker-id'],
          answer: flags.answer,
          ...typeof flags['question-id'] === 'string' ? { questionId: flags['question-id'] } : {},
        },
      }
    case 'cancel':
      return { tool: 'cancel_worker', args: { workerId: flags['worker-id'] } }
    case 'ask':
      return {
        tool: 'ask_coordinator',
        args: {
          question: flags.question,
          ...splitCsv(flags.options) === undefined ? {} : { options: splitCsv(flags.options) },
        },
      }
    case 'list-tasks':
      return { tool: 'list_tasks', args: {} }
    case 'create-task':
      return {
        tool: 'create_task',
        args: {
          title: flags.title,
          ...typeof flags.description === 'string' ? { description: flags.description } : {},
          ...splitCsv(flags['blocked-by']) === undefined ? {} : { blockedBy: splitCsv(flags['blocked-by']) },
          ...splitCsv(flags['write-scopes']) === undefined ? {} : { writeScopes: splitCsv(flags['write-scopes']) },
        },
      }
    case 'update-task':
      return {
        tool: 'update_task',
        args: {
          taskId: flags['task-id'],
          ...typeof flags.status === 'string' ? { status: flags.status } : {},
          ...typeof flags.summary === 'string' ? { summary: flags.summary } : {},
          ...typeof flags.assignee === 'string' ? { assignee: flags.assignee } : {},
        },
      }
    default:
      throw new Error(`Unknown command "${command ?? ''}". Supported: list-agents, spawn, send, list-workers, wait, answer, cancel, ask, list-tasks, create-task, update-task`)
  }
}

/**
 * Execute one CLI bridge call against the local orchestrator HTTP endpoint.
 * @param cliArgs - CLI arguments describing the subcommand and flags.
 * @param envMap - environment holding the orchestrator URL and bearer token.
 * @returns decoded JSON response from the orchestrator endpoint.
 */
export async function runOrchestratorCli(cliArgs: readonly string[], envMap: NodeJS.ProcessEnv = env): Promise<unknown> {
  const baseUrl = envMap.URJARVIS_ORCHESTRATOR_URL
  const token = envMap.URJARVIS_ORCHESTRATOR_TOKEN
  if (baseUrl === undefined || baseUrl.length === 0 || token === undefined || token.length === 0) {
    throw new Error('URJARVIS_ORCHESTRATOR_URL and URJARVIS_ORCHESTRATOR_TOKEN must be set')
  }
  const invocation = parseCliCommand(cliArgs)
  const response = await fetch(`${baseUrl}/api/cli`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({
      tool: invocation.tool,
      args: invocation.args,
      role: envMap.URJARVIS_ORCHESTRATOR_ROLE === 'worker' ? 'worker' : 'coordinator',
      ...envMap.URJARVIS_WORKER_ID === undefined ? {} : { workerId: envMap.URJARVIS_WORKER_ID },
      ...envMap.URJARVIS_ORCHESTRATOR_CWD === undefined ? {} : { cwd: envMap.URJARVIS_ORCHESTRATOR_CWD },
    }),
  })
  const parsed = await response.json() as { readonly ok?: boolean; readonly result?: unknown; readonly error?: string }
  if (!response.ok || parsed.ok !== true) {
    throw new Error(parsed.error ?? `HTTP ${response.status}`)
  }
  return parsed.result
}

const isDirectExecution = argv[1] !== undefined && (
  argv[1].endsWith('/cli.js')
  || argv[1].endsWith('\\cli.js')
  || argv[1].endsWith('/cli.ts')
  || argv[1].endsWith('\\cli.ts')
)

if (isDirectExecution) {
  runOrchestratorCli(argv.slice(2))
    .then((result) => {
      stdout.write(`${JSON.stringify(result, null, 2)}\n`)
    })
    .catch((error: unknown) => {
      stderr.write(`${error instanceof Error ? error.message : String(error)}\n`)
      exit(1)
    })
}
