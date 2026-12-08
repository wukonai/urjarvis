/** Changing the password and joining an enterprise against a loopback account gateway. */
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { LocalCredentialProvider } from '@deepseek-ai/dsh-credentials-local'
import { afterEach, describe, expect, it } from 'vitest'
import { readEnterprise } from '../src/gateway.ts'
import { UrjarvisAccount } from '../src/index.ts'
import {
  ENTERPRISE_CONTEXT, ENTERPRISE_INVITE, PASSWORD, PHONE, USER_ID, startFakeGateway, type FakeGateway,
} from './fake-gateway.ts'

const cleanups: Array<() => Promise<void>> = []
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup() })

const NEW_PASSWORD = 'battery-staple-2'
const SMS = '246810'
const JOINED = { name: '示例科技', department: '设计部', role: 'member' }

/** One app start on `home`, signed in unless `signIn` is false. */
async function start(fake: FakeGateway, home: string, signIn = true) {
  const ctx = new Context()
  const credentials = ctx.plugin(LocalCredentialProvider, { path: join(home, 'credentials.yaml'), watch: false })
  await credentials
  const events: string[] = []
  ctx.on('urjarvis-account/signed-in', () => { events.push('signed-in') })
  ctx.on('urjarvis-account/signed-out', () => { events.push('signed-out') })
  const account = ctx.plugin(UrjarvisAccount, { origin: fake.origin, allowLoopbackHttp: true, region: 'cn' })
  await account
  const stop = async () => { await account.dispose(); await credentials.dispose() }
  if (signIn) await ctx.urjarvisAccount.signIn(PHONE, PASSWORD)
  return { service: ctx.urjarvisAccount, events, stop }
}

async function bench(signIn = true) {
  const fake = await startFakeGateway()
  cleanups.push(() => fake.close())
  const home = await mkdtemp(join(tmpdir(), 'urjarvis-membership-'))
  cleanups.push(() => rm(home, { recursive: true, force: true }))
  const app = await start(fake, home, signIn)
  cleanups.push(app.stop)
  return { fake, home, ...app }
}

/**
 * A string matcher, typed as the value it stands in for.
 * @param pattern - what the string must match.
 * @returns the asymmetric matcher.
 */
function matching(pattern: RegExp): unknown {
  return expect.stringMatching(pattern)
}

const calls = (fake: FakeGateway, path: string) => fake.requests.filter(request => request.path === `/api/urjarvis/${path}`)

describe('password change', () => {
  it('changes the password with the old one and an SMS code, and keeps the fresh session', async () => {
    const { fake, service, events } = await bench()
    expect(await service.sendSmsCode(PHONE, 'password_change')).toEqual({ ok: true })
    expect(calls(fake, 'sms/send')[0]?.body).toEqual({ phone: PHONE, scene: 'password_change' })

    const outcome = await service.changePassword(PHONE, PASSWORD, SMS, NEW_PASSWORD)
    expect(outcome).toMatchObject({ ok: true, view: { status: 'signed-in', phone: '138****1234' } })
    expect(calls(fake, 'password/change')).toEqual([expect.objectContaining({
      authorization: undefined,
      body: { user_id: USER_ID, phone: PHONE, password: PASSWORD, sms_code: SMS, new_password: NEW_PASSWORD, account_kind: 'personal', plan: 'free' },
    })])
    // The session the change answered with is the one used from now on; no second sign-in event.
    const credential = await service.requestCredential()
    expect(credential?.headers.authorization).toBe('Bearer urj_session_v2_2_1700003602_sig2')
    expect(events).toEqual(['signed-in'])
    await service.signOut()
    expect(await service.signIn(PHONE, PASSWORD)).toMatchObject({ ok: false, code: 'rejected' })
    expect(await service.signIn(PHONE, NEW_PASSWORD)).toMatchObject({ ok: true })
  })

  it("refuses a wrong old password or SMS code, and a number that is not the account's, and stays signed in", async () => {
    const { fake, service } = await bench()
    expect(await service.changePassword(PHONE, 'wrong-password', SMS, NEW_PASSWORD))
      .toEqual({ ok: false, code: 'rejected', message: 'old password is incorrect' })
    expect(await service.changePassword(PHONE, PASSWORD, '000000', NEW_PASSWORD))
      .toEqual({ ok: false, code: 'rejected', message: '验证码错误或已过期' })
    // Checked here against the masked number, before anything reaches the gateway.
    expect(await service.changePassword('13900001234', PASSWORD, SMS, NEW_PASSWORD))
      .toEqual({ ok: false, code: 'invalid-input', message: 'phoneMismatch' })
    expect(await service.changePassword(PHONE, PASSWORD, SMS, 'short')).toEqual({ ok: false, code: 'invalid-input', message: 'password' })
    expect(await service.changePassword(PHONE, PASSWORD, ' ', NEW_PASSWORD)).toEqual({ ok: false, code: 'invalid-input', message: 'sms' })
    expect(calls(fake, 'password/change')).toHaveLength(2)
    expect((await service.getState()).status).toBe('signed-in')
    expect(fake.password).toBe(PASSWORD)
  })

  it('needs a signed-in account', async () => {
    const { fake, service } = await bench(false)
    expect(await service.changePassword(PHONE, PASSWORD, SMS, NEW_PASSWORD)).toMatchObject({ ok: false, code: 'signed-out' })
    expect(calls(fake, 'password/change')).toEqual([])
  })
})

describe('joining an enterprise', () => {
  it('joins with an invitation code, shows the enterprise, and keeps it across renewals and restarts', async () => {
    const { fake, home, service, stop } = await bench()
    expect((await service.getState()).enterprise).toBeUndefined()
    const outcome = await service.joinEnterprise(` ${ENTERPRISE_INVITE} `)
    expect(outcome).toMatchObject({ ok: true, view: { status: 'signed-in', enterprise: JOINED } })
    expect(calls(fake, 'membership/redeem')).toEqual([expect.objectContaining({
      authorization: matching(/^Bearer urj_session_v2_1_/u), body: { code: ENTERPRISE_INVITE },
    })])
    expect((await service.refresh())).toMatchObject({ ok: true, view: { enterprise: JOINED } })
    await stop()
    const again = await start(fake, home, false)
    cleanups.push(again.stop)
    expect((await again.service.getState()).enterprise).toEqual(JOINED)
  })

  it("shows the gateway's refusals by their code and stays signed in", async () => {
    const { fake, service } = await bench()
    // HTTP 403: a refused code, not a refused session.
    expect(await service.joinEnterprise('NOSUCHCODE2345')).toEqual({ ok: false, code: 'rejected', message: 'invitation_not_redeemable' })
    expect((await service.getState()).status).toBe('signed-in')
    expect(await service.joinEnterprise('RATELIMITED')).toEqual({ ok: false, code: 'busy', message: 'rate' })
    expect(await service.joinEnterprise(ENTERPRISE_INVITE)).toMatchObject({ ok: true })
    expect(await service.joinEnterprise(ENTERPRISE_INVITE)).toEqual({ ok: false, code: 'rejected', message: 'already_in_active_enterprise' })
    expect((await service.getState())).toMatchObject({ status: 'signed-in', enterprise: JOINED })
    expect(calls(fake, 'membership/redeem')).toHaveLength(4)
  })

  it('checks the code shape first, and signs out when the gateway refuses the session', async () => {
    const { fake, service, events } = await bench()
    for (const code of ['', 'short', 'has space in it', 'x'.repeat(129)]) {
      expect(await service.joinEnterprise(code), code).toEqual({ ok: false, code: 'invalid-input', message: 'enterprise' })
    }
    expect(calls(fake, 'membership/redeem')).toEqual([])
    fake.live.clear()
    expect(await service.joinEnterprise(ENTERPRISE_INVITE)).toMatchObject({ ok: false, code: 'signed-out' })
    expect((await service.getState()).status).toBe('signed-out')
    expect(events).toEqual(['signed-in', 'signed-out'])
  })

  it('reads the enterprise of a sign-in, and either membership shape', async () => {
    const { fake, home } = await bench(false)
    fake.enterprise = { ...ENTERPRISE_CONTEXT, department: null, role: 'super_admin' }
    const app = await start(fake, home)
    cleanups.push(app.stop)
    expect((await app.service.getState()).enterprise).toEqual({ name: '示例科技', role: 'super_admin' })
    expect(readEnterprise(null)).toBeUndefined()
    expect(readEnterprise({ enterprise: { name: '  ' }, role: 'member' })).toBeUndefined()
    expect(readEnterprise({ enterprise: { name: '示例科技' } })).toEqual({ name: '示例科技', role: 'member' })
    expect(readEnterprise({ name: '示例科技', role: 'dept_admin', department: '设计部' })).toEqual({ name: '示例科技', role: 'dept_admin', department: '设计部' })
    expect(readEnterprise({ enterprise: { name: 'x'.repeat(300) } })?.name).toHaveLength(200)
  })
})

describe('regional billing & trial policy copy', () => {
  it('states prepaid-only no-free-trial policy for Global (wukonai.com) and registration terms for Mainland China (wukonai.cn)', async () => {
    const copy = await readFile(join(import.meta.dirname, '../src/client/locales.ts'), 'utf8')
    expect(copy).toContain('不提供免费试用额度')
    expect(copy).toContain('no free trial credits')
    expect(copy).toContain("'dialog.registerDescription': '注册即送 500 万 Token（试用期每天最多用 50 万）。")
    expect(copy).toContain("'dialog.registerDescription': 'New accounts get 5,000,000 free tokens (up to 500,000 a day during the trial).")
  })
})
