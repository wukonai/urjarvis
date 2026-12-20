/**
 * Protocol v2 wire schemas for remote native external-agent execution, non-Git workspaces,
 * SHA-256 artifact manifests, and restart-resilient task state recovery.
 */

import { z } from 'zod'

const taskId = z.uuid()
const text = z.string().min(1).max(200_000)

/** One remote native external agent advertised by a paired computer. */
export const v2RemoteAgent = z.object({
  id: z.string().min(1).max(120),
  name: z.string().min(1).max(200),
  category: z.enum(['coding', 'office', 'custom']),
  protocol: z.enum(['oar', 'acp', 'stream-json', 'pty']),
  available: z.boolean(),
  authState: z.enum(['logged_in', 'logged_out', 'unknown']),
  version: z.string().max(120).optional(),
})
/** One remote native external agent advertised by a paired computer. */
export type V2RemoteAgent = z.infer<typeof v2RemoteAgent>

/** Reply to `/v2/agents`. */
export const v2AgentsReply = z.object({
  agents: z.array(v2RemoteAgent),
})
/** Reply to `/v2/agents` listing remote agents. */
export type V2AgentsReply = z.infer<typeof v2AgentsReply>

/** Workspace target for a v2 remote task: either a Git repository or a plain non-Git directory. */
export const v2WorkspaceTarget = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('git'),
    remotes: z.array(z.string().min(1).max(2_000)).min(1).max(32),
    branch: z.string().min(1).max(200),
    base: z.string().min(1).max(200).optional(),
  }),
  z.object({
    kind: z.literal('directory'),
    /** Absolute path on the remote computer, or empty string to use the remote host's default task directory. */
    path: z.string().max(2_000).optional(),
    /** Whether to isolate inside a per-task subdirectory (default true). */
    isolate: z.boolean().optional(),
  }),
])
/** Workspace target for a v2 remote task: Git repository or plain directory. */
export type V2WorkspaceTarget = z.infer<typeof v2WorkspaceTarget>

/** One produced or modified file returned by a v2 remote task, verified with SHA-256. */
export const v2ArtifactEntry = z.object({
  path: z.string().min(1).max(2_000),
  size: z.number().int().nonnegative(),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
})
/** One produced or modified file with SHA-256 verification. */
export type V2ArtifactEntry = z.infer<typeof v2ArtifactEntry>

/** Body of `/v2/tasks/start`. Runs a remote native external agent with zero borrowed model. */
export const v2StartRequest = z.object({
  taskId,
  title: z.string().min(1).max(200),
  prompt: text,
  agentId: z.string().min(1).max(120),
  workspace: v2WorkspaceTarget,
  permissionMode: z.enum(['ask', 'workspace-write', 'auto']).optional(),
  collectArtifacts: z.boolean().optional(),
})
/** Body of `/v2/tasks/start` running a remote native external agent. */
export type V2StartRequest = z.infer<typeof v2StartRequest>

/** Body of `/v2/tasks/send`: follow-up turn resuming the remote agent's `nativeSessionId`. */
export const v2SendRequest = z.object({
  taskId,
  prompt: text,
  permissionMode: z.enum(['ask', 'workspace-write', 'auto']).optional(),
  collectArtifacts: z.boolean().optional(),
})
/** Body of `/v2/tasks/send` continuing a remote agent session. */
export type V2SendRequest = z.infer<typeof v2SendRequest>

/** Body of `/v2/tasks/wait`. */
export const v2WaitRequest = z.object({
  taskId,
  waitMs: z.number().int().min(0).max(600_000),
})
/** Body of `/v2/tasks/wait`. */
export type V2WaitRequest = z.infer<typeof v2WaitRequest>

/** Body of `/v2/tasks/cancel`. */
export const v2CancelRequest = z.object({
  taskId,
})
/** Body of `/v2/tasks/cancel`. */
export type V2CancelRequest = z.infer<typeof v2CancelRequest>

/** Lifecycle state of a v2 remote task. */
export const v2TaskStatus = z.enum(['running', 'completed', 'cancelled', 'error'])
/** Lifecycle state of a v2 remote task. */
export type V2TaskStatus = z.infer<typeof v2TaskStatus>

/** Reply to `/v2/tasks/start` and `/v2/tasks/send`. */
export const v2StartedReply = z.object({
  taskId,
  agentId: z.string().min(1),
  cwd: z.string().min(1),
  branch: z.string().optional(),
  status: v2TaskStatus,
})
/** Reply to `/v2/tasks/start` and `/v2/tasks/send`. */
export type V2StartedReply = z.infer<typeof v2StartedReply>

/** Reply to `/v2/tasks/wait` and entries of `/v2/tasks/list`. */
export const v2TaskSnapshot = z.object({
  taskId,
  title: z.string(),
  agentId: z.string(),
  status: v2TaskStatus,
  cwd: z.string(),
  branch: z.string().optional(),
  nativeSessionId: z.string().optional(),
  answer: z.string(),
  diagnostic: z.string().optional(),
  artifacts: z.array(v2ArtifactEntry),
  recovered: z.boolean().optional(),
  updatedAt: z.number().int().nonnegative(),
})
/** Reply to `/v2/tasks/wait` and entries of `/v2/tasks/list`. */
export type V2TaskSnapshot = z.infer<typeof v2TaskSnapshot>

/** Reply to `/v2/tasks/list`. */
export const v2TasksListReply = z.object({
  tasks: z.array(v2TaskSnapshot),
})
/** Reply to `/v2/tasks/list`. */
export type V2TasksListReply = z.infer<typeof v2TasksListReply>
