/**
 * Compact Mainland China sidebar footer banner inviting signed-out users to register for 5M free tokens.
 * Never forces a sign-in modal open and never renders in the Global edition or while the sidebar is collapsed.
 */
import { useState } from 'react'
import { IconCloseOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
import type { ObservableSnapshot } from '@deepseek-ai/dsh-client-store'
import type { AccountSnapshot, AccountStore } from './store.ts'
import clsx from 'clsx'
import css from './TrialBanner.module.css'

/** Registrant-private face of the sidebar trial banner. */
export type TrialBannerInjected = {
  /** Dialog state shared with the account overlay. */
  dialogs: Pick<AccountStore, 'showLogin'>
  /** Observable client account snapshot. */
  hooks: { account: ObservableSnapshot<AccountSnapshot> }
}

/** Props for {@link TrialBanner}: sidebar footer action share, account copy, and injected face. */
export type TrialBannerProps = PropsRuntime<'sidebar.footer.action'> & PropsLocale<'urjarvis.account'> & InjectFace<TrialBannerInjected>

/**
 * Render the dismissible Mainland China 5M free-token registration prompt above Settings.
 * @param props - sidebar width state, account snapshot, dialog actions, and copy.
 * @returns the banner card, or `null` when collapsed, dismissed, signed in, or running the Global edition.
 */
export function TrialBanner({ wide, useAccount, dialogs, t }: TrialBannerProps) {
  const [dismissed, setDismissed] = useState(false)
  const view = useAccount(state => state.view)
  const isGlobal = process.env.DSH_CLIENT_JARVIS_EDITION === 'cn'
    ? false
    : process.env.DSH_CLIENT_JARVIS_EDITION === 'global'
      ? true
      : view?.region === 'global'
  if (!wide || dismissed || view?.status !== 'signed-out' || isGlobal) return null
  return (
    <div className={clsx(css.root)}>
      <button type="button" className={clsx(css.cta)} onClick={() => { dialogs.showLogin(true, 'register') }}>
        <span className={clsx(css.title)}>{t('trial.title')}</span>
        <span className={clsx(css.description)}>{t('trial.description')}</span>
      </button>
      <button type="button" className={clsx(css.dismiss)} aria-label={t('trial.dismiss')} onClick={() => { setDismissed(true) }}>
        <IconCloseOutlineRegular size={12} />
      </button>
    </div>
  )
}
