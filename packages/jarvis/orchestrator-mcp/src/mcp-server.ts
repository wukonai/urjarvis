/**
 * Local loopback (`127.0.0.1`) Streamable HTTP MCP server & CLI bridge endpoint for
 * `@urjarvis/dsh-orchestrator-mcp`. Secured with a per-instance random Bearer token.
 *
 * - `POST /mcp` serves JSON-RPC 2.0 MCP (`initialize`, `notifications/initialized`,
 *   `tools/list`, `tools/call`, `ping`) scoped to `role=coordinator` or `role=worker`.
 * - `POST /api/cli` serves the same tool operations over plain JSON for the `cli.ts`
 *   bridge used by PTY / non-MCP external agents.
 */

import { randomBytes, timingSafeEqual } from 'node:crypto'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import type { ExternalAgentsService } from '@urjarvis/dsh-external-agents'
import type { ExternalMcpServer } from '@urjarvis/dsh-external-agents/types'
import type { OrchestratorWorkerManager } from './worker-manager.ts'

/** Tool definition exposed over MCP and the CLI bridge. */
export interface OrchestratorToolSpec {
  readonly name: string
  readonly description: string
  readonly inputSchema: Readonly<Record<string, unknown>>
  readonly roles: readonly ('coordinator' | 'worker')[]
  readonly execute: (
    args: Readonly<Record<string, unknown>>,
    context: {
      readonly role: 'coordinator' | 'worker'
      readonly workerId?: string
      readonly defaultCwd: string
    },
  ) => Promise<unknown>
}

interface JsonRpcRequest {
  readonly jsonrpc?: string
  readonly id?: string | number | null
  readonly method?: string
  readonly params?: Readonly<Record<string, unknown>>
}

const MAX_BODY_BYTES = 1_048_576
const MCP_PROTOCOL_VERSION = '2025-03-26'

function asString(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new Error(`"${field}" must be a non-empty string`)
  }
  return value.trim()
}

function asOptionalString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined
}

function asOptionalStringArray(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined
  return value.filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
}

function asOptionalNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined
}

function asOptionalBoolean(value: unknown): boolean | undefined {
  return typeof value === 'boolean' ? value : undefined
}
/**
 * Build the unified tool table shared by MCP, CLI bridge, and built-in `ctx.tools`.
 * @param externalAgents - external-agents service for agent discovery.
 * @param manager - worker manager executing spawn and task operations.
 * @param defaultWaitTimeoutMs - default wait timeout used by `wait_workers`.
 * @returns tool specifications for coordinator and worker roles.
 */
export function buildOrchestratorToolSpecs(
  externalAgents: ExternalAgentsService,
  manager: OrchestratorWorkerManager,
  defaultWaitTimeoutMs: number,
): readonly OrchestratorToolSpec[] {
  return [
    {
      name: 'list_agents',
      description: 'List locally discovered external CLI agents (coding, office, and custom CLIs) and their readiness.',
      inputSchema: {
        type: 'object',
        properties: {
          availableOnly: { type: 'boolean', description: 'When true, only return installed/available agents.' },
        },
        additionalProperties: false,
      },
      roles: ['coordinator'],
      execute: async (args) => {
        const agents = await externalAgents.listAgents()
        const filtered = args.availableOnly === true ? agents.filter(a => a.available) : agents
        return filtered.map(a => ({
          id: a.id,
          name: a.name,
          category: a.category,
          protocol: a.protocol,
          available: a.available,
          authState: a.authState,
          ...a.version === undefined ? {} : { version: a.version },
          capabilities: a.capabilities,
        }))
      },
    },
    {
      name: 'spawn_worker',
      description: 'Spawn a background worker on a locally installed external agent in an isolated Git worktree or task directory.',
      inputSchema: {
        type: 'object',
        properties: {
          agentId: { type: 'string', description: 'Target external agent id (e.g. claude, codex, gemini, workbuddy).' },
          prompt: { type: 'string', description: 'Complete task instructions for the worker.' },
          cwd: { type: 'string', description: 'Absolute workspace directory; defaults to the coordinator directory.' },
          name: { type: 'string', description: 'Optional short worker name / branch slug.' },
          taskId: { type: 'string', description: 'Optional task DAG id to link with this worker.' },
          isolate: { type: 'boolean', description: 'Isolate in a Git worktree or task subdirectory (default true).' },
          permissionMode: { type: 'string', enum: ['ask', 'workspace-write', 'auto'] },
          timeoutMs: { type: 'number', description: 'Optional per-turn timeout in milliseconds.' },
        },
        required: ['agentId', 'prompt'],
        additionalProperties: false,
      },
      roles: ['coordinator'],
      execute: async (args, ctx) => {
        const permissionRaw = asOptionalString(args.permissionMode)
        const permissionMode = permissionRaw === 'ask' || permissionRaw === 'workspace-write' || permissionRaw === 'auto'
          ? permissionRaw
          : undefined
        const name = asOptionalString(args.name)
        const taskId = asOptionalString(args.taskId)
        const isolate = asOptionalBoolean(args.isolate)
        const timeoutMs = asOptionalNumber(args.timeoutMs)
        return await manager.spawnWorker({
          agentId: asString(args.agentId, 'agentId'),
          prompt: asString(args.prompt, 'prompt'),
          cwd: asOptionalString(args.cwd) ?? ctx.defaultCwd,
          ...name === undefined ? {} : { name },
          ...taskId === undefined ? {} : { taskId },
          ...isolate === undefined ? {} : { isolate },
          ...permissionMode === undefined ? {} : { permissionMode },
          ...timeoutMs === undefined ? {} : { timeoutMs },
        })
      },
    },
    {
      name: 'send_to_worker',
      description: 'Send a follow-up prompt to an existing worker, resuming its native session context.',
      inputSchema: {
        type: 'object',
        properties: {
          workerId: { type: 'string', description: 'Target worker id returned by spawn_worker.' },
          prompt: { type: 'string', description: 'Follow-up instruction for the worker.' },
          timeoutMs: { type: 'number', description: 'Optional per-turn timeout in milliseconds.' },
        },
        required: ['workerId', 'prompt'],
        additionalProperties: false,
      },
      roles: ['coordinator'],
      execute: async (args) => {
        const timeoutMs = asOptionalNumber(args.timeoutMs)
        return await manager.sendToWorker(
          asString(args.workerId, 'workerId'),
          asString(args.prompt, 'prompt'),
          timeoutMs === undefined ? undefined : { timeoutMs },
        )
      },
    },
    {
      name: 'list_workers',
      description: 'List all orchestrated workers, their current status, summaries, and pending questions.',
      inputSchema: {
        type: 'object',
        properties: {},
        additionalProperties: false,
      },
      roles: ['coordinator'],
      execute: () => Promise.resolve({
        workers: manager.listWorkers(),
        pendingQuestions: manager.listPendingQuestions(),
      }),
    },
    {
      name: 'wait_workers',
      description: 'Wait asynchronously (event-driven, no polling) until one or more workers finish, fail, or raise a question.',
      inputSchema: {
        type: 'object',
        properties: {
          workerIds: { type: 'array', items: { type: 'string' }, description: 'Optional subset of worker ids to watch.' },
          timeoutMs: { type: 'number', description: 'Maximum wait time in milliseconds.' },
        },
        additionalProperties: false,
      },
      roles: ['coordinator'],
      execute: async (args) => {
        const workerIds = asOptionalStringArray(args.workerIds)
        const timeoutMs = asOptionalNumber(args.timeoutMs) ?? defaultWaitTimeoutMs
        return await manager.waitWorkers(workerIds, timeoutMs)
      },
    },
    {
      name: 'answer_worker_question',
      description: 'Answer a pending question or high-risk permission escalation raised by a worker.',
      inputSchema: {
        type: 'object',
        properties: {
          workerId: { type: 'string', description: 'Worker id waiting for input.' },
          answer: { type: 'string', description: 'Reply text (or "allow"/"deny" for permission prompts).' },
          questionId: { type: 'string', description: 'Optional question id for strict matching.' },
        },
        required: ['workerId', 'answer'],
        additionalProperties: false,
      },
      roles: ['coordinator'],
      execute: args => Promise.resolve(manager.answerWorkerQuestion(
        asString(args.workerId, 'workerId'),
        asString(args.answer, 'answer'),
        asOptionalString(args.questionId),
      )),
    },
    {
      name: 'cancel_worker',
      description: 'Cancel a running or waiting worker.',
      inputSchema: {
        type: 'object',
        properties: {
          workerId: { type: 'string', description: 'Worker id to cancel.' },
        },
        required: ['workerId'],
        additionalProperties: false,
      },
      roles: ['coordinator'],
      execute: args => Promise.resolve(manager.cancelWorker(asString(args.workerId, 'workerId'))),
    },
    {
      name: 'ask_coordinator',
      description: 'Pause this worker and ask the coordinator (or user) a clarifying question or decision.',
      inputSchema: {
        type: 'object',
        properties: {
          question: { type: 'string', description: 'Question or decision needed from the coordinator.' },
          options: { type: 'array', items: { type: 'string' }, description: 'Optional suggested choices.' },
          workerId: { type: 'string', description: 'Worker id (auto-filled from worker session context).' },
        },
        required: ['question'],
        additionalProperties: false,
      },
      roles: ['worker'],
      execute: async (args, ctx) => {
        const workerId = asOptionalString(args.workerId) ?? ctx.workerId
        if (workerId === undefined) throw new Error('ask_coordinator requires a workerId')
        const choices = asOptionalStringArray(args.options)
        const answer = await manager.askCoordinator(
          workerId,
          asString(args.question, 'question'),
          choices === undefined ? undefined : { kind: 'question', choices },
        )
        return { workerId, answer }
      },
    },
    {
      name: 'list_tasks',
      description: 'List all tasks on the shared DAG board with dependency readiness and write scopes.',
      inputSchema: {
        type: 'object',
        properties: {},
        additionalProperties: false,
      },
      roles: ['coordinator', 'worker'],
      execute: async () => ({ tasks: await manager.listTasks() }),
    },
    {
      name: 'create_task',
      description: 'Create a task on the shared DAG board with optional blockedBy dependencies and writeScopes.',
      inputSchema: {
        type: 'object',
        properties: {
          title: { type: 'string', description: 'Short task title.' },
          description: { type: 'string', description: 'Detailed task description.' },
          assignee: { type: 'string', description: 'Optional worker id or agent id.' },
          blockedBy: { type: 'array', items: { type: 'string' }, description: 'Task ids that must complete first.' },
          writeScopes: { type: 'array', items: { type: 'string' }, description: 'Advisory file/folder scopes this task owns.' },
        },
        required: ['title'],
        additionalProperties: false,
      },
      roles: ['coordinator'],
      execute: (args) => {
        const description = asOptionalString(args.description)
        const assignee = asOptionalString(args.assignee)
        const blockedBy = asOptionalStringArray(args.blockedBy)
        const writeScopes = asOptionalStringArray(args.writeScopes)
        return manager.createTask({
          title: asString(args.title, 'title'),
          ...description === undefined ? {} : { description },
          ...assignee === undefined ? {} : { assignee },
          ...blockedBy === undefined ? {} : { blockedBy },
          ...writeScopes === undefined ? {} : { writeScopes },
        })
      },
    },
    {
      name: 'update_task',
      description: 'Update status, assignee, summary, or blockers of a task on the shared DAG board.',
      inputSchema: {
        type: 'object',
        properties: {
          taskId: { type: 'string', description: 'Target task id.' },
          status: { type: 'string', enum: ['pending', 'in_progress', 'completed', 'cancelled'] },
          assignee: { type: 'string' },
          summary: { type: 'string' },
          blockedBy: { type: 'array', items: { type: 'string' } },
          writeScopes: { type: 'array', items: { type: 'string' } },
        },
        required: ['taskId'],
        additionalProperties: false,
      },
      roles: ['coordinator', 'worker'],
      execute: async (args) => {
        const statusRaw = asOptionalString(args.status)
        const status = statusRaw === 'pending' || statusRaw === 'in_progress' || statusRaw === 'completed' || statusRaw === 'cancelled'
          ? statusRaw
          : undefined
        const assignee = asOptionalString(args.assignee)
        const summary = asOptionalString(args.summary)
        const blockedBy = asOptionalStringArray(args.blockedBy)
        const writeScopes = asOptionalStringArray(args.writeScopes)
        return await manager.updateTask({
          taskId: asString(args.taskId, 'taskId'),
          ...status === undefined ? {} : { status },
          ...assignee === undefined ? {} : { assignee },
          ...summary === undefined ? {} : { summary },
          ...blockedBy === undefined ? {} : { blockedBy },
          ...writeScopes === undefined ? {} : { writeScopes },
        })
      },
    },
  ]
}

function readJsonBody(req: IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let bytes = 0
    req.on('data', (chunk: Buffer) => {
      bytes += chunk.byteLength
      if (bytes > MAX_BODY_BYTES) {
        reject(new Error('request body too large'))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8').trim()
      if (raw.length === 0) {
        resolve({})
        return
      }
      try {
        resolve(JSON.parse(raw))
      } catch {
        reject(new Error('invalid JSON body'))
      }
    })
    req.on('error', reject)
  })
}

function sendJson(res: ServerResponse, status: number, payload: unknown): void {
  const body = JSON.stringify(payload)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
  })
  res.end(body)
}

/** Running loopback HTTP MCP + CLI bridge server. */
export class LocalOrchestratorHttpServer {
  private server: Server | undefined
  private readonly token = randomBytes(24).toString('hex')
  private boundPort = 0

  constructor(
    private readonly tools: readonly OrchestratorToolSpec[],
    private readonly getDefaultCwd: () => string,
  ) {}

  /** Bound loopback TCP port, or `0` before start. */
  get port(): number {
    return this.boundPort
  }

  /** Loopback base URL of the running HTTP server. */
  get baseUrl(): string {
    return `http://127.0.0.1:${this.boundPort}`
  }

  /** Per-instance bearer token authorizing orchestrator requests. */
  get bearerToken(): string {
    return this.token
  }

  /**
   * Build the MCP server attachment config for a coordinator or worker session.
   * @param options - session role, optional worker id, and optional working directory.
   * @returns MCP server descriptor with URL and authorization header.
   */
  mcpServerFor(options: { readonly role: 'coordinator' | 'worker'; readonly workerId?: string; readonly cwd?: string }): ExternalMcpServer {
    const query = new URLSearchParams({ role: options.role })
    if (options.workerId !== undefined) query.set('workerId', options.workerId)
    if (options.cwd !== undefined) query.set('cwd', options.cwd)
    return {
      name: 'urjarvis_orchestrator',
      type: 'http',
      url: `${this.baseUrl}/mcp?${query.toString()}`,
      headers: {
        Authorization: `Bearer ${this.token}`,
      },
    }
  }

  /** Bind the loopback HTTP listener and start accepting MCP and CLI requests. */
  async start(): Promise<void> {
    if (this.server !== undefined) return
    const server = createServer((req, res) => {
      void this.handleRequest(req, res)
    })
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(0, '127.0.0.1', () => {
        server.off('error', reject)
        const address = server.address() as AddressInfo | null
        if (address === null) {
          reject(new Error('failed to bind local orchestrator HTTP server'))
          return
        }
        this.boundPort = address.port
        this.server = server
        resolve()
      })
    })
  }

  /** Close the HTTP listener and reset the bound port. */
  async close(): Promise<void> {
    const server = this.server
    if (server === undefined) return
    this.server = undefined
    this.boundPort = 0
    await new Promise<void>((resolve) => {
      server.close(() => { resolve() })
    })
  }

  private verifyAuth(req: IncomingMessage): boolean {
    const header = req.headers.authorization
    if (typeof header !== 'string' || !header.startsWith('Bearer ')) return false
    const provided = Buffer.from(header.slice('Bearer '.length))
    const expected = Buffer.from(this.token)
    if (provided.byteLength !== expected.byteLength) return false
    return timingSafeEqual(provided, expected)
  }

  private async handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (!this.verifyAuth(req)) {
      sendJson(res, 401, { error: 'unauthorized' })
      return
    }

    const url = new URL(req.url ?? '/', this.baseUrl)
    const role: 'coordinator' | 'worker' = url.searchParams.get('role') === 'worker' ? 'worker' : 'coordinator'
    const workerId = url.searchParams.get('workerId') ?? undefined
    const defaultCwd = url.searchParams.get('cwd') ?? this.getDefaultCwd()

    if (req.method === 'POST' && url.pathname === '/api/cli') {
      await this.handleCliRequest(req, res, role, workerId, defaultCwd)
      return
    }

    if (url.pathname === '/mcp') {
      if (req.method === 'POST') {
        await this.handleMcpRequest(req, res, role, workerId, defaultCwd)
        return
      }
      // Streamable HTTP MCP spec expects 405 on GET when standalone server SSE is not offered.
      res.writeHead(405, { Allow: 'POST' })
      res.end()
      return
    }

    if (req.method === 'GET' && url.pathname === '/health') {
      sendJson(res, 200, { ok: true })
      return
    }

    sendJson(res, 404, { error: 'not_found' })
  }

  private async handleCliRequest(
    req: IncomingMessage,
    res: ServerResponse,
    defaultRole: 'coordinator' | 'worker',
    defaultWorkerId: string | undefined,
    defaultCwd: string,
  ): Promise<void> {
    let body: unknown
    try {
      body = await readJsonBody(req)
    } catch (error: unknown) {
      sendJson(res, 400, { ok: false, error: error instanceof Error ? error.message : String(error) })
      return
    }
    if (typeof body !== 'object' || body === null) {
      sendJson(res, 400, { ok: false, error: 'body must be a JSON object' })
      return
    }
    const payload = body as Record<string, unknown>
    const toolName = asOptionalString(payload.tool)
    if (toolName === undefined) {
      sendJson(res, 400, { ok: false, error: 'missing "tool" field' })
      return
    }
    const role: 'coordinator' | 'worker' = payload.role === 'worker' ? 'worker' : defaultRole
    const workerId = asOptionalString(payload.workerId) ?? defaultWorkerId
    const cwd = asOptionalString(payload.cwd) ?? defaultCwd
    const args = typeof payload.args === 'object' && payload.args !== null
      ? payload.args as Record<string, unknown>
      : {}

    const tool = this.tools.find(t => t.name === toolName && t.roles.includes(role))
    if (tool === undefined) {
      sendJson(res, 404, { ok: false, error: `unknown tool "${toolName}" for role "${role}"` })
      return
    }
    try {
      const result = await tool.execute(args, {
        role,
        ...workerId === undefined ? {} : { workerId },
        defaultCwd: cwd,
      })
      sendJson(res, 200, { ok: true, result })
    } catch (error: unknown) {
      sendJson(res, 400, { ok: false, error: error instanceof Error ? error.message : String(error) })
    }
  }

  private async handleMcpRequest(
    req: IncomingMessage,
    res: ServerResponse,
    role: 'coordinator' | 'worker',
    workerId: string | undefined,
    defaultCwd: string,
  ): Promise<void> {
    let body: unknown
    try {
      body = await readJsonBody(req)
    } catch (error: unknown) {
      sendJson(res, 400, {
        jsonrpc: '2.0',
        id: null,
        error: { code: -32700, message: error instanceof Error ? error.message : String(error) },
      })
      return
    }

    const rpc = (typeof body === 'object' && body !== null ? body : {}) as JsonRpcRequest
    const id = rpc.id ?? null
    const method = rpc.method ?? ''

    if (method === 'notifications/initialized') {
      res.writeHead(202)
      res.end()
      return
    }

    if (method === 'ping') {
      sendJson(res, 200, { jsonrpc: '2.0', id, result: {} })
      return
    }

    if (method === 'initialize') {
      sendJson(res, 200, {
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: MCP_PROTOCOL_VERSION,
          capabilities: { tools: {} },
          serverInfo: { name: 'urjarvis_orchestrator', version: '0.4.4' },
          instructions: role === 'coordinator'
            ? 'Use urjarvis_orchestrator tools to discover local agents, spawn isolated parallel workers, wait asynchronously with wait_workers, and manage the task DAG.'
            : 'Use ask_coordinator when you need clarification or approval from the coordinator, and update_task to report task progress.',
        },
      })
      return
    }

    const roleTools = this.tools.filter(t => t.roles.includes(role))

    if (method === 'tools/list') {
      sendJson(res, 200, {
        jsonrpc: '2.0',
        id,
        result: {
          tools: roleTools.map(t => ({
            name: t.name,
            description: t.description,
            inputSchema: t.inputSchema,
          })),
        },
      })
      return
    }

    if (method === 'tools/call') {
      const params = rpc.params ?? {}
      const toolName = asOptionalString(params.name)
      const toolArgs = typeof params.arguments === 'object' && params.arguments !== null
        ? params.arguments as Record<string, unknown>
        : {}
      const tool = roleTools.find(t => t.name === toolName)
      if (tool === undefined) {
        sendJson(res, 200, {
          jsonrpc: '2.0',
          id,
          result: {
            isError: true,
            content: [{ type: 'text', text: `Unknown tool: ${toolName ?? ''}` }],
          },
        })
        return
      }
      try {
        const result = await tool.execute(toolArgs, {
          role,
          ...workerId === undefined ? {} : { workerId },
          defaultCwd,
        })
        sendJson(res, 200, {
          jsonrpc: '2.0',
          id,
          result: {
            content: [{ type: 'text', text: JSON.stringify(result) }],
          },
        })
      } catch (error: unknown) {
        sendJson(res, 200, {
          jsonrpc: '2.0',
          id,
          result: {
            isError: true,
            content: [{ type: 'text', text: error instanceof Error ? error.message : String(error) }],
          },
        })
      }
      return
    }

    sendJson(res, 200, {
      jsonrpc: '2.0',
      id,
      error: { code: -32601, message: `Method not found: ${method}` },
    })
  }
}
