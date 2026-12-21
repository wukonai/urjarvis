/**
 * The URJARVIS sign-in dialog, strictly scoped to the installer's locked distribution edition:
 * - Mainland China edition (`cn`): phone/password sign-in, SMS registration, and password reset ONLY.
 * - Global edition (`global`): OAuth 2.0 + PKCE browser sign-in with Google, Microsoft, and Apple ONLY.
 * Neither edition renders a cross-region switcher or exposes the other edition's login surface.
 */
import { useEffect, useState, type SyntheticEvent } from 'react'
import { Button, IconCloseOutlineRegular, IconLoadingOutlineRegular, Input, Modal } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { UrjarvisAccountFailureCode, UrjarvisAccountView, UrjarvisOAuthProvider, UrjarvisRegion } from '../types.ts'
import { gatewayMessageKey, type AccountKey } from './locales.ts'
import type { AccountOperations, LoginDialogMode } from './store.ts'
import clsx from 'clsx'
import css from './Dialog.module.css'

/** Account copy with `{name}` parameters. */
export type Translate = (key: AccountKey, params?: Record<string, string | number>) => string

type Mode = 'signIn' | 'register' | 'reset'

/** Seconds before another SMS code may be requested, as the gateway rate limit expects. */
export const SMS_INTERVAL_SECONDS = 60

const OAUTH_CHOICES: ReadonlyArray<readonly [UrjarvisOAuthProvider, AccountKey]> = [
  ['google', 'global.google'],
  ['microsoft', 'global.microsoft'],
  ['apple', 'global.apple'],
]

/**
 * Open an external authorization or billing URL in the system browser.
 * @param url - HTTPS (or loopback HTTP) URL.
 */
export function openExternalUrl(url: string): void {
  window.open(url, '_blank', 'noopener,noreferrer')
}

/**
 * The text for one failed outcome.
 * @param code - failure code from the Host.
 * @param message - the gateway's own text for `rejected`, or the invalid field for `invalid-input`.
 * @param t - account copy.
 * @returns what the dialog shows.
 */
export function failureText(code: UrjarvisAccountFailureCode, message: string, t: (key: AccountKey) => string): string {
  switch (code) {
    case 'invalid-input': {
      const keys: Record<string, AccountKey> = {
        phone: 'error.phone', sms: 'error.sms', amount: 'error.amount', order: 'error.order', invite: 'error.invite',
        phoneMismatch: 'error.phoneMismatch', enterprise: 'error.enterprise', oauthProvider: 'error.failed',
      }
      return t(keys[message] ?? 'error.password')
    }
    case 'rejected': {
      const key = gatewayMessageKey(message)
      return key === undefined ? message : t(key)
    }
    case 'network': return t('error.network')
    case 'busy': return t(message === 'rate' ? 'error.rateLimited' : 'error.busy')
    case 'protocol': return t('error.protocol')
    case 'storage': return t('error.storage')
    case 'signed-out': return t('error.signedOut')
  }
}

/** Props for {@link SignInDialog}. */
export interface SignInDialogProps {
  /** Account operations bound to the Host Remote service. */
  operations: AccountOperations
  /** Close the sign-in dialog. */
  close: () => void
  /** Localized copy accessor. */
  t: Translate
  /** Latest Host account view; its `region` determines the single locked login surface shown. */
  view?: UrjarvisAccountView | undefined
  /** Explicit locked edition override used in isolated component tests when `view` is omitted. */
  edition?: UrjarvisRegion | undefined
  /** Initial dialog mode for the Mainland China edition (`'signIn'` or `'register'`). */
  initialMode?: LoginDialogMode | undefined
}

/**
 * Render the single locked sign-in surface for this URJARVIS edition (`cn` phone/SMS or `global` OAuth).
 * Official builds inline `process.env.DSH_CLIENT_JARVIS_EDITION` so the bundler tree-shakes the opposite edition's UI.
 * Closing keeps the app usable signed out with local workspaces and BYOK models.
 * @param props - account operations, Host view, copy, and close callback.
 * @returns the dialog.
 */
export function SignInDialog({ operations, close, t, view, edition, initialMode }: SignInDialogProps) {
  if (process.env.DSH_CLIENT_JARVIS_EDITION === 'cn') {
    return <CnSignInDialog key={initialMode} operations={operations} close={close} t={t} initialMode={initialMode} />
  }
  if (process.env.DSH_CLIENT_JARVIS_EDITION === 'global') {
    return <GlobalSignInDialog operations={operations} close={close} t={t} view={view} />
  }
  const region: UrjarvisRegion = edition ?? view?.region ?? 'global'
  return region === 'cn'
    ? <CnSignInDialog key={initialMode} operations={operations} close={close} t={t} initialMode={initialMode} />
    : <GlobalSignInDialog operations={operations} close={close} t={t} view={view} />
}

function GlobalSignInDialog({ operations, close, t, view }: Omit<SignInDialogProps, 'edition'>) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | undefined>(undefined)
  const oauthPending = view?.oauthPending
  const activeError = error ?? (view?.oauthError !== undefined
    ? failureText(view.oauthError.code, view.oauthError.message, t)
    : undefined)

  const beginOAuth = async (provider: UrjarvisOAuthProvider) => {
    if (busy) return
    setError(undefined)
    setBusy(true)
    const outcome = await operations.startOAuth(provider)
    setBusy(false)
    if (!outcome.ok) {
      setError(failureText(outcome.code, outcome.message, t))
      return
    }
    openExternalUrl(outcome.authorizeUrl)
  }

  const cancelPendingOAuth = async () => {
    setError(undefined)
    await operations.cancelOAuth()
  }

  const dismiss = () => {
    if (busy) return
    if (oauthPending !== undefined) void operations.cancelOAuth()
    close()
  }

  const title = t('dialog.signInTitle')
  return <Modal open headless title={title} onClose={dismiss} className={clsx(css.dialog, css.formDialog)}>
    <div className={clsx(css.content)}>
      <div className={clsx(css.header)}>
        <h2 className={clsx(css.title)}>{title}</h2>
        <button type="button" className={clsx(css.close)} aria-label={t('action.close')} disabled={busy} onClick={dismiss}>
          <IconCloseOutlineRegular size={14} />
        </button>
      </div>
      <p className={clsx(css.description)}>{t('global.description')}</p>
      <div className={clsx(css.oauthBody)}>
        {oauthPending !== undefined
          ? <div className={clsx(css.oauthPendingBox)}>
            <p className={clsx(css.waiting)} role="status">
              <IconLoadingOutlineRegular className={clsx(css.spinner)} size={14} />
              {t('global.waitingBrowser')}
            </p>
            <button type="button" className={clsx(css.link)} onClick={() => { openExternalUrl(oauthPending.authorizeUrl) }}>
              {t('global.reopen')}
            </button>
          </div>
          : <div className={clsx(css.oauthButtons)}>
            {OAUTH_CHOICES.map(([provider, labelKey]) => (
              <Button
                key={provider}
                type="button"
                variant="outline"
                className={clsx(css.oauthButton)}
                disabled={busy}
                onClick={() => { void beginOAuth(provider) }}
              >
                {t(labelKey)}
              </Button>
            ))}
          </div>}
        <p className={clsx(css.prepaidNotice)}>{t('global.prepaidNotice')}</p>
        {activeError !== undefined && <p className={clsx(css.error)} role="alert">{activeError}</p>}
      </div>
    </div>
    <div className={clsx(css.actions)}>
      {oauthPending !== undefined
        ? <Button variant="outline" className={clsx(css.secondaryButton)} onClick={() => { void cancelPendingOAuth() }}>{t('action.cancel')}</Button>
        : <Button variant="outline" className={clsx(css.secondaryButton)} disabled={busy} onClick={dismiss}>{t('action.close')}</Button>}
    </div>
  </Modal>
}

function CnSignInDialog({ operations, close, t, initialMode = 'signIn' }: Pick<SignInDialogProps, 'operations' | 'close' | 't' | 'initialMode'>) {
  const [mode, setMode] = useState<Mode>(initialMode)
  const [phone, setPhone] = useState('')
  const [password, setPassword] = useState('')
  const [smsCode, setSmsCode] = useState('')
  const [invite, setInvite] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | undefined>(undefined)
  const [notice, setNotice] = useState<string | undefined>(undefined)
  const [wait, setWait] = useState(0)

  useEffect(() => {
    if (wait <= 0) return undefined
    const timer = setTimeout(() => { setWait(seconds => seconds - 1) }, 1000)
    return () => { clearTimeout(timer) }
  }, [wait])

  const switchMode = (next: Mode) => {
    setMode(next)
    setPassword('')
    setSmsCode('')
    setError(undefined)
    setNotice(undefined)
  }

  const sendSms = async () => {
    setError(undefined)
    setNotice(undefined)
    setBusy(true)
    const result = await operations.sendSmsCode(phone, mode === 'register' ? 'register' : 'reset_password')
    setBusy(false)
    if (!result.ok) { setError(failureText(result.code, result.message, t)); return }
    setNotice(t('notice.smsSent'))
    setWait(SMS_INTERVAL_SECONDS)
  }

  const submit = async (event?: SyntheticEvent) => {
    event?.preventDefault()
    if (busy) return
    setError(undefined)
    setNotice(undefined)
    setBusy(true)
    if (mode === 'reset') {
      const result = await operations.resetPassword(phone, smsCode, password)
      setBusy(false)
      if (!result.ok) { setError(failureText(result.code, result.message, t)); return }
      switchMode('signIn')
      setNotice(t('notice.resetDone'))
      return
    }
    const result = mode === 'signIn' ? await operations.signIn(phone, password) : await operations.register(phone, smsCode, password, invite)
    setPassword('')
    setBusy(false)
    if (!result.ok) setError(failureText(result.code, result.message, t))
  }

  const dismiss = () => {
    if (busy) return
    close()
  }

  const title = mode === 'signIn'
    ? t('dialog.signInTitle')
    : mode === 'register'
      ? t('dialog.registerTitle')
      : t('dialog.resetTitle')
  const description = mode === 'signIn'
    ? t('dialog.signInDescription')
    : mode === 'register'
      ? t('dialog.registerDescription')
      : t('dialog.resetDescription')
  const action = mode === 'signIn' ? t('action.signIn') : mode === 'register' ? t('action.register') : t('action.reset')

  return <Modal open headless title={title} onClose={dismiss} className={clsx(css.dialog, css.formDialog)}>
    <div className={clsx(css.content)}>
      <div className={clsx(css.header)}>
        <h2 className={clsx(css.title)}>{title}</h2>
        <button type="button" className={clsx(css.close)} aria-label={t('action.close')} disabled={busy} onClick={dismiss}>
          <IconCloseOutlineRegular size={14} />
        </button>
      </div>
      <p className={clsx(css.description)}>{description}</p>
      <form id="urjarvis-account-form" className={clsx(css.form)} onSubmit={(event) => { void submit(event) }}>
        <label className={clsx(css.field)}>
          {t('field.phone')}
          <Input
            className={clsx(css.input)} type="tel" inputMode="numeric" autoComplete="tel" maxLength={11} data-modal-autofocus
            placeholder={t('placeholder.phone')} value={phone} onChange={(event) => { setPhone(event.target.value.replace(/\D/gu, '')) }}
          />
        </label>
        {mode !== 'signIn' && (
          <label className={clsx(css.field)}>
            {t('field.sms')}
            <span className={clsx(css.smsRow)}>
              <Input
                className={clsx(css.input)} inputMode="numeric" autoComplete="one-time-code" maxLength={8}
                placeholder={t('placeholder.sms')} value={smsCode} onChange={(event) => { setSmsCode(event.target.value.trim()) }}
              />
              <Button type="button" variant="outline" className={clsx(css.smsButton)} disabled={busy || wait > 0} onClick={() => { void sendSms() }}>
                {wait > 0 ? t('action.resendIn', { seconds: wait }) : t('action.sendSms')}
              </Button>
            </span>
          </label>
        )}
        <label className={clsx(css.field)}>
          {mode === 'reset' ? t('field.newPassword') : t('field.password')}
          <Input
            className={clsx(css.input)} type="password" maxLength={32} autoComplete={mode === 'signIn' ? 'current-password' : 'new-password'}
            placeholder={t('placeholder.password')} value={password} onChange={(event) => { setPassword(event.target.value) }}
          />
        </label>
        {mode === 'register' && (
          <label className={clsx(css.field)}>
            {t('field.invite')}
            <Input
              className={clsx(css.input)} maxLength={32} autoComplete="off" spellCheck={false}
              placeholder={t('placeholder.invite')} value={invite} onChange={(event) => { setInvite(event.target.value.replace(/[^0-9a-z]/giu, '').toUpperCase()) }}
            />
          </label>
        )}
        {error !== undefined && <p className={clsx(css.error)} role="alert">{error}</p>}
        {notice !== undefined && <p className={clsx(css.notice)} role="status">{notice}</p>}
        <button type="submit" hidden tabIndex={-1} aria-hidden="true" />
      </form>
    </div>
    <div className={clsx(css.footer)}>
      <div className={clsx(css.switches)}>
        {mode === 'signIn'
          ? <>
            <button type="button" className={clsx(css.link)} disabled={busy} onClick={() => { switchMode('register') }}>{t('link.register')}</button>
            <button type="button" className={clsx(css.link)} disabled={busy} onClick={() => { switchMode('reset') }}>{t('link.reset')}</button>
          </>
          : <button type="button" className={clsx(css.link)} disabled={busy} onClick={() => { switchMode('signIn') }}>{t('link.signIn')}</button>}
      </div>
      <div className={clsx(css.actions)}>
        <Button variant="outline" className={clsx(css.secondaryButton)} disabled={busy} onClick={dismiss}>{t('action.cancel')}</Button>
        <Button variant="primary" className={clsx(css.primaryButton)} disabled={busy}
          aria-label={busy ? t('action.waiting') : undefined} onClick={() => { void submit() }}>
          {busy ? <IconLoadingOutlineRegular className={clsx(css.spinner)} /> : action}
        </Button>
      </div>
    </div>
  </Modal>
}
