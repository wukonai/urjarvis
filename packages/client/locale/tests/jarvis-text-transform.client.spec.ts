// @vitest-environment jsdom
/** `LocaleRuntime.transformText`, the seam a brand plugin uses to rename the product. */
import { describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { LocaleRuntime, type LocaleSnapshot } from '@deepseek-ai/dsh-client-locale/client'

function runtime() {
  const ctx = new Context()
  const events: LocaleSnapshot[] = []
  const locale = new LocaleRuntime(ctx)
  // The single-locale form takes namespaces outside the typed table, as upstream tests do.
  locale.register('product', 'en', { about: 'About DeepSeek Harness, {name}' })
  locale.register('product', 'zh', { about: '关于 DeepSeek Harness，{name}' })
  locale.subscribe(() => { events.push(locale.getSnapshot()) })
  return { locale, events }
}

describe('locale text transforms', () => {
  it('rewrites templates registered before and after the transform, then substitutes parameters', () => {
    const { locale, events } = runtime()
    const t = locale.bind('product')
    const seen: string[] = []
    const dispose = locale.transformText((text, active) => {
      seen.push(active)
      return text.replace('DeepSeek Harness', active === 'zh' ? '贾维斯' : 'URJARVIS')
    })
    expect(events).toHaveLength(1)
    locale.setLocale('en')
    expect(t('about', { name: '{name}' })).toBe('About URJARVIS, {name}')
    locale.register('later', 'en', { title: 'DeepSeek Harness' })
    expect(locale.bind('later')('title')).toBe('URJARVIS')
    expect(seen).toContain('en')

    dispose()
    expect(t('about', { name: 'Ada' })).toBe('About DeepSeek Harness, Ada')
    const published = events.length
    dispose()
    expect(events).toHaveLength(published)
  })

  it('rewrites package text, plain or per language', () => {
    const { locale } = runtime()
    locale.setLocale('zh')
    expect(locale.resolveText('DeepSeek Harness plugin')).toBe('DeepSeek Harness plugin')
    locale.transformText(text => text.replace('DeepSeek Harness', '贾维斯'))
    expect(locale.resolveText('DeepSeek Harness plugin')).toBe('贾维斯 plugin')
    expect(locale.resolveText({ en: 'DeepSeek Harness', zh: 'DeepSeek Harness 插件' })).toBe('贾维斯 插件')
  })

  it('applies several transforms in registration order and to missing keys', () => {
    const { locale } = runtime()
    locale.setLocale('en')
    locale.transformText(text => `${text}!`)
    locale.transformText(text => text.toUpperCase())
    expect(locale.bind('product')('about')).toBe('ABOUT DEEPSEEK HARNESS, {NAME}!')
    expect(locale.bind('product')('missing')).toBe('MISSING!')
  })

  it('tells each transform which dictionary namespace the text comes from', () => {
    const { locale } = runtime()
    locale.setLocale('en')
    const seen: (string | undefined)[] = []
    locale.transformText((text, _locale, namespace) => {
      seen.push(namespace)
      return namespace === 'product' ? text.replace('DeepSeek', 'URJARVIS') : text
    })
    expect(locale.bind('product')('about', { name: 'Ada' })).toBe('About URJARVIS Harness, Ada')
    expect(locale.resolveText('DeepSeek models')).toBe('DeepSeek models')
    expect(seen).toEqual(['product', undefined])
  })
})
