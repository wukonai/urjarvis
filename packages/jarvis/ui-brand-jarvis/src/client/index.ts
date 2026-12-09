/**
 * URJARVIS (贾维斯) brand occupants: the sidebar mark and name, the home hero mark and headline, the
 * product name in every interface text, and the account name (URJARVIS, not DeepSeek) in the account
 * interface. The chat's running status shows its text without DeepSeek's whale.
 * Replaces `@deepseek-ai/dsh-client-ui-brand-official`, which the URJARVIS bundle
 * (`@urjarvis/dsh-jarvis-bundle`) disables, so the home whale frame is not shown either.
 */
import type { Context as ClientContext } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import { JarvisBrandMark, JarvisBrandName } from './Brand.tsx'
import { brandInterfaceText } from './product-text.ts'
import { hideRunningWhale } from './running-status.ts'

export { JarvisBrandMark, JarvisBrandName } from './Brand.tsx'
export type { JarvisBrandNameProps } from './Brand.tsx'
export { hideRunningWhale, RUNNING_WHALE_RULE } from './running-status.ts'
export {
  brandInterfaceText, PRODUCT_NAME, PRODUCT_NAME_ZH, productNameFor, renameProduct,
  UPSTREAM_CHAT_ACCOUNT_FAILURES, UPSTREAM_HERO_PREVIEWS, UPSTREAM_HERO_SLOGANS, UPSTREAM_THINKING_PUNS, UPSTREAM_TRAJECTORY_MENTIONS,
} from './product-text.ts'

/** Required services: the UI slot registry and the interface text runtime. */
export const inject = ['slots', 'locale']

/**
 * Name the product in all interface text and fill the sidebar brand slots.
 * @param ctx - Client root context.
 */
export function apply(ctx: ClientContext): void {
  ctx.effect(
    () => ctx.locale.transformText(brandInterfaceText),
    'ui-brand-jarvis: product name in interface text',
  )
  ctx.effect(() => hideRunningWhale(document), 'ui-brand-jarvis: no DeepSeek whale in the running status')
  ctx.slots.inject('sidebar.brand.mark', () =>
    ctx.slots.inject('sidebar.brand.name', function* () {
      yield ctx.slots.register({ name: 'sidebar.brand.mark' }, JarvisBrandMark)
      yield ctx.slots.register({
        name: 'sidebar.brand.name',
        inject: () => ({ locale: ctx.locale.getSnapshot().active }),
      }, JarvisBrandName)
    }))
  // The home hero leads its headline with this mark instead of DeepSeek's whale.
  ctx.slots.inject('conversation.hero.brand.mark', () =>
    ctx.slots.register({ name: 'conversation.hero.brand.mark' }, JarvisBrandMark))
}
