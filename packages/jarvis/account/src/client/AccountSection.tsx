/**
 * The Account page in Settings:
 * - Identity card showing email / display name (Global OAuth) or masked phone number (Mainland China) and active region.
 * - Balance card with remaining token quota, Refresh, and region-specific credit top-up (CNY QR recharge on `wukonai.cn`,
 *   or external prepaid billing on `wukonai.com/billing` with no free trial).
 * - Invite code card, Enterprise membership card, and phone password change card (for Mainland China phone accounts).
 */
import { useState, type SyntheticEvent } from 'react'
import { Button, IconUserOutlineMedium, Input, useClipboardCopy } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import type { ObservableSnapshot } from '@deepseek-ai/dsh-client-store'
import type { UrjarvisEnterprise } from '../types.ts'
import type { AccountKey } from './locales.ts'
import type { AccountOperations, AccountSnapshot, AccountStore } from './store.ts'
import { accountIdentityLabel, formatQuota } from './store.ts'
import type { RechargeTracker } from './recharge.ts'
import { failureText, openExternalUrl } from './SignInDialog.tsx'
import clsx from 'clsx'
import css from './AccountSection.module.css'

/** Registrant-private face of the page. */
export type AccountSectionInjected = {
  operations: AccountOperations
  dialogs: Pick<AccountStore, 'showLogin' | 'showRecharge' | 'showPassword'>
  /** Follows a pending top-up; Refresh checks it first. */
  tracker: Pick<RechargeTracker, 'checkNow' | 'following'>
  /** Active locale id, for number formatting. */
  locale: () => string
  hooks: { account: ObservableSnapshot<AccountSnapshot> }
}

/** Page props: the settings section share, the account copy, and the injected face. */
export type AccountSectionProps = PropsRuntime<'settings.section'> & PropsLocale<'urjarvis.account'> & InjectFace<AccountSectionInjected>

function InviteCard({ code, invited, t }: { code: string; invited: number; t: AccountSectionProps['t'] }) {
  const { copied, onCopy } = useClipboardCopy(code)
  return (
    <div className={clsx(css.card)}>
      <div className={clsx(css.identityCopy)}>
        <span className={clsx(css.name)}>{t('section.invite')}</span>
        <span className={clsx(css.status)}>{t('section.inviteHint')}</span>
      </div>
      <div className={clsx(css.links)}>
        <span className={clsx(css.secondary)}>{t('section.invited', { count: invited })}</span>
        <code className={clsx(css.inviteCode)}>{code}</code>
        <Button variant="outline" className={clsx(css.linkButton)} onClick={onCopy}>{copied ? t('section.copied') : t('section.copyInvite')}</Button>
      </div>
    </div>
  )
}

const ROLE_TEXT: Readonly<Partial<Record<string, AccountKey>>> = {
  super_admin: 'role.superAdmin', dept_admin: 'role.deptAdmin', member: 'role.member',
}

function EnterpriseCard({ enterprise, join, t }: {
  enterprise: UrjarvisEnterprise | undefined
  join: AccountOperations['joinEnterprise']
  t: AccountSectionProps['t']
}) {
  const [code, setCode] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | undefined>(undefined)
  if (enterprise !== undefined) {
    const role = t(ROLE_TEXT[enterprise.role] ?? 'role.member')
    return (
      <div className={clsx(css.card)}>
        <div className={clsx(css.identityCopy)}>
          <span className={clsx(css.name)}>{enterprise.name}</span>
          <span className={clsx(css.status)}>{enterprise.department === undefined ? role : `${enterprise.department} · ${role}`}</span>
        </div>
        <span className={clsx(css.secondary)}>{t('section.enterprise')}</span>
      </div>
    )
  }
  const submit = async (event?: SyntheticEvent) => {
    event?.preventDefault()
    if (busy) return
    setBusy(true)
    setError(undefined)
    const result = await join(code)
    setBusy(false)
    if (result.ok) setCode('')
    else setError(failureText(result.code, result.message, t))
  }
  return (
    <form className={clsx(css.card, css.joinCard)} onSubmit={(event) => { void submit(event) }}>
      <div className={clsx(css.identityCopy)}>
        <span className={clsx(css.name)}>{t('section.joinEnterprise')}</span>
        <span className={clsx(css.status)}>{t('section.joinHint')}</span>
        {error !== undefined && <span className={clsx(css.error)} role="alert">{error}</span>}
      </div>
      <div className={clsx(css.links)}>
        <Input
          className={clsx(css.codeInput)} maxLength={128} autoComplete="off" spellCheck={false} aria-label={t('section.joinPlaceholder')}
          placeholder={t('section.joinPlaceholder')} value={code} onChange={(event) => { setCode(event.target.value.trim()) }}
        />
        <Button type="submit" variant="outline" className={clsx(css.linkButton)} disabled={busy || code === ''}>{t('section.join')}</Button>
      </div>
    </form>
  )
}

/**
 * Show the account.
 * @param props - account state, operations and copy.
 * @returns the page.
 */
export function AccountSection({ useAccount, operations, dialogs, tracker, locale, t }: AccountSectionProps) {
  const view = useAccount(value => value.view)
  const pending = useAccount(value => value.recharge?.status === 'pending')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | undefined>(undefined)
  const isGlobal = process.env.DSH_CLIENT_JARVIS_EDITION === 'cn'
    ? false
    : process.env.DSH_CLIENT_JARVIS_EDITION === 'global'
      ? true
      : view?.region === 'global'
  if (view?.status !== 'signed-in') return (
    <section className={clsx(css.signedOut)} aria-label={t('section.nav')}>
      <div className={clsx(css.signedOutContent)}>
        <div className={clsx(css.signedOutCopy)}>
          <span className={clsx(css.signedOutTitle)}>{t('section.signedOutTitle')}</span>
          <span className={clsx(css.signedOutDescription)} role="status">
            {isGlobal ? t('section.signedOutDescription') : t('section.signedOutDescriptionCn')}
          </span>
        </div>
        {isGlobal
          ? <Button variant="primary" className={clsx(css.signInButton)} disabled={view === undefined}
            onClick={() => { dialogs.showLogin(true) }}>{t('section.signIn')}</Button>
          : <div className={clsx(css.signedOutActions)}>
            <Button variant="primary" className={clsx(css.signInButton)} disabled={view === undefined}
              onClick={() => { dialogs.showLogin(true, 'register') }}>{t('section.registerTrial')}</Button>
            <Button variant="outline" className={clsx(css.signInButton)} disabled={view === undefined}
              onClick={() => { dialogs.showLogin(true) }}>{t('section.signIn')}</Button>
          </div>}
      </div>
    </section>
  )
  const enterprise = view.accountKind !== undefined && view.accountKind !== 'personal'
  const planText = enterprise ? t('plan.enterprise') : t('plan.personal')
  const refresh = async () => {
    setBusy(true)
    setError(undefined)
    if (!isGlobal && tracker.following()) await tracker.checkNow()
    const result = await operations.refresh()
    setBusy(false)
    if (!result.ok) setError(failureText(result.code, result.message, t))
  }
  return (
    <section className={clsx(css.section)} aria-label={t('section.nav')}>
      <div className={clsx(css.card)}>
        <div className={clsx(css.identity)}>
          <span className={clsx(css.avatar)}><IconUserOutlineMedium size={16} /></span>
          <div className={clsx(css.identityCopy)}>
            <span className={clsx(css.name)}>{accountIdentityLabel(view)}</span>
            <span className={clsx(css.status)} role="status">{planText}</span>
          </div>
        </div>
      </div>
      <div className={clsx(css.balanceCard)}>
        <div className={clsx(css.row)}>
          <span>{t('section.quota')}</span>
          <span className={clsx(css.amount)}>{t('section.quotaValue', { amount: formatQuota(view.quotaRemaining ?? 0, locale()) })}</span>
        </div>
        <div className={clsx(css.divider)} />
        <div className={clsx(css.row)}>
          <span className={clsx(css.secondary)} role="status">
            {isGlobal ? t('global.billingHint') : (pending ? t('section.pending') : t('section.more'))}
          </span>
          <div className={clsx(css.links)}>
            <Button variant="outline" className={clsx(css.linkButton)} disabled={busy} onClick={() => { void refresh() }}>{t('section.refresh')}</Button>
            {isGlobal
              ? <Button variant="primary" className={clsx(css.linkButton)} onClick={() => { openExternalUrl(view.globalBillingUrl) }}>{t('global.billing')}</Button>
              : <Button variant="primary" className={clsx(css.linkButton)} onClick={() => { dialogs.showRecharge(true) }}>{t('section.recharge')}</Button>}
          </div>
        </div>
      </div>
      {!isGlobal && view.inviteCode !== undefined && <InviteCard code={view.inviteCode} invited={view.invitedCount ?? 0} t={t} />}
      <EnterpriseCard enterprise={view.enterprise} join={operations.joinEnterprise} t={t} />
      {!isGlobal && (
        <div className={clsx(css.card)}>
          <div className={clsx(css.identityCopy)}>
            <span className={clsx(css.name)}>{t('section.password')}</span>
            <span className={clsx(css.status)}>{t('section.passwordHint')}</span>
          </div>
          <Button variant="outline" className={clsx(css.linkButton)} onClick={() => { dialogs.showPassword(true) }}>{t('section.changePassword')}</Button>
        </div>
      )}
      {error !== undefined && <p className={clsx(css.error)} role="alert">{error}</p>}
    </section>
  )
}
