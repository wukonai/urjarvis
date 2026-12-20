// @vitest-environment jsdom
import { Context } from '@deepseek-ai/cordis'
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, render } from '@testing-library/react'
import { SlotRegistry } from '@deepseek-ai/dsh-client-ui-renderer/client'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import {
  apply, brandInterfaceText, inject, JarvisBrandMark, JarvisBrandName, productNameFor, renameProduct, rewriteDocumentTitle,
  UPSTREAM_CHAT_ACCOUNT_FAILURES, UPSTREAM_HERO_PREVIEWS, UPSTREAM_HERO_SLOGANS, UPSTREAM_LOCAL_BUILD_TITLES,
  UPSTREAM_THINKING_PUNS, UPSTREAM_TRAJECTORY_MENTIONS,
} from '../src/client/index.ts'
import * as chatTexts from '../../../client/ui-chat/src/client/locale.ts'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { hideRunningWhale, RUNNING_WHALE_RULE } from '../src/client/running-status.ts'
import * as conversationTexts from '../../../client/ui-conversation/src/client/locales.ts'
import * as settingsTexts from '../../../client/ui-settings-general/src/client/locales.ts'
import { apply as hostApply } from '../src/index.ts'
import { JARVIS_BRAND, JARVIS_CN_BRAND, renameProduct as renameShellProduct } from '../../../../apps/desktop/src/jarvis-brand.ts'

afterEach(() => { cleanup() })

const HOLES = ['sidebar.brand.mark', 'sidebar.brand.name', 'conversation.hero.brand.mark'] as const

async function bench() {
  const ctx = new Context()
  await ctx.plugin(SlotRegistry).await()
  const slots = ctx.get('slots') as SlotRegistry
  const locale = new LocaleRuntime(ctx)
  ctx.provide('locale', locale)
  slots.register({
    name: 'root',
    children: Object.fromEntries(HOLES.map(name => [name, { kind: 'single', scope: 'root' }])),
  } as never, () => null)
  // Single-locale registrations: a test namespace, and two real account texts (ui-settings-account) without the rest.
  locale.register('product', 'en', { about: 'About DeepSeek Harness', start: 'Configure official DeepSeek models to start using Harness' })
  locale.register('product', 'zh', { about: '关于 DeepSeek Harness', start: 'DeepSeek Harness 无法使用' })
  locale.register('settings.account', 'en', { signedIn: 'Signed in to DeepSeek' })
  locale.register('settings.account', 'zh', { signedIn: '已登录 DeepSeek', signInDescription: '登录 DeepSeek 账号以开始使用' })
  return { ctx, slots, locale }
}

describe('URJARVIS brand plugin', () => {
  it('keeps the host Loader entry inert and declares the services it uses', () => {
    expect(hostApply).not.toThrow()
    expect(inject).toEqual(['slots', 'locale'])
  })

  it('fills the sidebar brand slots and names the product in interface text until disposed', async () => {
    const { ctx, slots, locale } = await bench()
    const t = locale.bind('product')
    const fiber = ctx.plugin({ inject: [...inject], apply })
    await fiber.await()
    for (const hole of HOLES) expect(slots.entries(hole)).toHaveLength(1)

    locale.setLocale('zh')
    expect(t('about')).toBe('关于贾维斯')
    expect(t('start')).toBe('贾维斯无法使用')
    locale.setLocale('en')
    expect(t('about')).toBe('About URJARVIS')
    expect(t('start')).toBe('Configure official DeepSeek models to start using URJARVIS')

    // DeepSeek's account text names a DeepSeek account and stays; the URJARVIS account has its own interface.
    const account = locale.bind('settings.account')
    expect(account('signedIn')).toBe('Signed in to DeepSeek')
    locale.setLocale('zh')
    expect(account('signedIn')).toBe('已登录 DeepSeek')
    expect(account('signInDescription')).toBe('登录 DeepSeek 账号以开始使用')
    expect(t('start')).toBe('贾维斯无法使用')
    locale.setLocale('en')
    expect(t('start')).toBe('Configure official DeepSeek models to start using URJARVIS')

    await fiber.dispose()
    for (const hole of HOLES) expect(slots.entries(hole)).toHaveLength(0)
    expect(t('about')).toBe('About DeepSeek Harness')
    expect(account('signedIn')).toBe('Signed in to DeepSeek')
  })

  it('renders the mark at the requested edge and the name lockup', () => {
    const mark = render(<JarvisBrandMark size={24} />)
    const image = mark.container.querySelector('img')
    expect(image?.getAttribute('width')).toBe('24')
    expect(image?.getAttribute('height')).toBe('24')
    expect(image?.getAttribute('aria-hidden')).toBe('true')
    mark.unmount()

    const cnName = render(<JarvisBrandName edition="cn" />)
    expect(cnName.container.textContent).toBe('贾维斯')
    expect(cnName.container.firstElementChild?.getAttribute('aria-label')).toBe('贾维斯')
    cnName.unmount()

    const globalName = render(<JarvisBrandName edition="global" />)
    expect(globalName.container.textContent).toBe('URJARVIS')
    expect(globalName.container.firstElementChild?.getAttribute('aria-label')).toBe('URJARVIS')
    globalName.unmount()
  })

  it('chooses the Chinese name only for Chinese locales and keeps unrelated text', () => {
    expect(productNameFor('zh')).toBe('贾维斯')
    expect(productNameFor('zh-CN')).toBe('贾维斯')
    expect(productNameFor('en')).toBe('URJARVIS')
    expect(productNameFor('zhx')).toBe('URJARVIS')
    expect(renameProduct('退出 DeepSeek Harness？', '贾维斯')).toBe('退出贾维斯？')
    expect(renameProduct('DeepSeek Harness is running', '贾维斯')).toBe('贾维斯 is running')
    expect(renameProduct('DeepSeek models', '贾维斯')).toBe('DeepSeek models')
    expect(renameProduct('Quit DeepSeek Harness', 'URJARVIS')).toBe('Quit URJARVIS')
  })

  it('names the product exactly as the Electron shell editions do', () => {
    expect(productNameFor('zh', 'cn')).toBe(JARVIS_CN_BRAND.displayNameZh)
    expect(productNameFor('en', 'global')).toBe(JARVIS_BRAND.displayName)
    const samples = [
      '关于 DeepSeek Harness', 'DeepSeek Harness 无法使用', '退出 DeepSeek Harness？', 'DeepSeek Harness を終了',
      'About DeepSeek Harness', 'Configure official DeepSeek models to start using Harness', 'DeepSeek models',
    ]
    for (const sample of samples) {
      for (const name of [JARVIS_CN_BRAND.displayNameZh, JARVIS_BRAND.displayName]) {
        expect(renameProduct(sample, name)).toBe(renameShellProduct(sample, name))
      }
    }
  })

  it('renames the product in every namespace and leaves DeepSeek alone', () => {
    expect(brandInterfaceText('已登录 DeepSeek', 'zh', 'account.notifications')).toBe('已登录 DeepSeek')
    expect(brandInterfaceText('返回 DeepSeek Harness', 'zh', 'settings.account')).toBe('返回贾维斯')
    expect(brandInterfaceText('DeepSeek 官方模型', 'zh', 'settings.models')).toBe('DeepSeek 官方模型')
    expect(brandInterfaceText('DeepSeek Harness 插件', 'zh')).toBe('贾维斯插件')
  })

  it('names the product as the home headline and suppresses the Preview badge in every upstream language', () => {
    const { NS, zh, en, ja, es, fr, de, ru, pt } = conversationTexts
    expect(NS).toBe('conversation')
    const dictionaries = { zh, en, ja, es, fr, de, ru, pt }
    const slogans = Object.entries(dictionaries).map(([locale, dictionary]) =>
      [locale, dictionary['hero.headline']] as const)
    // A language upstream adds later shows up here, so the slogan and preview lists cannot silently fall behind.
    expect(Object.keys(conversationTexts).filter(name => name !== 'NS').sort()).toEqual(slogans.map(([locale]) => locale).sort())
    for (const [locale, slogan] of slogans) {
      expect(UPSTREAM_HERO_SLOGANS.has(slogan), `${locale}: ${slogan}`).toBe(true)
      expect(brandInterfaceText(slogan, locale, 'conversation')).toBe(productNameFor(locale))
    }
    expect(UPSTREAM_HERO_SLOGANS.size).toBe(slogans.length)
    for (const [locale, dictionary] of Object.entries(dictionaries)) {
      const preview = dictionary['hero.preview']
      expect(UPSTREAM_HERO_PREVIEWS.has(preview), `${locale}: ${preview}`).toBe(true)
      expect(brandInterfaceText(preview, locale, 'conversation')).toBe('')
    }
    expect(UPSTREAM_HERO_PREVIEWS.size).toBe(Object.keys(dictionaries).length)
    // Elsewhere the same words are left alone.
    expect(brandInterfaceText('Into the Unknown', 'en', 'settings.general')).toBe('Into the Unknown')
    expect(brandInterfaceText('Preview', 'en', 'settings.general')).toBe('Preview')
  })

  it('leaves the hidden trajectory view out of the developer-tools description, in every upstream language', () => {
    const { zh, en, ja, es, fr, de, ru, pt } = settingsTexts
    const descriptions = Object.entries({ zh, en, ja, es, fr, de, ru, pt }).map(([locale, dictionary]) =>
      [locale, dictionary['developerTools.description']] as const)
    // A language upstream adds later shows up here, so the list cannot silently fall behind.
    expect(Object.keys(settingsTexts).sort()).toEqual(descriptions.map(([locale]) => locale).sort())
    for (const [locale, text] of descriptions) {
      expect(UPSTREAM_TRAJECTORY_MENTIONS.has(text), `${locale}: ${text}`).toBe(true)
      const shown = brandInterfaceText(text, locale, 'settings')
      expect(shown, locale).not.toMatch(/轨迹|軌跡|trajector|trayectoria|trajetória|Ausführungsverlauf|траектори/iu)
      expect(shown, locale).toBe(UPSTREAM_TRAJECTORY_MENTIONS.get(text))
    }
    expect(UPSTREAM_TRAJECTORY_MENTIONS.size).toBe(descriptions.length)
    // Other namespaces keep the text.
    expect(brandInterfaceText(en['developerTools.description'], 'en', 'conversation')).toBe(en['developerTools.description'])
  })

  it('says 深度思考 where the Chinese thinking indicator played on DeepSeek\'s name, and rewrites chat account failures across every language', () => {
    const { zh, en, ja, es, fr, de, ru, pt } = chatTexts
    for (const key of ['chat.deepDiving', 'chat.deepDivingFor'] as const) {
      expect(UPSTREAM_THINKING_PUNS.has(zh[key]), key).toBe(true)
      const shown = brandInterfaceText(zh[key], 'zh', 'chat')
      expect(shown, key).not.toContain('深度求索')
      expect(shown, key).toBe(UPSTREAM_THINKING_PUNS.get(zh[key]))
      // Other languages say "deep diving" without the name.
      expect(brandInterfaceText(en[key], 'en', 'chat'), key).toBe(en[key])
    }
    expect(UPSTREAM_THINKING_PUNS.size).toBe(2)
    expect(brandInterfaceText('深度求索中', 'zh', 'conversation')).toBe('深度求索中')

    const dictionaries = { zh, en, ja, es, fr, de, ru, pt }
    for (const [locale, dictionary] of Object.entries(dictionaries)) {
      for (const key of ['message.failure.accountSignedOut', 'message.failure.accountSignInRequired'] as const) {
        const raw = dictionary[key]
        expect(UPSTREAM_CHAT_ACCOUNT_FAILURES.has(raw), `${locale}: ${key}`).toBe(true)
        const shown = brandInterfaceText(raw, locale, 'chat')
        expect(shown, `${locale}: ${key}`).not.toContain('DeepSeek')
        expect(shown, `${locale}: ${key}`).toContain(productNameFor(locale))
      }
    }
    expect(UPSTREAM_CHAT_ACCOUNT_FAILURES.size).toBe(Object.keys(dictionaries).length * 2)
  })

  it('hides DeepSeek\'s whale in the running status, and only while the plugin runs', async () => {
    // Upstream draws the whale inline in the running status, under the class name the rule relies on.
    const packages = join(dirname(fileURLToPath(import.meta.url)), '../../..')
    const upstream = (path: string) => readFileSync(join(packages, path), 'utf8')
    expect(upstream('client/ui-chat/src/client/chat/RunningStatus.tsx')).toMatch(/data-chat-running[\s\S]*<RunningWhaleTail \/>/u)
    expect(upstream('client/ui-chat/src/client/chat/RunningWhaleTail.tsx')).toContain('className={css.runningIcon}')
    expect(upstream('client/ui-chat/src/client/chat/ChatView.module.css')).toMatch(/^\.runningIcon \{/mu)
    expect(upstream('client/tsdown.client.ts')).toContain("cssModules: { pattern: '[hash]_[local]' }")

    // The running status as the Client build renders it.
    document.body.innerHTML = '<div data-chat-running><span class="_2TrWBW_runningContent">'
      + '<span class="_2TrWBW_runningIcon" aria-hidden="true"></span><span class="_2TrWBW_runningText">深度思考中</span>'
      + '</span></div><span class="_2TrWBW_runningIcon" id="elsewhere"></span>'
    const icon = document.querySelector<HTMLElement>('[data-chat-running] ._2TrWBW_runningIcon')!
    const text = document.querySelector<HTMLElement>('._2TrWBW_runningText')!
    const elsewhere = document.getElementById('elsewhere')!
    const shown = (element: Element) => getComputedStyle(element).display !== 'none'

    const { ctx } = await bench()
    const fiber = ctx.plugin({ inject: [...inject], apply })
    await fiber.await()
    expect(document.head.querySelectorAll('style[data-urjarvis-brand="running-status"]')).toHaveLength(1)
    expect(document.head.querySelector('style[data-urjarvis-brand]')?.textContent).toBe(RUNNING_WHALE_RULE)
    expect(shown(icon)).toBe(false)
    expect(shown(text)).toBe(true)
    expect(shown(elsewhere)).toBe(true)

    await fiber.dispose()
    expect(document.head.querySelector('style[data-urjarvis-brand]')).toBeNull()
    expect(shown(icon)).toBe(true)

    const remove = hideRunningWhale(document)
    expect(shown(icon)).toBe(false)
    remove()
    expect(shown(icon)).toBe(true)
    document.body.innerHTML = ''
  })

  it('rewrites local-build fallback titles and the initial document.title', () => {
    expect([...UPSTREAM_LOCAL_BUILD_TITLES]).toEqual(['DSH 本地构建', 'DSH Local Build'])
    expect(brandInterfaceText('DSH 本地构建', 'zh')).toBe('贾维斯')
    expect(brandInterfaceText('DSH Local Build', 'en')).toBe('URJARVIS')

    document.title = 'Session A — DSH 本地构建'
    rewriteDocumentTitle(document, 'zh')
    expect(document.title).toBe('Session A — 贾维斯')

    document.title = 'Session B — DSH Local Build'
    rewriteDocumentTitle(document, 'en')
    expect(document.title).toBe('Session B — URJARVIS')
    document.title = ''
  })
})
