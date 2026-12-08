/**
 * URJARVIS dual-region cloud account service (`urjarvisAccount` Remote namespace):
 * - Mainland China (`cn`, default `https://wukonai.cn`): phone/password sign-in, SMS registration & password reset,
 *   CNY top-up orders, personal invite codes, and enterprise invitation redeem.
 * - Global (`global`, default `https://wukonai.com`): OAuth 2.0 + PKCE browser sign-in with Google, Microsoft,
 *   and Apple via a temporary `127.0.0.1` loopback callback; prepaid credits only (no free trial).
 *
 * The session token stays inside the Host credential store and never crosses the Remote boundary; model routes call
 * {@link UrjarvisAccount.requestCredential} per request.
 */
import { randomUUID } from 'node:crypto'
import { Context, Service } from '@deepseek-ai/cordis'
import { credentialKey } from '@deepseek-ai/dsh-credentials'
import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import Schema from '@deepseek-ai/schemastery'
import {
  AccountGateway, billingUrl, detectDefaultRegion, ENTERPRISE_CODE, GatewayError, gatewayOrigin, INVITE_CODE, maskPhone,
  ORDER_ID, publicOrder, readEnterprise, RECHARGE_MAX_YUAN, RECHARGE_MIN_YUAN, validOAuthProvider, validPassword,
  validPhone, type GatewayRechargeResult, type GatewaySession,
} from './gateway.ts'
import { startOAuthLoopback, type RunningOAuthLoopback } from './oauth.ts'
import type {
  UrjarvisAccountFailureCode, UrjarvisAccountOutcome, UrjarvisAccountView, UrjarvisActionOutcome, UrjarvisEnterprise,
  UrjarvisOAuthError, UrjarvisOAuthProvider, UrjarvisOAuthStartOutcome, UrjarvisRechargeOutcome, UrjarvisRegion,
  UrjarvisSmsScene,
} from './types.ts'

export { GatewayError } from './gateway.ts'
export type * from './types.ts'

declare module '@deepseek-ai/cordis' {
  interface Context { urjarvisAccount: UrjarvisAccount }
  interface Events {
    /** A session was stored by sign-in, registration, or OAuth exchange. @mode emit */
    'urjarvis-account/signed-in'(): void
    /** The stored session was removed: sign-out, a rejected session, or expiry. @mode emit */
    'urjarvis-account/signed-out'(): void
    /** A model request needed the account while signed out; the interface offers sign-in. @mode emit */
    'urjarvis-account/sign-in-required'(): void
  }
}

/** Credential record storing the active session in this plugin's format. */
const KEY = credentialKey('urjarvis-account', 'default')
/** Credential record remembering the user's preferred cloud region across restarts while signed out. */
const REGION_KEY = credentialKey('urjarvis-account', 'region')
/** Longest delay `setTimeout` accepts. */
const MAX_TIMER_DELAY_MS = 2_147_483_647

/** Stored session; written as version 2 and backwards-compatible with version 1 records. */
interface StoredSession extends GatewaySession {
  readonly version: 2
  /** Cloud region that issued the session (`cn` or `global`). */
  readonly region: UrjarvisRegion
  /** Gateway origin that issued the token; a different configured origin discards it. */
  readonly origin: string
}

/** The credential a model route sends with one request. */
export interface UrjarvisRequestCredential {
  /** Request headers carrying the session token. */
  readonly headers: Readonly<Record<string, string>>
  /** Aborts when the session is withdrawn (sign-out or rejection) while a request may still carry it. */
  readonly revoked: AbortSignal
  /** Report that the gateway refused this token (HTTP 401); the session is removed if it is still the stored one. */
  reject(): Promise<void>
}

/** Dual-region deployment configuration. */
export interface Config {
  /** Single-origin override used by local tests or self-hosted single-gateway deployments; empty uses region origins. */
  origin?: string
  /** Mainland China URJARVIS gateway origin serving `/api/urjarvis` and `/v1/messages`. */
  cnOrigin?: string
  /** Global URJARVIS gateway origin serving `/api/urjarvis` (OAuth 2.0 + PKCE) and `/v1/messages`. */
  globalOrigin?: string
  /** Initial cloud region selected while signed out (`auto` detects Mainland China vs Global from OS timezone/locale). */
  defaultRegion?: UrjarvisRegion | 'auto'
  /** Web billing page for Global prepaid credit top-ups; defaults to `${globalOrigin}/billing`. */
  globalBillingUrl?: string
  /** Allow `http:` for a loopback origin during local development and tests. */
  allowLoopbackHttp?: boolean
  /** Deadline for each gateway HTTP request, in milliseconds. */
  requestTimeoutMs?: number
  /** Renew the session when less than this many milliseconds remain. */
  renewBeforeMs?: number
  /** Wait before retrying a renewal that could not reach the gateway, in milliseconds. */
  renewRetryMs?: number
  /** Maximum milliseconds to wait for browser OAuth completion on the loopback listener. */
  oauthTimeoutMs?: number
}

const DEFAULT_CN_ORIGIN = 'https://wukonai.cn'
const DEFAULT_GLOBAL_ORIGIN = 'https://wukonai.com'

const Config: Schema<Config> = Schema.object({
  origin: Schema.string().default(''),
  cnOrigin: Schema.string().default(''),
  globalOrigin: Schema.string().default(''),
  defaultRegion: Schema.union(['auto', 'cn', 'global'] as const).default('auto'),
  globalBillingUrl: Schema.string().default(''),
  allowLoopbackHttp: Schema.boolean().default(false),
  requestTimeoutMs: Schema.number().min(1).max(120_000).default(15_000),
  renewBeforeMs: Schema.number().min(0).max(3_600_000).default(5 * 60_000),
  renewRetryMs: Schema.number().min(1_000).max(3_600_000).default(60_000),
  oauthTimeoutMs: Schema.number().min(5_000).max(900_000).default(5 * 60_000),
})

function readStored(payload: unknown, globalOrigin: string): StoredSession | undefined {
  if (typeof payload !== 'object' || payload === null) return undefined
  const value = payload as Record<string, unknown>
  if ((value.version !== 1 && value.version !== 2) || typeof value.token !== 'string' || typeof value.expiresAt !== 'number' || typeof value.origin !== 'string') {
    return undefined
  }
  const region: UrjarvisRegion =
    value.region === 'cn' || value.region === 'global'
      ? value.region
      : value.origin === globalOrigin
        ? 'global'
        : 'cn'
  const enterprise = readEnterprise(value.enterprise)
  const email = typeof value.email === 'string' && value.email.trim() !== '' ? value.email.trim() : undefined
  const displayName = typeof value.displayName === 'string' && value.displayName.trim() !== '' ? value.displayName.trim() : undefined
  const authProvider =
    typeof value.authProvider === 'string' && (validOAuthProvider(value.authProvider) || value.authProvider === 'phone')
      ? value.authProvider
      : undefined
  return {
    version: 2,
    region,
    origin: value.origin,
    token: value.token,
    expiresAt: value.expiresAt,
    userId: typeof value.userId === 'string' ? value.userId : '',
    phone: typeof value.phone === 'string' ? value.phone : '',
    ...email === undefined ? {} : { email },
    ...displayName === undefined ? {} : { displayName },
    ...authProvider === undefined ? {} : { authProvider },
    plan: typeof value.plan === 'string' ? value.plan : 'free',
    quotaRemaining: typeof value.quotaRemaining === 'number' ? value.quotaRemaining : 0,
    accountKind: typeof value.accountKind === 'string' ? value.accountKind : 'personal',
    inviteCode: typeof value.inviteCode === 'string' ? value.inviteCode : '',
    invitedCount: typeof value.invitedCount === 'number' ? value.invitedCount : 0,
    ...enterprise === undefined ? {} : { enterprise },
  }
}

function readStoredRegion(payload: unknown): UrjarvisRegion | undefined {
  if (typeof payload !== 'object' || payload === null) return undefined
  const region = (payload as Record<string, unknown>).region
  return region === 'cn' || region === 'global' ? region : undefined
}

/** Map a gateway failure to the code and text the interface shows. */
function failure(error: unknown): { ok: false; code: UrjarvisAccountFailureCode; message: string } {
  if (error instanceof GatewayError) {
    switch (error.code) {
      case 'rejected': return { ok: false, code: 'rejected', message: error.message }
      case 'unauthorized': return { ok: false, code: 'rejected', message: error.message }
      case 'network': return { ok: false, code: 'network', message: 'gateway unreachable' }
      case 'busy': return { ok: false, code: 'busy', message: error.status === 429 ? 'rate' : 'server' }
      case 'protocol': return { ok: false, code: 'protocol', message: error.message }
    }
  }
  return { ok: false, code: 'storage', message: error instanceof Error ? error.message : String(error) }
}

/** URJARVIS dual-region account service and its `urjarvisAccount` Remote namespace. */
export class UrjarvisAccount extends TypertRemoteService {
  static inject = ['credentials']
  static Config = Config

  private readonly gateways: Readonly<Record<UrjarvisRegion, AccountGateway>>
  private readonly configuredRegion: UrjarvisRegion | 'auto'
  private readonly globalBilling: string
  private readonly renewBefore: number
  private readonly renewRetry: number
  private readonly oauthTimeout: number
  private selectedRegion: UrjarvisRegion
  private lastKnownOrigin: string
  private activeOAuth: RunningOAuthLoopback | undefined
  private oauthFailure: UrjarvisOAuthError | undefined
  private readonly listeners = new Set<() => void>()
  /** Sign-in requests so far, and who follows them. */
  private signInRequestCount = 0
  private readonly requestListeners = new Set<() => void>()
  /** Aborted when the stored session is withdrawn; each stored session gets a fresh one. */
  private withdrawn = new AbortController()
  private renewing: Promise<StoredSession | undefined> | undefined
  private timer: ReturnType<typeof setTimeout> | undefined
  private closed = false

  /** @param ctx - Host with the credential store. @param config - deployment options. */
  constructor(ctx: Context, config: Config = {}) {
    super(ctx, 'urjarvisAccount', { namespace: 'urjarvisAccount' })
    const resolved = Config(config) as Required<Config>
    const override = resolved.origin.trim()
    const rawCn = resolved.cnOrigin.trim() || override || DEFAULT_CN_ORIGIN
    const rawGlobal = resolved.globalOrigin.trim() || override || DEFAULT_GLOBAL_ORIGIN
    const cnOrigin = gatewayOrigin(rawCn, resolved.allowLoopbackHttp)
    const globalOrigin = gatewayOrigin(rawGlobal, resolved.allowLoopbackHttp)
    this.gateways = {
      cn: new AccountGateway({ origin: cnOrigin, timeoutMs: resolved.requestTimeoutMs }),
      global: new AccountGateway({ origin: globalOrigin, timeoutMs: resolved.requestTimeoutMs }),
    }
    this.configuredRegion = resolved.defaultRegion
    this.selectedRegion = resolved.defaultRegion === 'auto' ? detectDefaultRegion() : resolved.defaultRegion
    this.lastKnownOrigin = this.gateways[this.selectedRegion].origin
    this.globalBilling = resolved.globalBillingUrl.trim() === ''
      ? `${globalOrigin}/billing`
      : billingUrl(resolved.globalBillingUrl.trim(), resolved.allowLoopbackHttp)
    this.renewBefore = resolved.renewBeforeMs
    this.renewRetry = resolved.renewRetryMs
    this.oauthTimeout = resolved.oauthTimeoutMs
    ctx.on('credentials/record-updated', (key) => { if (key === KEY || key === REGION_KEY) this.changed() })
    ctx.on('urjarvis-account/sign-in-required', () => {
      this.signInRequestCount++
      for (const listener of this.requestListeners) listener()
    })
    ctx.effect(() => () => {
      this.closed = true
      clearTimeout(this.timer)
      this.stopOAuth()
      this.withdrawn.abort()
      this.changed()
      for (const listener of this.requestListeners) listener()
    }, 'urjarvis-account: lifecycle')
  }

  /** Active gateway origin: the signed-in session's gateway origin, or the selected region's origin while signed out. */
  get origin(): string {
    return this.lastKnownOrigin
  }

  private gatewayFor(region: UrjarvisRegion): AccountGateway {
    return this.gateways[region]
  }

  private validSessionOrigin(stored: StoredSession): boolean {
    return stored.origin === this.gateways[stored.region].origin
  }

  private stopOAuth(): void {
    if (this.activeOAuth !== undefined) {
      this.activeOAuth.cancel()
      this.activeOAuth = undefined
    }
  }

  private async rememberRegion(region: UrjarvisRegion): Promise<void> {
    await this.ctx.credentials.modifyRecord(REGION_KEY, () => Promise.resolve({ kind: 'grant', payload: { region } }))
  }

  async [Service.init](): Promise<void> {
    if (this.configuredRegion === 'auto') {
      const savedRegionRecord = await this.ctx.credentials.readRecord(REGION_KEY)
      const savedRegion = savedRegionRecord?.kind === 'grant' ? readStoredRegion(savedRegionRecord.payload) : undefined
      if (savedRegion !== undefined) {
        this.selectedRegion = savedRegion
        this.lastKnownOrigin = this.gateways[savedRegion].origin
      }
    }
    const record = await this.ctx.credentials.readRecord(KEY)
    const stored = record !== undefined && record.kind === 'grant' ? readStored(record.payload, this.gateways.global.origin) : undefined
    if (stored === undefined) return
    if (!this.validSessionOrigin(stored) || stored.expiresAt <= Date.now()) {
      await this.ctx.credentials.deleteRecord(KEY)
      return
    }
    this.selectedRegion = stored.region
    this.lastKnownOrigin = stored.origin
    this.schedule(stored, Math.max(0, stored.expiresAt - Date.now() - this.renewBefore))
  }

  /**
   * Read the account state.
   * @returns the stored session's account facts, without its token.
   */
  @Remote
  async getState(): Promise<UrjarvisAccountView> {
    return this.view(await this.read())
  }

  /**
   * Switch the active cloud region (`cn` or `global`) while signed out.
   * @param region - target region.
   * @returns the updated account view.
   */
  @Remote
  async setRegion(region: UrjarvisRegion): Promise<UrjarvisAccountOutcome> {
    const stored = await this.read()
    if (stored === undefined) {
      this.stopOAuth()
      this.oauthFailure = undefined
      this.selectedRegion = region
      this.lastKnownOrigin = this.gateways[region].origin
      try {
        await this.rememberRegion(region)
      } catch (error) {
        return failure(error)
      }
      this.changed()
    }
    return { ok: true, view: this.view(stored) }
  }

  /**
   * Start an OAuth 2.0 + PKCE browser sign-in flow against the Global gateway (`wukonai.com`).
   * @param provider - identity provider (`google`, `microsoft`, or `apple`).
   * @returns the gateway authorization URL for the system browser and the updated view.
   */
  @Remote
  async startOAuth(provider: UrjarvisOAuthProvider): Promise<UrjarvisOAuthStartOutcome> {
    if (!validOAuthProvider(provider)) return { ok: false, code: 'invalid-input', message: 'oauthProvider' }
    if (this.closed) return { ok: false, code: 'storage', message: 'account service closed' }
    this.stopOAuth()
    this.oauthFailure = undefined
    this.selectedRegion = 'global'
    const gateway = this.gateways.global
    this.lastKnownOrigin = gateway.origin
    let handle: RunningOAuthLoopback
    try {
      handle = await startOAuthLoopback({
        origin: gateway.origin,
        provider,
        timeoutMs: this.oauthTimeout,
        onExchange: async (exchange) => {
          if (this.activeOAuth === handle) this.activeOAuth = undefined
          const outcome = await this.store('global', () => gateway.exchangeOAuth(exchange))
          if (!outcome.ok) {
            this.oauthFailure = { code: outcome.code, message: outcome.message }
            this.changed()
            throw new Error(outcome.message)
          }
        },
        onError: (reason) => {
          if (this.activeOAuth === handle) this.activeOAuth = undefined
          this.oauthFailure = { code: 'rejected', message: reason }
          this.changed()
        },
      })
    } catch (error) {
      return failure(error)
    }
    this.activeOAuth = handle
    this.changed()
    return { ok: true, authorizeUrl: handle.authorizeUrl, view: this.view(await this.read()) }
  }

  /**
   * Cancel any pending loopback OAuth sign-in attempt and clear any OAuth error banner.
   * @returns the updated account view.
   */
  @Remote
  async cancelOAuth(): Promise<UrjarvisAccountView> {
    this.stopOAuth()
    this.oauthFailure = undefined
    this.changed()
    return this.view(await this.read())
  }

  /**
   * Sign in to the Mainland China gateway (`wukonai.cn`) with phone and password.
   * @param phone - 11-digit phone number.
   * @param password - account password.
   * @returns the signed-in state, or why sign-in failed.
   */
  @Remote
  async signIn(phone: string, password: string): Promise<UrjarvisAccountOutcome> {
    if (!validPhone(phone)) return { ok: false, code: 'invalid-input', message: 'phone' }
    if (!validPassword(password)) return { ok: false, code: 'invalid-input', message: 'password' }
    return this.store('cn', () => this.gateways.cn.login(phone, password))
  }

  /**
   * Create a Mainland China account with an SMS code; a new account is signed in.
   * @param phone - 11-digit phone number.
   * @param smsCode - code texted for scene `register`.
   * @param password - new account password.
   * @param inviteCode - a friend's invite code, optional.
   * @returns the signed-in state, or why registration failed.
   */
  @Remote
  async register(phone: string, smsCode: string, password: string, inviteCode?: string): Promise<UrjarvisAccountOutcome> {
    if (!validPhone(phone)) return { ok: false, code: 'invalid-input', message: 'phone' }
    if (!validPassword(password)) return { ok: false, code: 'invalid-input', message: 'password' }
    if (smsCode.trim() === '') return { ok: false, code: 'invalid-input', message: 'sms' }
    const invite = (inviteCode ?? '').trim().toUpperCase()
    if (invite !== '' && !INVITE_CODE.test(invite)) return { ok: false, code: 'invalid-input', message: 'invite' }
    return this.store('cn', () => this.gateways.cn.register(phone, smsCode, password, invite))
  }

  /**
   * Text an SMS verification code to a Mainland China phone number.
   * @param phone - 11-digit phone number.
   * @param scene - what the code is for.
   * @returns whether the gateway sent it.
   */
  @Remote
  async sendSmsCode(phone: string, scene: UrjarvisSmsScene): Promise<UrjarvisActionOutcome> {
    if (!validPhone(phone)) return { ok: false, code: 'invalid-input', message: 'phone' }
    try {
      await this.gateways.cn.sendSmsCode(phone, scene)
      return { ok: true }
    } catch (error) {
      return failure(error)
    }
  }

  /**
   * Set a new password with an SMS code on the Mainland China gateway.
   * @param phone - 11-digit phone number.
   * @param smsCode - code texted for scene `reset_password`.
   * @param newPassword - the new password.
   * @returns whether the gateway accepted it.
   */
  @Remote
  async resetPassword(phone: string, smsCode: string, newPassword: string): Promise<UrjarvisActionOutcome> {
    if (!validPhone(phone)) return { ok: false, code: 'invalid-input', message: 'phone' }
    if (!validPassword(newPassword)) return { ok: false, code: 'invalid-input', message: 'password' }
    if (smsCode.trim() === '') return { ok: false, code: 'invalid-input', message: 'sms' }
    try {
      await this.gateways.cn.resetPassword(phone, smsCode, newPassword)
      return { ok: true }
    } catch (error) {
      return failure(error)
    }
  }

  /**
   * Change the signed-in phone account's password.
   * @param phone - the account's full 11-digit phone number.
   * @param oldPassword - current password.
   * @param smsCode - code texted for scene `password_change`.
   * @param newPassword - the new password.
   * @returns the account state, or why the password was not changed.
   */
  @Remote
  async changePassword(phone: string, oldPassword: string, smsCode: string, newPassword: string): Promise<UrjarvisAccountOutcome> {
    if (!validPhone(phone)) return { ok: false, code: 'invalid-input', message: 'phone' }
    if (!validPassword(oldPassword) || !validPassword(newPassword)) return { ok: false, code: 'invalid-input', message: 'password' }
    if (smsCode.trim() === '') return { ok: false, code: 'invalid-input', message: 'sms' }
    try {
      const stored = await this.read()
      if (stored === undefined) return { ok: false, code: 'signed-out', message: 'not signed in' }
      if (stored.region !== 'cn') return { ok: false, code: 'rejected', message: 'oauth_account_has_no_password' }
      if (stored.phone.includes('****') && maskPhone(phone) !== stored.phone) return { ok: false, code: 'invalid-input', message: 'phoneMismatch' }
      const { userId, accountKind, plan } = stored
      const session = await this.gateways.cn.changePassword({ userId, phone, oldPassword, smsCode, newPassword, accountKind, plan })
      return { ok: true, view: this.view(await this.adopt(stored, session)) }
    } catch (error) {
      return failure(error)
    }
  }

  /**
   * Join an enterprise with the invitation code its administrator issued.
   * @param code - the invitation code.
   * @returns the account state with the enterprise, or why it was not joined.
   */
  @Remote
  async joinEnterprise(code: string): Promise<UrjarvisAccountOutcome> {
    if (typeof code !== 'string' || !ENTERPRISE_CODE.test(code.trim())) return { ok: false, code: 'invalid-input', message: 'enterprise' }
    try {
      const stored = await this.session()
      if (stored === undefined) return { ok: false, code: 'signed-out', message: 'not signed in' }
      let enterprise: UrjarvisEnterprise
      try {
        enterprise = await this.gatewayFor(stored.region).redeemInvitation(stored.token, code)
      } catch (error) {
        if (error instanceof GatewayError && error.code === 'unauthorized') {
          await this.remove(stored.token)
          return { ok: false, code: 'signed-out', message: 'session rejected' }
        }
        throw error
      }
      const current = await this.read()
      if (current?.userId !== stored.userId) return { ok: true, view: this.view(current) }
      const next: StoredSession = { ...current, enterprise }
      await this.write(next)
      return { ok: true, view: this.view(next) }
    } catch (error) {
      return failure(error)
    }
  }

  /**
   * Re-read plan and quota from the signed-in region's gateway, renewing the session.
   * @returns the current state; a session the gateway no longer accepts is removed and the state is signed-out.
   */
  @Remote
  async refresh(): Promise<UrjarvisAccountOutcome> {
    const stored = await this.read()
    if (stored === undefined) return { ok: true, view: this.view(undefined) }
    try {
      return { ok: true, view: this.view(await this.renew(stored, true)) }
    } catch (error) {
      return failure(error)
    }
  }

  /**
   * Create a CNY top-up order on the Mainland China gateway. Global accounts top up prepaid credits via `globalBillingUrl`.
   * @param amount - whole yuan, from `RECHARGE_MIN_YUAN` to `RECHARGE_MAX_YUAN`.
   * @returns the order and the account state, or why no order was created.
   */
  @Remote
  async recharge(amount: number): Promise<UrjarvisRechargeOutcome> {
    if (!Number.isInteger(amount) || amount < RECHARGE_MIN_YUAN || amount > RECHARGE_MAX_YUAN) {
      return { ok: false, code: 'invalid-input', message: 'amount' }
    }
    const nonce = `recharge-${randomUUID()}`
    return this.order((region, token) => this.gatewayFor(region).recharge(token, amount, nonce))
  }

  /**
   * Check a top-up order this account created; a paid one has credited the quota.
   * @param orderId - order from {@link recharge}.
   * @returns the order and the account state.
   */
  @Remote
  async rechargeStatus(orderId: string): Promise<UrjarvisRechargeOutcome> {
    if (typeof orderId !== 'string' || !ORDER_ID.test(orderId)) return { ok: false, code: 'invalid-input', message: 'order' }
    return this.order((region, token) => this.gatewayFor(region).rechargeStatus(token, orderId))
  }

  /**
   * Remove the stored session. Requests still carrying it end.
   * @returns the signed-out state.
   */
  @Remote
  async signOut(): Promise<UrjarvisAccountView> {
    this.stopOAuth()
    this.oauthFailure = undefined
    await this.remove()
    return this.view(undefined)
  }

  /**
   * Follow the account state: the current state first, then each change.
   * @param signal - subscription lifetime.
   * @returns account states.
   */
  @Remote({ name: 'watch', mode: 'stream' })
  async *watch(signal: AbortSignal): AsyncIterable<UrjarvisAccountView> {
    let pending = true
    let wake: (() => void) | undefined
    let last: string | undefined
    const changed = (): void => { pending = true; wake?.() }
    const abort = (): void => { wake?.() }
    const stopped = (): boolean => this.closed || signal.aborted
    this.listeners.add(changed)
    signal.addEventListener('abort', abort, { once: true })
    try {
      while (!stopped()) {
        if (pending) {
          pending = false
          const view = await this.getState()
          if (stopped()) break
          const key = JSON.stringify(view)
          if (key === last) continue
          last = key
          yield view
          continue
        }
        await new Promise<void>((resolve) => { wake = resolve })
      }
    } finally {
      this.listeners.delete(changed)
      signal.removeEventListener('abort', abort)
    }
  }

  /**
   * Follow sign-in requests: one value per model request that needed the account while signed out.
   * @param signal - subscription lifetime.
   * @returns request sequence numbers.
   */
  @Remote({ name: 'signInRequests', mode: 'stream' })
  async *signInRequests(signal: AbortSignal): AsyncIterable<number> {
    let seen = this.signInRequestCount
    let wake: (() => void) | undefined
    const changed = (): void => { wake?.() }
    this.requestListeners.add(changed)
    signal.addEventListener('abort', changed, { once: true })
    try {
      while (!this.closed && !signal.aborted) {
        if (this.signInRequestCount !== seen) {
          seen = this.signInRequestCount
          yield seen
          continue
        }
        await new Promise<void>((resolve) => { wake = resolve })
      }
    } finally {
      this.requestListeners.delete(changed)
      signal.removeEventListener('abort', changed)
    }
  }

  /**
   * The session credential for one request to the active gateway deployment, renewed first when it is about to expire.
   * Host-only: the token never crosses the Remote boundary.
   * @param signal - caller cancellation for a renewal this call starts waiting on.
   * @returns headers and withdrawal signal, or undefined when signed out or the session has run out.
   */
  async requestCredential(signal?: AbortSignal): Promise<UrjarvisRequestCredential | undefined> {
    const stored = await this.session(signal)
    if (stored === undefined) return undefined
    const token = stored.token
    return {
      headers: { authorization: `Bearer ${token}` },
      revoked: this.withdrawn.signal,
      reject: () => this.remove(token),
    }
  }

  /**
   * Read the URJARVIS model catalog with the current session. Host-only.
   * @param signal - caller cancellation.
   * @returns `data` of the catalog response, or undefined when signed out (a rejected session is removed).
   */
  async modelCatalog(signal?: AbortSignal): Promise<unknown> {
    const stored = await this.session(signal)
    if (stored === undefined) return undefined
    try {
      return await this.gatewayFor(stored.region).modelCatalog(stored.token, signal)
    } catch (error) {
      if (error instanceof GatewayError && error.code === 'unauthorized') {
        await this.remove(stored.token)
        return undefined
      }
      throw error
    }
  }

  /** The stored session, renewed when it is about to expire; undefined when signed out or run out. */
  private async session(signal?: AbortSignal): Promise<StoredSession | undefined> {
    let stored = await this.read()
    if (stored === undefined || stored.expiresAt - Date.now() > this.renewBefore) return stored
    try {
      stored = await this.renew(stored, false)
    } catch (error) {
      if (signal?.aborted === true) throw error
    }
    if (stored !== undefined && stored.expiresAt <= Date.now()) {
      await this.remove(stored.token)
      return undefined
    }
    return stored
  }

  private async read(): Promise<StoredSession | undefined> {
    const record = await this.ctx.credentials.readRecord(KEY)
    if (record === undefined || record.kind !== 'grant') return undefined
    const stored = readStored(record.payload, this.gateways.global.origin)
    if (stored !== undefined && this.validSessionOrigin(stored)) {
      this.selectedRegion = stored.region
      this.lastKnownOrigin = stored.origin
      return stored
    }
    return undefined
  }

  private view(stored: StoredSession | undefined): UrjarvisAccountView {
    if (stored === undefined) {
      const origin = this.gateways[this.selectedRegion].origin
      this.lastKnownOrigin = origin
      return {
        status: 'signed-out',
        region: this.selectedRegion,
        origin,
        globalBillingUrl: this.globalBilling,
        ...this.activeOAuth === undefined
          ? {}
          : { oauthPending: { provider: this.activeOAuth.provider, authorizeUrl: this.activeOAuth.authorizeUrl } },
        ...this.oauthFailure === undefined ? {} : { oauthError: this.oauthFailure },
      }
    }
    this.lastKnownOrigin = stored.origin
    return {
      status: 'signed-in',
      region: stored.region,
      origin: stored.origin,
      globalBillingUrl: this.globalBilling,
      ...stored.phone === '' ? {} : { phone: stored.phone },
      ...stored.email === undefined ? {} : { email: stored.email },
      ...stored.displayName === undefined ? {} : { displayName: stored.displayName },
      ...stored.authProvider === undefined ? {} : { authProvider: stored.authProvider },
      plan: stored.plan,
      quotaRemaining: stored.quotaRemaining,
      accountKind: stored.accountKind,
      ...stored.inviteCode === '' ? {} : { inviteCode: stored.inviteCode },
      invitedCount: stored.invitedCount,
      ...stored.enterprise === undefined ? {} : { enterprise: stored.enterprise },
    }
  }

  /** Sign in, register, or complete OAuth through `open`, then store the session it returns. */
  private async store(region: UrjarvisRegion, open: () => Promise<GatewaySession>): Promise<UrjarvisAccountOutcome> {
    let session: GatewaySession
    try { session = await open() } catch (error) { return failure(error) }
    this.stopOAuth()
    this.oauthFailure = undefined
    this.selectedRegion = region
    const origin = this.gateways[region].origin
    const stored: StoredSession = { version: 2, region, origin, ...session }
    try {
      await this.write(stored)
    } catch (error) {
      return failure(error)
    }
    this.ctx.emit('urjarvis-account/signed-in')
    return { ok: true, view: this.view(stored) }
  }

  /** Run one order call with the session, then keep the renewed session and quota it returned. */
  private async order(call: (region: UrjarvisRegion, token: string) => Promise<GatewayRechargeResult>): Promise<UrjarvisRechargeOutcome> {
    try {
      const stored = await this.session()
      if (stored === undefined) return { ok: false, code: 'signed-out', message: 'not signed in' }
      let result: GatewayRechargeResult
      try {
        result = await call(stored.region, stored.token)
      } catch (error) {
        if (error instanceof GatewayError && error.code === 'unauthorized') {
          await this.remove(stored.token)
          return { ok: false, code: 'signed-out', message: 'session rejected' }
        }
        throw error
      }
      const current = await this.read()
      if (current?.token !== stored.token) return { ok: true, order: publicOrder(result.order), view: this.view(current) }
      const next: StoredSession = { version: 2, region: stored.region, origin: stored.origin, ...result.session }
      await this.write(next)
      return { ok: true, order: publicOrder(result.order), view: this.view(next) }
    } catch (error) {
      return failure(error)
    }
  }

  private async adopt(stored: StoredSession, session: GatewaySession): Promise<StoredSession | undefined> {
    const current = await this.read()
    if (current?.token !== stored.token) return current
    const next: StoredSession = { version: 2, region: stored.region, origin: stored.origin, ...session }
    await this.write(next)
    return next
  }

  private async write(stored: StoredSession): Promise<void> {
    const previous = await this.read()
    if (previous !== undefined && (previous.userId !== stored.userId || previous.origin !== stored.origin)) {
      this.withdrawn.abort()
      this.withdrawn = new AbortController()
    }
    this.selectedRegion = stored.region
    this.lastKnownOrigin = stored.origin
    await this.ctx.credentials.modifyRecord(KEY, () => Promise.resolve({ kind: 'grant', payload: stored }))
    await this.rememberRegion(stored.region)
    this.schedule(stored)
    this.changed()
  }

  private renew(stored: StoredSession, force: boolean): Promise<StoredSession | undefined> {
    if (this.renewing !== undefined && !force) return this.renewing
    const running = (async () => {
      try {
        const session = await this.gatewayFor(stored.region).status(stored.token)
        const current = await this.read()
        if (current?.token !== stored.token) return current
        const next: StoredSession = { version: 2, region: stored.region, origin: stored.origin, ...session }
        await this.write(next)
        return next
      } catch (error) {
        if (error instanceof GatewayError && (error.code === 'unauthorized' || error.code === 'rejected')) {
          await this.remove(stored.token)
          return undefined
        }
        throw error
      }
    })()
    this.renewing = running
    void running.finally(() => { if (this.renewing === running) this.renewing = undefined }).catch(() => {})
    return running
  }

  private async remove(token?: string): Promise<void> {
    const current = await this.ctx.credentials.readRecord(KEY)
    if (current === undefined) return
    const stored = current.kind === 'grant' ? readStored(current.payload, this.gateways.global.origin) : undefined
    if (token !== undefined && stored !== undefined && stored.token !== token) return
    await this.ctx.credentials.deleteRecord(KEY)
    clearTimeout(this.timer)
    this.timer = undefined
    this.lastKnownOrigin = this.gateways[this.selectedRegion].origin
    this.withdrawn.abort()
    this.withdrawn = new AbortController()
    this.ctx.emit('urjarvis-account/signed-out')
    this.changed()
  }

  private schedule(stored: StoredSession, delay = Math.max(this.renewRetry, stored.expiresAt - Date.now() - this.renewBefore)): void {
    clearTimeout(this.timer)
    if (this.closed) return
    this.timer = setTimeout(() => {
      this.timer = undefined
      this.renew(stored, false).catch(() => {
        if (!this.closed && stored.expiresAt > Date.now()) this.schedule(stored, this.renewRetry)
      })
    }, Math.min(delay, MAX_TIMER_DELAY_MS))
    this.timer.unref()
  }

  private changed(): void {
    for (const listener of this.listeners) listener()
  }
}

export default UrjarvisAccount
