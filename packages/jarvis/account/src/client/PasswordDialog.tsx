/**
 * Change the signed-in phone account's password: the gateway verifies the account's full phone number, the current
 * password, and an SMS code.
 */
import { useEffect, useState, type SyntheticEvent } from 'react'
import { Button, IconCloseOutlineRegular, IconLoadingOutlineRegular, Input, Modal } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { failureText, SMS_INTERVAL_SECONDS, type Translate } from './SignInDialog.tsx'
import type { AccountOperations } from './store.ts'
import clsx from 'clsx'
import css from './Dialog.module.css'

/**
 * @param props - the masked phone of the account, account operations, copy, and what to do once the password
 *   changed or the dialog closes.
 * @returns the dialog.
 */
export function PasswordDialog({ maskedPhone, operations, done, close, t }: {
  maskedPhone: string
  operations: Pick<AccountOperations, 'changePassword' | 'sendSmsCode'>
  done: () => void
  close: () => void
  t: Translate
}) {
  const [phone, setPhone] = useState('')
  const [oldPassword, setOldPassword] = useState('')
  const [smsCode, setSmsCode] = useState('')
  const [newPassword, setNewPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | undefined>(undefined)
  const [notice, setNotice] = useState<string | undefined>(undefined)
  const [wait, setWait] = useState(0)

  useEffect(() => {
    if (wait <= 0) return undefined
    const timer = setTimeout(() => { setWait(seconds => seconds - 1) }, 1000)
    return () => { clearTimeout(timer) }
  }, [wait])

  const sendSms = async () => {
    setError(undefined)
    setNotice(undefined)
    setBusy(true)
    const result = await operations.sendSmsCode(phone, 'password_change')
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
    const result = await operations.changePassword(phone, oldPassword, smsCode, newPassword)
    setBusy(false)
    if (!result.ok) { setError(failureText(result.code, result.message, t)); return }
    // The passwords stay nowhere once the dialog is done.
    setOldPassword('')
    setNewPassword('')
    done()
  }

  const dismiss = () => { if (!busy) close() }
  return <Modal open headless title={t('dialog.passwordTitle')} onClose={dismiss} className={clsx(css.dialog, css.formDialog)}>
    <div className={clsx(css.content)}>
      <div className={clsx(css.header)}>
        <h2 className={clsx(css.title)}>{t('dialog.passwordTitle')}</h2>
        <button type="button" className={clsx(css.close)} aria-label={t('action.close')} disabled={busy} onClick={dismiss}>
          <IconCloseOutlineRegular size={14} />
        </button>
      </div>
      <p className={clsx(css.description)}>{t('dialog.passwordDescription')}</p>
      <form id="urjarvis-password-form" className={clsx(css.form)} onSubmit={(event) => { void submit(event) }}>
        <label className={clsx(css.field)}>
          {t('field.accountPhone')}
          <Input
            className={clsx(css.input)} type="tel" inputMode="numeric" autoComplete="tel" maxLength={11} data-modal-autofocus
            placeholder={t('placeholder.accountPhone', { phone: maskedPhone })} value={phone}
            onChange={(event) => { setPhone(event.target.value.replace(/\D/gu, '')) }}
          />
        </label>
        <label className={clsx(css.field)}>
          {t('field.oldPassword')}
          <Input
            className={clsx(css.input)} type="password" maxLength={32} autoComplete="current-password"
            placeholder={t('placeholder.oldPassword')} value={oldPassword} onChange={(event) => { setOldPassword(event.target.value) }}
          />
        </label>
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
        <label className={clsx(css.field)}>
          {t('field.newPassword')}
          <Input
            className={clsx(css.input)} type="password" maxLength={32} autoComplete="new-password"
            placeholder={t('placeholder.password')} value={newPassword} onChange={(event) => { setNewPassword(event.target.value) }}
          />
        </label>
        {error !== undefined && <p className={clsx(css.error)} role="alert">{error}</p>}
        {notice !== undefined && <p className={clsx(css.notice)} role="status">{notice}</p>}
        {/* Enter submits from any field. */}
        <button type="submit" hidden tabIndex={-1} aria-hidden="true" />
      </form>
    </div>
    <div className={clsx(css.footer)}>
      <div className={clsx(css.switches)} />
      <div className={clsx(css.actions)}>
        <Button variant="outline" className={clsx(css.secondaryButton)} disabled={busy} onClick={dismiss}>{t('action.cancel')}</Button>
        <Button variant="primary" className={clsx(css.primaryButton)} disabled={busy}
          aria-label={busy ? t('action.waiting') : undefined} onClick={() => { void submit() }}>
          {busy ? <IconLoadingOutlineRegular className={clsx(css.spinner)} /> : t('action.changePassword')}
        </Button>
      </div>
    </div>
  </Modal>
}
