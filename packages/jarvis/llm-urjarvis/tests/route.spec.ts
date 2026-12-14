/** The URJARVIS Cloud model route against a loopback gateway, verifying edition-locked routing and BYOK coexistence. */
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { LocalCredentialProvider } from '@deepseek-ai/dsh-credentials-local'
import { BlockAssembler, LlmRuntime } from '@deepseek-ai/dsh-llm'
import { UrjarvisAccount } from '../../account/src/index.ts'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { adapterModel, parseCatalog, priceBadge, PROVIDER, sameOrigin } from '../src/catalog.ts'
import * as Route from '../src/index.ts'
import { CATALOG, PASSWORD, PHONE, startFakeGateway, type FakeGateway } from '../../account/tests/fake-gateway.ts'

const cleanups: Array<() => Promise<void>> = []
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup() })

interface Selection { provider: string; model: string }

async function bench(saved: Selection = { provider: 'urjarvis', model: 'urjarvis' }) {
  const fake: FakeGateway = await startFakeGateway()
  cleanups.push(() => fake.close())
  const home = await mkdtemp(join(tmpdir(), 'urjarvis-route-'))
  cleanups.push(() => rm(home, { recursive: true, force: true }))
  const ctx = new Context()
  cleanups.push(() => ctx.fiber.dispose())
  await ctx.plugin(LocalCredentialProvider, { path: join(home, 'credentials.yaml'), watch: false })
  await ctx.plugin(LlmRuntime)
  let current = saved
  const saveSelection = vi.fn((next: Selection) => { current = next; return Promise.resolve() })
  ctx.provide('agentDefaultModel', { currentSelection: () => current, saveSelection } as never)
  await ctx.plugin(UrjarvisAccount, { origin: fake.origin, region: 'cn', allowLoopbackHttp: true })
  const updates: string[] = []
  ctx.on('llm/models-updated', (provider: string) => { updates.push(provider) })
  await ctx.plugin(Route, {})
  return { ctx, fake, saveSelection, updates, current: () => current }
}

async function finishOf(ctx: Context, model: string, reasoningEffort?: string) {
  const assembler = new BlockAssembler()
  const request = { provider: PROVIDER, model, messages: [{ role: 'user', content: [{ type: 'text', text: '你好' }] }] }
  for await (const chunk of ctx.llm.stream({ ...request, ...reasoningEffort === undefined ? {} : { reasoningEffort } } as never)) {
    assembler.push(chunk)
  }
  return { finish: assembler.finish, blocks: assembler.blocks() }
}

describe('URJARVIS model route', () => {
  it('lists no models while signed out and refuses requests with a sign-in error', async () => {
    const { ctx, fake } = await bench()
    const requests: number[] = []
    ctx.on('urjarvis-account/sign-in-required', () => { requests.push(1) })
    expect(await ctx.llm.listModels(PROVIDER)).toEqual([])
    expect(requests).toEqual([])
    await expect(finishOf(ctx, 'urj-pro')).resolves.toMatchObject({ finish: { kind: 'error', failure: { code: 'ACCOUNT_SIGN_IN_REQUIRED' } } })
    expect(fake.requests.filter(request => request.path === '/v1/messages')).toEqual([])
    expect(requests.length).toBeGreaterThan(0)
  })

  it('lists the catalog models with prices after sign-in and upgrades the placeholder default model', async () => {
    const { ctx, saveSelection, updates, current } = await bench()
    await ctx.urjarvisAccount.signIn(PHONE, PASSWORD)
    await expect.poll(() => updates.length).toBeGreaterThan(0)
    const models = await ctx.llm.listModels(PROVIDER)
    expect(models.map(model => [model.id, model.name])).toEqual([['urj-pro', '贾维斯 Pro'], ['urj-fast', '贾维斯 Fast']])
    expect(models[0]).toMatchObject({ provider: 'urjarvis', description: '旗舰', badge: { text: '¥4/16/M', tone: 'neutral' } })
    await expect.poll(() => saveSelection.mock.calls.length).toBe(1)
    expect(current()).toEqual({ provider: 'urjarvis', model: 'urj-pro' })
  })

  it('never overwrites an existing BYOK default model when signing into URJARVIS Cloud', async () => {
    const { ctx, saveSelection, current } = await bench({ provider: 'anthropic', model: 'claude-sonnet-4-5' })
    await ctx.urjarvisAccount.signIn(PHONE, PASSWORD)
    expect((await ctx.llm.listModels(PROVIDER)).length).toBe(2)
    await new Promise(resolve => setTimeout(resolve, 25))
    expect(saveSelection).not.toHaveBeenCalled()
    expect(current()).toEqual({ provider: 'anthropic', model: 'claude-sonnet-4-5' })
  })

  it('keeps a saved default that is already a catalog model', async () => {
    const { ctx, saveSelection } = await bench({ provider: 'urjarvis', model: 'urj-fast' })
    await ctx.urjarvisAccount.signIn(PHONE, PASSWORD)
    expect((await ctx.llm.listModels(PROVIDER)).length).toBe(2)
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(saveSelection).not.toHaveBeenCalled()
  })

  it("streams a reply through the gateway's /v1/messages with the session token and thinking disabled", async () => {
    const { ctx, fake } = await bench()
    await ctx.urjarvisAccount.signIn(PHONE, PASSWORD)
    const { finish, blocks } = await finishOf(ctx, 'urj-pro')
    expect(finish.kind).toBe('stop')
    expect(blocks).toEqual([{ type: 'text', text: '你好，我是贾维斯' }])
    const request = fake.requests.find(entry => entry.path === '/v1/messages')
    expect(request?.authorization).toMatch(/^Bearer urj_session_v2_/u)
    expect(request?.body).toMatchObject({ model: 'urj-pro', stream: true, thinking: { type: 'disabled' } })
    expect(request?.body).not.toHaveProperty('output_config')
  })

  it('sends the thinking effort a conversation picks, which the gateway passes on as reasoning_effort', async () => {
    const { ctx, fake } = await bench()
    await ctx.urjarvisAccount.signIn(PHONE, PASSWORD)
    for (const effort of ['low', 'high', 'max']) {
      await expect(finishOf(ctx, 'urj-pro', effort)).resolves.toMatchObject({ finish: { kind: 'stop' } })
      const request = fake.requests.filter(entry => entry.path === '/v1/messages').at(-1)
      expect(request?.body, effort).toMatchObject({ thinking: { type: 'enabled' }, output_config: { effort } })
    }
    await finishOf(ctx, 'urj-pro', 'off')
    expect(fake.requests.filter(entry => entry.path === '/v1/messages').at(-1)?.body).toMatchObject({ thinking: { type: 'disabled' } })
  })

  it('signs out when the gateway rejects the session on a model request', async () => {
    const { ctx, fake } = await bench()
    await ctx.urjarvisAccount.signIn(PHONE, PASSWORD)
    await ctx.llm.listModels(PROVIDER)
    fake.live.clear()
    await expect(finishOf(ctx, 'urj-pro')).resolves.toMatchObject({ finish: { kind: 'error', failure: { code: 'ACCOUNT_TOKEN_INVALID' } } })
    expect((await ctx.urjarvisAccount.getState()).status).toBe('signed-out')
    expect(await ctx.llm.listModels(PROVIDER)).toEqual([])
  })
})

describe('catalog', () => {
  it('keeps enabled models in gateway order, without unpriced labels', () => {
    const catalog = parseCatalog({
      ...CATALOG,
      models: [
        ...CATALOG.models,
        { ...CATALOG.models[0], sort_order: 0 },
        { id: 'urj-free', label: '', sort_order: 9, enabled: true, price_label: '未定价', capabilities: ['Multimodal'], context_window: 262_144, max_output_tokens: 32_768 },
      ],
    })
    expect(catalog).toEqual({
      version: 'test-1',
      defaultModelId: 'urj-pro',
      models: [
        { id: 'urj-fast', name: '贾维斯 Fast', description: '快速', inputModalities: ['text'], priceLabel: '¥1/2/M' },
        { id: 'urj-pro', name: '贾维斯 Pro', description: '旗舰', inputModalities: ['text', 'image'], priceLabel: '¥4/16/M' },
        { id: 'urj-free', name: 'urj-free', contextWindow: 262_144, maxTokens: 32_768, inputModalities: ['text', 'image'] },
      ],
    })
    expect(priceBadge(catalog.models[2]!)).toBeUndefined()
    expect(adapterModel(catalog.models[0]!)).not.toHaveProperty('priceLabel')
    expect(adapterModel(catalog.models[2]!)).toMatchObject({ contextWindow: 262_144, maxTokens: 32_768 })
  })

  it('falls back to the first model when the default is not offered, and refuses other schemas', () => {
    expect(parseCatalog({ ...CATALOG, default_model_id: 'urj-off' }).defaultModelId).toBe('urj-pro')
    expect(parseCatalog({ ...CATALOG, models: [] }).defaultModelId).toBeUndefined()
    expect(() => parseCatalog({ ...CATALOG, schema_version: '2.0.0' })).toThrow(/schema/u)
    expect(() => parseCatalog({ success: true })).toThrow()
  })

  it('sends the session only to the gateway origin', () => {
    expect(sameOrigin('https://wukonai.cn/v1/messages', 'https://wukonai.cn')).toBe(true)
    expect(sameOrigin('https://wukonai.com/v1/messages', 'https://wukonai.com')).toBe(true)
    expect(sameOrigin('https://api.deepseek.com/v1/messages', 'https://wukonai.cn')).toBe(false)
    expect(sameOrigin('not a url', 'https://wukonai.cn')).toBe(false)
  })
})
