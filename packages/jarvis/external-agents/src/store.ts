/**
 * Durable local storage for custom CLI agent registrations and lightweight external session mappings.
 * Stored through `ctx.credentials` (or an in-memory fallback when credentials are not mounted) with
 * serialized writes so concurrent orchestrator operations never overwrite each other.
 */

import type { Context } from '@deepseek-ai/cordis'
import { credentialKey } from '@deepseek-ai/dsh-credentials'
import type { CredentialKey } from '@deepseek-ai/dsh-credentials'
import { z } from 'zod'
import type { CustomExternalAgentConfig, ExternalSessionMapping } from './types.ts'

/** Credential-store scope shared by external-agent persistence records. */
export const SCOPE = 'urjarvis-external-agents'

/** Record key storing user-registered custom CLI agents. */
export const CUSTOM_AGENTS_KEY: CredentialKey = credentialKey(SCOPE, 'custom-agents')

/** Record key storing lightweight session/worker native-resume mappings. */
export const SESSIONS_KEY: CredentialKey = credentialKey(SCOPE, 'sessions')

/** Maximum number of historical session mappings retained to keep the store compact. */
const MAX_SESSIONS = 256

const agentSlugSchema = z.string().regex(/^[a-z0-9][a-z0-9_-]{0,63}$/)

const envMapSchema = z.record(z.string().min(1), z.union([z.string(), z.null()]))

/** Zod schema validating one custom external CLI agent registration. */
export const customAgentSchema = z.object({
  id: agentSlugSchema,
  name: z.string().min(1).max(120),
  command: z.string().min(1).max(1_000),
  args: z.array(z.string().max(1_000)).max(64).optional(),
  protocol: z.enum(['acp', 'stream-json', 'pty']),
  category: z.enum(['coding', 'office', 'custom']).optional(),
  promptFlag: z.string().min(1).max(64).optional(),
  cwdFlag: z.string().min(1).max(64).optional(),
  resumeFlag: z.string().min(1).max(64).optional(),
  mcpConfigFlag: z.string().min(1).max(64).optional(),
  env: envMapSchema.optional(),
  enabled: z.boolean().optional(),
})

const customAgentsRecordSchema = z.object({
  version: z.literal(1),
  agents: z.array(customAgentSchema).max(128),
})

const sessionMappingSchema = z.object({
  id: z.string().min(1).max(200),
  role: z.enum(['coordinator', 'worker']),
  agentId: z.string().min(1).max(120),
  protocol: z.enum(['oar', 'acp', 'stream-json', 'pty']),
  nativeSessionId: z.string().min(1).max(500).optional(),
  cwd: z.string().min(1).max(2_000),
  branch: z.string().min(1).max(200).optional(),
  worktreePath: z.string().min(1).max(2_000).optional(),
  title: z.string().max(300).optional(),
  lastSummary: z.string().max(4_000).optional(),
  status: z.enum(['running', 'idle', 'waiting_input', 'completed', 'cancelled', 'error']),
  createdAt: z.number().int().nonnegative(),
  updatedAt: z.number().int().nonnegative(),
})

const sessionsRecordSchema = z.object({
  version: z.literal(1),
  sessions: z.array(sessionMappingSchema).max(MAX_SESSIONS),
})

/** Serializes async writes so consecutive mutations observe the latest committed record. */
class SerialQueue {
  private tail: Promise<void> = Promise.resolve()

  run<T>(operation: () => Promise<T>): Promise<T> {
    const next = this.tail.then(operation)
    this.tail = next.then(() => undefined, (error: unknown) => {
      void error
    })
    return next
  }
}

/** Persistent store for custom CLI agents and lightweight native-session mappings. */
export class ExternalAgentsStore {
  private readonly customSerial = new SerialQueue()
  private readonly sessionSerial = new SerialQueue()
  private memoryCustom: CustomExternalAgentConfig[] = []
  private memorySessions: ExternalSessionMapping[] = []

  constructor(private readonly ctx: Context) {}

  /**
   * Read all user-registered custom CLI agents.
   * @returns stored custom agent definitions.
   */
  async listCustomAgents(): Promise<readonly CustomExternalAgentConfig[]> {
    const credentials = this.ctx.get('credentials')
    if (credentials === undefined) return [...this.memoryCustom]
    const record = await credentials.readRecord(CUSTOM_AGENTS_KEY)
    if (record === undefined || record.kind !== 'grant') return []
    const parsed = customAgentsRecordSchema.safeParse(record.payload)
    return parsed.success ? parsed.data.agents.map(normalizeCustomAgent) : []
  }

  /**
   * Insert or update one custom CLI agent by id.
   * @param input - custom agent definition to validate and store.
   * @returns normalized stored custom agent definition.
   */
  upsertCustomAgent(input: CustomExternalAgentConfig): Promise<CustomExternalAgentConfig> {
    const validated = normalizeCustomAgent(customAgentSchema.parse(input))
    return this.customSerial.run(async () => {
      const current = [...await this.listCustomAgents()]
      const index = current.findIndex(entry => entry.id === validated.id)
      if (index >= 0) current[index] = validated
      else current.push(validated)
      await this.writeCustomAgents(current)
      return validated
    })
  }

  /**
   * Remove a custom CLI agent by id; returns true when an entry was deleted.
   * @param id - custom agent identifier to remove.
   * @returns whether a matching entry existed and was removed.
   */
  removeCustomAgent(id: string): Promise<boolean> {
    return this.customSerial.run(async () => {
      const current = [...await this.listCustomAgents()]
      const next = current.filter(entry => entry.id !== id)
      if (next.length === current.length) return false
      await this.writeCustomAgents(next)
      return true
    })
  }

  /**
   * List all persisted lightweight session mappings, newest first.
   * @returns stored session mappings ordered by update time.
   */
  async listSessions(): Promise<readonly ExternalSessionMapping[]> {
    const credentials = this.ctx.get('credentials')
    if (credentials === undefined) {
      return [...this.memorySessions].sort((a, b) => b.updatedAt - a.updatedAt)
    }
    const record = await credentials.readRecord(SESSIONS_KEY)
    if (record === undefined || record.kind !== 'grant') return []
    const parsed = sessionsRecordSchema.safeParse(record.payload)
    if (!parsed.success) return []
    return parsed.data.sessions.map(normalizeSessionMapping).sort((a, b) => b.updatedAt - a.updatedAt)
  }

  /**
   * Read one persisted session mapping by id.
   * @param id - internal session mapping identifier.
   * @returns matching mapping, or `undefined` when absent.
   */
  async getSession(id: string): Promise<ExternalSessionMapping | undefined> {
    const sessions = await this.listSessions()
    return sessions.find(entry => entry.id === id)
  }

  /**
   * Insert or update one session mapping, pruning the oldest entries beyond MAX_SESSIONS.
   * @param mapping - session mapping to validate and store.
   * @returns normalized stored mapping.
   */
  saveSession(mapping: ExternalSessionMapping): Promise<ExternalSessionMapping> {
    const validated = normalizeSessionMapping(sessionMappingSchema.parse(mapping))
    return this.sessionSerial.run(async () => {
      const current = (await this.listSessions()).filter(entry => entry.id !== validated.id)
      const next = [validated, ...current]
        .sort((a, b) => b.updatedAt - a.updatedAt)
        .slice(0, MAX_SESSIONS)
      await this.writeSessions(next)
      return validated
    })
  }

  /**
   * Delete one session mapping by id; returns true when removed.
   * @param id - internal session mapping identifier.
   * @returns whether a matching mapping was removed.
   */
  deleteSession(id: string): Promise<boolean> {
    return this.sessionSerial.run(async () => {
      const current = await this.listSessions()
      const next = current.filter(entry => entry.id !== id)
      if (next.length === current.length) return false
      await this.writeSessions(next)
      return true
    })
  }

  private async writeCustomAgents(agents: readonly CustomExternalAgentConfig[]): Promise<void> {
    const credentials = this.ctx.get('credentials')
    if (credentials === undefined) {
      this.memoryCustom = [...agents]
      return
    }
    await credentials.modifyRecord(CUSTOM_AGENTS_KEY, () => Promise.resolve({
      kind: 'grant',
      payload: { version: 1, agents: [...agents] },
    }))
  }

  private async writeSessions(sessions: readonly ExternalSessionMapping[]): Promise<void> {
    const credentials = this.ctx.get('credentials')
    if (credentials === undefined) {
      this.memorySessions = [...sessions]
      return
    }
    await credentials.modifyRecord(SESSIONS_KEY, () => Promise.resolve({
      kind: 'grant',
      payload: { version: 1, sessions: [...sessions] },
    }))
  }
}

function normalizeCustomAgent(entry: z.output<typeof customAgentSchema>): CustomExternalAgentConfig {
  return {
    id: entry.id,
    name: entry.name,
    command: entry.command,
    protocol: entry.protocol,
    ...entry.args === undefined ? {} : { args: entry.args },
    ...entry.category === undefined ? {} : { category: entry.category },
    ...entry.promptFlag === undefined ? {} : { promptFlag: entry.promptFlag },
    ...entry.cwdFlag === undefined ? {} : { cwdFlag: entry.cwdFlag },
    ...entry.resumeFlag === undefined ? {} : { resumeFlag: entry.resumeFlag },
    ...entry.mcpConfigFlag === undefined ? {} : { mcpConfigFlag: entry.mcpConfigFlag },
    ...entry.env === undefined ? {} : { env: entry.env },
    ...entry.enabled === undefined ? {} : { enabled: entry.enabled },
  }
}

function normalizeSessionMapping(entry: z.output<typeof sessionMappingSchema>): ExternalSessionMapping {
  return {
    id: entry.id,
    role: entry.role,
    agentId: entry.agentId,
    protocol: entry.protocol,
    cwd: entry.cwd,
    status: entry.status,
    createdAt: entry.createdAt,
    updatedAt: entry.updatedAt,
    ...entry.nativeSessionId === undefined ? {} : { nativeSessionId: entry.nativeSessionId },
    ...entry.branch === undefined ? {} : { branch: entry.branch },
    ...entry.worktreePath === undefined ? {} : { worktreePath: entry.worktreePath },
    ...entry.title === undefined ? {} : { title: entry.title },
    ...entry.lastSummary === undefined ? {} : { lastSummary: entry.lastSummary },
  }
}
