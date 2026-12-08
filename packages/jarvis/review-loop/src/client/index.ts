/**
 * Browser half of the review loop: a button on every open change request card of the Session panel whose menu hands
 * the change request's broken checks or unresolved review threads to the Session's agent. The Host builds the message;
 * the button quotes it in the Session's input, where the user reads it and sends it.
 */
import type { Context } from '@deepseek-ai/cordis'
// This package mounts its own namespace, so no shared Remote assembly has to know it.
import reviewLoopRemote from '@urjarvis/dsh-review-loop/remote'
import { mountReviewLoop } from './mount.ts'

export { inject, mountReviewLoop } from './mount.ts'
export { createNotices, reviewLoopActions } from './actions.ts'
export type {
  ReviewLoopDeps, ReviewLoopKind, ReviewLoopNotice, ReviewLoopNotices, ReviewLoopRemote, ReviewLoopRun, ReviewLoopTarget,
} from './actions.ts'
export { CardActions } from './CardActions.tsx'
export type { CardActionsInjected, CardActionsProps } from './CardActions.tsx'
export { ReviewLoopToast } from './ReviewLoopToast.tsx'
export type { ReviewLoopToastProps } from './ReviewLoopToast.tsx'
export { de, en, es, fr, ja, NS, pt, ru, zh } from './locales.ts'
export type { ReviewLoopKey } from './locales.ts'

/**
 * Mount the review loop's Remote and its card button.
 * @param ctx - client root context.
 * @returns the namespace disposer.
 */
export async function apply(ctx: Context): Promise<() => Promise<void>> {
  return await mountReviewLoop(ctx, reviewLoopRemote)
}
