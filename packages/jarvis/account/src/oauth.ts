/**
 * Local loopback OAuth 2.0 + PKCE (`S256`, RFC 7636 / RFC 8252) callback listener for Global accounts (`wukonai.com`).
 * The open-source client holds zero OAuth client secrets: it binds an ephemeral `127.0.0.1` port, opens
 * `${origin}/api/urjarvis/oauth/start`, validates `state`, and forwards `{ provider, code, codeVerifier, redirectUri }`
 * to the gateway's `/api/urjarvis/oauth/exchange` endpoint.
 */
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import type { GatewayOAuthExchange } from './gateway.ts'
import type { UrjarvisOAuthProvider } from './types.ts'

/** Cryptographic PKCE verifier/challenge and CSRF state for one authorization attempt. */
export interface PkceAuthorizationParams {
  /** Base64url random state token (43 characters). */
  readonly state: string
  /** Base64url RFC 7636 PKCE code verifier (43 characters). */
  readonly codeVerifier: string
  /** Base64url SHA-256 digest of {@link codeVerifier}. */
  readonly codeChallenge: string
}

/** Running loopback OAuth listener handle. */
export interface RunningOAuthLoopback {
  /** Selected OAuth identity provider. */
  readonly provider: UrjarvisOAuthProvider
  /** Gateway `/api/urjarvis/oauth/start` URL to open in the system browser. */
  readonly authorizeUrl: string
  /** Bound loopback callback URL (`http://127.0.0.1:<port>/auth/callback`). */
  readonly redirectUri: string
  /** Expected OAuth state parameter. */
  readonly state: string
  /** Close the loopback HTTP server and cancel the timeout immediately. */
  cancel(): void
}

/** Options for starting one loopback OAuth callback flow. */
export interface StartOAuthLoopbackOptions {
  /** Global gateway origin (`https://wukonai.com`). */
  readonly origin: string
  /** Identity provider (`google`, `microsoft`, or `apple`). */
  readonly provider: UrjarvisOAuthProvider
  /** Maximum milliseconds to keep the loopback listener open waiting for browser completion. */
  readonly timeoutMs: number
  /** Invoked when a valid authorization code arrives; rejects if code exchange fails. */
  readonly onExchange: (exchange: GatewayOAuthExchange) => Promise<void>
  /** Invoked when the browser returns an OAuth error or the flow times out. */
  readonly onError: (reason: string) => void
}

/**
 * Generate a fresh RFC 7636 PKCE (`S256`) verifier/challenge pair and CSRF state.
 * @returns random `state`, `codeVerifier`, and `codeChallenge`.
 */
export function createPkceParams(): PkceAuthorizationParams {
  const state = randomBytes(32).toString('base64url')
  const codeVerifier = randomBytes(32).toString('base64url')
  const codeChallenge = createHash('sha256').update(codeVerifier, 'ascii').digest('base64url')
  return { state, codeVerifier, codeChallenge }
}

function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/gu, (ch) => {
    switch (ch) {
      case '&': return '&amp;'
      case '<': return '&lt;'
      case '>': return '&gt;'
      case '"': return '&quot;'
      default: return '&#39;'
    }
  })
}

function writeHtml(response: ServerResponse, status: number, heading: string, detail: string): void {
  const body = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(heading)} — URJARVIS</title><style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#fafafa;color:#111113;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif}main{max-width:440px;padding:28px 32px;background:#fff;border:1px solid #e3e3e7;border-radius:12px;text-align:center}h1{margin:0 0 10px;font-size:18px}p{margin:0;color:#55555e;font-size:14px;line-height:1.6}</style></head><body><main><h1>${escapeHtml(heading)}</h1><p>${escapeHtml(detail)}</p></main></body></html>`
  response.writeHead(status, {
    'content-type': 'text/html; charset=utf-8',
    'cache-control': 'no-store',
    'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'",
    connection: 'close',
  })
  response.end(body)
}

function statesMatch(actual: string, expected: string): boolean {
  const left = Buffer.from(actual, 'utf8')
  const right = Buffer.from(expected, 'utf8')
  return left.length === right.length && timingSafeEqual(left, right)
}

/**
 * Bind an ephemeral `127.0.0.1` HTTP server on `/auth/callback` and construct the gateway OAuth start URL.
 * @param options - gateway origin, provider, timeout, and completion callbacks.
 * @returns running loopback handle with the `authorizeUrl`.
 */
export async function startOAuthLoopback(options: StartOAuthLoopbackOptions): Promise<RunningOAuthLoopback> {
  const pkce = createPkceParams()
  let settled = false
  let redirectUri = ''

  const server = createServer((request: IncomingMessage, response: ServerResponse) => {
    const parsed = new URL(request.url ?? '/', 'http://127.0.0.1')
    if (request.method !== 'GET' || parsed.pathname !== '/auth/callback') {
      writeHtml(response, 404, 'Not found', 'Return to URJARVIS to start sign-in again.')
      return
    }
    if (settled) {
      writeHtml(response, 400, 'Sign-in already completed', 'You can close this browser tab and return to URJARVIS.')
      return
    }
    const incomingState = parsed.searchParams.get('state') ?? ''
    if (!statesMatch(incomingState, pkce.state)) {
      // A mismatched state rejects only this callback request; another local process can send
      // stray callbacks to the loopback port, so the listener keeps waiting for the valid one.
      writeHtml(response, 400, 'Sign-in verification failed', 'The authorization state did not match. Return to URJARVIS and try again.')
      return
    }
    const oauthError = parsed.searchParams.get('error')
    if (oauthError !== null && oauthError.trim() !== '') {
      settled = true
      cancel()
      const description = parsed.searchParams.get('error_description')?.trim()
      options.onError(description !== undefined && description !== '' ? description : oauthError.trim())
      writeHtml(response, 400, 'Sign-in was not completed', 'Authorization was cancelled or refused. Return to URJARVIS to try again.')
      return
    }
    const code = parsed.searchParams.get('code')?.trim() ?? ''
    if (code === '') {
      settled = true
      cancel()
      options.onError('oauth_missing_code')
      writeHtml(response, 400, 'Missing authorization code', 'The callback contained no authorization code. Return to URJARVIS and try again.')
      return
    }

    settled = true
    clearTimeout(timer)
    void (async () => {
      try {
        await options.onExchange({
          provider: options.provider,
          code,
          codeVerifier: pkce.codeVerifier,
          redirectUri,
        })
        writeHtml(response, 200, 'Signed in to URJARVIS', 'Authentication succeeded. You may close this browser window and return to URJARVIS.')
      } catch {
        writeHtml(response, 400, 'Sign-in could not be completed', 'The gateway rejected or could not complete the sign-in. Check URJARVIS for details.')
      } finally {
        server.close()
      }
    })()
  })

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject)
      resolve()
    })
  })

  const address = server.address() as AddressInfo
  redirectUri = `http://127.0.0.1:${address.port}/auth/callback`
  const startUrl = new URL('/api/urjarvis/oauth/start', options.origin)
  startUrl.searchParams.set('provider', options.provider)
  startUrl.searchParams.set('redirect_uri', redirectUri)
  startUrl.searchParams.set('state', pkce.state)
  startUrl.searchParams.set('code_challenge', pkce.codeChallenge)
  startUrl.searchParams.set('code_challenge_method', 'S256')
  startUrl.searchParams.set('client', 'urjarvis-desktop')

  const cancel = (): void => {
    clearTimeout(timer)
    server.close()
  }

  const timer = setTimeout(() => {
    if (settled) return
    settled = true
    server.close()
    options.onError('oauth_timeout')
  }, options.timeoutMs)
  timer.unref()

  return {
    provider: options.provider,
    authorizeUrl: startUrl.href,
    redirectUri,
    state: pkce.state,
    cancel,
  }
}
