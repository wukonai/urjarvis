// @vitest-environment jsdom
import { Context } from '@deepseek-ai/cordis'
import { bindSnapshotSelector } from '@deepseek-ai/dsh-client-test-runtime'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import { SlotRegistry } from '@deepseek-ai/dsh-client-ui-renderer/client'
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  apply,
  BRAND_LOCALES,
  BRAND_LOCALE_NS,
  CURATED_SKIN_CARDS,
  DEFAULT_JARVIS_SKIN,
  deriveKeyRef,
  inject,
  JARVIS_SKINS,
  JARVIS_SKIN_STORAGE_KEY,
  JarvisSkinSection,
  JarvisTermsSection,
  ModelQuickFillPanel,
  normalizeBaseUrl,
  orderedGroupsForEdition,
  orderedPresetsForEdition,
  parseClipboardPayload,
  readJarvisSkin,
  setJarvisSkin,
  slugifyRoute,
  USER_AGREEMENT_CN_ZH,
  USER_AGREEMENT_GLOBAL_EN,
  type QuickFillOperations,
  type QuickFillSnapshot,
} from '../src/client/index.ts'

afterEach(() => {
  cleanup()
  localStorage.clear()
  delete document.body.dataset.urjarvisSkin
  document.head.querySelectorAll('style[data-urjarvis-skin-css], style[data-id="urjarvis-quickfill-css"]').forEach((el) => { el.remove() })
})

function createLocaleHelper(locale = 'zh') {
  const ctx = new Context()
  const runtime = new LocaleRuntime(ctx)
  runtime.register(BRAND_LOCALE_NS, BRAND_LOCALES)
  runtime.setLocale(locale)
  return { t: runtime.bind(BRAND_LOCALE_NS), runtime, useLocale: bindSnapshotSelector(runtime) }
}

describe('brand locales parity', () => {
  it('keeps identical key sets and non-empty strings across all 8 languages', () => {
    const baseKeys = Object.keys(BRAND_LOCALES.zh).sort()
    expect(Object.keys(BRAND_LOCALES).sort()).toEqual(['de', 'en', 'es', 'fr', 'ja', 'pt', 'ru', 'zh'])
    for (const [lang, dict] of Object.entries(BRAND_LOCALES)) {
      expect(Object.keys(dict).sort(), lang).toEqual(baseKeys)
      for (const [key, value] of Object.entries(dict)) {
        expect(value.trim().length, `${lang}.${key}`).toBeGreaterThan(0)
        expect(value.toLowerCase(), `${lang}.${key}`).not.toContain('mediar')
      }
    }
  })
})

describe('Quick-Fill pure utilities', () => {
  it('orders presets and tabs by edition with zero sponsor slots', () => {
    const cnPresets = orderedPresetsForEdition('cn')
    const globalPresets = orderedPresetsForEdition('global')
    expect(cnPresets[0]?.id).toBe('deepseek')
    expect(globalPresets[0]?.id).toBe('openai')
    expect(cnPresets.some(p => p.id.includes('sponsor') || p.id.includes('partner'))).toBe(false)
    expect(orderedGroupsForEdition('cn')).toEqual(['popular', 'cn', 'global'])
    expect(orderedGroupsForEdition('global')).toEqual(['popular', 'global', 'cn'])
  })

  it('normalizes URLs, derives key refs, and slugifies routes', () => {
    expect(deriveKeyRef('deepseek')).toBe('DEEPSEEK_API_KEY')
    expect(deriveKeyRef('bigmodel-cn')).toBe('BIGMODEL_CN_API_KEY')
    expect(slugifyRoute('My Relay 01')).toBe('my-relay-01')
    expect(slugifyRoute('123relay')).toBe('relay-123relay')
    expect(normalizeBaseUrl('https://relay.example.com/', 'openai-completions')).toBe('https://relay.example.com/v1')
    expect(normalizeBaseUrl('https://relay.example.com/v1/chat/completions', 'openai-completions')).toBe('https://relay.example.com/v1')
    expect(normalizeBaseUrl('https://relay.example.com/v1/messages', 'anthropic-messages')).toBe('https://relay.example.com')
  })

  it('parses ccswitch:// links, JSON env blobs, raw env lines, and bare API keys', () => {
    const b64 = Buffer.from(JSON.stringify({
      name: 'RelayX',
      env: {
        ANTHROPIC_BASE_URL: 'https://claude-proxy.example/anthropic',
        ANTHROPIC_AUTH_TOKEN: 'sk-ant-proxy-999999',
        ANTHROPIC_MODEL: 'claude-sonnet-4-6',
      },
    }), 'utf8').toString('base64')
    expect(parseClipboardPayload(`ccswitch://import?data=${encodeURIComponent(b64)}`)).toEqual({
      name: 'RelayX',
      baseURL: 'https://claude-proxy.example/anthropic',
      apiKey: 'sk-ant-proxy-999999',
      model: 'claude-sonnet-4-6',
      api: 'anthropic-messages',
    })

    expect(parseClipboardPayload('{"OPENAI_BASE_URL":"https://api.example/v1","OPENAI_API_KEY":"sk-json-12345"}')).toEqual({
      baseURL: 'https://api.example/v1',
      apiKey: 'sk-json-12345',
      model: '',
      api: '',
    })

    expect(parseClipboardPayload('ANTHROPIC_BASE_URL=https://anth.example\nAPI_KEY=sk-env-abcdefghijkl\nMODEL=claude-3-7')).toEqual({
      baseURL: 'https://anth.example',
      apiKey: 'sk-env-abcdefghijkl',
      model: 'claude-3-7',
      api: 'anthropic-messages',
    })

    expect(parseClipboardPayload('sk-1234567890')).toEqual({ apiKey: 'sk-1234567890' })
    expect(parseClipboardPayload('   ')).toBeNull()
  })
})

describe('ModelQuickFillPanel component', () => {
  function mockOps(initial: Partial<QuickFillSnapshot> = {}): {
    ops: QuickFillOperations
    loadSnapshot: ReturnType<typeof vi.fn>
    discoverModels: ReturnType<typeof vi.fn>
    savePiAiProfile: ReturnType<typeof vi.fn>
    activateDefaultModel: ReturnType<typeof vi.fn>
  } {
    let state: QuickFillSnapshot = {
      piAiProviders: {},
      credentials: {},
      defaultSel: null,
      catalogGroups: [],
      ...initial,
    }
    const loadSnapshot = vi.fn(async () => state)
    const discoverModels = vi.fn().mockResolvedValue({ ok: true, models: ['deepseek-chat', 'deepseek-reasoner'] })
    const savePiAiProfile = vi.fn(async (route: string, profile: Record<string, unknown>, keyRef?: string, apiKey?: string) => {
      state = {
        ...state,
        piAiProviders: { ...state.piAiProviders, [route]: profile },
        credentials: keyRef && apiKey ? { ...state.credentials, [keyRef]: { configured: true, writable: true } } : state.credentials,
      }
      return { ok: true as const }
    })
    const activateDefaultModel = vi.fn(async (provider: string, targetModel: string) => {
      state = {
        ...state,
        defaultSel: { provider, model: targetModel },
        catalogGroups: state.catalogGroups.length > 0
          ? state.catalogGroups
          : [{ id: provider, name: provider, models: [{ id: targetModel, name: targetModel }] }],
      }
      return { ok: true as const, model: targetModel }
    })

    const ops: QuickFillOperations = {
      loadSnapshot,
      discoverModels,
      savePiAiProfile,
      activateDefaultModel,
      subscribe: () => () => {},
    }
    return { ops, loadSnapshot, discoverModels, savePiAiProfile, activateDefaultModel }
  }

  it('saves DeepSeek via llm-pi-ai (never llm-deepseek), probes models, and supports smart paste', async () => {
    const { t, useLocale } = createLocaleHelper('zh')
    const { ops, loadSnapshot, discoverModels, savePiAiProfile, activateDefaultModel } = mockOps()
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        readText: vi.fn().mockResolvedValue('https://api.deepseek.com\nsk-deepseek-live-123456'),
      },
    })

    const view = render(<ModelQuickFillPanel useLocale={useLocale} operations={ops} t={t} />)
    await waitFor(() => { expect(loadSnapshot).toHaveBeenCalled() })

    // Smart paste fills API key for DeepSeek
    fireEvent.click(view.getByText('智能粘贴导入'))
    await waitFor(() => {
      const keyInput = view.container.querySelector<HTMLInputElement>('[data-urjarvis-quickfill-key="1"]')!
      expect(keyInput.value).toBe('sk-deepseek-live-123456')
    })

    // Probe models hits llm-pi-ai
    fireEvent.click(view.getByText('测速拉取模型'))
    await waitFor(() => {
      expect(discoverModels).toHaveBeenCalledWith('llm-pi-ai', {
        provider: 'deepseek',
        baseURL: 'https://api.deepseek.com/v1',
        api: 'openai-completions',
        apiKey: 'sk-deepseek-live-123456',
      })
    })

    // Save & activate writes to llm-pi-ai providers.deepseek
    fireEvent.click(view.container.querySelector('[data-urjarvis-quickfill-save="1"]')!)
    await waitFor(() => { expect(savePiAiProfile).toHaveBeenCalled() })
    expect(savePiAiProfile.mock.calls[0]![0]).toBe('deepseek')
    expect(savePiAiProfile.mock.calls[0]![2]).toBe('DEEPSEEK_API_KEY')
    expect(savePiAiProfile.mock.calls[0]![3]).toBe('sk-deepseek-live-123456')
    expect(activateDefaultModel).toHaveBeenCalledWith('deepseek', 'deepseek-chat')
  })

  it('orders OpenAI first when locale/edition is Global', async () => {
    const { t, useLocale } = createLocaleHelper('en')
    const { ops, loadSnapshot } = mockOps()
    const view = render(<ModelQuickFillPanel useLocale={useLocale} operations={ops} t={t} />)
    await waitFor(() => { expect(loadSnapshot).toHaveBeenCalled() })
    const presetButtons = [...view.container.querySelectorAll('[data-preset-id]')]
    expect(presetButtons[0]?.getAttribute('data-preset-id')).toBe('openai')
    expect(view.container.textContent).not.toMatch(/mediar|赞助|广告位/i)
  })
})

describe('Appearance Skin system', () => {
  it('defaults to obsidian, exposes 3 skins, persists choice, and cleans up on plugin dispose', async () => {
    expect(DEFAULT_JARVIS_SKIN).toBe('obsidian')
    expect(JARVIS_SKINS).toEqual(['obsidian', 'editorial-ivory', 'classic'])
    expect(CURATED_SKIN_CARDS.map(c => c.id)).toEqual(['obsidian', 'editorial-ivory', 'classic'])
    expect(readJarvisSkin()).toBe('obsidian')

    const { t } = createLocaleHelper('zh')
    const view = render(<JarvisSkinSection t={t} />)
    const ivoryBtn = view.container.querySelector('[data-urjarvis-skin-option="editorial-ivory"]')!
    fireEvent.click(ivoryBtn)
    expect(localStorage.getItem(JARVIS_SKIN_STORAGE_KEY)).toBe('editorial-ivory')
    expect(document.body.dataset.urjarvisSkin).toBe('editorial-ivory')
    expect(document.head.querySelector('style[data-urjarvis-skin-css="1"]')).not.toBeNull()

    setJarvisSkin('classic')
    expect(document.body.dataset.urjarvisSkin).toBe('classic')
    view.unmount()

    // Full Cordis apply mounts settings sections cleanly and disposes DOM state
    const ctx = new Context()
    await ctx.plugin(SlotRegistry).await()
    const slots = ctx.get('slots') as SlotRegistry
    const locale = new LocaleRuntime(ctx)
    ctx.provide('locale', locale)
    slots.register({
      name: 'root',
      children: {
        'sidebar.brand.mark': { kind: 'single', scope: 'root' },
        'sidebar.brand.name': { kind: 'single', scope: 'root' },
        'conversation.hero.brand.mark': { kind: 'single', scope: 'root' },
        'settings.section': { kind: 'list', scope: 'root' },
        'settings.section.icon': { kind: 'list', scope: 'root' },
      },
    } as never, () => null)

    const fiber = ctx.plugin({ inject: [...inject], apply })
    await fiber.await()
    expect(slots.entries('settings.section').map(e => e.options.id).sort()).toEqual(['urjarvis-skin', 'urjarvis-terms'])
    expect(document.body.dataset.urjarvisSkin).toBe('classic')

    await fiber.dispose()
    expect(document.body.dataset.urjarvisSkin).toBeUndefined()
    expect(document.head.querySelector('style[data-urjarvis-skin-css="1"]')).toBeNull()
  })
})

describe('Dual-track Terms & Disclaimer section', () => {
  it('renders PRC legal agreement for CN edition and international MIT/local-first terms for Global edition', () => {
    const { t: tZh } = createLocaleHelper('zh')
    const cnView = render(<JarvisTermsSection locale="zh" edition="cn" t={tZh} />)
    expect(cnView.container.querySelector('[data-urjarvis-terms-body]')?.textContent).toBe(USER_AGREEMENT_CN_ZH)
    expect(cnView.container.textContent).toContain('中华人民共和国大陆地区法律')
    expect(cnView.container.textContent).toContain('本地密钥安全')
    cnView.unmount()

    const { t: tEn } = createLocaleHelper('en')
    const globalView = render(<JarvisTermsSection locale="zh" edition="global" t={tEn} />)
    expect(globalView.container.querySelector('[data-urjarvis-terms-body]')?.textContent).toBe(USER_AGREEMENT_GLOBAL_EN)
    expect(globalView.container.textContent).not.toContain('中华人民共和国大陆地区法律')
    expect(globalView.container.textContent).toContain('MIT Open Source')
    globalView.unmount()

    expect(USER_AGREEMENT_CN_ZH.toLowerCase()).not.toContain('mediar')
    expect(USER_AGREEMENT_GLOBAL_EN.toLowerCase()).not.toContain('mediar')
  })
})
