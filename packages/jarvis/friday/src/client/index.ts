/** Client entrypoint for `@urjarvis/dsh-friday`: registers Skydive Friday button and floating surface. */

import type { Context } from '@deepseek-ai/cordis'
import contribution from '@urjarvis/dsh-friday/remote'
import { inject, mountFriday } from './mount.ts'

export { inject }

/**
 * Mount the Skydive Friday companion UI plugin on the Client root context.
 * @param ctx - Client runtime context.
 */
export function apply(ctx: Context): void {
  ctx.effect(() => mountFriday(ctx, contribution), 'urjarvis-friday: mount')
}
