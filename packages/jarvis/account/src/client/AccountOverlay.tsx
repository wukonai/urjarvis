/**
 * The root overlay of the account interface: the sign-in, top-up and change-password dialogs while open, and passing
 * notices as toasts.
 */
import { Toast } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-client-ui-layout/client'
import type { ObservableSnapshot } from '@deepseek-ai/dsh-client-store'
import type { AccountKey } from './locales.ts'
import { PasswordDialog } from './PasswordDialog.tsx'
import { RechargeDialog } from './RechargeDialog.tsx'
import type { RechargeTracker } from './recharge.ts'
import { SignInDialog } from './SignInDialog.tsx'
import type { AccountNotice, AccountOperations, AccountSnapshot, AccountStore } from './store.ts'

/** Registrant-private face of the overlay. */
export type AccountOverlayInjected = {
  operations: AccountOperations
  dialogs: Pick<AccountStore, 'showLogin' | 'clearNotice' | 'showRecharge' | 'clearRecharge' | 'showPassword' | 'passwordChanged'>
  tracker: RechargeTracker
  /** Active locale id, for number formatting. */
  locale: () => string
  hooks: { account: ObservableSnapshot<AccountSnapshot> }
}

const NOTICE_TEXT: Record<AccountNotice['kind'], AccountKey> = {
  expired: 'toast.expired',
  signInRequired: 'toast.signInRequired',
  recharged: 'toast.recharged',
  invited: 'toast.invited',
  passwordChanged: 'toast.passwordChanged',
}

/** Overlay props: the root overlay share, the account copy, and the injected face. */
export type AccountOverlayProps = PropsRuntime<'shell.overlay'> & PropsLocale<'urjarvis.account'> & InjectFace<AccountOverlayInjected>

/**
 * @param props - account state, operations, dialog state and copy.
 * @returns the open dialog and the latest notice, or nothing.
 */
export function AccountOverlay({ useAccount, operations, dialogs, tracker, locale, t }: AccountOverlayProps) {
  const view = useAccount(state => state.view)
  const loginVisible = useAccount(state => state.loginVisible)
  const loginMode = useAccount(state => state.loginMode)
  const notice = useAccount(state => state.notice)
  const rechargeVisible = useAccount(state => state.rechargeVisible)
  const order = useAccount(state => state.recharge)
  const passwordVisible = useAccount(state => state.passwordVisible)
  const maskedPhone = view?.phone ?? ''
  return <>
    {notice !== undefined && <Toast key={notice.id} text={t(NOTICE_TEXT[notice.kind])} onDone={() => { dialogs.clearNotice(notice.id) }} />}
    {loginVisible && (
      <SignInDialog view={view} initialMode={loginMode} operations={operations} close={() => { dialogs.showLogin(false) }} t={t} />
    )}
    {process.env.DSH_CLIENT_JARVIS_EDITION !== 'global' && rechargeVisible && <RechargeDialog order={order} operations={operations} tracker={tracker} locale={locale} t={t}
      dismissOrder={() => { dialogs.clearRecharge() }} close={() => { dialogs.showRecharge(false) }} />}
    {process.env.DSH_CLIENT_JARVIS_EDITION !== 'global' && passwordVisible && <PasswordDialog maskedPhone={maskedPhone} operations={operations} t={t}
      done={() => { dialogs.passwordChanged() }} close={() => { dialogs.showPassword(false) }} />}
  </>
}
