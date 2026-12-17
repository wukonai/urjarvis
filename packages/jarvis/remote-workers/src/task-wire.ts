/**
 * Bodies of the task requests a sending computer makes and of the worker's replies. The sender names each task with
 * an ID it mints; the worker serves a task only to the computer that started it.
 */

import { z } from 'zod'
import { lentModel } from './model-wire.ts'

const taskId = z.uuid()
const text = z.string().min(1).max(200_000)

/** Body of `/v1/tasks/start`. */
export const startRequest = z.object({
  taskId,
  title: z.string().min(1).max(200),
  prompt: text,
  /** Remote URLs of the sender's checkout, reduced by `normalizeRemote`. Empty for non-Git direct tasks. */
  remotes: z.array(z.string().min(1).max(2_000)).max(32),
  /** Branch name for Git worktree tasks, or empty string for direct workspace tasks. */
  branch: z.string().max(200),
  /** Branch of the matched remote to start from; the worker's checkout HEAD when absent. */
  base: z.string().min(1).max(200).optional(),
  /** Optional target directory or workspace title on the worker for direct non-Git tasks. */
  directory: z.string().max(2_000).optional(),
  /** Folder name of the sender's workspace, used to match or auto-create a peer workspace on the worker. */
  workspaceName: z.string().min(1).max(200).optional(),
  /** The sender's model, which the task's Session borrows. */
  model: lentModel,
})
/** A task start. */
export type StartRequest = z.infer<typeof startRequest>

/** Reply to `/v1/tasks/start` and `/v1/tasks/send`. */
export const startedReply = z.object({
  /** Title of the project the task runs in on the worker. */
  project: z.string(),
  branch: z.string(),
  /** Remote the worker pushes the branch to. */
  remote: z.string(),
})
/** A started task or follow-up. */
export type StartedReply = z.infer<typeof startedReply>

/** Body of `/v1/tasks/send`: a follow-up message to an ended task, with the model the task borrows from then on. */
export const sendRequest = z.object({ taskId, prompt: text, model: lentModel })

/** Body of `/v1/tasks/wait`. */
export const waitRequest = z.object({ taskId, waitMs: z.number().int().min(0).max(600_000) })

/** Body of `/v1/tasks/cancel`. */
export const cancelRequest = z.object({ taskId })

/** Reply to `/v1/tasks/wait`. */
export const waitReply = z.discriminatedUnion('state', [
  z.object({ state: z.literal('running') }),
  /** The task waits for its user to approve or answer something on the worker. */
  z.object({ state: z.literal('needs-input') }),
  z.object({
    state: z.literal('finished'),
    /** The task's last answer, or an empty string when it ended without one. */
    answer: z.string(),
    commits: z.string(),
    diffStat: z.string(),
    uncommitted: z.string(),
    pushed: z.boolean(),
  }),
])
/** A wait outcome. */
export type WaitReply = z.infer<typeof waitReply>
