/**
 * Appearance Skin plugin extension (`Settings -> Appearance Skin`).
 * Supports 3 curated visual themes (`obsidian` default, `editorial-ivory`, `classic`),
 * stored in localStorage and applied immediately on `document.body.dataset.urjarvisSkin`.
 */

import type { Context as ClientContext } from '@deepseek-ai/cordis'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import { useState, type ReactNode } from 'react'
import { BRAND_LOCALE_NS, type JarvisBrandLocaleKey } from './locales.ts'
import { JARVIS_SKIN_CSS } from './skin-css.ts'

/** localStorage key holding the selected URJARVIS skin id. */
export const JARVIS_SKIN_STORAGE_KEY = 'urjarvis.ui.skin'
/** Default skin applied when nothing is stored or storage is unreadable. */
export const DEFAULT_JARVIS_SKIN = 'obsidian'
/** Curated skin ids in settings-card order. */
export const JARVIS_SKINS = ['obsidian', 'editorial-ivory', 'classic'] as const
/** One curated skin identifier accepted by {@link setJarvisSkin}. */
export type JarvisSkinId = (typeof JARVIS_SKINS)[number]

const VALID_SKIN_SET = new Set<string>(JARVIS_SKINS)

/**
 * Fall back to the default skin for an unknown or missing id.
 * @param id - Stored skin id or `null`/`undefined`.
 * @returns A valid skin id.
 */
export function normalizeJarvisSkin(id: string | null | undefined): JarvisSkinId {
  return id !== null && id !== undefined && VALID_SKIN_SET.has(id)
    ? (id as JarvisSkinId)
    : DEFAULT_JARVIS_SKIN
}

/**
 * Read the persisted skin id, falling back to the default when storage is unavailable.
 * @returns Stored or default skin id.
 */
export function readJarvisSkin(): JarvisSkinId {
  try {
    const val = typeof window !== 'undefined'
      ? window.localStorage.getItem(JARVIS_SKIN_STORAGE_KEY)
      : null
    return normalizeJarvisSkin(val)
  } catch (error) {
    // Storage may throw in sandboxed or quota-exhausted contexts; the default skin needs no persisted state.
    void error
    return DEFAULT_JARVIS_SKIN
  }
}

/**
 * Apply a skin to `document.body.dataset.urjarvisSkin`, installing the shared stylesheet once
 * and broadcasting `urjarvis:skin-change`.
 * @param id - Requested or stored skin id.
 * @returns Normalized skin id that was applied.
 */
export function applyJarvisSkinToDom(id: string | null | undefined): JarvisSkinId {
  const next = normalizeJarvisSkin(id)
  if (typeof document === 'undefined') return next
  let styleEl = document.head.querySelector('style[data-urjarvis-skin-css="1"]')
  if (!styleEl) {
    styleEl = document.createElement('style')
    styleEl.setAttribute('data-urjarvis-skin-css', '1')
    styleEl.textContent = JARVIS_SKIN_CSS
    document.head.append(styleEl)
  }
  document.body.dataset.urjarvisSkin = next
  if (typeof window !== 'undefined' && typeof CustomEvent === 'function') {
    try {
      window.dispatchEvent(new CustomEvent('urjarvis:skin-change', { detail: next }))
    } catch (error) {
      // Some synthetic environments reject CustomEvent constructors; the DOM attribute already reflects the skin.
      void error
    }
  }
  return next
}

/**
 * Persist the selected skin id and apply it to the document immediately.
 * @param id - Requested skin id; unknown ids fall back to the default.
 * @returns Normalized skin id that was applied.
 */
export function setJarvisSkin(id: string): JarvisSkinId {
  const next = normalizeJarvisSkin(id)
  try {
    if (typeof window !== 'undefined') {
      window.localStorage.setItem(JARVIS_SKIN_STORAGE_KEY, next)
    }
  } catch (error) {
    // Storage may be blocked or full; the in-memory DOM skin switch still applies for this session.
    void error
  }
  return applyJarvisSkinToDom(next)
}

interface SkinCardDescriptor {
  readonly id: JarvisSkinId
  readonly tagKey: JarvisBrandLocaleKey
  readonly nameKey: JarvisBrandLocaleKey
  readonly descKey: JarvisBrandLocaleKey
  readonly accent: string
  readonly swatches: readonly [string, string, string, string]
}

/** Curated skin cards rendered by {@link JarvisSkinSection}. */
export const CURATED_SKIN_CARDS: readonly SkinCardDescriptor[] = [
  {
    id: 'obsidian',
    tagKey: 'skin.obsidian.tag',
    nameKey: 'skin.obsidian.name',
    descKey: 'skin.obsidian.desc',
    accent: '#f97316',
    swatches: ['#0b0a09', '#171513', '#f97316', '#f3efe8'],
  },
  {
    id: 'editorial-ivory',
    tagKey: 'skin.editorial-ivory.tag',
    nameKey: 'skin.editorial-ivory.name',
    descKey: 'skin.editorial-ivory.desc',
    accent: '#dc2626',
    swatches: ['#f2ece2', '#faf7f1', '#dc2626', '#1b1917'],
  },
  {
    id: 'classic',
    tagKey: 'skin.classic.tag',
    nameKey: 'skin.classic.name',
    descKey: 'skin.classic.desc',
    accent: '#4d93f8',
    swatches: ['#151517', '#232324', '#4d93f8', '#f5f6f7'],
  },
] as const

function SkinIcon(): ReactNode {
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
      <circle cx="12" cy="12" r="9" />
      <path d="M14.31 8l5.74 9.94M9.69 8h11.48M7.38 12l5.74-9.94M9.69 16L3.95 6.06M14.31 16H2.83M16.62 12l-5.74 9.94" />
    </svg>
  )
}

/** Props for {@link JarvisSkinSection}; `t` is the brand namespace translator supplied by the slot runtime. */
export type JarvisSkinSectionProps = PropsLocale<typeof BRAND_LOCALE_NS>

/**
 * Render the Appearance Skin settings card grid with live selection state.
 * @param props - Brand namespace translator.
 * @returns Skin picker markup.
 */
export function JarvisSkinSection({ t }: JarvisSkinSectionProps): ReactNode {
  const [active, setActive] = useState<JarvisSkinId>(readJarvisSkin)

  const handleSelect = (id: JarvisSkinId): void => {
    setActive(setJarvisSkin(id))
  }

  return (
    <div data-urjarvis-settings="skin" style={{ color: 'var(--dsw-alias-label-primary)', fontSize: 13.5, lineHeight: '21px' }}>
      <div style={{ marginBottom: 14 }}>
        <div style={{ fontSize: 16, fontWeight: 600, marginBottom: 4 }}>{t('skin.title')}</div>
        <div style={{ color: 'var(--dsw-alias-label-secondary)', fontSize: 12.5 }}>{t('skin.subtitle')}</div>
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 12 }}>
        {CURATED_SKIN_CARDS.map((skin) => {
          const selected = active === skin.id
          return (
            <button
              key={skin.id}
              type="button"
              data-urjarvis-skin-option={skin.id}
              aria-pressed={selected}
              onClick={() => { handleSelect(skin.id) }}
              style={{
                boxSizing: 'border-box',
                cursor: 'pointer',
                display: 'flex',
                flexDirection: 'column',
                justifyContent: 'space-between',
                gap: 12,
                padding: '14px 16px',
                borderRadius: 12,
                border: selected
                  ? `1.5px solid ${skin.accent}`
                  : '1px solid var(--dsw-alias-border-l2, rgba(127,127,127,0.18))',
                background: selected
                  ? `color-mix(in srgb, ${skin.accent} 10%, var(--dsw-alias-bg-layer-1, transparent))`
                  : 'var(--dsw-alias-bg-layer-1, rgba(127,127,127,0.03))',
                textAlign: 'left',
                transition: 'border-color 0.14s ease, background-color 0.14s ease',
              }}
            >
              <div>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginBottom: 6 }}>
                  <span style={{ fontSize: 14, fontWeight: 600, color: 'var(--dsw-alias-label-primary)' }}>
                    {t(skin.nameKey)}
                  </span>
                  <span
                    style={{
                      fontSize: 10.5,
                      fontWeight: 600,
                      fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
                      color: selected ? skin.accent : 'var(--dsw-alias-label-tertiary)',
                    }}
                  >
                    {selected ? t('skin.inUse') : t(skin.tagKey)}
                  </span>
                </div>
                <div style={{ fontSize: 12, lineHeight: '18px', color: 'var(--dsw-alias-label-secondary)' }}>
                  {t(skin.descKey)}
                </div>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                {skin.swatches.map((hex, i) => (
                  <span
                    key={i}
                    style={{
                      width: 22,
                      height: 12,
                      borderRadius: 3,
                      background: hex,
                      border: '1px solid rgba(127,127,127,0.28)',
                    }}
                  />
                ))}
              </div>
            </button>
          )
        })}
      </div>
    </div>
  )
}

/**
 * Apply the active skin to `document.body` and register the Appearance Skin settings section.
 * @param ctx - Client runtime context providing slots and locale.
 */
export function mountJarvisSkin(ctx: ClientContext): void {
  const t = ctx.locale.bind(BRAND_LOCALE_NS)
  ctx.effect(() => {
    applyJarvisSkinToDom(readJarvisSkin())
    return () => {
      if (typeof document !== 'undefined') {
        delete document.body.dataset.urjarvisSkin
        document.head.querySelector('style[data-urjarvis-skin-css="1"]')?.remove()
      }
    }
  }, 'ui-brand-jarvis: studio UI skin')

  ctx.slots.inject('settings.section', () =>
    ctx.slots.register({
      name: 'settings.section',
      id: 'urjarvis-skin',
      order: 42,
      locale: BRAND_LOCALE_NS,
      label: () => t('skin.nav'),
    }, JarvisSkinSection))

  ctx.slots.inject('settings.section.icon', () =>
    ctx.slots.register({
      name: 'settings.section.icon',
      id: 'urjarvis-skin',
    }, SkinIcon))
}
