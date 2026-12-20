/** The URJARVIS dual-region account service against loopback gateways. */
import { createHash } from 'node:crypto'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { credentialKey } from '@deepseek-ai/dsh-credentials'
import { LocalCredentialProvider } from '@deepseek-ai/dsh-credentials-local'
import { afterEach, describe, expect, it } from 'vitest'
import { gatewayOrigin, publicOrder, resolveEdition } from '../src/gateway.ts'
import { UrjarvisAccount, type Config } from '../src/index.ts'
import type { UrjarvisAccountView } from '../src/types.ts'
import { INVITE, PASSWORD, PHONE, QR_PNG, TOKENS_PER_YUAN, startFakeGateway, type FakeGateway } from './fake-gateway.ts'

const cleanups: Array<() => Promise<void>> = []

/**
 * A string matcher, typed as the value it stands in for.
 * @param pattern - what the string must match.
 * @returns the asymmetric matcher.
 */
function matching(pattern: RegExp): unknown {
  return expect.stringMatching(pattern)
}
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup() })

async function bench(config: Partial<Config> = {}, gateway?: FakeGateway) {
  const fake = gateway ?? await startFakeGateway()
  if (gateway === undefined) cleanups.push(() => fake.close())
  const home = await mkdtemp(join(tmpdir(), 'urjarvis-account-'))
  cleanups.push(() => rm(home, { recursive: true, force: true }))
  const ctx = new Context()
  const credentials = ctx.plugin(LocalCredentialProvider, { path: join(home, 'credentials.yaml'), watch: false })
  await credentials
  const events: string[] = []
  ctx.on('urjarvis-account/signed-in', () => { events.push('signed-in') })
  ctx.on('urjarvis-account/signed-out', () => { events.push('signed-out') })
  const account = ctx.plugin(UrjarvisAccount, { origin: fake.origin, allowLoopbackHttp: true, region: 'cn', ...config })
  await account
  cleanups.push(async () => { await account.dispose(); await credentials.dispose() })
  return { ctx, fake, home, events, service: ctx.urjarvisAccount }
}

describe('URJARVIS account', () => {
  it('signs in with phone and password and keeps only the session', async () => {
    const { fake, home, events, service } = await bench()
    expect(await service.getState()).toEqual({
      status: 'signed-out',
      region: 'cn',
      origin: fake.origin,
      globalBillingUrl: '',
    })

    const outcome = await service.signIn(PHONE, PASSWORD)
    expect(outcome).toEqual({
      ok: true,
      view: {
        status: 'signed-in',
        region: 'cn',
        origin: fake.origin,
        globalBillingUrl: '',
        phone: '138****1234',
        authProvider: 'phone',
        plan: 'free',
        quotaRemaining: 5_000_000,
        accountKind: 'personal',
        inviteCode: INVITE,
        invitedCount: 0,
      },
    })
    expect(events).toEqual(['signed-in'])
    expect(fake.requests[0]).toMatchObject({ method: 'POST', path: '/api/urjarvis/login', authorization: undefined, body: { phone: PHONE, password: PASSWORD } })

    const stored = await readFile(join(home, 'credentials.yaml'), 'utf8')
    expect(stored).toContain('urj_session_v2_1_')
    expect(stored).not.toContain(PASSWORD)
    expect(stored).not.toContain(PHONE)

    const credential = await service.requestCredential()
    expect(credential?.headers).toEqual({ authorization: matching(/^Bearer urj_session_v2_1_/u) })
    expect(credential?.revoked.aborted).toBe(false)
  })

  it("shows the gateway's refusal and stays signed out", async () => {
    const { fake, service } = await bench()
    expect(await service.signIn(PHONE, 'wrong-password')).toEqual({ ok: false, code: 'rejected', message: '手机号或密码错误' })
    expect((await service.getState()).status).toBe('signed-out')
    expect(await service.requestCredential()).toBeUndefined()
    expect(fake.requests).toHaveLength(1)
  })

  it("registers with a friend's invite code, and shows the account's own code", async () => {
    const { fake, service } = await bench()
    expect(await service.register(PHONE, '246810', PASSWORD, 'ab-cd')).toMatchObject({ ok: false, code: 'invalid-input', message: 'invite' })
    fake.invited = 3
    expect(await service.register(PHONE, '246810', PASSWORD, ' fgh2345abc ')).toMatchObject({ ok: true, view: { inviteCode: INVITE, invitedCount: 3 } })
    expect(fake.requests.at(-1)?.body).toMatchObject({ personal_invite_code: 'FGH2345ABC' })
    await service.signOut()
    await service.register(PHONE, '246810', PASSWORD)
    expect(fake.requests.at(-1)?.body).not.toHaveProperty('personal_invite_code')
  })

  it('checks the form against the gateway rules before sending anything', async () => {
    const { fake, service } = await bench()
    expect(await service.signIn('1380000', PASSWORD)).toMatchObject({ ok: false, code: 'invalid-input', message: 'phone' })
    expect(await service.signIn(PHONE, 'short')).toMatchObject({ ok: false, code: 'invalid-input', message: 'password' })
    expect(await service.register(PHONE, ' ', PASSWORD)).toMatchObject({ ok: false, code: 'invalid-input', message: 'sms' })
    expect(await service.sendSmsCode('2380000123', 'register')).toMatchObject({ ok: false, code: 'invalid-input' })
    expect(fake.requests).toEqual([])
  })

  it('registers with an SMS code, which signs in, and resets a password without signing in', async () => {
    const { fake, service } = await bench()
    expect(await service.sendSmsCode(PHONE, 'register')).toEqual({ ok: true })
    expect(fake.requests.at(-1)).toMatchObject({ path: '/api/urjarvis/sms/send', body: { phone: PHONE, scene: 'register' } })
    expect(await service.register(PHONE, '000000', PASSWORD)).toEqual({ ok: false, code: 'rejected', message: '验证码错误或已过期' })
    expect((await service.register(PHONE, '246810', PASSWORD)).ok).toBe(true)
    expect(fake.requests.at(-1)).toMatchObject({ path: '/api/urjarvis/register', body: { phone: PHONE, sms_code: '246810', password: PASSWORD } })
    await service.signOut()

    expect(await service.resetPassword(PHONE, '246810', 'new-password-2')).toEqual({ ok: true })
    expect(fake.requests.at(-1)).toMatchObject({ path: '/api/urjarvis/password/reset', body: { phone: PHONE, sms_code: '246810', new_password: 'new-password-2' } })
    expect((await service.getState()).status).toBe('signed-out')
  })

  it('renews a session that is about to expire through POST /status before handing it out', async () => {
    // Renewing whenever less than an hour remains makes every request renew.
    const { fake, service } = await bench({ renewBeforeMs: 3_600_000 })
    await service.signIn(PHONE, PASSWORD)
    const first = [...fake.live][0]!
    const credential = await service.requestCredential()
    const status = fake.requests.find(request => request.path === '/api/urjarvis/status')
    expect(status?.authorization).toBe(`Bearer ${first}`)
    expect(credential?.headers.authorization).not.toBe(`Bearer ${first}`)
    expect(credential?.headers.authorization).toMatch(/^Bearer urj_session_v2_\d+_/u)
  })

  it('signs out when the gateway rejects the session, ending requests that carry it', async () => {
    const { fake, events, service } = await bench({ renewBeforeMs: 3_600_000 })
    await service.signIn(PHONE, PASSWORD)
    const credential = await service.requestCredential()
    fake.live.clear()
    expect(await service.requestCredential()).toBeUndefined()
    expect(credential?.revoked.aborted).toBe(true)
    expect((await service.getState()).status).toBe('signed-out')
    expect(events).toEqual(['signed-in', 'signed-out'])
  })

  it('keeps the session through a rate limit, and reports the account as busy', async () => {
    const { fake, events, service } = await bench({ renewBeforeMs: 3_600_000 })
    await service.signIn(PHONE, PASSWORD)
    fake.busy = true
    expect(await service.refresh()).toEqual({ ok: false, code: 'busy', message: 'rate' })
    expect(await service.recharge(100)).toMatchObject({ ok: false, code: 'busy' })
    // The session has not run out, so requests may still use it while renewal waits.
    expect(await service.requestCredential()).toBeDefined()
    expect((await service.getState()).status).toBe('signed-in')
    expect(events).toEqual(['signed-in'])
  })

  it('removes the session when a model request reports it rejected, but not a newer one', async () => {
    const { service } = await bench()
    await service.signIn(PHONE, PASSWORD)
    const stale = await service.requestCredential()
    await service.signIn(PHONE, PASSWORD)
    await stale?.reject()
    expect((await service.getState()).status).toBe('signed-in')
    const current = await service.requestCredential()
    await current?.reject()
    expect((await service.getState()).status).toBe('signed-out')
    expect(current?.revoked.aborted).toBe(true)
  })

  it('reads the model catalog with the session', async () => {
    const { fake, service } = await bench()
    expect(await service.modelCatalog()).toBeUndefined()
    await service.signIn(PHONE, PASSWORD)
    const catalog = await service.modelCatalog() as { default_model_id: string }
    expect(catalog.default_model_id).toBe('urj-pro')
    expect(fake.requests.at(-1)).toMatchObject({ method: 'GET', path: '/api/urjarvis/model-catalog', authorization: matching(/^Bearer urj_session_/u) })
  })

  it('streams the account state: the current state first, then each change', async () => {
    const { service } = await bench()
    const controller = new AbortController()
    const seen: UrjarvisAccountView['status'][] = []
    const following = (async () => {
      for await (const view of service.watch(controller.signal)) {
        seen.push(view.status)
        if (seen.length === 3) controller.abort()
      }
    })()
    await expect.poll(() => seen.length).toBe(1)
    await service.signIn(PHONE, PASSWORD)
    await expect.poll(() => seen.length).toBe(2)
    await service.signOut()
    await following
    expect(seen).toEqual(['signed-out', 'signed-in', 'signed-out'])
  })

  it('passes each sign-in request from a model route to followers, without replaying earlier ones', async () => {
    const { ctx, service } = await bench()
    ctx.emit('urjarvis-account/sign-in-required')
    const controller = new AbortController()
    const seen: number[] = []
    const following = (async () => {
      for await (const value of service.signInRequests(controller.signal)) {
        seen.push(value)
        if (seen.length === 2) controller.abort()
      }
    })()
    await new Promise(resolve => setTimeout(resolve, 10))
    ctx.emit('urjarvis-account/sign-in-required')
    await expect.poll(() => seen.length).toBe(1)
    ctx.emit('urjarvis-account/sign-in-required')
    await following
    expect(seen).toEqual([2, 3])
  })

  it('creates a top-up order with the session, and reports the quota once it is paid', async () => {
    const { fake, service } = await bench()
    await service.signIn(PHONE, PASSWORD)
    const created = await service.recharge(100)
    expect(created).toMatchObject({
      ok: true,
      order: { status: 'pending', paidAmount: 100, expectedQuota: 100 * TOKENS_PER_YUAN, qrImage: QR_PNG, qrCode: 'https://qr.alipay.com/fake-order' },
      view: { status: 'signed-in', quotaRemaining: 5_000_000 },
    })
    const request = fake.requests.at(-1)!
    expect(request).toMatchObject({ path: '/api/urjarvis/recharge', authorization: matching(/^Bearer urj_session_/u) })
    expect(request.body).toMatchObject({ paid_amount: 100, paid_currency: 'CNY', client_nonce: matching(/^recharge-/u) })
    // Identity comes from the session; the body carries no phone or password.
    expect(request.body).not.toHaveProperty('phone')
    expect(request.body).not.toHaveProperty('password')

    const orderId = created.ok ? created.order.orderId : ''
    expect(await service.rechargeStatus(orderId)).toMatchObject({ ok: true, order: { status: 'pending' } })
    fake.pay(orderId)
    expect(await service.rechargeStatus(orderId)).toMatchObject({
      ok: true, order: { status: 'success', creditedQuota: 100 * TOKENS_PER_YUAN }, view: { quotaRemaining: 10_000_000 },
    })
    expect(await service.getState()).toMatchObject({ quotaRemaining: 10_000_000 })
  })

  it('refuses top-ups outside 1-2000 whole yuan, bad order ids, and calls while signed out', async () => {
    const { fake, service } = await bench()
    expect(await service.recharge(100)).toMatchObject({ ok: false, code: 'signed-out' })
    await service.signIn(PHONE, PASSWORD)
    const before = fake.requests.length
    for (const amount of [0, -1, 2001, 1.5, Number.NaN]) expect(await service.recharge(amount)).toMatchObject({ ok: false, code: 'invalid-input', message: 'amount' })
    expect(await service.rechargeStatus('../admin')).toMatchObject({ ok: false, code: 'invalid-input', message: 'order' })
    expect(fake.requests.length).toBe(before)
    expect(await service.rechargeStatus('urj_order_missing')).toMatchObject({ ok: false, code: 'rejected', message: 'record not found' })
    // ¥1 is the smallest top-up.
    expect(await service.recharge(1)).toMatchObject({ ok: true, order: { paidAmount: 1 } })
  })

  it('signs out when the gateway rejects the session on a top-up', async () => {
    const { fake, service } = await bench()
    await service.signIn(PHONE, PASSWORD)
    fake.live.clear()
    expect(await service.recharge(100)).toMatchObject({ ok: false, code: 'signed-out' })
    expect((await service.getState()).status).toBe('signed-out')
  })

  it('opens an epay page with its signed fields, and drops payment data the interface must not load', async () => {
    const { fake, service } = await bench()
    fake.payment = 'epay'
    await service.signIn(PHONE, PASSWORD)
    const created = await service.recharge(50)
    expect(created.ok).toBe(true)
    const url = new URL(created.ok ? created.order.paymentUrl ?? '' : '')
    expect(url.origin + url.pathname).toBe('https://pay.example.test/submit.php')
    expect(Object.fromEntries(url.searchParams)).toMatchObject({ pid: '1001', type: 'alipay', money: '50.00', sign: 'f00d' })
    expect(created.ok && created.order.qrImage).toBeFalsy()

    const order = { orderId: 'urj_order_1', status: 'pending', paidAmount: 10, paymentProvider: 'alipay' } as const
    expect(publicOrder({ ...order, paymentUrl: 'javascript:alert(1)', paymentParams: { qr_image: 'data:image/svg+xml;base64,PHN2Zz4=' } }))
      .toEqual({ orderId: 'urj_order_1', status: 'pending', paidAmount: 10 })
    expect(publicOrder({ ...order, paymentUrl: 'https://user:pw@pay.example.test/', paymentParams: { qr_image: `${QR_PNG}"><script>` } }))
      .toEqual({ orderId: 'urj_order_1', status: 'pending', paidAmount: 10 })
  })

  it('keeps a stored session across restarts, and discards one from another gateway', async () => {
    const fake = await startFakeGateway()
    cleanups.push(() => fake.close())
    const home = await mkdtemp(join(tmpdir(), 'urjarvis-account-'))
    cleanups.push(() => rm(home, { recursive: true, force: true }))
    const run = async (origin: string) => {
      const ctx = new Context()
      const credentials = ctx.plugin(LocalCredentialProvider, { path: join(home, 'credentials.yaml'), watch: false })
      await credentials
      const account = ctx.plugin(UrjarvisAccount, { origin, allowLoopbackHttp: true, region: 'cn' })
      await account
      return { service: ctx.urjarvisAccount, ctx, stop: async () => { await account.dispose(); await credentials.dispose() } }
    }
    const first = await run(fake.origin)
    await first.service.signIn(PHONE, PASSWORD)
    await first.stop()

    const second = await run(fake.origin)
    expect((await second.service.getState()).status).toBe('signed-in')
    await second.stop()

    const elsewhere = await run('http://localhost:9')
    expect((await elsewhere.service.getState()).status).toBe('signed-out')
    expect((await elsewhere.ctx.credentials.describeRecord(credentialKey('urjarvis-account', 'default'))).configured).toBe(false)
    await elsewhere.stop()
  })

  it('completes Global OAuth 2.0 + PKCE over the loopback callback in the locked global edition', async () => {
    const globalGateway = await startFakeGateway()
    cleanups.push(() => globalGateway.close())
    const { events, service } = await bench({
      origin: '',
      globalOrigin: globalGateway.origin,
      region: 'global',
    }, globalGateway)

    expect(service.origin).toBe(globalGateway.origin)
    const started = await service.startOAuth('google')
    expect(started.ok).toBe(true)
    if (!started.ok) return
    const authUrl = new URL(started.authorizeUrl)
    expect(authUrl.origin + authUrl.pathname).toBe(`${globalGateway.origin}/api/urjarvis/oauth/start`)
    expect(authUrl.searchParams.get('provider')).toBe('google')
    expect(authUrl.searchParams.get('code_challenge_method')).toBe('S256')
    const challenge = authUrl.searchParams.get('code_challenge') ?? ''
    const state = authUrl.searchParams.get('state') ?? ''
    const redirectUri = authUrl.searchParams.get('redirect_uri') ?? ''
    expect(redirectUri).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/auth\/callback$/u)

    const callbackUrl = new URL(redirectUri)
    callbackUrl.searchParams.set('code', 'oauth-valid-code')
    callbackUrl.searchParams.set('state', state)
    const browserRes = await fetch(callbackUrl)
    expect(browserRes.status).toBe(200)
    expect(await browserRes.text()).toContain('Signed in to URJARVIS')

    const exchangeReq = globalGateway.requests.find(entry => entry.path === '/api/urjarvis/oauth/exchange')
    expect(exchangeReq).toBeDefined()
    const exchangeBody = exchangeReq?.body as { provider: string; code: string; code_verifier: string; redirect_uri: string }
    expect(exchangeBody.provider).toBe('google')
    expect(exchangeBody.redirect_uri).toBe(redirectUri)
    expect(createHash('sha256').update(exchangeBody.code_verifier, 'ascii').digest('base64url')).toBe(challenge)

    expect(events).toContain('signed-in')
    const view = await service.getState()
    expect(view).toMatchObject({
      status: 'signed-in',
      region: 'global',
      origin: globalGateway.origin,
      email: 'alice@example.com',
      displayName: 'Alice',
      authProvider: 'google',
      quotaRemaining: 0,
    })
  })

  it('rejects a mismatched OAuth state callback without ending the pending sign-in', async () => {
    const { events, service } = await bench({ region: 'global' })
    const started = await service.startOAuth('microsoft')
    expect(started.ok).toBe(true)
    if (!started.ok) return
    const authUrl = new URL(started.authorizeUrl)
    const redirectUri = authUrl.searchParams.get('redirect_uri') ?? ''
    const state = authUrl.searchParams.get('state') ?? ''
    const badCallback = new URL(redirectUri)
    badCallback.searchParams.set('code', 'oauth-valid-code')
    badCallback.searchParams.set('state', 'tampered-state')
    const res = await fetch(badCallback)
    expect(res.status).toBe(400)
    const afterBad = await service.getState()
    expect(afterBad).toMatchObject({
      status: 'signed-out',
      oauthPending: { provider: 'microsoft' },
    })
    expect(afterBad.oauthError).toBeUndefined()

    const validCallback = new URL(redirectUri)
    validCallback.searchParams.set('code', 'oauth-valid-code')
    validCallback.searchParams.set('state', state)
    const accepted = await fetch(validCallback)
    expect(accepted.status).toBe(200)
    expect(await accepted.text()).toContain('Signed in to URJARVIS')
    expect(events).toContain('signed-in')
    expect(await service.getState()).toMatchObject({
      status: 'signed-in',
      region: 'global',
      authProvider: 'microsoft',
    })

    const second = await service.startOAuth('apple')
    expect(second.ok).toBe(true)
    expect((await service.cancelOAuth()).oauthPending).toBeUndefined()
  })

  it('strictly isolates the cn and global editions and discards cross-edition sessions', async () => {
    expect(resolveEdition(undefined, undefined)).toBe('global')
    expect(resolveEdition(undefined, 'cn')).toBe('cn')
    expect(resolveEdition(undefined, 'global')).toBe('global')
    expect(resolveEdition('cn', 'global')).toBe('cn')
    expect(() => resolveEdition(undefined, 'auto')).toThrow(/URJARVIS_EDITION/u)

    const cnGateway = await startFakeGateway()
    const globalGateway = await startFakeGateway()
    cleanups.push(() => cnGateway.close(), () => globalGateway.close())
    const home = await mkdtemp(join(tmpdir(), 'urjarvis-edition-lock-'))
    cleanups.push(() => rm(home, { recursive: true, force: true }))

    const cnCtx = new Context()
    const cnCreds = cnCtx.plugin(LocalCredentialProvider, { path: join(home, 'credentials.yaml'), watch: false })
    await cnCreds
    const cnAccount = cnCtx.plugin(UrjarvisAccount, {
      cnOrigin: cnGateway.origin,
      globalOrigin: globalGateway.origin,
      region: 'cn',
      allowLoopbackHttp: true,
    })
    await cnAccount
    // Domestic edition cannot start Global OAuth.
    expect(await cnCtx.urjarvisAccount.startOAuth('google')).toEqual({ ok: false, code: 'rejected', message: 'edition_locked' })
    expect((await cnCtx.urjarvisAccount.signIn(PHONE, PASSWORD)).ok).toBe(true)
    await cnAccount.dispose()
    await cnCreds.dispose()

    // Global edition booting over the same home discards the cn session and blocks cn phone/SMS/recharge methods.
    const globalCtx = new Context()
    const globalCreds = globalCtx.plugin(LocalCredentialProvider, { path: join(home, 'credentials.yaml'), watch: false })
    await globalCreds
    const globalAccount = globalCtx.plugin(UrjarvisAccount, {
      cnOrigin: cnGateway.origin,
      globalOrigin: globalGateway.origin,
      region: 'global',
      allowLoopbackHttp: true,
    })
    await globalAccount
    cleanups.push(async () => { await globalAccount.dispose(); await globalCreds.dispose() })
    expect(await globalCtx.urjarvisAccount.getState()).toEqual({
      status: 'signed-out',
      region: 'global',
      origin: globalGateway.origin,
      globalBillingUrl: `${globalGateway.origin}/billing`,
    })
    expect(await globalCtx.urjarvisAccount.signIn(PHONE, PASSWORD)).toEqual({ ok: false, code: 'rejected', message: 'edition_locked' })
    expect(await globalCtx.urjarvisAccount.register(PHONE, '246810', PASSWORD)).toEqual({ ok: false, code: 'rejected', message: 'edition_locked' })
    expect(await globalCtx.urjarvisAccount.sendSmsCode(PHONE, 'register')).toEqual({ ok: false, code: 'rejected', message: 'edition_locked' })
    expect(await globalCtx.urjarvisAccount.resetPassword(PHONE, '246810', PASSWORD)).toEqual({ ok: false, code: 'rejected', message: 'edition_locked' })
    expect(await globalCtx.urjarvisAccount.recharge(100)).toEqual({ ok: false, code: 'rejected', message: 'edition_locked' })
  })

  it('accepts only an HTTPS gateway origin, or loopback HTTP when allowed', () => {
    expect(gatewayOrigin('https://wukonai.cn', false)).toBe('https://wukonai.cn')
    expect(gatewayOrigin('https://wukonai.com/', false)).toBe('https://wukonai.com')
    expect(() => gatewayOrigin('http://wukonai.cn', true)).toThrow()
    expect(() => gatewayOrigin('http://127.0.0.1:3000', false)).toThrow()
    expect(gatewayOrigin('http://127.0.0.1:3000', true)).toBe('http://127.0.0.1:3000')
    expect(() => gatewayOrigin('https://wukonai.cn/api', false)).toThrow()
    expect(() => gatewayOrigin('https://user:pw@wukonai.cn', false)).toThrow()
  })
})
