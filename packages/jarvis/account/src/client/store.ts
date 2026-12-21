/** Client account state, followed from the Host's `urjarvisAccount/watch` stream, and the account operations. */
import type { ObservableSnapshot } from '@deepseek-ai/dsh-client-store'
import type {
  UrjarvisAccountOutcome, UrjarvisAccountView, UrjarvisActionOutcome, UrjarvisOAuthProvider, UrjarvisOAuthStartOutcome,
  UrjarvisRechargeOrder, UrjarvisRechargeOutcome, UrjarvisSmsScene,
} from '../types.ts'

/** A passing notice the account launcher shows as a toast. */
export interface AccountNotice {
  /**
   * `expired`: the session ended without the user signing out; `signInRequired`: a model request needed the account;
   * `recharged`: a top-up was paid while its dialog was closed; `invited`: someone registered with the account's
   * invite code, so its reward arrived; `passwordChanged`: the password was changed.
   */
  readonly kind: 'expired' | 'signInRequired' | 'recharged' | 'invited' | 'passwordChanged'
  /** Distinguishes repeated notices of one kind. */
  readonly id: number
}

/** Initial mode opened in the Mainland China sign-in dialog. */
export type LoginDialogMode = 'signIn' | 'register'

/** What the interface knows about the account. */
export interface AccountSnapshot {
  /** Latest Host state; undefined until the first one arrives. */
  readonly view: UrjarvisAccountView | undefined
  /** Whether the sign-in dialog is open. */
  readonly loginVisible: boolean
  /** Mode to display when the sign-in dialog opens. */
  readonly loginMode: LoginDialogMode
  /** Latest notice, cleared once shown. */
  readonly notice: AccountNotice | undefined
  /** Whether the top-up dialog is open. */
  readonly rechargeVisible: boolean
  /** Whether the change-password dialog is open. */
  readonly passwordVisible: boolean
  /** The top-up order this window created last, until it is dismissed or the account signs out. */
  readonly recharge: UrjarvisRechargeOrder | undefined
}

/** A Remote call result as the generated client returns it. */
export type RemoteCall<T> = Promise<{ ok: true; value: T } | { ok: false; error: unknown }>

/** The generated `urjarvisAccount` client methods this interface calls. */
export interface UrjarvisAccountRemote {
  startOAuth(provider: UrjarvisOAuthProvider): RemoteCall<UrjarvisOAuthStartOutcome>
  cancelOAuth(): RemoteCall<UrjarvisAccountView>
  signIn(phone: string, password: string): RemoteCall<UrjarvisAccountOutcome>
  register(phone: string, smsCode: string, password: string, inviteCode?: string): RemoteCall<UrjarvisAccountOutcome>
  sendSmsCode(phone: string, scene: UrjarvisSmsScene): RemoteCall<UrjarvisActionOutcome>
  resetPassword(phone: string, smsCode: string, newPassword: string): RemoteCall<UrjarvisActionOutcome>
  refresh(): RemoteCall<UrjarvisAccountOutcome>
  signOut(): RemoteCall<UrjarvisAccountView>
  recharge(amount: number): RemoteCall<UrjarvisRechargeOutcome>
  rechargeStatus(orderId: string): RemoteCall<UrjarvisRechargeOutcome>
  changePassword(phone: string, oldPassword: string, smsCode: string, newPassword: string): RemoteCall<UrjarvisAccountOutcome>
  joinEnterprise(code: string): RemoteCall<UrjarvisAccountOutcome>
}

/** Account operations offered to the sign-in overlay and the settings page. */
export interface AccountOperations {
  startOAuth: (provider: UrjarvisOAuthProvider) => Promise<UrjarvisOAuthStartOutcome>
  cancelOAuth: () => Promise<UrjarvisAccountView | undefined>
  signIn: (phone: string, password: string) => Promise<UrjarvisAccountOutcome>
  /** @param inviteCode - a friend's invite code; empty for none. */
  register: (phone: string, smsCode: string, password: string, inviteCode: string) => Promise<UrjarvisAccountOutcome>
  sendSmsCode: (phone: string, scene: UrjarvisSmsScene) => Promise<UrjarvisActionOutcome>
  resetPassword: (phone: string, smsCode: string, newPassword: string) => Promise<UrjarvisActionOutcome>
  refresh: () => Promise<UrjarvisAccountOutcome>
  /** @throws {Error} when the Host could not sign out; the session stays. */
  signOut: () => Promise<void>
  /** Create a top-up order of `amount` whole yuan. */
  recharge: (amount: number) => Promise<UrjarvisRechargeOutcome>
  /** Check a top-up order. */
  rechargeStatus: (orderId: string) => Promise<UrjarvisRechargeOutcome>
  /** @param phone - the account's full phone number, which the SMS code (scene `password_change`) went to. */
  changePassword: (phone: string, oldPassword: string, smsCode: string, newPassword: string) => Promise<UrjarvisAccountOutcome>
  /** Join an enterprise with its invitation code. */
  joinEnterprise: (code: string) => Promise<UrjarvisAccountOutcome>
}

/**
 * Primary human-readable identity for a signed-in account: email, display name, or masked phone number.
 * @param view - account view.
 * @returns non-empty display label when available, or empty string.
 */
export function accountIdentityLabel(view: UrjarvisAccountView | undefined): string {
  if (view?.status !== 'signed-in') return ''
  return view.email ?? view.displayName ?? view.phone ?? ''
}

/**
 * Holds the latest account state and the dialog state, and notifies subscribers.
 * Startup never forces a sign-in modal open: users can work immediately with local projects and BYOK models,
 * while the dialog opens when requested explicitly, when an active session expires unexpectedly, or when a
 * URJARVIS Cloud model call requires authentication.
 */
export class AccountStore implements ObservableSnapshot<AccountSnapshot> {
  private snapshot: AccountSnapshot = {
    view: undefined, loginVisible: false, loginMode: 'signIn', notice: undefined, rechargeVisible: false, passwordVisible: false, recharge: undefined,
  }
  private readonly listeners = new Set<() => void>()
  private signingOut = false
  private notices = 0

  /** @returns the latest snapshot. */
  getSnapshot(): AccountSnapshot {
    return this.snapshot
  }

  /** @param listener - called after each change. @returns unsubscribe. */
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  /**
   * Take new account state, and open the sign-in dialog or post a notice when an active session expires.
   * @param view - the new Host state, or undefined while access is withdrawn.
   */
  publish(view: UrjarvisAccountView | undefined): void {
    const before = this.snapshot.view
    const previous = before?.status
    let { loginVisible, loginMode, notice, rechargeVisible, passwordVisible, recharge } = this.snapshot
    if (view?.status === 'signed-in') {
      loginVisible = false
      loginMode = 'signIn'
      const sameIdentity = before?.status === 'signed-in' && accountIdentityLabel(before) === accountIdentityLabel(view)
      if (sameIdentity && (view.invitedCount ?? 0) > (before.invitedCount ?? 0)) {
        notice = { kind: 'invited', id: ++this.notices }
      }
    } else if (view?.status === 'signed-out') {
      rechargeVisible = false
      passwordVisible = false
      recharge = undefined
      if (previous === 'signed-in' && !this.signingOut) {
        loginVisible = true
        loginMode = 'signIn'
        notice = { kind: 'expired', id: ++this.notices }
      }
      this.signingOut = false
    }
    this.update({ view, loginVisible, loginMode, notice, rechargeVisible, passwordVisible, recharge })
  }

  /**
   * Open or close the change-password dialog.
   * @param visible - whether to open it; it opens only while signed in.
   */
  showPassword(visible: boolean): void {
    const passwordVisible = visible && this.snapshot.view?.status === 'signed-in'
    if (passwordVisible !== this.snapshot.passwordVisible) this.update({ ...this.snapshot, passwordVisible })
  }

  /** The password was changed: close its dialog and say so. */
  passwordChanged(): void {
    this.update({ ...this.snapshot, passwordVisible: false, notice: { kind: 'passwordChanged', id: ++this.notices } })
  }

  /**
   * Open or close the top-up dialog.
   * @param visible - whether to open it; it opens only while signed in.
   */
  showRecharge(visible: boolean): void {
    const rechargeVisible = visible && this.snapshot.view?.status === 'signed-in'
    if (rechargeVisible !== this.snapshot.rechargeVisible) this.update({ ...this.snapshot, rechargeVisible })
  }

  /**
   * Record the latest state of a top-up order. A payment that arrives while the dialog is closed posts a notice.
   * @param order - the order as the Host last reported it.
   */
  trackRecharge(order: UrjarvisRechargeOrder): void {
    const previous = this.snapshot.recharge
    const newlyPaid = order.status === 'success' && !(previous?.orderId === order.orderId && previous.status === 'success')
    const notice = newlyPaid && !this.snapshot.rechargeVisible ? { kind: 'recharged' as const, id: ++this.notices } : this.snapshot.notice
    this.update({ ...this.snapshot, recharge: order, notice })
  }

  /** Forget the latest top-up order, once the user has seen how it ended or starts another. */
  clearRecharge(): void {
    if (this.snapshot.recharge !== undefined) this.update({ ...this.snapshot, recharge: undefined })
  }

  /**
   * Open or close the sign-in dialog.
   * @param visible - whether to open it; it opens only while signed out.
   * @param mode - dialog mode to display when opening; resets to `'signIn'` when closed.
   */
  showLogin(visible: boolean, mode: LoginDialogMode = 'signIn'): void {
    const loginVisible = visible && this.snapshot.view?.status === 'signed-out'
    const loginMode: LoginDialogMode = loginVisible ? mode : 'signIn'
    if (loginVisible !== this.snapshot.loginVisible || loginMode !== this.snapshot.loginMode) {
      this.update({ ...this.snapshot, loginVisible, loginMode })
    }
  }

  /** A model request needed the account: tell the user, and open the dialog while signed out. */
  signInRequired(): void {
    const signedOut = this.snapshot.view?.status === 'signed-out'
    this.update({
      ...this.snapshot,
      loginVisible: signedOut || this.snapshot.loginVisible,
      loginMode: signedOut ? 'signIn' : this.snapshot.loginMode,
      notice: { kind: 'signInRequired', id: ++this.notices },
    })
  }

  /**
   * Drop a notice once it has been shown.
   * @param id - the notice that was shown; a newer one stays.
   */
  clearNotice(id: number): void {
    if (this.snapshot.notice?.id === id) this.update({ ...this.snapshot, notice: undefined })
  }

  /**
   * Say whether the next signed-out state is expected, so it does not read as an ended session.
   * @param expected - whether the next signed-out state comes from a sign-out in this window rather than an ended session.
   */
  expectSignOut(expected: boolean): void {
    this.signingOut = expected
  }

  private update(next: AccountSnapshot): void {
    this.snapshot = next
    for (const listener of this.listeners) listener()
  }
}

/** A transport failure, reported as the `network` outcome. */
const UNREACHABLE = { ok: false, code: 'network', message: 'remote call failed' } as const

/**
 * Bind the account operations to the generated client; a state-changing result also updates `store` at once,
 * before the stream delivers it.
 * @param remote - generated `urjarvisAccount` client methods.
 * @param store - the account store to update.
 * @returns operations that report failures as outcomes; only `signOut` rejects, when the Host could not sign out.
 */
export function accountOperations(remote: UrjarvisAccountRemote, store: AccountStore): AccountOperations {
  const reach = async <T>(call: () => RemoteCall<T>): Promise<T | typeof UNREACHABLE> => {
    try {
      const result = await call()
      return result.ok ? result.value : UNREACHABLE
    } catch {
      return UNREACHABLE
    }
  }
  const published = <T extends { readonly ok: true; readonly view: UrjarvisAccountView } | { readonly ok: false }>(outcome: T): T => {
    if (outcome.ok) store.publish(outcome.view)
    return outcome
  }
  return {
    startOAuth: async provider => published(await reach(() => remote.startOAuth(provider))),
    cancelOAuth: async () => {
      try {
        const result = await remote.cancelOAuth()
        if (!result.ok) return undefined
        store.publish(result.value)
        return result.value
      } catch {
        return undefined
      }
    },
    signIn: async (phone, password) => published(await reach(() => remote.signIn(phone, password))),
    register: async (phone, smsCode, password, inviteCode) =>
      published(await reach(() => remote.register(phone, smsCode, password, inviteCode))),
    sendSmsCode: (phone, scene) => reach(() => remote.sendSmsCode(phone, scene)),
    resetPassword: (phone, smsCode, newPassword) => reach(() => remote.resetPassword(phone, smsCode, newPassword)),
    refresh: async () => published(await reach(() => remote.refresh())),
    recharge: async amount => published(await reach(() => remote.recharge(amount))),
    rechargeStatus: async orderId => published(await reach(() => remote.rechargeStatus(orderId))),
    changePassword: async (phone, oldPassword, smsCode, newPassword) =>
      published(await reach(() => remote.changePassword(phone, oldPassword, smsCode, newPassword))),
    joinEnterprise: async code => published(await reach(() => remote.joinEnterprise(code))),
    signOut: async () => {
      store.expectSignOut(true)
      let result: Awaited<ReturnType<UrjarvisAccountRemote['signOut']>>
      try { result = await remote.signOut() } catch (error) { store.expectSignOut(false); throw error }
      if (!result.ok) {
        store.expectSignOut(false)
        throw new Error('urjarvis-account: sign-out did not reach the Host', { cause: result.error })
      }
      store.publish(result.value)
    },
  }
}

/**
 * Format a token quota for one language: 万 units in Chinese, grouped digits otherwise.
 * @param amount - token quota.
 * @param locale - active locale id.
 * @returns display text.
 */
export function formatQuota(amount: number, locale: string): string {
  const value = Number.isFinite(amount) && amount > 0 ? amount : 0
  if (!/^zh(?:-|$)/iu.test(locale)) return value.toLocaleString('en-US')
  if (value < 10_000) return value.toLocaleString('zh-CN')
  const wan = value / 10_000
  if (value >= 1_000_000) return `${Math.round(wan)} 万`
  return `${String(Math.round(wan * 10) / 10).replace(/\.0$/u, '')} 万`
}
