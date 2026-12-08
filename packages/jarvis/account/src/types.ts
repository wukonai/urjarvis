/** Account values the Host shares with the interface. The session token never leaves the Host. */

/** Cloud region served by an account gateway deployment. */
export type UrjarvisRegion = 'cn' | 'global'

/** OAuth 2.0 identity providers supported by the Global account gateway (`wukonai.com`). */
export type UrjarvisOAuthProvider = 'google' | 'microsoft' | 'apple'

/** An in-flight browser OAuth sign-in waiting for the local loopback callback. */
export interface UrjarvisOAuthPending {
  /** Selected OAuth identity provider. */
  readonly provider: UrjarvisOAuthProvider
  /** Gateway authorization URL opened in the system browser. */
  readonly authorizeUrl: string
}

/** Failure from the most recent browser OAuth callback or code exchange. */
export interface UrjarvisOAuthError {
  /** Categorized failure code. */
  readonly code: UrjarvisAccountFailureCode
  /** Diagnostic or gateway refusal text. */
  readonly message: string
}

/** One account state as the interface sees it. */
export interface UrjarvisAccountView {
  /** Whether a session is stored. */
  readonly status: 'signed-out' | 'signed-in'
  /** Active cloud region (`cn` for `wukonai.cn`, `global` for `wukonai.com`). */
  readonly region: UrjarvisRegion
  /** Gateway origin the active region or signed-in session belongs to. */
  readonly origin: string
  /** Web billing URL for Global prepaid credit top-ups (`https://wukonai.com/billing`). */
  readonly globalBillingUrl: string
  /** Masked phone number, such as `138****0000`; present for phone-authenticated accounts. */
  readonly phone?: string
  /** Account email address, such as `alice@example.com`; present for OAuth-authenticated accounts. */
  readonly email?: string
  /** Account display name when reported by the OAuth identity provider. */
  readonly displayName?: string
  /** Authentication method that established the session. */
  readonly authProvider?: UrjarvisOAuthProvider | 'phone'
  /** Plan id from the gateway (`free`, `plus`, `pro` or `max`); absent when signed out. */
  readonly plan?: string
  /** Remaining token quota as the gateway last reported it; absent when signed out. */
  readonly quotaRemaining?: number
  /** `personal`, `enterprise_admin` or `enterprise_member`; absent when signed out. */
  readonly accountKind?: string
  /** The account's invite code for friends; absent when signed out or when the gateway sent none. */
  readonly inviteCode?: string
  /** How many people registered with the invite code; absent when signed out. */
  readonly invitedCount?: number
  /** The enterprise the account is an active member of; absent when it is in none, or signed out. */
  readonly enterprise?: UrjarvisEnterprise
  /** Present while waiting for the system browser to complete an OAuth callback. */
  readonly oauthPending?: UrjarvisOAuthPending
  /** Present when an asynchronous browser OAuth callback failed. */
  readonly oauthError?: UrjarvisOAuthError
}

/** An enterprise membership, as the gateway's `enterprise_context` reports it. */
export interface UrjarvisEnterprise {
  /** Enterprise name. */
  readonly name: string
  /** `super_admin`, `dept_admin` or `member`; another value is shown as a member. */
  readonly role: string
  /** Department name, when the membership has one. */
  readonly department?: string
}

/** Why an account operation did not complete. */
export type UrjarvisAccountFailureCode =
  /** The form values fail the gateway's rules (phone, password length, SMS code, OAuth provider). */
  | 'invalid-input'
  /** The gateway answered and refused, for example a wrong password, SMS code, or denied OAuth grant. */
  | 'rejected'
  /** The gateway could not be reached or did not answer in time. */
  | 'network'
  /** The gateway is limiting requests (`message` is `rate`) or failing (`message` is `server`); try again later. */
  | 'busy'
  /** The gateway answered with something this client cannot read. */
  | 'protocol'
  /** The session could not be stored or read, or the local OAuth callback listener failed. */
  | 'storage'
  /** The operation needs a signed-in account, and none is (any more). */
  | 'signed-out'

/** The result of an operation that changes the account state. */
export type UrjarvisAccountOutcome =
  | { readonly ok: true; readonly view: UrjarvisAccountView }
  | { readonly ok: false; readonly code: UrjarvisAccountFailureCode; readonly message: string }

/** The result of starting a browser OAuth 2.0 + PKCE sign-in flow. */
export type UrjarvisOAuthStartOutcome =
  | { readonly ok: true; readonly authorizeUrl: string; readonly view: UrjarvisAccountView }
  | { readonly ok: false; readonly code: UrjarvisAccountFailureCode; readonly message: string }

/** The result of an operation that leaves the account state alone. */
export type UrjarvisActionOutcome =
  | { readonly ok: true }
  | { readonly ok: false; readonly code: UrjarvisAccountFailureCode; readonly message: string }

/** What an SMS code is for. */
export type UrjarvisSmsScene = 'register' | 'reset_password' | 'password_change'

/** A top-up order as the interface sees it. */
export interface UrjarvisRechargeOrder {
  /** Gateway order id, such as `urj_order_…`. */
  readonly orderId: string
  /** `pending` until the payment is confirmed, `success` once the quota is credited, `failed` when it will not be. */
  readonly status: 'pending' | 'success' | 'failed'
  /** Amount to pay or paid, in yuan. */
  readonly paidAmount: number
  /** Tokens credited, once paid. */
  readonly creditedQuota?: number
  /** Tokens the order credits once paid. */
  readonly expectedQuota?: number
  /** Payment page for the system browser (`http:` or `https:`). */
  readonly paymentUrl?: string
  /** QR code to scan with the payment app, as a `data:image/png` or `data:image/jpeg` URL. */
  readonly qrImage?: string
  /** QR code content, for when the gateway sent no image. */
  readonly qrCode?: string
}

/** The result of creating or checking a top-up order. */
export type UrjarvisRechargeOutcome =
  | { readonly ok: true; readonly order: UrjarvisRechargeOrder; readonly view: UrjarvisAccountView }
  | { readonly ok: false; readonly code: UrjarvisAccountFailureCode; readonly message: string }
