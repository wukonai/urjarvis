/**
 * Sidebar account launcher: displays the signed-in account email, display name, or masked phone number with a menu
 * of Settings and Sign out, or a More menu with Sign in while signed out.
 */
import { useEffect, useRef, useState } from 'react'
import {
  ICON_REGULAR_STROKE, IconEllipsisOutlineMedium, IconSettingsOutlineRegular, IconUserOutlineMedium, IconUserOutlineRegular, Menu,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import type { ObservableSnapshot } from '@deepseek-ai/dsh-client-store'
import { SignOutDialog } from './SignOutDialog.tsx'
import { accountIdentityLabel, type AccountOperations, type AccountSnapshot, type AccountStore } from './store.ts'
import clsx from 'clsx'
import css from './AccountMenu.module.css'

/** Registrant-private face of the launcher. */
export type AccountMenuInjected = {
  operations: AccountOperations
  /** Dialog state shared with the overlay. */
  dialogs: Pick<AccountStore, 'showLogin'>
  hooks: { account: ObservableSnapshot<AccountSnapshot> }
}

/** Launcher props: the settings shell's launcher share, the account copy, and the injected face. */
export type AccountMenuProps = PropsRuntime<'settings.launcher'> & PropsLocale<'urjarvis.account'> & InjectFace<AccountMenuInjected>

function LogoutIcon() {
  return <svg width="14" height="14" viewBox="-.5 -.5 17 17" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true" strokeWidth={ICON_REGULAR_STROKE}>
    <path vectorEffect="non-scaling-stroke" d="M5.5 1.5H3C2.17 1.5 1.5 2.17 1.5 3V13C1.5 13.83 2.17 14.5 3 14.5H5.5M5 8H14.5M10.5 4L14.5 8L10.5 12" stroke="currentColor" strokeLinejoin="round" />
  </svg>
}

/**
 * @param props - sidebar geometry, settings navigation, account state and operations.
 * @returns the account launcher.
 */
export function AccountMenu({ wide, settingsShortcut, openSettings, settingsOpen, useAccount, operations, dialogs, t }: AccountMenuProps) {
  const settingsWasOpen = useRef(false)
  const view = useAccount(state => state.view)
  const signedIn = view?.status === 'signed-in'
  const isGlobal = process.env.DSH_CLIENT_JARVIS_EDITION === 'cn'
    ? false
    : process.env.DSH_CLIENT_JARVIS_EDITION === 'global'
      ? true
      : view?.region === 'global'
  useEffect(() => {
    if (settingsOpen && !settingsWasOpen.current && signedIn) void operations.refresh()
    settingsWasOpen.current = settingsOpen
  }, [operations, settingsOpen, signedIn])
  const [open, setOpen] = useState(false)
  const [confirmSignOut, setConfirmSignOut] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)
  const identity = accountIdentityLabel(view)
  const label = signedIn ? (identity === '' ? t('menu.label') : identity) : t('menu.more')
  return <div className={clsx(css.root)} data-inset={signedIn && wide}>
    <Menu open={open} side="top" portal autoFocus className={clsx(css.anchor)} listClassName={signedIn ? undefined : clsx(css.signedOutMenu)}
      anchor={<button ref={trigger} type="button" className={clsx(css.trigger)} data-collapsed={!wide} data-signed-out={!signedIn}
        aria-label={t('menu.label')} aria-haspopup="menu" aria-expanded={open} onClick={() => { setOpen(value => !value) }}>
        {signedIn
          ? <span className={clsx(css.avatar)}><IconUserOutlineMedium size={16} /></span>
          : <IconEllipsisOutlineMedium size={14} />}
        {wide && <span className={clsx(css.label)}>{label}</span>}
      </button>}
      items={[
        { id: 'settings', label: t('menu.settings'), icon: <IconSettingsOutlineRegular size={14} />,
          ...(settingsShortcut === undefined ? {} : { shortcut: settingsShortcut }) },
        ...(signedIn
          ? [{ id: 'signout', label: t('menu.signOut'), icon: <LogoutIcon /> }]
          : [
            ...(!isGlobal ? [{ id: 'register', label: t('menu.register'), icon: <IconUserOutlineRegular size={14} /> }] : []),
            { id: 'signin', label: t('menu.signIn'), icon: <IconUserOutlineRegular size={14} /> },
          ]),
      ]}
      onClose={() => { setOpen(false) }}
      onSelect={(id) => {
        setOpen(false)
        if (id === 'settings') { trigger.current?.focus(); openSettings() }
        else if (id === 'register') dialogs.showLogin(true, 'register')
        else if (id === 'signin') dialogs.showLogin(true)
        else setConfirmSignOut(true)
      }} />
    {signedIn && confirmSignOut && <SignOutDialog signOut={operations.signOut} close={() => { setConfirmSignOut(false) }} t={t} />}
  </div>
}
