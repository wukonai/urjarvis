/**
 * HTTP client and payload validators for the URJARVIS account gateway (`/api/urjarvis/*`):
 * - Mainland China (`https://wukonai.cn`): phone/password login, SMS registration, password reset/change,
 *   CNY top-up orders (`POST /recharge`, `POST /recharge/status`), and enterprise invitation redeem.
 * - Global (`https://wukonai.com`): OAuth 2.0 + PKCE code exchange (`POST /oauth/exchange`) for Google,
 *   Microsoft, and Apple accounts.
 * - Both regions: session status/renewal (`POST /status`) and model catalog (`GET /model-catalog`).
 */
import type {
  UrjarvisEnterprise, UrjarvisOAuthProvider, UrjarvisRechargeOrder, UrjarvisRegion, UrjarvisSmsScene,
} from './types.ts'

/** A session the gateway issued, with its expiry rebased on the local clock. */
export interface GatewaySession {
  /** `urj_session_v2_…` bearer token; one hour by default. */
  readonly token: string
  /** Local epoch milliseconds at which the token stops working. */
  readonly expiresAt: number
  /** Gateway user name, such as `urj_…`. */
  readonly userId: string
  /** Masked phone number, or empty when signed in with an OAuth provider that carries no phone. */
  readonly phone: string
  /** Account email address when reported by the gateway (for OAuth sessions). */
  readonly email?: string
  /** Display name when reported by the gateway. */
  readonly displayName?: string
  /** Authentication provider when reported by the gateway. */
  readonly authProvider?: UrjarvisOAuthProvider | 'phone'
  /** Subscription or billing tier name. */
  readonly plan: string
  /** Remaining token quota reported by the gateway. */
  readonly quotaRemaining: number
  /** `personal`, `enterprise_admin`, or `enterprise_member`. */
  readonly accountKind: string
  /** The account's own invite code for friends to register with; empty when the gateway sent none. */
  readonly inviteCode: string
  /** How many people registered with that code. */
  readonly invitedCount: number
  /** The enterprise the account is an active member of, when it is in one. */
  readonly enterprise?: UrjarvisEnterprise
}

/** Parameters sent to `POST /api/urjarvis/oauth/exchange` after receiving an authorization code. */
export interface GatewayOAuthExchange {
  /** OAuth 2.0 identity provider (`google`, `microsoft`, or `apple`). */
  readonly provider: UrjarvisOAuthProvider
  /** Authorization code delivered to the local loopback callback. */
  readonly code: string
  /** RFC 7636 PKCE code verifier matching the `S256` challenge sent to `/oauth/start`. */
  readonly codeVerifier: string
  /** Exact loopback redirect URI used when starting authorization. */
  readonly redirectUri: string
}

/** Pattern of a personal invite code: 4 to 32 uppercase alphanumeric characters. */
export const INVITE_CODE = /^[A-Z0-9]{4,32}$/u
/** Smallest CNY top-up in whole yuan. */
export const RECHARGE_MIN_YUAN = 1
/** Largest CNY top-up in whole yuan. */
export const RECHARGE_MAX_YUAN = 2000
/** Pattern of a gateway recharge order id (`urj_order_…`). */
export const ORDER_ID = /^[\w.:-]{1,128}$/u
/** Pattern of an enterprise invitation code. */
export const ENTERPRISE_CODE = /^[\w-]{8,128}$/u

const LOOPBACK_HOSTS: ReadonlySet<string> = new Set(['localhost', '127.0.0.1', '[::1]'])
const OAUTH_PROVIDERS: ReadonlySet<string> = new Set(['google', 'microsoft', 'apple'])

/** Environment variable that locks a URJARVIS runtime to one distribution edition (`cn` or `global`). */
export const EDITION_ENV = 'URJARVIS_EDITION'

/** Compile-time sealed edition baked into official/local tsdown artifacts (`undefined` under Vitest source runs). */
export const COMPILED_EDITION: UrjarvisRegion | undefined =
  process.env.DSH_CLIENT_JARVIS_EDITION === 'cn'
    ? 'cn'
    : process.env.DSH_CLIENT_JARVIS_EDITION === 'global'
      ? 'global'
      : undefined

/**
 * Resolve the locked URJARVIS distribution edition (`cn` or `global`) for this process.
 * Domestic installers seal `cn` (`wukonai.cn`); international installers seal `global` (`wukonai.com`).
 * @param explicit - optional explicit edition from plugin configuration.
 * @param envValue - optional `URJARVIS_EDITION` override; defaults to `process.env.URJARVIS_EDITION`.
 * @returns `'cn'` or `'global'`.
 * @throws {Error} when `URJARVIS_EDITION` is set to anything other than `'cn'` or `'global'`.
 */
export function resolveEdition(
  explicit?: UrjarvisRegion,
  envValue: string | undefined = process.env[EDITION_ENV],
): UrjarvisRegion {
  if (COMPILED_EDITION !== undefined && explicit === undefined && (envValue === undefined || envValue === '')) {
    return COMPILED_EDITION
  }
  if (explicit === 'cn' || explicit === 'global') return explicit
  const trimmed = envValue?.trim()
  if (trimmed === undefined || trimmed === '') return 'global'
  if (trimmed === 'cn' || trimmed === 'global') return trimmed
  throw new Error(`${EDITION_ENV} must be "cn" or "global", not "${trimmed}"`)
}
const QR_IMAGE = /^data:image\/(?:png|jpeg);base64,[A-Za-z0-9+/]+={0,2}$/u
const MAX_QR_IMAGE_LENGTH = 512 * 1024
/** Longest gateway response body read, in bytes; a larger body is a protocol fault. */
const MAX_RESPONSE_BYTES = 1024 * 1024
/** Longest session lifetime accepted from the gateway; a larger value is treated as a clock or protocol fault. */
const MAX_SESSION_SECONDS = 31 * 86_400
/** Longest enterprise, department, or display name kept from the gateway. */
const MAX_NAME_LENGTH = 200

/**
 * Validate a configured gateway origin.
 * @param value - configured origin URL string.
 * @param allowLoopbackHttp - whether `http:` is allowed on a loopback host during local development/testing.
 * @returns normalized origin without a trailing slash.
 * @throws {Error} for anything other than an HTTPS origin (or loopback HTTP when allowed) without credentials or path.
 */
export function gatewayOrigin(value: string, allowLoopbackHttp: boolean): string {
  const url = new URL(value)
  const secure = url.protocol === 'https:' || (allowLoopbackHttp && url.protocol === 'http:' && LOOPBACK_HOSTS.has(url.hostname))
  if (!secure || url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
    throw new Error('urjarvis-account: origin must be an HTTPS origin without credentials, path, query or fragment')
  }
  return url.origin
}

/**
 * Validate an external HTTP(S) billing URL.
 * @param value - configured billing URL.
 * @param allowLoopbackHttp - whether `http:` is allowed on a loopback host.
 * @returns normalized billing URL.
 */
export function billingUrl(value: string, allowLoopbackHttp: boolean): string {
  const url = new URL(value)
  const secure = url.protocol === 'https:' || (allowLoopbackHttp && url.protocol === 'http:' && LOOPBACK_HOSTS.has(url.hostname))
  if (!secure || url.username || url.password) {
    throw new Error('urjarvis-account: globalBillingUrl must be an HTTPS URL without credentials')
  }
  return url.href
}

/**
 * Check whether `provider` is a supported Global OAuth provider.
 * @param provider - candidate provider name.
 * @returns true when `provider` is `google`, `microsoft`, or `apple`.
 */
export function validOAuthProvider(provider: string): provider is UrjarvisOAuthProvider {
  return OAUTH_PROVIDERS.has(provider)
}

/** A gateway call that did not produce its result. */
export class GatewayError extends Error {
  override name = 'GatewayError'

  /** HTTP status of the answer, when there was one. */
  readonly status: number | undefined

  /**
   * @param code - `rejected` when the gateway refused (its message is the user-facing reason), `unauthorized` for a
   *   session the gateway no longer accepts, `busy` for a rate limit (HTTP 429) or a server fault (5xx), `network` when
   *   it could not be reached, `protocol` for an unreadable answer. Only `rejected` and `unauthorized` end a session.
   * @param message - the gateway's message for `rejected`; a diagnostic otherwise.
   * @param options - standard error options, and the HTTP status.
   */
  constructor(
    readonly code: 'rejected' | 'unauthorized' | 'busy' | 'network' | 'protocol',
    message: string,
    options?: ErrorOptions & { status?: number },
  ) {
    super(message, options)
    this.status = options?.status
  }
}

/** Transport and deadline for gateway calls. */
export interface GatewayOptions {
  /** Gateway origin, such as `https://wukonai.cn` or `https://wukonai.com`. */
  readonly origin: string
  /** Deadline for each request in milliseconds. */
  readonly timeoutMs: number
  /** HTTP client; tests pass a fake. */
  readonly fetch?: typeof fetch
  /** Local clock in epoch milliseconds; tests pass a fixed one. */
  readonly now?: () => number
}

/**
 * Mask an 11-digit phone number as the gateway does (`138****0000`).
 * @param phone - phone number as entered or returned.
 * @returns the masked number, `***` for shorter non-empty text, or `''` when empty.
 */
export function maskPhone(phone: string): string {
  const digits = phone.trim()
  if (digits === '') return ''
  return digits.length >= 11 ? `${digits.slice(0, 3)}****${digits.slice(7, 11)}` : '***'
}

/**
 * Check a phone number against the Mainland China gateway rule: 11 digits starting with 1.
 * @param phone - phone number as entered.
 * @returns whether the gateway accepts it.
 */
export function validPhone(phone: string): boolean {
  return /^1\d{10}$/u.test(phone.trim())
}

/**
 * Check a password against the gateway rule: 8 to 32 characters after trimming.
 * @param password - password as entered.
 * @returns whether the gateway accepts it.
 */
export function validPassword(password: string): boolean {
  const length = password.trim().length
  return length >= 8 && length <= 32
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

class ResponseTooLarge extends Error {
  override name = 'ResponseTooLarge'
}

async function readTextBounded(response: Response, limit: number): Promise<string> {
  const chunks: Uint8Array[] = []
  let total = 0
  for await (const chunk of response.body ?? []) {
    total += chunk.byteLength
    if (total > limit) throw new ResponseTooLarge(`response exceeds ${limit} bytes`)
    chunks.push(chunk)
  }
  return Buffer.concat(chunks).toString('utf8')
}

function cleanText(field: unknown, maxLength = MAX_NAME_LENGTH): string | undefined {
  const trimmed = typeof field === 'string' ? field.trim() : ''
  return trimmed === '' ? undefined : trimmed.slice(0, maxLength)
}

/**
 * Read an enterprise membership: the gateway's `enterprise_context` (`{enterprise: {name}, department: {name} |
 * null, role}`), or one this client stored (`{name, role, department?}`).
 * @param value - either representation.
 * @returns the membership, or undefined when `value` names no enterprise.
 */
export function readEnterprise(value: unknown): UrjarvisEnterprise | undefined {
  if (!record(value)) return undefined
  const name = cleanText(record(value.enterprise) ? value.enterprise.name : value.name)
  if (name === undefined) return undefined
  const department = cleanText(record(value.department) ? value.department.name : value.department)
  return { name, role: cleanText(value.role) ?? 'member', ...department === undefined ? {} : { department } }
}

/** The gateway's error text: `message` of `{success:false}`, or OpenAI-style `error.message` from TokenAuth. */
function failureMessage(body: unknown): string | undefined {
  if (!record(body)) return undefined
  if (typeof body.message === 'string' && body.message.trim() !== '') return body.message
  if (record(body.error) && typeof body.error.message === 'string') return body.error.message
  return undefined
}

/**
 * Read the session fields of one account response.
 * @param data - `data` of a successful account response.
 * @param now - local epoch milliseconds when the response arrived.
 * @returns the session, with the expiry rebased onto `now`.
 * @throws {GatewayError} `protocol` when a field is missing or out of range.
 */
export function sessionFromResponse(data: unknown, now: number): GatewaySession {
  if (!record(data) || typeof data.session_token !== 'string' || !data.session_token.startsWith('urj_session_')) {
    throw new GatewayError('protocol', 'gateway response carries no session token')
  }
  const expiresAt = Number(data.session_expires_at)
  const effectiveAt = Number(data.effective_at)
  const remaining = Number.isFinite(effectiveAt) && effectiveAt > 0 && expiresAt > effectiveAt ? expiresAt - effectiveAt : undefined
  if (remaining === undefined || remaining > MAX_SESSION_SECONDS) {
    throw new GatewayError('protocol', 'gateway response carries no usable session lifetime')
  }
  const quota = Number(data.quota_remaining)
  const invite = typeof data.personal_invite_code === 'string' ? data.personal_invite_code.trim().toUpperCase() : ''
  const invited = Number(data.personal_invite_redeemed_count)
  const enterprise = readEnterprise(data.enterprise_context)
  const rawPhone = typeof data.phone === 'string' ? data.phone : ''
  const phone = rawPhone.trim() === '' ? '' : maskPhone(rawPhone)
  const email = cleanText(data.email)
  const displayName = cleanText(data.display_name) ?? cleanText(data.name)
  const rawProvider = cleanText(data.auth_provider, 32)
  const authProvider: UrjarvisOAuthProvider | 'phone' | undefined =
    rawProvider !== undefined && validOAuthProvider(rawProvider)
      ? rawProvider
      : rawProvider === 'phone' || phone !== ''
        ? 'phone'
        : undefined
  return {
    token: data.session_token,
    expiresAt: now + remaining * 1000,
    userId: typeof data.user_id === 'string' ? data.user_id : '',
    phone,
    ...email === undefined ? {} : { email },
    ...displayName === undefined ? {} : { displayName },
    ...authProvider === undefined ? {} : { authProvider },
    plan: typeof data.plan === 'string' && data.plan !== '' ? data.plan : 'free',
    quotaRemaining: Number.isFinite(quota) ? quota : 0,
    accountKind: typeof data.account_kind === 'string' && data.account_kind !== '' ? data.account_kind : 'personal',
    inviteCode: INVITE_CODE.test(invite) ? invite : '',
    invitedCount: Number.isInteger(invited) && invited > 0 ? invited : 0,
    ...enterprise === undefined ? {} : { enterprise },
  }
}

/** What a password change sends: the account it is for, its old and new password, and an SMS code. */
export interface GatewayPasswordChange {
  /** Gateway user name of the signed-in account (`urj_…`); empty lets the gateway derive it from the phone. */
  readonly userId: string
  /** The account's full 11-digit phone number, which the SMS code was sent to. */
  readonly phone: string
  readonly oldPassword: string
  /** Code from {@link AccountGateway.sendSmsCode} with scene `password_change`. */
  readonly smsCode: string
  readonly newPassword: string
  readonly accountKind: string
  readonly plan: string
}

/** A top-up order as the gateway reported it. */
export interface GatewayRechargeOrder {
  readonly orderId: string
  readonly status: 'pending' | 'success' | 'failed'
  /** Amount in yuan. */
  readonly paidAmount: number
  readonly creditedQuota?: number
  readonly expectedQuota?: number
  /** `alipay`, `epay`, or empty for a relay. */
  readonly paymentProvider: string
  readonly paymentUrl?: string
  /** Provider fields: `qr_image` and `qr_code` for Alipay, the signed form fields for epay. */
  readonly paymentParams: Readonly<Record<string, string>>
}

/**
 * Read the order fields of a `/recharge` or `/recharge/status` response.
 * @param data - `data` of the response.
 * @param paidAmount - the amount asked for, used when the response omits it.
 * @returns the order; an unknown status reads as `pending`, so it is checked again rather than taken as paid.
 * @throws {GatewayError} `protocol` when the response names no order.
 */
export function rechargeFromResponse(data: unknown, paidAmount: number): GatewayRechargeOrder {
  if (!record(data) || typeof data.order_id !== 'string' || data.order_id.trim() === '') {
    throw new GatewayError('protocol', 'gateway response carries no recharge order')
  }
  const amount = (value: unknown): number | undefined =>
    typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined
  const params: Record<string, string> = {}
  if (record(data.payment_params)) {
    for (const [key, value] of Object.entries(data.payment_params)) if (typeof value === 'string') params[key] = value
  }
  const credited = amount(data.credited_quota)
  const expected = amount(data.expected_quota)
  return {
    orderId: data.order_id,
    status: data.status === 'success' || data.status === 'failed' ? data.status : 'pending',
    paidAmount: amount(data.paid_amount) ?? paidAmount,
    ...credited === undefined ? {} : { creditedQuota: credited },
    ...expected === undefined ? {} : { expectedQuota: expected },
    paymentProvider: typeof data.payment_provider === 'string' ? data.payment_provider : '',
    ...typeof data.payment_url === 'string' && data.payment_url !== '' ? { paymentUrl: data.payment_url } : {},
    paymentParams: params,
  }
}

/**
 * Sanitize a gateway order for client presentation: QR image data URLs only as PNG or JPEG, and payment URLs only over HTTP(S).
 * @param order - order as the gateway reported it.
 * @returns sanitized client order view.
 */
export function publicOrder(order: GatewayRechargeOrder): UrjarvisRechargeOrder {
  const { qr_image: qrImage, qr_code: qrCode } = order.paymentParams
  let paymentUrl: string | undefined
  const url = order.paymentUrl === undefined ? null : URL.parse(order.paymentUrl)
  if (url !== null && (url.protocol === 'https:' || url.protocol === 'http:') && url.username === '' && url.password === '') {
    if (order.paymentProvider === 'epay') {
      for (const [key, value] of Object.entries(order.paymentParams)) url.searchParams.set(key, value)
    }
    paymentUrl = url.href
  }
  return {
    orderId: order.orderId,
    status: order.status,
    paidAmount: order.paidAmount,
    ...order.creditedQuota === undefined ? {} : { creditedQuota: order.creditedQuota },
    ...order.expectedQuota === undefined ? {} : { expectedQuota: order.expectedQuota },
    ...paymentUrl === undefined ? {} : { paymentUrl },
    ...qrImage !== undefined && qrImage.length <= MAX_QR_IMAGE_LENGTH && QR_IMAGE.test(qrImage) ? { qrImage } : {},
    ...qrCode !== undefined && qrCode !== '' && qrCode.length <= 2048 ? { qrCode } : {},
  }
}

/** A session response that also reports a top-up order. */
export interface GatewayRechargeResult {
  readonly session: GatewaySession
  readonly order: GatewayRechargeOrder
}

/** Calls to one gateway deployment. */
export class AccountGateway {
  private readonly send: typeof fetch
  private readonly now: () => number

  /** @param options - gateway origin, deadline and transport. */
  constructor(private readonly options: GatewayOptions) {
    this.send = options.fetch ?? fetch
    this.now = options.now ?? Date.now
  }

  /** Gateway origin these calls go to. */
  get origin(): string {
    return this.options.origin
  }

  /**
   * Sign in with phone and password. The password goes to the gateway only and is never kept.
   * @param phone - 11-digit phone number.
   * @param password - account password.
   * @param signal - caller cancellation.
   * @returns the new session.
   */
  async login(phone: string, password: string, signal?: AbortSignal): Promise<GatewaySession> {
    const data = await this.request('POST', 'login', { phone: phone.trim(), password }, undefined, signal)
    return sessionFromResponse(data, this.now())
  }

  /**
   * Exchange an OAuth 2.0 + PKCE authorization code for a gateway session (`POST /api/urjarvis/oauth/exchange`).
   * Zero client secrets are stored in the open-source binary; the gateway owns provider client credentials.
   * @param exchange - provider, code, PKCE verifier, and loopback redirect URI.
   * @param signal - caller cancellation.
   * @returns the new session.
   */
  async exchangeOAuth(exchange: GatewayOAuthExchange, signal?: AbortSignal): Promise<GatewaySession> {
    const body = {
      provider: exchange.provider,
      code: exchange.code,
      code_verifier: exchange.codeVerifier,
      redirect_uri: exchange.redirectUri,
    }
    const data = await this.request('POST', 'oauth/exchange', body, undefined, signal)
    const session = sessionFromResponse(data, this.now())
    return session.authProvider === undefined ? { ...session, authProvider: exchange.provider } : session
  }

  /**
   * Create an account with an SMS code, which also signs in.
   * @param phone - 11-digit phone number.
   * @param smsCode - code from {@link sendSmsCode} with scene `register`.
   * @param password - new account password.
   * @param inviteCode - a friend's invite code; empty for none.
   * @param signal - caller cancellation.
   * @returns the new session.
   */
  async register(phone: string, smsCode: string, password: string, inviteCode = '', signal?: AbortSignal): Promise<GatewaySession> {
    const body = {
      phone: phone.trim(), sms_code: smsCode.trim(), password,
      ...inviteCode.trim() === '' ? {} : { personal_invite_code: inviteCode.trim().toUpperCase() },
    }
    const data = await this.request('POST', 'register', body, undefined, signal)
    return sessionFromResponse(data, this.now())
  }

  /**
   * Set a new password with an SMS code. It does not sign in.
   * @param phone - 11-digit phone number.
   * @param smsCode - code from {@link sendSmsCode} with scene `reset_password`.
   * @param newPassword - the new password.
   * @param signal - caller cancellation.
   */
  async resetPassword(phone: string, smsCode: string, newPassword: string, signal?: AbortSignal): Promise<void> {
    await this.request('POST', 'password/reset', { phone: phone.trim(), sms_code: smsCode.trim(), new_password: newPassword }, undefined, signal)
  }

  /**
   * Change the password of an account, which needs its old password and an SMS code.
   * @param change - account, passwords and code.
   * @param signal - caller cancellation.
   * @returns a fresh session for the account.
   */
  async changePassword(change: GatewayPasswordChange, signal?: AbortSignal): Promise<GatewaySession> {
    const body = {
      ...change.userId === '' ? {} : { user_id: change.userId },
      phone: change.phone.trim(), password: change.oldPassword, sms_code: change.smsCode.trim(), new_password: change.newPassword,
      account_kind: change.accountKind, plan: change.plan,
    }
    const data = await this.request('POST', 'password/change', body, undefined, signal)
    return sessionFromResponse(data, this.now())
  }

  /**
   * Join an enterprise with an invitation code its administrator issued.
   * @param token - current session token.
   * @param code - the invitation code.
   * @param signal - caller cancellation.
   * @returns the membership the account now has.
   */
  async redeemInvitation(token: string, code: string, signal?: AbortSignal): Promise<UrjarvisEnterprise> {
    const data = await this.request('POST', 'membership/redeem', { code: code.trim() }, token, signal, true)
    const enterprise = readEnterprise(record(data) ? data.enterprise_context : undefined)
    if (enterprise === undefined) throw new GatewayError('protocol', 'gateway redeem response names no enterprise')
    return enterprise
  }

  /**
   * Ask the gateway to text a code to `phone`.
   * @param phone - 11-digit phone number.
   * @param scene - what the code is for.
   * @param signal - caller cancellation.
   */
  async sendSmsCode(phone: string, scene: UrjarvisSmsScene, signal?: AbortSignal): Promise<void> {
    await this.request('POST', 'sms/send', { phone: phone.trim(), scene }, undefined, signal)
  }

  /**
   * Read the account with a live session; the gateway answers with a fresh session token.
   * @param token - current session token.
   * @param signal - caller cancellation.
   * @returns the renewed session.
   */
  async status(token: string, signal?: AbortSignal): Promise<GatewaySession> {
    const data = await this.request('POST', 'status', {}, token, signal)
    return sessionFromResponse(data, this.now())
  }

  /**
   * Create a top-up order in yuan. Identity and plan come from the session, as the gateway requires.
   * @param token - current session token.
   * @param paidAmount - whole yuan.
   * @param clientNonce - distinguishes this order from a repeated click.
   * @param signal - caller cancellation.
   * @returns the renewed session and the order.
   */
  async recharge(token: string, paidAmount: number, clientNonce: string, signal?: AbortSignal): Promise<GatewayRechargeResult> {
    const body = { paid_amount: paidAmount, paid_currency: 'CNY', client_nonce: clientNonce, timestamp: Math.floor(this.now() / 1000) }
    const data = await this.request('POST', 'recharge', body, token, signal)
    return { session: sessionFromResponse(data, this.now()), order: rechargeFromResponse(data, paidAmount) }
  }

  /**
   * Check a top-up order this session created; the gateway settles an Alipay payment it finds paid.
   * @param token - current session token.
   * @param orderId - order from {@link recharge}.
   * @param signal - caller cancellation.
   * @returns the renewed session and the order.
   */
  async rechargeStatus(token: string, orderId: string, signal?: AbortSignal): Promise<GatewayRechargeResult> {
    const data = await this.request('POST', 'recharge/status', { order_id: orderId, timestamp: Math.floor(this.now() / 1000) }, token, signal)
    return { session: sessionFromResponse(data, this.now()), order: rechargeFromResponse(data, 0) }
  }

  /**
   * Read the URJARVIS model catalog the account may use.
   * @param token - current session token.
   * @param signal - caller cancellation.
   * @returns `data` of the catalog response, unparsed.
   */
  modelCatalog(token: string, signal?: AbortSignal): Promise<unknown> {
    return this.request('GET', 'model-catalog', undefined, token, signal)
  }

  /**
   * One call to `/api/urjarvis/<path>`.
   * @param coded - whether HTTP 403/409/429 carry `{success: false, error_code}`.
   */
  private async request(
    method: 'GET' | 'POST', path: string, body: unknown, token: string | undefined, signal?: AbortSignal, coded = false,
  ): Promise<unknown> {
    const deadline = AbortSignal.timeout(this.options.timeoutMs)
    const combined = signal === undefined ? deadline : AbortSignal.any([signal, deadline])
    let response: Response
    try {
      response = await this.send(new URL(`/api/urjarvis/${path}`, this.options.origin).href, {
        method,
        redirect: 'error',
        signal: combined,
        headers: {
          accept: 'application/json',
          ...body === undefined ? {} : { 'content-type': 'application/json' },
          ...token === undefined ? {} : { authorization: `Bearer ${token}` },
        },
        ...body === undefined ? {} : { body: JSON.stringify(body) },
      })
    } catch (error) {
      if (signal?.aborted === true) throw error
      throw new GatewayError('network', `gateway ${path} request failed`, { cause: error })
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(await readTextBounded(response, MAX_RESPONSE_BYTES))
    } catch (error) {
      if (signal?.aborted === true) throw error
      if (error instanceof ResponseTooLarge) {
        throw new GatewayError('protocol', `gateway ${path}: response exceeds ${MAX_RESPONSE_BYTES} bytes`, { cause: error })
      }
      if (deadline.aborted) throw new GatewayError('network', `gateway ${path}: response timed out`, { cause: error })
      if (response.status === 401 || response.status === 403) throw new GatewayError('unauthorized', `gateway ${path}: HTTP ${response.status}`)
      if (response.status === 429 || response.status >= 500) {
        throw new GatewayError('busy', `gateway ${path}: HTTP ${response.status}`, { cause: error, status: response.status })
      }
      throw new GatewayError('protocol', `gateway ${path}: HTTP ${response.status} without JSON`, { cause: error })
    }
    if (coded && record(parsed) && parsed.success === false && typeof parsed.error_code === 'string' && parsed.error_code !== '') {
      if (response.status === 429) throw new GatewayError('busy', parsed.error_code, { status: 429 })
      if (response.status !== 401 && response.status < 500) throw new GatewayError('rejected', parsed.error_code, { status: response.status })
    }
    if (response.status === 401 || response.status === 403) {
      throw new GatewayError('unauthorized', failureMessage(parsed) ?? `gateway ${path}: HTTP ${response.status}`)
    }
    if (response.status === 429 || response.status >= 500) {
      throw new GatewayError('busy', failureMessage(parsed) ?? `gateway ${path}: HTTP ${response.status}`, { status: response.status })
    }
    if (!record(parsed) || typeof parsed.success !== 'boolean') {
      throw new GatewayError('protocol', `gateway ${path}: HTTP ${response.status} with an unknown body`)
    }
    if (!parsed.success) {
      throw new GatewayError('rejected', failureMessage(parsed) ?? `gateway ${path} refused the request`)
    }
    return parsed.data
  }
}
