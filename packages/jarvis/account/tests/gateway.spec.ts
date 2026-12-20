/** Reading the gateway's account responses and refusals. */
import { describe, expect, it } from 'vitest'
import { AccountGateway, GatewayError, maskPhone, rechargeFromResponse, sessionFromResponse, validPassword, validPhone } from '../src/gateway.ts'

const response = (status: number, body: unknown) => () => Promise.resolve(new Response(typeof body === 'string' ? body : JSON.stringify(body), { status }))

describe('gateway client', () => {
  it('rebases the session expiry on the local clock', () => {
    const session = sessionFromResponse({
      session_token: 'urj_session_v2_7_1700003600_sig', session_expires_at: 1_700_003_600, effective_at: 1_700_000_000,
      user_id: 'urj_1', phone: '13800001234', plan: 'plus', quota_remaining: 12_345, account_kind: 'personal',
      personal_invite_code: ' mfrggzdfmz ', personal_invite_redeemed_count: 4,
    }, 5_000)
    expect(session).toEqual({
      token: 'urj_session_v2_7_1700003600_sig', expiresAt: 5_000 + 3_600_000, userId: 'urj_1', phone: '138****1234',
      authProvider: 'phone', plan: 'plus', quotaRemaining: 12_345, accountKind: 'personal', inviteCode: 'MFRGGZDFMZ', invitedCount: 4,
    })
  })

  it('reads Global OAuth session fields without requiring a phone number', () => {
    const session = sessionFromResponse({
      session_token: 'urj_session_v2_8_1700003600_sig', session_expires_at: 1_700_003_600, effective_at: 1_700_000_000,
      user_id: 'urj_google_1', email: 'alice@example.com', display_name: 'Alice', auth_provider: 'google', quota_remaining: 0,
    }, 1_000)
    expect(session).toMatchObject({
      userId: 'urj_google_1', phone: '', email: 'alice@example.com', displayName: 'Alice', authProvider: 'google', quotaRemaining: 0,
    })
  })

  it('drops an invite code that is not letters and digits, and a count that is not a whole number', () => {
    const session = sessionFromResponse({
      session_token: 'urj_session_v2_7_1700003600_sig', session_expires_at: 1_700_003_600, effective_at: 1_700_000_000,
      personal_invite_code: '<b>X</b>', personal_invite_redeemed_count: -2,
    }, 0)
    expect(session).toMatchObject({ inviteCode: '', invitedCount: 0 })
  })

  it('rejects a response without a session token or a usable lifetime', () => {
    expect(() => sessionFromResponse({ session_token: 'sk-abc', session_expires_at: 2, effective_at: 1 }, 0)).toThrow(GatewayError)
    expect(() => sessionFromResponse({ session_token: 'urj_session_v2_1_2_s', session_expires_at: 1, effective_at: 1 }, 0)).toThrow(GatewayError)
    expect(() => sessionFromResponse({ session_token: 'urj_session_v2_1_2_s', session_expires_at: 99 * 86_400, effective_at: 1 }, 0)).toThrow(GatewayError)
  })

  it('keeps the gateway text of a refusal, and names a refused session unauthorized', async () => {
    const refused = new AccountGateway({ origin: 'https://wukonai.cn', timeoutMs: 1000, fetch: response(200, { success: false, message: '密码长度需为 8-32 位' }) })
    await expect(refused.login('13800001234', 'whatever-1')).rejects.toMatchObject({ code: 'rejected', message: '密码长度需为 8-32 位' })
    const expired = new AccountGateway({ origin: 'https://wukonai.cn', timeoutMs: 1000, fetch: response(401, { error: { message: '无效的令牌', type: 'new_api_error' } }) })
    await expect(expired.status('urj_session_v2_1_2_s')).rejects.toMatchObject({ code: 'unauthorized' })
    const html = new AccountGateway({ origin: 'https://wukonai.cn', timeoutMs: 1000, fetch: response(200, '<html>maintenance</html>') })
    await expect(html.status('urj_session_v2_1_2_s')).rejects.toMatchObject({ code: 'protocol' })
    // Rate limits and server faults are transient: renewal keeps the session. The gateway's limiter answers 429 with no body.
    const limited = new AccountGateway({ origin: 'https://wukonai.cn', timeoutMs: 1000, fetch: response(429, '') })
    await expect(limited.status('urj_session_v2_1_2_s')).rejects.toMatchObject({ code: 'busy', status: 429 })
    const down502 = new AccountGateway({ origin: 'https://wukonai.cn', timeoutMs: 1000, fetch: response(502, '<html>bad gateway</html>') })
    await expect(down502.status('urj_session_v2_1_2_s')).rejects.toMatchObject({ code: 'busy', status: 502 })
    const down = new AccountGateway({ origin: 'https://wukonai.cn', timeoutMs: 1000, fetch: () => Promise.reject(new TypeError('fetch failed')) })
    await expect(down.status('urj_session_v2_1_2_s')).rejects.toMatchObject({ code: 'network' })
  })

  it('reads an unknown order status as pending and refuses a response without an order', () => {
    expect(rechargeFromResponse({ order_id: 'urj_order_1', status: 'refunded', paid_amount: 10 }, 99))
      .toMatchObject({ orderId: 'urj_order_1', status: 'pending', paidAmount: 10, paymentParams: {} })
    expect(rechargeFromResponse({ order_id: 'urj_order_1', credited_quota: -5 }, 20)).not.toHaveProperty('creditedQuota')
    expect(rechargeFromResponse({ order_id: 'urj_order_1' }, 20).paidAmount).toBe(20)
    expect(() => rechargeFromResponse({ status: 'success' }, 20)).toThrow(GatewayError)
  })

  it('sends the session as a bearer token to /api/urjarvis on the configured origin only', async () => {
    const seen: Array<{ url: string; init: RequestInit | undefined }> = []
    const gateway = new AccountGateway({
      origin: 'https://wukonai.cn', timeoutMs: 1000,
      fetch: (input, init) => { seen.push({ url: typeof input === 'string' ? input : input instanceof URL ? input.href : input.url, init }); return Promise.resolve(new Response(JSON.stringify({ success: true, data: { schema_version: '1.0.0' } }))) },
    })
    await gateway.modelCatalog('urj_session_v2_1_2_s')
    expect(seen[0]?.url).toBe('https://wukonai.cn/api/urjarvis/model-catalog')
    expect(seen[0]?.init).toMatchObject({ method: 'GET', redirect: 'error', headers: { authorization: 'Bearer urj_session_v2_1_2_s' } })
  })

  it('classifies a response-body timeout as network and an oversized response body as protocol', async () => {
    const abortable = (_input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const signal = init?.signal
      return Promise.resolve(new Response(new ReadableStream<Uint8Array>({
        start(controller) {
          signal?.addEventListener('abort', () => {
            controller.error(new DOMException('This operation was aborted', 'AbortError'))
          }, { once: true })
        },
      }), { status: 200 }))
    }
    const slow = new AccountGateway({ origin: 'https://wukonai.cn', timeoutMs: 20, fetch: abortable })
    await expect(slow.status('urj_session_v2_1_2_s')).rejects.toMatchObject({ code: 'network' })

    const oversized = new AccountGateway({
      origin: 'https://wukonai.cn', timeoutMs: 1000,
      fetch: () => Promise.resolve(new Response(JSON.stringify({ success: true, data: { pad: 'x'.repeat(1024 * 1024 + 1) } }), { status: 200 })),
    })
    await expect(oversized.status('urj_session_v2_1_2_s')).rejects.toMatchObject({ code: 'protocol' })
  })

  it('applies the gateway form rules', () => {
    expect(validPhone('13800001234')).toBe(true)
    expect(validPhone('23800001234')).toBe(false)
    expect(validPhone('1380000123')).toBe(false)
    expect(validPassword('12345678')).toBe(true)
    expect(validPassword(' 1234567 ')).toBe(false)
    expect(validPassword('x'.repeat(33))).toBe(false)
    expect(maskPhone('13800001234')).toBe('138****1234')
    expect(maskPhone('12345')).toBe('***')
    expect(maskPhone('')).toBe('')
  })
})
