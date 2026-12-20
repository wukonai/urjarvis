/**
 * Edition-locked User Agreement & Disclaimer section (`Settings -> Terms & Privacy`).
 * Displays Mainland China legal terms in the CN edition (`贾维斯`) and international
 * MIT/local-first terms in the Global edition (`URJARVIS`), with 8-language UI chrome.
 */

import type { Context as ClientContext } from '@deepseek-ai/cordis'
import type { InjectFace, PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import type { ReactNode } from 'react'
import { BRAND_LOCALE_NS } from './locales.ts'
import { isCnEdition, productNameFor } from './product-text.ts'
import { USER_AGREEMENT_CN_ZH, USER_AGREEMENT_GLOBAL_EN } from './terms-text.ts'

export interface JarvisTermsInjected {
  readonly locale: string
  readonly edition?: 'cn' | 'global'
}

export type JarvisTermsProps = PropsLocale<typeof BRAND_LOCALE_NS> & InjectFace<JarvisTermsInjected>

function TermsIcon(): ReactNode {
  return (
    <svg
      width={16}
      height={16}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.7}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
      <polyline points="14 2 14 8 20 8" />
      <line x1="8" y1="13" x2="16" y2="13" />
      <line x1="8" y1="17" x2="13" y2="17" />
    </svg>
  )
}

export function JarvisTermsSection({ locale, edition, t }: JarvisTermsProps): ReactNode {
  const cn = isCnEdition(locale, edition)
  const product = productNameFor(locale, edition)
  const fullText = cn ? USER_AGREEMENT_CN_ZH : USER_AGREEMENT_GLOBAL_EN
  const cards = [
    [t('terms.card1.title'), t('terms.card1.desc')],
    [t('terms.card2.title'), t('terms.card2.desc')],
    [t('terms.card3.title'), t('terms.card3.desc')],
  ] as const

  return (
    <div data-urjarvis-settings="terms" style={{ color: 'var(--dsw-alias-label-primary)', fontSize: 13.5, lineHeight: '21px' }}>
      <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap', marginBottom: 12 }}>
        <div>
          <div style={{ fontSize: 16, fontWeight: 600, marginBottom: 4 }}>{t('terms.title')}</div>
          <div style={{ color: 'var(--dsw-alias-label-secondary)', fontSize: 12.5 }}>
            {cn ? t('terms.subtitleCn') : t('terms.subtitleGlobal', { product })}
          </div>
        </div>
        <span
          data-urjarvis-terms-status="1"
          style={{
            padding: '2px 9px',
            borderRadius: 999,
            fontSize: 11.5,
            fontWeight: 600,
            background: 'rgba(42, 157, 75, 0.14)',
            color: 'var(--dsw-alias-state-success-primary, #2a9d4b)',
          }}
        >
          {cn ? t('terms.badgeCn') : t('terms.badgeGlobal')}
        </span>
      </div>

      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))',
          gap: 8,
          marginBottom: 12,
        }}
      >
        {cards.map(([title, desc], i) => (
          <div
            key={i}
            style={{
              padding: '10px 12px',
              borderRadius: 10,
              border: '0.5px solid var(--dsw-alias-border-l3, rgba(127,127,127,0.16))',
              background: 'var(--dsw-alias-bg-layer-2, rgba(127,127,127,0.04))',
            }}
          >
            <div style={{ fontSize: 12.5, fontWeight: 600, marginBottom: 3 }}>{title}</div>
            <div style={{ fontSize: 12, lineHeight: '17px', color: 'var(--dsw-alias-label-secondary)' }}>{desc}</div>
          </div>
        ))}
      </div>

      <div
        data-urjarvis-terms-body="1"
        style={{
          maxHeight: 380,
          overflowY: 'auto',
          padding: '14px 16px',
          borderRadius: 10,
          border: '0.5px solid var(--dsw-alias-border-l2, rgba(127,127,127,0.18))',
          background: 'var(--dsw-alias-bg-layer-1, rgba(127,127,127,0.02))',
          whiteSpace: 'pre-wrap',
          fontSize: 12.5,
          lineHeight: '20px',
          color: 'var(--dsw-alias-label-secondary)',
        }}
      >
        {fullText}
      </div>
    </div>
  )
}

/**
 * Register the edition-matched Terms & Disclaimer section into Settings.
 */
export function mountJarvisTerms(ctx: ClientContext): void {
  const t = ctx.locale.bind(BRAND_LOCALE_NS)
  ctx.slots.inject('settings.section', () =>
    ctx.slots.register({
      name: 'settings.section',
      id: 'urjarvis-terms',
      order: 45,
      locale: BRAND_LOCALE_NS,
      label: () => t('terms.nav'),
      inject: (): JarvisTermsInjected => ({ locale: ctx.locale.getSnapshot().active }),
    }, JarvisTermsSection))

  ctx.slots.inject('settings.section.icon', () =>
    ctx.slots.register({
      name: 'settings.section.icon',
      id: 'urjarvis-terms',
    }, TermsIcon))
}
