// @vitest-environment jsdom
/** The account interface: sign-in dialog, account launcher, overlay notices, Account page, and the client store. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { AccountMenu } from '../src/client/AccountMenu.tsx'
import { AccountOverlay } from '../src/client/AccountOverlay.tsx'
import { AccountSection } from '../src/client/AccountSection.tsx'
import { TrialBanner } from '../src/client/TrialBanner.tsx'
import { RechargeDialog } from '../src/client/RechargeDialog.tsx'
import { RECHARGE_FOLLOW_MS, rechargeDelay, rechargeTracker, type RechargeClock } from '../src/client/recharge.ts'
import type { UrjarvisOAuthProvider, UrjarvisRechargeOrder } from '../src/types.ts'
import { failureText, SignInDialog } from '../src/client/SignInDialog.tsx'
import { PasswordDialog } from '../src/client/PasswordDialog.tsx'
import { zh, en } from '../src/client/locales.ts'
import { AccountStore, accountOperations, formatQuota, type AccountOperations, type AccountSnapshot } from '../src/client/store.ts'

afterEach(() => { cleanup() })

const t = (key: keyof typeof zh, params?: Record<string, string | number>) =>
  zh[key].replace(/\{(\w+)\}/gu, (_whole, name: string) => String(params?.[name] ?? ''))

const SIGNED_IN = {
  status: 'signed-in',
  region: 'cn',
  origin: 'https://wukonai.cn',
  globalBillingUrl: 'https://wukonai.com/billing',
  phone: '138****1234',
  authProvider: 'phone',
  plan: 'free',
  quotaRemaining: 5_000_000,
  accountKind: 'personal',
} as const
const GLOBAL_SIGNED_IN = {
  status: 'signed-in',
  region: 'global',
  origin: 'https://wukonai.com',
  globalBillingUrl: 'https://wukonai.com/billing',
  email: 'alice@example.com',
  displayName: 'Alice',
  authProvider: 'google',
  plan: 'free',
  quotaRemaining: 2_500_000,
  accountKind: 'personal',
} as const
const SIGNED_OUT = {
  status: 'signed-out',
  region: 'cn',
  origin: 'https://wukonai.cn',
  globalBillingUrl: 'https://wukonai.com/billing',
} as const
const ENTERPRISE = { name: '示例科技', department: '设计部', role: 'dept_admin' } as const
const QR = 'data:image/png;base64,iVBORw0KGgo='
const PENDING: UrjarvisRechargeOrder = { orderId: 'urj_order_1', status: 'pending', paidAmount: 100, expectedQuota: 5_000_000, qrImage: QR }
const PAID: UrjarvisRechargeOrder = { ...PENDING, status: 'success', creditedQuota: 5_000_000 }
const idleTracker = () => ({
  follow: vi.fn(), checkNow: vi.fn(() => Promise.resolve(undefined)), stop: vi.fn(), following: vi.fn(() => false),
})

function operations(overrides: Partial<AccountOperations> = {}): AccountOperations {
  return {
    startOAuth: vi.fn((provider: UrjarvisOAuthProvider) => Promise.resolve({
      ok: true as const,
      authorizeUrl: `https://wukonai.com/api/urjarvis/oauth/start?provider=${provider}`,
      view: { ...SIGNED_OUT, region: 'global', origin: 'https://wukonai.com', oauthPending: { provider, authorizeUrl: `https://wukonai.com/api/urjarvis/oauth/start?provider=${provider}` } },
    })),
    cancelOAuth: vi.fn(() => Promise.resolve({ ...SIGNED_OUT, region: 'global', origin: 'https://wukonai.com' })),
    signIn: vi.fn(() => Promise.resolve({ ok: true as const, view: SIGNED_IN })),
    register: vi.fn(() => Promise.resolve({ ok: true as const, view: SIGNED_IN })),
    sendSmsCode: vi.fn(() => Promise.resolve({ ok: true as const })),
    resetPassword: vi.fn(() => Promise.resolve({ ok: true as const })),
    refresh: vi.fn(() => Promise.resolve({ ok: true as const, view: SIGNED_IN })),
    signOut: vi.fn(() => Promise.resolve()),
    recharge: vi.fn((amount: number) => Promise.resolve({ ok: true as const, order: { ...PENDING, paidAmount: amount }, view: SIGNED_IN })),
    rechargeStatus: vi.fn(() => Promise.resolve({ ok: true as const, order: PENDING, view: SIGNED_IN })),
    changePassword: vi.fn(() => Promise.resolve({ ok: true as const, view: SIGNED_IN })),
    joinEnterprise: vi.fn(() => Promise.resolve({ ok: true as const, view: { ...SIGNED_IN, enterprise: ENTERPRISE } })),
    ...overrides,
  }
}

/** The framework's `useAccount` hook over a store, re-rendering on change. */
function hookOf(store: AccountStore) {
  return <T,>(select: (value: AccountSnapshot) => T) => select(store.getSnapshot())
}

describe('sign-in dialog', () => {
  it('signs in with the phone and password and clears the password field', async () => {
    const ops = operations()
    render(<SignInDialog edition="cn" operations={ops} close={() => {}} t={t} />)
    expect(screen.getByRole('heading', { name: zh['dialog.signInTitle'] })).toBeTruthy()
    fireEvent.change(screen.getByPlaceholderText(zh['placeholder.phone']), { target: { value: '138-0000-1234' } })
    fireEvent.change(screen.getByPlaceholderText(zh['placeholder.password']), { target: { value: 'correct-horse-1' } })
    fireEvent.click(screen.getByRole('button', { name: zh['action.signIn'] }))
    await waitFor(() => { expect(ops.signIn).toHaveBeenCalledWith('13800001234', 'correct-horse-1') })
    await waitFor(() => { expect(screen.getByPlaceholderText<HTMLInputElement>(zh['placeholder.password']).value).toBe('') })
  })

  it("shows the gateway's refusal and the local rules in Chinese", async () => {
    const ops = operations({
      signIn: vi.fn()
        .mockResolvedValueOnce({ ok: false, code: 'rejected', message: '手机号或密码错误' })
        .mockResolvedValueOnce({ ok: false, code: 'invalid-input', message: 'phone' })
        .mockResolvedValueOnce({ ok: false, code: 'network', message: 'remote call failed' }),
    })
    render(<SignInDialog edition="cn" operations={ops} close={() => {}} t={t} />)
    const submit = () => { fireEvent.click(screen.getByRole('button', { name: zh['action.signIn'] })) }
    submit()
    expect(await screen.findByRole('alert')).toHaveProperty('textContent', '手机号或密码错误')
    await waitFor(() => { expect(screen.getByRole('button', { name: zh['action.signIn'] })).toBeTruthy() })
    submit()
    await waitFor(() => { expect(screen.getByRole('alert').textContent).toBe(zh['error.phone']) })
    submit()
    await waitFor(() => { expect(screen.getByRole('alert').textContent).toBe(zh['error.network']) })
  })

  it('registers with an SMS code and counts down before another code', async () => {
    const ops = operations()
    render(<SignInDialog edition="cn" operations={ops} close={() => {}} t={t} />)
    fireEvent.click(screen.getByRole('button', { name: zh['link.register'] }))
    expect(screen.getByRole('heading', { name: zh['dialog.registerTitle'] })).toBeTruthy()
    fireEvent.change(screen.getByPlaceholderText(zh['placeholder.phone']), { target: { value: '13800001234' } })
    fireEvent.click(screen.getByRole('button', { name: zh['action.sendSms'] }))
    await waitFor(() => { expect(ops.sendSmsCode).toHaveBeenCalledWith('13800001234', 'register') })
    expect(await screen.findByRole('button', { name: '60 秒后重发' })).toHaveProperty('disabled', true)
    fireEvent.change(screen.getByPlaceholderText(zh['placeholder.sms']), { target: { value: '246810' } })
    fireEvent.change(screen.getByPlaceholderText(zh['placeholder.password']), { target: { value: 'correct-horse-1' } })
    fireEvent.click(screen.getByRole('button', { name: zh['action.register'] }))
    await waitFor(() => { expect(ops.register).toHaveBeenCalledWith('13800001234', '246810', 'correct-horse-1', '') })
  })

  it("sends a friend's invite code with a registration", async () => {
    const ops = operations()
    render(<SignInDialog edition="cn" operations={ops} close={() => {}} t={t} />)
    expect(screen.queryByPlaceholderText(zh['placeholder.invite'])).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: zh['link.register'] }))
    fireEvent.change(screen.getByPlaceholderText(zh['placeholder.phone']), { target: { value: '13800001234' } })
    fireEvent.change(screen.getByPlaceholderText(zh['placeholder.sms']), { target: { value: '246810' } })
    fireEvent.change(screen.getByPlaceholderText(zh['placeholder.password']), { target: { value: 'correct-horse-1' } })
    fireEvent.change(screen.getByPlaceholderText(zh['placeholder.invite']), { target: { value: 'mfr-ggz dfmz' } })
    fireEvent.click(screen.getByRole('button', { name: zh['action.register'] }))
    await waitFor(() => { expect(ops.register).toHaveBeenCalledWith('13800001234', '246810', 'correct-horse-1', 'MFRGGZDFMZ') })
  })

  it('returns to sign-in after a password reset', async () => {
    const ops = operations()
    render(<SignInDialog edition="cn" operations={ops} close={() => {}} t={t} />)
    fireEvent.click(screen.getByRole('button', { name: zh['link.reset'] }))
    fireEvent.change(screen.getByPlaceholderText(zh['placeholder.phone']), { target: { value: '13800001234' } })
    fireEvent.change(screen.getByPlaceholderText(zh['placeholder.sms']), { target: { value: '246810' } })
    fireEvent.change(screen.getByPlaceholderText(zh['placeholder.password']), { target: { value: 'new-password-2' } })
    fireEvent.click(screen.getByRole('button', { name: zh['action.reset'] }))
    await waitFor(() => { expect(ops.resetPassword).toHaveBeenCalledWith('13800001234', '246810', 'new-password-2') })
    expect(await screen.findByRole('status')).toHaveProperty('textContent', zh['notice.resetDone'])
    expect(screen.getByRole('heading', { name: zh['dialog.signInTitle'] })).toBeTruthy()
  })

  it("shows the gateway's English refusals and its busy answers in the app language", () => {
    expect(failureText('rejected', 'phone or password is incorrect', t)).toBe('手机号或密码错误')
    expect(failureText('rejected', 'create payment order failed: payment gateway is not configured', t)).toBe(zh['gateway.paymentClosed'])
    expect(failureText('rejected', '验证码错误或已过期', t)).toBe('验证码错误或已过期')
    expect(failureText('busy', 'rate', t)).toBe(zh['error.rateLimited'])
    expect(failureText('busy', 'server', t)).toBe(zh['error.busy'])
    expect(failureText('signed-out', '', t)).toBe(zh['error.signedOut'])
    expect(failureText('invalid-input', 'amount', t)).toBe(zh['error.amount'])
  })

  it('opens directly on the register form when initialMode is register', () => {
    render(<SignInDialog edition="cn" initialMode="register" operations={operations()} close={() => {}} t={t} />)
    expect(screen.getByRole('heading', { name: zh['dialog.registerTitle'] })).toBeTruthy()
    expect(screen.getByPlaceholderText(zh['placeholder.invite'])).toBeTruthy()
  })

  it('closes from the close button and from Cancel', () => {
    const close = vi.fn()
    render(<SignInDialog edition="cn" operations={operations()} close={close} t={t} />)
    fireEvent.click(screen.getByRole('button', { name: zh['action.close'] }))
    fireEvent.click(screen.getByRole('button', { name: zh['action.cancel'] }))
    expect(close).toHaveBeenCalledTimes(2)
  })

  it('renders only Global OAuth in the global edition and only Mainland China phone login in the cn edition, with zero cross-region switcher', async () => {
    const opened = vi.spyOn(window, 'open').mockReturnValue(null)
    const ops = operations()
    render(<SignInDialog edition="global" operations={ops} close={() => {}} t={t} />)
    expect(screen.getByText(zh['global.prepaidNotice'])).toBeTruthy()
    expect(screen.queryByPlaceholderText(zh['placeholder.phone'])).toBeNull()
    expect(screen.queryByText(/wukonai\.cn/iu)).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: zh['global.google'] }))
    await waitFor(() => { expect(ops.startOAuth).toHaveBeenCalledWith('google') })
    expect(opened).toHaveBeenCalledWith('https://wukonai.com/api/urjarvis/oauth/start?provider=google', '_blank', 'noopener,noreferrer')
    cleanup()

    render(<SignInDialog edition="cn" operations={ops} close={() => {}} t={t} />)
    expect(screen.getByPlaceholderText(zh['placeholder.phone'])).toBeTruthy()
    expect(screen.queryByRole('button', { name: zh['global.google'] })).toBeNull()
    expect(screen.queryByText(/wukonai\.com/iu)).toBeNull()
    opened.mockRestore()
  })
})

describe('account overlay', () => {
  it('does not force a sign-in modal on signed-out startup, opens on request, closes on sign-in, and reopens when an active session expires', () => {
    const store = new AccountStore()
    const ops = operations()
    const dialogs = {
      showLogin: (visible: boolean) => { store.showLogin(visible) },
      clearNotice: (id: number) => { store.clearNotice(id) },
    }
    const view = () => render(<AccountOverlay {...({ useAccount: hookOf(store), operations: ops, dialogs, tracker: idleTracker(), locale: () => 'zh', t } as never)} />)
    store.publish(SIGNED_OUT)
    const first = view()
    expect(screen.queryByRole('heading', { name: zh['dialog.signInTitle'] })).toBeNull()
    act(() => { store.showLogin(true) })
    first.unmount()
    view()
    expect(screen.getByRole('heading', { name: zh['dialog.signInTitle'] })).toBeTruthy()
    cleanup()

    act(() => { store.publish(SIGNED_IN) })
    act(() => { store.publish(SIGNED_OUT) })
    view()
    expect(screen.getByText(zh['toast.expired'])).toBeTruthy()
    expect(screen.getByRole('heading', { name: zh['dialog.signInTitle'] })).toBeTruthy()
  })

  it('shows no expiry toast after a sign-out from this window', async () => {
    const store = new AccountStore()
    store.publish(SIGNED_IN)
    const remote = {
      signIn: vi.fn(), register: vi.fn(), sendSmsCode: vi.fn(), resetPassword: vi.fn(), refresh: vi.fn(),
      signOut: vi.fn(() => Promise.resolve({ ok: true as const, value: SIGNED_OUT })),
    }
    await accountOperations(remote as never, store).signOut()
    expect(store.getSnapshot()).toMatchObject({ view: SIGNED_OUT, loginVisible: false, notice: undefined })
  })

  it('keeps the expiry toast for a later ended session when a sign-out fails', async () => {
    const store = new AccountStore()
    store.publish(SIGNED_IN)
    const remote = { signOut: vi.fn(() => Promise.resolve({ ok: false as const, error: new Error('carrier lost') })) }
    await expect(accountOperations(remote as never, store).signOut()).rejects.toThrow(/sign-out/u)
    store.publish(SIGNED_OUT)
    expect(store.getSnapshot()).toMatchObject({ loginVisible: true, notice: { kind: 'expired' } })
  })

  it('asks for sign-in when a model request needs the account', () => {
    const store = new AccountStore()
    store.publish(SIGNED_OUT)
    store.showLogin(true, 'register')
    expect(store.getSnapshot()).toMatchObject({ loginVisible: true, loginMode: 'register' })
    store.showLogin(false)
    expect(store.getSnapshot()).toMatchObject({ loginVisible: false, loginMode: 'signIn' })
    store.signInRequired()
    expect(store.getSnapshot()).toMatchObject({ loginVisible: true, loginMode: 'signIn', notice: { kind: 'signInRequired' } })
    const id = store.getSnapshot().notice!.id
    store.clearNotice(id)
    expect(store.getSnapshot().notice).toBeUndefined()
  })
})

describe('account launcher', () => {
  const launcher = (store: AccountStore, ops: AccountOperations, openSettings = vi.fn()) => render(<AccountMenu {...({
    wide: true, settingsOpen: false, openSettings, openOnboarding: () => {},
    useAccount: hookOf(store), operations: ops, dialogs: { showLogin: (visible: boolean) => { store.showLogin(visible) } }, t,
  } as never)} />)

  it('shows the masked phone and confirms before signing out', async () => {
    const store = new AccountStore()
    store.publish(SIGNED_IN)
    const ops = operations()
    launcher(store, ops)
    fireEvent.click(screen.getByRole('button', { name: zh['menu.label'] }))
    expect(screen.getByText('138****1234')).toBeTruthy()
    fireEvent.click(await screen.findByRole('menuitem', { name: zh['menu.signOut'] }))
    expect(await screen.findByText(zh['signOut.description'])).toBeTruthy()
    fireEvent.click(screen.getAllByRole('button', { name: zh['signOut.title'] }).at(-1)!)
    await waitFor(() => { expect(ops.signOut).toHaveBeenCalled() })
  })

  it('keeps the confirmation open with an error when the sign-out fails', async () => {
    const store = new AccountStore()
    store.publish(SIGNED_IN)
    launcher(store, operations({ signOut: vi.fn(() => Promise.reject(new Error('host gone'))) }))
    fireEvent.click(screen.getByRole('button', { name: zh['menu.label'] }))
    fireEvent.click(await screen.findByRole('menuitem', { name: zh['menu.signOut'] }))
    fireEvent.click((await screen.findAllByRole('button', { name: zh['signOut.title'] })).at(-1)!)
    expect(await screen.findByRole('alert')).toHaveProperty('textContent', zh['error.failed'])
    expect(screen.getByText(zh['signOut.description'])).toBeTruthy()
  })

  it('offers sign-in and CN registration while signed out', async () => {
    const store = new AccountStore()
    store.publish(SIGNED_OUT)
    store.showLogin(false)
    launcher(store, operations())
    expect(screen.getByText(zh['menu.more'])).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: zh['menu.label'] }))
    expect(await screen.findByRole('menuitem', { name: zh['menu.register'] })).toBeTruthy()
    fireEvent.click(await screen.findByRole('menuitem', { name: zh['menu.signIn'] }))
    expect(store.getSnapshot()).toMatchObject({ loginVisible: true, loginMode: 'signIn' })
    cleanup()

    const globalStore = new AccountStore()
    globalStore.publish({ ...SIGNED_OUT, region: 'global', origin: 'https://wukonai.com' })
    launcher(globalStore, operations())
    fireEvent.click(screen.getByRole('button', { name: zh['menu.label'] }))
    expect(screen.queryByRole('menuitem', { name: zh['menu.register'] })).toBeNull()
    expect(await screen.findByRole('menuitem', { name: zh['menu.signIn'] })).toBeTruthy()
  })

  it('opens the register dialog from the CN menu item', async () => {
    const store = new AccountStore()
    store.publish(SIGNED_OUT)
    const showLogin = vi.fn()
    render(<AccountMenu {...({
      wide: true, settingsOpen: false, openSettings: vi.fn(), openOnboarding: () => {},
      useAccount: hookOf(store), operations: operations(), dialogs: { showLogin }, t,
    } as never)} />)
    fireEvent.click(screen.getByRole('button', { name: zh['menu.label'] }))
    fireEvent.click(await screen.findByRole('menuitem', { name: zh['menu.register'] }))
    expect(showLogin).toHaveBeenCalledWith(true, 'register')
  })
})

describe('account page', () => {
  it('shows the account in the DeepSeek layout and refreshes it', async () => {
    const store = new AccountStore()
    store.publish(SIGNED_IN)
    const ops = operations()
    render(<AccountSection {...({ useAccount: hookOf(store), operations: ops, dialogs: { showLogin: () => {}, showRecharge: () => {} }, tracker: idleTracker(), locale: () => 'zh', t } as never)} />)
    expect(screen.getByText('138****1234')).toBeTruthy()
    expect(screen.getByText('500 万 Token')).toBeTruthy()
    expect(screen.getByText(zh['plan.personal'])).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: zh['section.refresh'] }))
    await waitFor(() => { expect(ops.refresh).toHaveBeenCalled() })
  })

  it('shows Global OAuth email identity and opens prepaid billing on wukonai.com without phone password settings', () => {
    const opened = vi.spyOn(window, 'open').mockReturnValue(null)
    const store = new AccountStore()
    store.publish(GLOBAL_SIGNED_IN)
    render(<AccountSection {...({ useAccount: hookOf(store), operations: operations(), dialogs: { showLogin: () => {}, showRecharge: () => {}, showPassword: () => {} }, tracker: idleTracker(), locale: () => 'en', t } as never)} />)
    expect(screen.getByText('alice@example.com')).toBeTruthy()
    expect(screen.getByText(zh['global.billingHint'])).toBeTruthy()
    expect(screen.queryByText(zh['section.password'])).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: zh['global.billing'] }))
    expect(opened).toHaveBeenCalledWith('https://wukonai.com/billing', '_blank', 'noopener,noreferrer')
    opened.mockRestore()
  })

  it('shows the invite code and how many registered with it', () => {
    const store = new AccountStore()
    store.publish({ ...SIGNED_IN, inviteCode: 'MFRGGZDFMZ', invitedCount: 2 })
    render(<AccountSection {...({ useAccount: hookOf(store), operations: operations(), dialogs: { showLogin: () => {}, showRecharge: () => {} }, tracker: idleTracker(), locale: () => 'zh', t } as never)} />)
    expect(screen.getByText('MFRGGZDFMZ')).toBeTruthy()
    expect(screen.getByText('已邀请 2 人')).toBeTruthy()
    expect(screen.getByRole('button', { name: zh['section.copyInvite'] })).toBeTruthy()
  })

  it('offers CN free-trial registration and sign-in while signed out, and only sign-in in Global edition', () => {
    const store = new AccountStore()
    store.publish(SIGNED_OUT)
    const showLogin = vi.fn()
    render(<AccountSection {...({ useAccount: hookOf(store), operations: operations(), dialogs: { showLogin, showRecharge: () => {} }, tracker: idleTracker(), locale: () => 'zh', t } as never)} />)
    expect(screen.getByText(zh['section.signedOutTitle'])).toBeTruthy()
    expect(screen.getByText(zh['section.signedOutDescriptionCn'])).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: zh['section.registerTrial'] }))
    expect(showLogin).toHaveBeenCalledWith(true, 'register')
    fireEvent.click(screen.getByRole('button', { name: zh['section.signIn'] }))
    expect(showLogin).toHaveBeenCalledWith(true)
    cleanup()

    const globalStore = new AccountStore()
    globalStore.publish({ ...SIGNED_OUT, region: 'global', origin: 'https://wukonai.com' })
    const globalShowLogin = vi.fn()
    render(<AccountSection {...({ useAccount: hookOf(globalStore), operations: operations(), dialogs: { showLogin: globalShowLogin, showRecharge: () => {} }, tracker: idleTracker(), locale: () => 'en', t } as never)} />)
    expect(screen.getByText(zh['section.signedOutDescription'])).toBeTruthy()
    expect(screen.queryByText(zh['section.signedOutDescriptionCn'])).toBeNull()
    expect(screen.queryByRole('button', { name: zh['section.registerTrial'] })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: zh['section.signIn'] }))
    expect(globalShowLogin).toHaveBeenCalledWith(true)
  })
})

describe('trial banner', () => {
  it('renders for CN wide signed-out state, opens register mode, dismisses, and stays hidden otherwise', () => {
    const store = new AccountStore()
    store.publish(SIGNED_OUT)
    const showLogin = vi.fn()
    const renderBanner = (wide: boolean, targetStore: AccountStore) => render(
      <TrialBanner {...({ wide, useAccount: hookOf(targetStore), dialogs: { showLogin }, t } as never)} />,
    )

    const { container } = renderBanner(true, store)
    expect(screen.getByText(zh['trial.title'])).toBeTruthy()
    expect(screen.getByText(zh['trial.description'])).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: new RegExp(zh['trial.title']) }))
    expect(showLogin).toHaveBeenCalledWith(true, 'register')
    fireEvent.click(screen.getByRole('button', { name: zh['trial.dismiss'] }))
    expect(container.innerHTML).toBe('')
    cleanup()

    expect(renderBanner(false, store).container.innerHTML).toBe('')
    cleanup()

    const signedInStore = new AccountStore()
    signedInStore.publish(SIGNED_IN)
    expect(renderBanner(true, signedInStore).container.innerHTML).toBe('')
    cleanup()

    const globalStore = new AccountStore()
    globalStore.publish({ ...SIGNED_OUT, region: 'global', origin: 'https://wukonai.com' })
    expect(renderBanner(true, globalStore).container.innerHTML).toBe('')
  })
})

describe('top-up', () => {
  const dialog = (props: Partial<Parameters<typeof RechargeDialog>[0]> = {}) => {
    const all = { order: undefined, operations: operations(), tracker: idleTracker(), dismissOrder: vi.fn(), close: vi.fn(), locale: () => 'zh', t, ...props }
    return { ...render(<RechargeDialog {...all} />), props: all }
  }

  it('creates an order for the chosen amount and follows it', async () => {
    const { props } = dialog()
    fireEvent.click(screen.getByRole('radio', { name: '¥200' }))
    fireEvent.click(screen.getByRole('button', { name: '充值 ¥200' }))
    await waitFor(() => { expect(props.operations.recharge).toHaveBeenCalledWith(200) })
    await waitFor(() => { expect(props.tracker.follow).toHaveBeenCalledWith({ ...PENDING, paidAmount: 200 }) })
  })

  it('checks a custom amount against ¥1-2000 before ordering', async () => {
    const { props } = dialog()
    fireEvent.click(screen.getByRole('radio', { name: zh['recharge.custom'] }))
    const input = screen.getByPlaceholderText(zh['recharge.customPlaceholder'])
    fireEvent.change(input, { target: { value: '0' } })
    fireEvent.click(screen.getByRole('button', { name: zh['recharge.payCustom'] }))
    expect(screen.getByRole('alert').textContent).toBe(zh['error.amount'])
    fireEvent.change(input, { target: { value: '2001' } })
    fireEvent.click(screen.getByRole('button', { name: zh['recharge.payCustom'] }))
    expect(screen.getByRole('alert').textContent).toBe(zh['error.amount'])
    fireEvent.change(input, { target: { value: '1' } })
    fireEvent.click(screen.getByRole('button', { name: zh['recharge.payCustom'] }))
    await waitFor(() => { expect(props.operations.recharge).toHaveBeenCalledWith(1) })
  })

  it('shows the QR code of a pending order, and asks again when the payment has not arrived', async () => {
    const tracker = { ...idleTracker(), checkNow: vi.fn(() => Promise.resolve('pending' as const)) }
    dialog({ order: PENDING, tracker })
    expect(screen.getByRole('img', { name: zh['recharge.qrAlt'] }).getAttribute('src')).toBe(QR)
    expect(screen.getByText('请使用支付宝扫码支付 ¥100')).toBeTruthy()
    expect(screen.getByText('预计到账 500 万 Token')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: zh['recharge.paid'] }))
    expect(await screen.findByText(zh['recharge.stillPending'])).toBeTruthy()
    expect(tracker.checkNow).toHaveBeenCalled()
  })

  it('opens the payment page in the browser when there is no QR code', async () => {
    const opened = vi.spyOn(window, 'open').mockReturnValue(null)
    const order = { orderId: 'urj_order_2', status: 'pending' as const, paidAmount: 50, paymentUrl: 'https://pay.example.test/submit.php?sign=f00d' }
    dialog({ operations: operations({ recharge: vi.fn(() => Promise.resolve({ ok: true as const, order, view: SIGNED_IN })) }) })
    fireEvent.click(screen.getByRole('radio', { name: '¥50' }))
    fireEvent.click(screen.getByRole('button', { name: '充值 ¥50' }))
    await waitFor(() => { expect(opened).toHaveBeenCalledWith(order.paymentUrl, '_blank', 'noopener,noreferrer') })
    cleanup()
    dialog({ order })
    fireEvent.click(screen.getByRole('button', { name: zh['recharge.reopen'] }))
    expect(opened).toHaveBeenCalledTimes(2)
    opened.mockRestore()
  })

  it('reports a paid order, and forgets it when done', () => {
    const { props } = dialog({ order: PAID })
    expect(screen.getByRole('status').textContent).toBe('充值成功，500 万 Token 已到账')
    fireEvent.click(screen.getByRole('button', { name: zh['recharge.done'] }))
    expect(props.dismissOrder).toHaveBeenCalled()
    expect(props.close).toHaveBeenCalled()
  })

  it('keeps following a pending order after the dialog closes', () => {
    const { props } = dialog({ order: PENDING })
    // The header X and the footer button are both named Close.
    fireEvent.click(screen.getAllByRole('button', { name: zh['action.close'] }).at(-1)!)
    expect(props.close).toHaveBeenCalled()
    expect(props.dismissOrder).not.toHaveBeenCalled()
  })

  it('posts a toast for a payment that arrives while the dialog is closed, and clears the order on sign-out', () => {
    const store = new AccountStore()
    store.publish(SIGNED_IN)
    store.showRecharge(true)
    store.trackRecharge(PENDING)
    store.trackRecharge(PAID)
    expect(store.getSnapshot().notice).toBeUndefined()
    store.showRecharge(false)
    store.trackRecharge({ ...PAID, orderId: 'urj_order_9' })
    expect(store.getSnapshot().notice).toMatchObject({ kind: 'recharged' })
    store.publish(SIGNED_OUT)
    expect(store.getSnapshot()).toMatchObject({ recharge: undefined, rechargeVisible: false })
    store.showRecharge(true)
    expect(store.getSnapshot().rechargeVisible).toBe(false)
  })

  it('offers top-up on the Account page, and checks a pending order on refresh', async () => {
    const store = new AccountStore()
    store.publish(SIGNED_IN)
    store.trackRecharge(PENDING)
    const showRecharge = vi.fn()
    const tracker = { ...idleTracker(), following: vi.fn(() => true) }
    const ops = operations()
    render(<AccountSection {...({ useAccount: hookOf(store), operations: ops, dialogs: { showLogin: () => {}, showRecharge }, tracker, locale: () => 'zh', t } as never)} />)
    expect(screen.getByText(zh['section.pending'])).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: zh['section.recharge'] }))
    expect(showRecharge).toHaveBeenCalledWith(true)
    fireEvent.click(screen.getByRole('button', { name: zh['section.refresh'] }))
    await waitFor(() => { expect(ops.refresh).toHaveBeenCalled() })
    expect(tracker.checkNow).toHaveBeenCalled()
  })
})

describe('top-up follow-up', () => {
  /** A manual clock: `advance` runs due timers in order. */
  function manualClock() {
    let now = 0
    const timers: Array<{ at: number; run: () => void; id: number }> = []
    let ids = 0
    const clock: RechargeClock = {
      setTimeout: (run, ms) => { const id = ++ids; timers.push({ at: now + ms, run, id }); return id },
      clearTimeout: (id) => { const index = timers.findIndex(timer => timer.id === id); if (index >= 0) timers.splice(index, 1) },
      now: () => now,
    }
    const advance = async (ms: number) => {
      const end = now + ms
      for (;;) {
        timers.sort((a, b) => a.at - b.at)
        const next = timers[0]
        if (next === undefined || next.at > end) break
        timers.shift()
        now = next.at
        next.run()
        // Let the check's promise chain settle and schedule the next timer.
        for (let i = 0; i < 10; i++) await Promise.resolve()
      }
      now = end
    }
    return { clock, advance, pending: () => timers.length }
  }

  it('checks pending orders on a backoff schedule until the order is paid', async () => {
    const { clock, advance, pending } = manualClock()
    let status: UrjarvisRechargeOrder['status'] = 'pending'
    const rechargeStatus = vi.fn(() => Promise.resolve({ ok: true as const, order: { ...PENDING, status }, view: SIGNED_IN }))
    const store = { trackRecharge: vi.fn() }
    const tracker = rechargeTracker({ rechargeStatus }, store, clock)
    tracker.follow(PENDING)
    await advance(4_999)
    expect(rechargeStatus).not.toHaveBeenCalled()
    await advance(1)
    expect(rechargeStatus).toHaveBeenCalledTimes(1)
    await advance(8_000)
    expect(rechargeStatus).toHaveBeenCalledTimes(2)
    status = 'success'
    await advance(8_000)
    expect(rechargeStatus).toHaveBeenCalledTimes(3)
    expect(store.trackRecharge).toHaveBeenLastCalledWith(expect.objectContaining({ status: 'success' }))
    expect(tracker.following()).toBe(false)
    expect(pending()).toBe(0)
  })

  it('stops after 15 minutes and on sign-out', async () => {
    const { clock, advance, pending } = manualClock()
    const rechargeStatus = vi.fn(() => Promise.resolve({ ok: true as const, order: PENDING, view: SIGNED_IN }))
    const tracker = rechargeTracker({ rechargeStatus }, { trackRecharge: vi.fn() }, clock)
    tracker.follow(PENDING)
    await advance(RECHARGE_FOLLOW_MS + 60_000)
    expect(pending()).toBe(0)
    const calls = rechargeStatus.mock.calls.length
    expect(calls).toBeGreaterThan(20)
    expect(calls).toBeLessThan(40)

    const signedOut = vi.fn(() => Promise.resolve({ ok: false as const, code: 'signed-out' as const, message: '' }))
    const other = rechargeTracker({ rechargeStatus: signedOut }, { trackRecharge: vi.fn() }, clock)
    other.follow(PENDING)
    expect(await other.checkNow()).toBeUndefined()
    expect(other.following()).toBe(false)
  })

  it('backs off from 8 s to 30 s', () => {
    expect([1, 2, 3, 6, 9, 20].map(rechargeDelay)).toEqual([8_000, 8_000, 18_000, 24_000, 30_000, 30_000])
  })
})

describe('account store', () => {
  it('publishes the state a successful call returns and reports transport failures as network', async () => {
    const store = new AccountStore()
    const listener = vi.fn()
    store.subscribe(listener)
    const remote = {
      startOAuth: vi.fn(() => Promise.resolve({ ok: true as const, value: { ok: true as const, authorizeUrl: 'https://wukonai.com/api/urjarvis/oauth/start', view: SIGNED_OUT } })),
      cancelOAuth: vi.fn(() => Promise.resolve({ ok: true as const, value: SIGNED_OUT })),
      signIn: vi.fn(() => Promise.resolve({ ok: true as const, value: { ok: true as const, view: SIGNED_IN } })),
      register: vi.fn(() => Promise.resolve({ ok: false as const, error: new Error('carrier lost') })),
      sendSmsCode: vi.fn(() => Promise.reject(new Error('socket closed'))),
      resetPassword: vi.fn(() => Promise.resolve({ ok: true as const, value: { ok: true as const } })),
      refresh: vi.fn(() => Promise.resolve({ ok: true as const, value: { ok: true as const, view: SIGNED_IN } })),
      signOut: vi.fn(() => Promise.resolve({ ok: true as const, value: SIGNED_OUT })),
      recharge: vi.fn(() => Promise.resolve({ ok: true as const, value: { ok: true as const, order: PENDING, view: SIGNED_IN } })),
      rechargeStatus: vi.fn(() => Promise.resolve({ ok: true as const, value: { ok: true as const, order: PENDING, view: SIGNED_IN } })),
      changePassword: vi.fn(() => Promise.resolve({ ok: true as const, value: { ok: true as const, view: SIGNED_IN } })),
      joinEnterprise: vi.fn(() => Promise.resolve({ ok: true as const, value: { ok: true as const, view: SIGNED_IN } })),
    }
    const ops = accountOperations(remote, store)
    await ops.signIn('13800001234', 'correct-horse-1')
    expect(store.getSnapshot().view).toEqual(SIGNED_IN)
    expect(listener).toHaveBeenCalledTimes(1)
    expect(await ops.register('13800001234', '1', 'correct-horse-1', '')).toMatchObject({ ok: false, code: 'network' })
    expect(await ops.sendSmsCode('13800001234', 'register')).toMatchObject({ ok: false, code: 'network' })
    await ops.signOut()
    expect(store.getSnapshot().view?.status).toBe('signed-out')
  })

  it('formats quota in 万 units for Chinese and grouped digits otherwise', () => {
    expect(formatQuota(5_000_000, 'zh')).toBe('500 万')
    expect(formatQuota(123_456, 'zh-CN')).toBe('12.3 万')
    expect(formatQuota(9_999, 'zh')).toBe('9,999')
    expect(formatQuota(0, 'zh')).toBe('0')
    expect(formatQuota(5_000_000, 'en')).toBe('5,000,000')
    expect(formatQuota(Number.NaN, 'en')).toBe('0')
  })

  it('has English copy for every Chinese key', () => {
    expect(Object.keys(en).sort()).toEqual(Object.keys(zh).sort())
  })
})

describe('password change', () => {
  it("sends the account's phone, both passwords and the SMS code, then reports done", async () => {
    const ops = operations()
    const done = vi.fn()
    render(<PasswordDialog maskedPhone="138****1234" operations={ops} done={done} close={() => {}} t={t} />)
    expect(screen.getByRole('heading', { name: zh['dialog.passwordTitle'] })).toBeTruthy()
    const phone = screen.getByPlaceholderText('完整的 11 位号码（138****1234）')
    fireEvent.change(phone, { target: { value: '138 0000 1234' } })
    fireEvent.click(screen.getByRole('button', { name: zh['action.sendSms'] }))
    await waitFor(() => { expect(ops.sendSmsCode).toHaveBeenCalledWith('13800001234', 'password_change') })
    expect(await screen.findByRole('button', { name: '60 秒后重发' })).toHaveProperty('disabled', true)
    fireEvent.change(screen.getByPlaceholderText(zh['placeholder.oldPassword']), { target: { value: 'correct-horse-1' } })
    fireEvent.change(screen.getByPlaceholderText(zh['placeholder.sms']), { target: { value: '246810' } })
    fireEvent.change(screen.getByPlaceholderText(zh['placeholder.password']), { target: { value: 'battery-staple-2' } })
    fireEvent.click(screen.getByRole('button', { name: zh['action.changePassword'] }))
    await waitFor(() => { expect(done).toHaveBeenCalled() })
    expect(ops.changePassword).toHaveBeenCalledWith('13800001234', 'correct-horse-1', '246810', 'battery-staple-2')
  })

  it('shows why the password was not changed, and stays open', async () => {
    const ops = operations({
      changePassword: vi.fn()
        .mockResolvedValueOnce({ ok: false, code: 'rejected', message: 'old password is incorrect' })
        .mockResolvedValueOnce({ ok: false, code: 'invalid-input', message: 'phoneMismatch' }),
    })
    const done = vi.fn()
    render(<PasswordDialog maskedPhone="138****1234" operations={ops} done={done} close={() => {}} t={t} />)
    fireEvent.click(screen.getByRole('button', { name: zh['action.changePassword'] }))
    expect(await screen.findByRole('alert')).toHaveProperty('textContent', zh['gateway.oldPassword'])
    await waitFor(() => { expect(screen.getByRole('button', { name: zh['action.changePassword'] })).toBeTruthy() })
    fireEvent.click(screen.getByRole('button', { name: zh['action.changePassword'] }))
    await waitFor(() => { expect(screen.getByRole('alert').textContent).toBe(zh['error.phoneMismatch']) })
    expect(done).not.toHaveBeenCalled()
  })

  it('opens from the Account page and closes with a toast once changed', () => {
    const store = new AccountStore()
    store.showPassword(true)
    expect(store.getSnapshot().passwordVisible).toBe(false)
    store.publish(SIGNED_IN)
    const showPassword = vi.fn((visible: boolean) => { store.showPassword(visible) })
    render(<AccountSection {...({ useAccount: hookOf(store), operations: operations(), dialogs: { showLogin: () => {}, showRecharge: () => {}, showPassword }, tracker: idleTracker(), locale: () => 'zh', t } as never)} />)
    fireEvent.click(screen.getByRole('button', { name: zh['section.changePassword'] }))
    expect(showPassword).toHaveBeenCalledWith(true)
    expect(store.getSnapshot().passwordVisible).toBe(true)
    cleanup()

    const dialogs = {
      showPassword: (visible: boolean) => { store.showPassword(visible) },
      passwordChanged: () => { store.passwordChanged() },
      clearNotice: (id: number) => { store.clearNotice(id) },
    }
    const overlay = () => render(<AccountOverlay {...({ useAccount: hookOf(store), operations: operations(), dialogs, tracker: idleTracker(), locale: () => 'zh', t } as never)} />)
    overlay()
    expect(screen.getByRole('heading', { name: zh['dialog.passwordTitle'] })).toBeTruthy()
    cleanup()
    act(() => { store.passwordChanged() })
    overlay()
    expect(screen.queryByRole('heading', { name: zh['dialog.passwordTitle'] })).toBeNull()
    expect(screen.getByText(zh['toast.passwordChanged'])).toBeTruthy()
    // An ended session closes it too.
    store.showPassword(true)
    store.publish(SIGNED_OUT)
    expect(store.getSnapshot().passwordVisible).toBe(false)
  })
})

describe('enterprise', () => {
  const page = (store: AccountStore, ops: AccountOperations) =>
    render(<AccountSection {...({ useAccount: hookOf(store), operations: ops, dialogs: { showLogin: () => {}, showRecharge: () => {}, showPassword: () => {} }, tracker: idleTracker(), locale: () => 'zh', t } as never)} />)

  it('joins with an invitation code from the Account page', async () => {
    const store = new AccountStore()
    store.publish(SIGNED_IN)
    const ops = operations()
    page(store, ops)
    expect(screen.getByText(zh['section.joinEnterprise'])).toBeTruthy()
    const join = screen.getByRole('button', { name: zh['section.join'] })
    expect(join).toHaveProperty('disabled', true)
    fireEvent.change(screen.getByPlaceholderText(zh['section.joinPlaceholder']), { target: { value: ' ENTINVITE2345ABCDEFGH ' } })
    fireEvent.click(join)
    await waitFor(() => { expect(ops.joinEnterprise).toHaveBeenCalledWith('ENTINVITE2345ABCDEFGH') })
  })

  it("shows the gateway's refusal by its code", async () => {
    const store = new AccountStore()
    store.publish(SIGNED_IN)
    const ops = operations({ joinEnterprise: vi.fn(() => Promise.resolve({ ok: false as const, code: 'rejected' as const, message: 'invitation_not_redeemable' })) })
    page(store, ops)
    fireEvent.change(screen.getByPlaceholderText(zh['section.joinPlaceholder']), { target: { value: 'NOSUCHCODE2345' } })
    fireEvent.click(screen.getByRole('button', { name: zh['section.join'] }))
    expect(await screen.findByRole('alert')).toHaveProperty('textContent', zh['gateway.notRedeemable'])
    expect(failureText('rejected', 'already_in_active_enterprise', t)).toBe(zh['gateway.inEnterprise'])
    expect(failureText('invalid-input', 'enterprise', t)).toBe(zh['error.enterprise'])
  })

  it('shows the enterprise, department and role of a member', () => {
    const store = new AccountStore()
    store.publish({ ...SIGNED_IN, enterprise: ENTERPRISE })
    page(store, operations())
    expect(screen.getByText('示例科技')).toBeTruthy()
    expect(screen.getByText('设计部 · 部门管理员')).toBeTruthy()
    expect(screen.queryByText(zh['section.joinEnterprise'])).toBeNull()
    cleanup()
    store.publish({ ...SIGNED_IN, enterprise: { name: '示例科技', role: 'auditor' } })
    page(store, operations())
    expect(screen.getByText(zh['role.member'])).toBeTruthy()
  })
})

describe('invite reward', () => {
  it('announces a reward when more people registered with the same account', () => {
    const store = new AccountStore()
    store.publish({ ...SIGNED_IN, inviteCode: 'MFRGGZDFMZ', invitedCount: 1 })
    expect(store.getSnapshot().notice).toBeUndefined()
    store.publish({ ...SIGNED_IN, inviteCode: 'MFRGGZDFMZ', invitedCount: 1 })
    expect(store.getSnapshot().notice).toBeUndefined()
    store.publish({ ...SIGNED_IN, inviteCode: 'MFRGGZDFMZ', invitedCount: 2 })
    const notice = store.getSnapshot().notice
    expect(notice).toMatchObject({ kind: 'invited' })
    if (notice !== undefined) store.clearNotice(notice.id)
    // Another account signing in is not a reward.
    store.publish({ ...SIGNED_IN, phone: '139****0000', invitedCount: 5 })
    expect(store.getSnapshot().notice).toBeUndefined()
    store.publish({ ...SIGNED_IN, phone: '139****0000', invitedCount: 6 })
    render(<AccountOverlay {...({ useAccount: hookOf(store), operations: operations(), dialogs: { clearNotice: () => {} }, tracker: idleTracker(), locale: () => 'zh', t } as never)} />)
    expect(screen.getByText(zh['toast.invited'])).toBeTruthy()
  })
})
