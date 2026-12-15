/**
 * The Mainland China CNY top-up dialog: choose an amount (presets ¥50/100/200 or custom ¥1 to ¥2000), pay via the
 * QR code or payment page, and track order settlement.
 */
import { useState } from 'react'
import { Button, IconCloseOutlineRegular, IconLoadingOutlineRegular, Input, Modal } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { UrjarvisRechargeOrder } from '../types.ts'
import { failureText, type Translate } from './SignInDialog.tsx'
import type { RechargeTracker } from './recharge.ts'
import { formatQuota, type AccountOperations } from './store.ts'
import clsx from 'clsx'
import css from './Dialog.module.css'

/** Preset amounts in yuan. */
const PRESETS = [50, 100, 200] as const
const MIN_YUAN = 1
const MAX_YUAN = 2000

/** @param yuan - amount. @returns `100` or `99.50`. */
function money(yuan: number): string {
  return Number.isInteger(yuan) ? String(yuan) : yuan.toFixed(2)
}

/** Open a payment page in the system browser; the desktop shell sends HTTP(S) windows there. */
export function openPayment(url: string): void {
  window.open(url, '_blank', 'noopener,noreferrer')
}

/** Dialog props. */
export interface RechargeDialogProps {
  /** The order this window follows, if any. */
  order: UrjarvisRechargeOrder | undefined
  operations: Pick<AccountOperations, 'recharge'>
  tracker: Pick<RechargeTracker, 'follow' | 'checkNow' | 'stop'>
  /** Forget the order in the account state. */
  dismissOrder: () => void
  close: () => void
  /** Active locale id, for number formatting. */
  locale: () => string
  t: Translate
}

/**
 * @param props - the followed order, operations, and copy.
 * @returns the dialog.
 */
export function RechargeDialog({ order, operations, tracker, dismissOrder, close, locale, t }: RechargeDialogProps) {
  const [choice, setChoice] = useState<number | 'custom'>(100)
  const [custom, setCustom] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | undefined>(undefined)
  const [hint, setHint] = useState<string | undefined>(undefined)
  const amount = choice === 'custom' ? Number(custom) : choice
  const tokens = (value: number) => formatQuota(value, locale())

  const dismiss = () => {
    if (busy) return
    // A settled order has been seen; a pending one keeps being followed after the dialog closes.
    if (order !== undefined && order.status !== 'pending') dismissOrder()
    close()
  }
  const create = async () => {
    if (busy) return
    // An empty custom amount reads as 0, below the minimum.
    if (!Number.isInteger(amount) || amount < MIN_YUAN || amount > MAX_YUAN) {
      setError(t('error.amount'))
      return
    }
    setBusy(true)
    setError(undefined)
    const outcome = await operations.recharge(amount)
    setBusy(false)
    if (!outcome.ok) { setError(failureText(outcome.code, outcome.message, t)); return }
    setHint(undefined)
    tracker.follow(outcome.order)
    const { status, qrImage, qrCode, paymentUrl } = outcome.order
    if (status === 'pending' && qrImage === undefined && qrCode === undefined && paymentUrl !== undefined) openPayment(paymentUrl)
  }
  const confirmPaid = async () => {
    setBusy(true)
    setHint(undefined)
    const status = await tracker.checkNow()
    setBusy(false)
    if (status !== 'success' && status !== 'failed') setHint(t('recharge.stillPending'))
  }
  const again = () => {
    tracker.stop()
    dismissOrder()
    setHint(undefined)
    setError(undefined)
  }

  const spinner = <IconLoadingOutlineRegular className={clsx(css.spinner)} />
  let body
  let actions
  if (order === undefined) {
    const label = choice === 'custom' ? t('recharge.payCustom') : t('recharge.pay', { amount: money(choice) })
    body = <div className={clsx(css.form)}>
      <span className={clsx(css.field)} id="urjarvis-recharge-amount">{t('recharge.amountLabel')}</span>
      <div className={clsx(css.amounts)} role="radiogroup" aria-labelledby="urjarvis-recharge-amount">
        {[...PRESETS, 'custom' as const].map(value => (
          <button key={value} type="button" role="radio" aria-checked={choice === value} className={clsx(css.amount)} disabled={busy}
            onClick={() => { setChoice(value); setError(undefined) }}>
            {value === 'custom' ? t('recharge.custom') : `¥${value}`}
          </button>
        ))}
      </div>
      {choice === 'custom' && (
        <label className={clsx(css.field)}>
          {t('recharge.customLabel')}
          <Input className={clsx(css.input)} inputMode="numeric" maxLength={4} data-modal-autofocus placeholder={t('recharge.customPlaceholder')}
            value={custom} onChange={(event) => { setCustom(event.target.value.replace(/\D/gu, '')); setError(undefined) }}
            onKeyDown={(event) => { if (event.key === 'Enter') void create() }} />
        </label>
      )}
      {error !== undefined && <p className={clsx(css.error)} role="alert">{error}</p>}
    </div>
    actions = <>
      <Button variant="outline" className={clsx(css.secondaryButton)} disabled={busy} onClick={dismiss}>{t('action.cancel')}</Button>
      <Button variant="primary" className={clsx(css.primaryButton)} disabled={busy} aria-label={busy ? t('action.waiting') : undefined}
        onClick={() => { void create() }}>{busy ? spinner : label}</Button>
    </>
  } else if (order.status === 'pending') {
    const paid = money(order.paidAmount)
    const { paymentUrl } = order
    body = <div className={clsx(css.payment)}>
      {order.qrImage !== undefined
        ? <>
          <img className={clsx(css.qr)} src={order.qrImage} alt={t('recharge.qrAlt')} />
          <p className={clsx(css.caption)}>{t('recharge.scan', { amount: paid })}</p>
        </>
        : order.qrCode !== undefined
          ? <>
            <p className={clsx(css.caption)}>{t('recharge.qrCode', { amount: paid })}</p>
            <code className={clsx(css.qrText)}>{order.qrCode}</code>
          </>
          : <>
            <p className={clsx(css.caption)}>{t('recharge.browser', { amount: paid })}</p>
            {paymentUrl !== undefined && (
              <button type="button" className={clsx(css.link)} onClick={() => { openPayment(paymentUrl) }}>{t('recharge.reopen')}</button>
            )}
          </>}
      {order.expectedQuota !== undefined && <p className={clsx(css.notice)}>{t('recharge.expected', { amount: tokens(order.expectedQuota) })}</p>}
      <p className={clsx(css.waiting)} role="status"><IconLoadingOutlineRegular className={clsx(css.spinner)} size={14} />{t('recharge.waiting')}</p>
      {hint !== undefined && <p className={clsx(css.notice)}>{hint}</p>}
    </div>
    actions = <>
      <Button variant="outline" className={clsx(css.secondaryButton)} disabled={busy} onClick={dismiss}>{t('action.close')}</Button>
      <Button variant="primary" className={clsx(css.primaryButton)} disabled={busy} aria-label={busy ? t('action.waiting') : undefined}
        onClick={() => { void confirmPaid() }}>{busy ? spinner : t('recharge.paid')}</Button>
    </>
  } else if (order.status === 'success') {
    body = <div className={clsx(css.payment)}>
      <p className={clsx(css.caption)} role="status">{t('recharge.success', { amount: tokens(order.creditedQuota ?? order.expectedQuota ?? 0) })}</p>
    </div>
    actions = <Button variant="primary" className={clsx(css.primaryButton)} onClick={dismiss}>{t('recharge.done')}</Button>
  } else {
    body = <div className={clsx(css.payment)}>
      <p className={clsx(css.error)} role="alert">{t('recharge.failed')}</p>
    </div>
    actions = <>
      <Button variant="outline" className={clsx(css.secondaryButton)} onClick={dismiss}>{t('action.close')}</Button>
      <Button variant="primary" className={clsx(css.primaryButton)} onClick={again}>{t('recharge.again')}</Button>
    </>
  }

  return <Modal open headless title={t('recharge.title')} onClose={dismiss} className={clsx(css.dialog, css.formDialog)}>
    <div className={clsx(css.content)}>
      <div className={clsx(css.header)}>
        <h2 className={clsx(css.title)}>{t('recharge.title')}</h2>
        <button type="button" className={clsx(css.close)} aria-label={t('action.close')} disabled={busy} onClick={dismiss}>
          <IconCloseOutlineRegular size={14} />
        </button>
      </div>
      {order === undefined && <p className={clsx(css.description)}>{t('recharge.description')}</p>}
      {body}
    </div>
    <div className={clsx(css.actions)}>{actions}</div>
  </Modal>
}
