/**
 * How a worker runs tasks: as Sessions of its own app, through the Session controller, the Workspace registry, and
 * the worktree service. Each task gets a new Session in the Workspace of the matched project, which then enters a new
 * worktree, so the task is in the worker's Session list and log like any other Session and never edits the checkout
 * its user works in.
 */

import { randomUUID } from 'node:crypto'
import { mkdir } from 'node:fs/promises'
import type { Context } from '@deepseek-ai/cordis'
import type { ModelSelection } from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-api-session-controller'
import type { SessionHistoryRecord, SessionRequestId } from '@deepseek-ai/dsh-api-session-controller/types'
import { brandString } from '@deepseek-ai/dsh-brand'
import type {} from '@deepseek-ai/dsh-experimental-worktree'
import type {} from '@deepseek-ai/dsh-permission-presets'
import type {} from '@deepseek-ai/dsh-sandbox-policy'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-user-approval'
import type { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import { z } from 'zod'
import type { RemotePermissionMode } from './types.ts'
import { WireError } from './wire.ts'

/** A project open on the worker. */
export interface Project {
  readonly id: WorkspaceId
  readonly path: string
  readonly title: string
}

/** A task's Session and worktree. */
export interface StartedSession {
  readonly sessionId: SessionId
  readonly path: string
  readonly branch: string
  readonly baseCommit: string
}

/** Where a task's turn stands. */
export type TurnState =
  | { readonly kind: 'running' }
  | { readonly kind: 'needs-input' }
  | { readonly kind: 'idle'; readonly answer: string }

/** The Session operations a worker runs tasks with. */
export interface TaskHost {
  /**
   * List the projects open on this computer.
   * @returns them.
   */
  projects(): readonly Project[]
  /**
   * Create a task's Session in a project and its worktree.
   * @param project - the project.
   * @param title - Session title.
   * @param branch - new branch and worktree name.
   * @param from - remote-tracking branch to fetch and start from, or undefined for the project's HEAD.
   * @param signal - cancellation.
   * @returns the Session and worktree.
   */
  start(project: Project, title: string, branch: string, from: string | undefined, signal: AbortSignal): Promise<StartedSession>
  /**
   * Create a task's Session directly in a workspace without creating a Git worktree.
   * @param project - the workspace.
   * @param title - Session title.
   * @param signal - cancellation.
   * @returns the Session and workspace directory.
   */
  startDirect(project: Project, title: string, signal: AbortSignal): Promise<{ readonly sessionId: SessionId; readonly path: string }>
  /**
   * Ensure a directory exists and is registered as a Workspace on this computer.
   * @param dirPath - absolute directory path on this computer.
   * @param title - optional display title when creating a new Workspace.
   * @returns the existing or newly registered Workspace.
   */
  ensureWorkspace?(dirPath: string, title?: string): Promise<Project>
  /**
   * Apply the worker's configured remote task permission mode to a newly created Session.
   * @param sessionId - the Session.
   * @param mode - the remote permission mode.
   */
  setPermission?(sessionId: SessionId, mode: RemotePermissionMode): Promise<void>
  /**
   * Choose the model of a Session's next steps.
   * @param sessionId - the Session.
   * @param selection - the model's route and ID, and the reasoning effort.
   */
  selectModel(sessionId: SessionId, selection: ModelSelection): Promise<void>
  /**
   * Read the last event sequence of a Session.
   * @param sessionId - the Session.
   * @param signal - cancellation.
   * @returns the sequence.
   */
  cursor(sessionId: SessionId, signal: AbortSignal): Promise<number>
  /**
   * Queue a message in a Session.
   * @param sessionId - the Session.
   * @param text - the message.
   * @param signal - cancellation.
   */
  prompt(sessionId: SessionId, text: string, signal: AbortSignal): Promise<void>
  /**
   * Wait until a Session is idle or needs its user, at most `waitMs`.
   * @param sessionId - the Session.
   * @param afterSeq - only assistant messages after this sequence count as the answer.
   * @param waitMs - longest wait.
   * @param signal - cancellation.
   * @returns where the turn stands, with the last answer when idle.
   */
  wait(sessionId: SessionId, afterSeq: number, waitMs: number, signal: AbortSignal): Promise<TurnState>
  /**
   * Stop a Session's turn.
   * @param sessionId - the Session.
   */
  cancel(sessionId: SessionId): void
}

/**
 * Run tasks as Sessions of this app.
 * @param ctx - the plugin context; the services are looked up at each call because they belong to the app, not to it.
 * @returns the host.
 */
export function sessionTaskHost(ctx: Context): TaskHost {
  const sessionServices = () => {
    const sessions = ctx.get('sessionController')
    const registry = ctx.get('workspaceRegistry')
    if (sessions === undefined || registry === undefined) {
      throw new WireError('task-refused', 'This computer cannot run tasks: its app has no Sessions, projects, or worktrees')
    }
    return { sessions, registry }
  }
  const services = () => {
    const { sessions, registry } = sessionServices()
    const worktrees = ctx.get('worktrees')
    if (worktrees === undefined) {
      throw new WireError('task-refused', 'This computer cannot run tasks: its app has no Sessions, projects, or worktrees')
    }
    return { sessions, registry, worktrees }
  }
  const agentOf = async (sessionId: SessionId) => {
    const resolved = await sessionServices().sessions.resolveAgent(sessionId)
    if ('error' in resolved) throw resolved.error
    return resolved.agent
  }
  return {
    projects: () => sessionServices().registry.list().map(({ id, path, title }) => ({ id, path, title })),
    async start(project, title, branch, from, signal) {
      const { sessions, worktrees } = services()
      const { sessionId } = await sessions.create({ workspaceId: project.id })
      await sessions.rename({ sessionId, title })
      const options = { name: branch, ...from === undefined ? {} : { from, fetch: true } }
      const worktree = await worktrees.create(await agentOf(sessionId), options, signal)
      return { sessionId, path: worktree.path, branch: worktree.branch, baseCommit: worktree.baseCommit }
    },
    async startDirect(project, title, _signal) {
      const { sessions } = sessionServices()
      const { sessionId } = await sessions.create({ workspaceId: project.id })
      await sessions.rename({ sessionId, title })
      return { sessionId, path: project.path }
    },
    async ensureWorkspace(dirPath, title) {
      await mkdir(dirPath, { recursive: true })
      const created = await sessionServices().registry.create(dirPath, title)
      return { id: created.id, path: created.path, title: created.title }
    },
    async setPermission(sessionId, mode) {
      const agent = await agentOf(sessionId)
      const presetName = mode === 'full-access' ? 'danger-full-access' : 'workspace-write'
      const presets = ctx.get('permissionPresets')
      if (presets !== undefined) {
        presets.set(agent.session, presetName)
        return
      }
      agent.session.append('sandbox/mode', { mode: mode === 'full-access' ? 'danger-full-access' : 'workspace-write' })
      agent.session.append('approval/policy', { policy: mode === 'full-access' ? 'never' : 'ask' })
    },
    async selectModel(sessionId, selection) {
      (await agentOf(sessionId)).model.select(selection)
    },
    async cursor(sessionId, signal) {
      return (await sessionServices().sessions.state({ sessionId }, signal)).cursor
    },
    async prompt(sessionId, text, signal) {
      await sessionServices().sessions.prompt({
        requestId: brandString<SessionRequestId>(randomUUID()), sessionId, mode: 'queue', content: [{ type: 'text', text }],
      }, signal)
    },
    async wait(sessionId, afterSeq, waitMs, signal) {
      const waited = await sessionServices().sessions.wait({ sessionId, afterSeq, timeoutMs: waitMs, maxMessages: 1 }, signal)
      switch (waited.reason) {
        case 'timeout': return { kind: 'running' }
        case 'input-required': return { kind: 'needs-input' }
        case 'idle': return { kind: 'idle', answer: answerOf(waited.output.records) }
      }
    },
    cancel(sessionId) {
      sessionServices().sessions.cancel({ sessionId })
    },
  }
}

const assistantData = z.object({ message: z.object({ content: z.array(z.unknown()) }) })
const textBlock = z.object({ type: z.literal('text'), text: z.string() })

/**
 * The text of the newest assistant message with text.
 * @param records - Session history records, newest first.
 * @returns the text, or an empty string.
 */
export function answerOf(records: readonly SessionHistoryRecord[]): string {
  for (const { event } of records) {
    if (event.type !== 'assistant/message') continue
    const data = assistantData.safeParse(event.data)
    if (!data.success) continue
    const text = data.data.message.content.flatMap((block) => {
      const parsed = textBlock.safeParse(block)
      return parsed.success ? [parsed.data.text] : []
    }).join('').trim()
    if (text !== '') return text
  }
  return ''
}
