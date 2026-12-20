/**
 * Wire schemas for pull-based approval forwarding from a worker computer to its paired coordinator.
 */

import { z } from 'zod'

/** Body of `/v1/approvals/next`. */
export const approvalNextRequest = z.object({
  waitMs: z.number().int().min(0).max(600_000),
})

/** One pending approval request sent by the worker to its coordinator. */
export const wireApprovalPrompt = z.object({
  id: z.string().min(1).max(128),
  taskId: z.string().min(1).max(128),
  taskTitle: z.string().max(200),
  toolName: z.string().min(1).max(200),
  reason: z.string().max(4_000).optional(),
  createdAt: z.number().int().nonnegative(),
})
/** One pending approval request sent by the worker to its coordinator. */
export type WireApprovalPrompt = z.infer<typeof wireApprovalPrompt>

/** Reply of `/v1/approvals/next`. */
export const approvalNextReply = z.object({
  approval: wireApprovalPrompt.nullable(),
})
/** Reply of `/v1/approvals/next`. */
export type ApprovalNextReply = z.infer<typeof approvalNextReply>

/** Body of `/v1/approvals/decide`. */
export const approvalDecideRequest = z.object({
  id: z.string().min(1).max(128),
  decision: z.enum(['allow', 'reject']),
})
/** Body of `/v1/approvals/decide`. */
export type ApprovalDecideRequest = z.infer<typeof approvalDecideRequest>

/** Reply of `/v1/approvals/decide`. */
export const approvalDecideReply = z.object({
  resolved: z.boolean(),
})
/** Reply of `/v1/approvals/decide`. */
export type ApprovalDecideReply = z.infer<typeof approvalDecideReply>
