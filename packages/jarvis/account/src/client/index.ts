/**
 * URJARVIS account, browser half: follows the Host account state and shows the account interface in DeepSeek's
 * layout: the sidebar account launcher, the sign-in, sign-out and top-up dialogs, toasts for an ended session, a model
 * that needs the account or a top-up that arrived, and the Account page in Settings. It replaces DeepSeek's account
 * interface and onboarding (ui-settings-account), which the URJARVIS bundle turns off; DeepSeek's packages stay unchanged.
 */
import type { Context } from '@deepseek-ai/cordis'
import type { TypertRemoteNamespaceMap } from '@deepseek-ai/dsh-typert-protocol'
import type {} from '@deepseek-ai/dsh-api-remote-access/client'
import type {} from '@deepseek-ai/dsh-api-remotes/client'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
// This package mounts its own namespace, so no shared Remote assembly has to know it.
import accountRemote from '@urjarvis/dsh-account/remote'
import type { UrjarvisAccountView } from '../types.ts'
import { AccountMenu, type AccountMenuInjected } from './AccountMenu.tsx'
import { AccountOverlay, type AccountOverlayInjected } from './AccountOverlay.tsx'
import { AccountSection, type AccountSectionInjected } from './AccountSection.tsx'
import { TrialBanner, type TrialBannerInjected } from './TrialBanner.tsx'
import { de, en, es, fr, ja, NS, pt, ru, zh, type AccountKey } from './locales.ts'
import { rechargeTracker } from './recharge.ts'
import { AccountStore, accountOperations, type LoginDialogMode } from './store.ts'

export { AccountMenu } from './AccountMenu.tsx'
export { AccountOverlay } from './AccountOverlay.tsx'
export { AccountSection } from './AccountSection.tsx'
export { TrialBanner } from './TrialBanner.tsx'
export { failureText, openExternalUrl, SignInDialog } from './SignInDialog.tsx'
export { SignOutDialog } from './SignOutDialog.tsx'
export { RechargeDialog } from './RechargeDialog.tsx'
export { rechargeDelay, rechargeTracker, RECHARGE_FOLLOW_MS } from './recharge.ts'
export type { RechargeClock, RechargeTracker } from './recharge.ts'
export { accountIdentityLabel, AccountStore, accountOperations, formatQuota } from './store.ts'
export type { AccountNotice, AccountOperations, AccountSnapshot, LoginDialogMode, UrjarvisAccountRemote } from './store.ts'
export { en, NS, zh } from './locales.ts'
export type { AccountKey } from './locales.ts'

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap {
    /** The URJARVIS account launcher, dialogs and Account page. */
    'urjarvis.account': AccountKey
  }
}

/** The generated namespace, as this plugin reads it after mounting. */
type MountedAccountRemote = TypertRemoteNamespaceMap['urjarvisAccount']

/** Required services: slots, copy, the Remote carrier and Remote access. */
export const inject = ['slots', 'locale', 'remote', 'remoteAccess']

/**
 * Mount the `urjarvisAccount` namespace, follow the account state and sign-in requests, and register the account
 * launcher, the dialog overlay and the Account page.
 * @param ctx - client root context.
 * @returns the namespace disposer.
 */
export async function apply(ctx: Context): Promise<() => Promise<void>> {
  const unmount = await ctx.remote.$mount(accountRemote)
  ctx.effect(() => ctx.locale.register(NS, { zh, en, ja, es, fr, de, ru, pt }), 'urjarvis-account: copy')
  const remote = ctx.get('remote.urjarvisAccount') as MountedAccountRemote | undefined
  if (remote === undefined) throw new Error('urjarvis-account: the mounted urjarvisAccount namespace is not registered')
  const store = new AccountStore()
  const operations = accountOperations(remote, store)
  const tracker = rechargeTracker(operations, store)
  ctx.effect(() => () => { tracker.stop() }, 'urjarvis-account: top-up follow-up')

  ctx.remoteAccess.whenAccess('urjarvisAccount/watch', function* () {
    const stream = ctx.remote.$stream<UrjarvisAccountView>({
      name: 'urjarvis account', open: signal => remote.watch(signal), ended: () => new Error('urjarvis account stream ended'),
    })
    const grant = { ended: false }
    yield () => {
      grant.ended = true
      store.publish(undefined)
      return stream.dispose()
    }
    void (async () => {
      for await (const frame of stream) {
        if (grant.ended) return
        store.publish(frame.value)
      }
    })().catch((error: unknown) => { ctx.logger.error('urjarvis-account: account stream stopped', error) })
  })

  // Each model request that needed the account while signed out: a toast, and the dialog while signed out.
  ctx.remoteAccess.whenAccess('urjarvisAccount/signInRequests', function* () {
    const stream = ctx.remote.$stream<number>({
      name: 'urjarvis sign-in requests', open: signal => remote.signInRequests(signal), ended: () => new Error('urjarvis sign-in request stream ended'),
    })
    const grant = { ended: false }
    yield () => {
      grant.ended = true
      return stream.dispose()
    }
    void (async () => {
      for await (const _frame of stream) {
        if (grant.ended) return
        store.signInRequired()
      }
    })().catch((error: unknown) => { ctx.logger.error('urjarvis-account: sign-in request stream stopped', error) })
  })

  const hooks = { account: store }
  const dialogs = {
    showLogin: (visible: boolean, mode?: LoginDialogMode) => { store.showLogin(visible, mode) },
    clearNotice: (id: number) => { store.clearNotice(id) },
    showRecharge: (visible: boolean) => { store.showRecharge(visible) },
    showPassword: (visible: boolean) => { store.showPassword(visible) },
    passwordChanged: () => { store.passwordChanged() },
    clearRecharge: () => { store.clearRecharge() },
  }
  const locale = () => ctx.locale.getSnapshot().active
  ctx.slots.inject('shell.overlay', () => ctx.slots.register({
    name: 'shell.overlay', id: 'urjarvis-account', locale: NS,
    inject: (): AccountOverlayInjected => ({ operations, dialogs, tracker, locale, hooks }),
  }, AccountOverlay))
  if (process.env.DSH_CLIENT_JARVIS_EDITION !== 'global') {
    ctx.slots.inject('sidebar.footer.action', () => ctx.slots.register({
      name: 'sidebar.footer.action', id: 'urjarvis-trial-banner', order: 10, locale: NS,
      inject: (): TrialBannerInjected => ({ dialogs, hooks }),
    }, TrialBanner))
  }
  ctx.slots.inject('settings.launcher', () => ctx.slots.register({
    name: 'settings.launcher', locale: NS, inject: (): AccountMenuInjected => ({ operations, dialogs, hooks }),
  }, AccountMenu))
  const t = ctx.locale.bind(NS)
  ctx.slots.inject('settings.section', () => ctx.slots.register({
    name: 'settings.section', id: 'account', order: -10, label: () => t('section.nav'), locale: NS,
    inject: (): AccountSectionInjected => ({ operations, dialogs, tracker, locale, hooks }),
  }, AccountSection))

  return unmount
}
