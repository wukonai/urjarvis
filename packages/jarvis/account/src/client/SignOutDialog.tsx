/** Sign-out confirmation, after DeepSeek's (packages/client/ui-settings-account SignOutDialog.tsx, MIT). */
import { useState } from 'react'
import { Button, IconCloseOutlineRegular, Modal } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { Translate } from './SignInDialog.tsx'
import clsx from 'clsx'
import css from './Dialog.module.css'

/** @param props - the sign-out action, the close action, and copy. @returns the confirmation dialog. */
export function SignOutDialog({ signOut, close, t }: { signOut: () => Promise<void>; close: () => void; t: Translate }) {
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const dismiss = () => { if (!busy) close() }
  const confirm = async () => {
    setBusy(true)
    setFailed(false)
    try { await signOut(); close() } catch { setFailed(true) } finally { setBusy(false) }
  }
  return <Modal open headless title={t('signOut.title')} onClose={dismiss} className={clsx(css.dialog)}>
    <div className={clsx(css.content)}>
      <div className={clsx(css.header)}>
        <h2 className={clsx(css.title)}>{t('signOut.title')}</h2>
        <button type="button" className={clsx(css.close)} aria-label={t('action.close')} disabled={busy} onClick={dismiss}>
          <IconCloseOutlineRegular size={14} />
        </button>
      </div>
      <p className={clsx(css.description)}>{t('signOut.description')}</p>
      {failed && <p className={clsx(css.description)} role="alert">{t('error.failed')}</p>}
    </div>
    <div className={clsx(css.actions)}>
      <Button variant="outline" className={clsx(css.secondaryButton)} disabled={busy} onClick={dismiss}>{t('action.cancel')}</Button>
      <Button variant="primary" className={clsx(css.primaryButton)} disabled={busy} onClick={() => { void confirm() }}>{t('signOut.title')}</Button>
    </div>
  </Modal>
}
