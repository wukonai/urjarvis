/**
 * URJARVIS (贾维斯) brand occupants: sidebar mark and name, home hero mark and headline,
 * product naming in every interface text, running status rule, 3 curated appearance skins,
 * Models Quick-Fill & One-Click Switcher, and edition-matched Terms & Disclaimer.
 */
import type { Context as ClientContext } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import { JarvisBrandMark, JarvisBrandName } from './Brand.tsx'
import { BRAND_LOCALE_NS, BRAND_LOCALES } from './locales.ts'
import {
  brandInterfaceText, productNameFor, renameProduct, UPSTREAM_LOCAL_BUILD_TITLES,
} from './product-text.ts'
import { mountModelQuickFill } from './quick-fill.tsx'
import { hideRunningWhale } from './running-status.ts'
import { mountJarvisSkin } from './skin.tsx'
import { mountJarvisTerms } from './terms.tsx'

export { JarvisBrandMark, JarvisBrandName } from './Brand.tsx'
export type { JarvisBrandNameProps } from './Brand.tsx'
export { BRAND_LOCALE_NS, BRAND_LOCALES, de, en, es, fr, ja, pt, ru, zh } from './locales.ts'
export type { JarvisBrandLocaleKey } from './locales.ts'
export { hideRunningWhale, RUNNING_WHALE_RULE } from './running-status.ts'
export {
  activeEditionFor, brandInterfaceText, isCnEdition, PRODUCT_NAME, PRODUCT_NAME_ZH, productNameFor, renameProduct,
  UPSTREAM_CHAT_ACCOUNT_FAILURES, UPSTREAM_HERO_PREVIEWS, UPSTREAM_HERO_SLOGANS, UPSTREAM_LOCAL_BUILD_TITLES,
  UPSTREAM_THINKING_PUNS, UPSTREAM_TRAJECTORY_MENTIONS,
} from './product-text.ts'
export { ModelQuickFillPanel, mountModelQuickFill } from './quick-fill.tsx'
export type { ActivateDefaultModelResult, ModelQuickFillInjected, ModelQuickFillProps, QuickFillOperations, QuickFillSnapshot } from './quick-fill.tsx'
export {
  deriveKeyRef, normalizeBaseUrl, OFFICIAL_MODEL_PRESETS, orderedGroupsForEdition, orderedPresetsForEdition,
  effectiveRouteFor, matchPresetForBaseURL, parseClipboardPayload, slugifyRoute,
} from './quick-fill-utils.ts'
export type { ModelProtocol, OfficialModelPreset, ParsedClipboardConfig, PresetGroup, PresetKind, QuickFillTab } from './quick-fill-utils.ts'
export {
  applyJarvisSkinToDom, CURATED_SKIN_CARDS, DEFAULT_JARVIS_SKIN, JARVIS_SKINS, JARVIS_SKIN_STORAGE_KEY,
  JarvisSkinSection, mountJarvisSkin, normalizeJarvisSkin, readJarvisSkin, setJarvisSkin,
} from './skin.tsx'
export type { JarvisSkinId, JarvisSkinSectionProps } from './skin.tsx'
export { JarvisTermsSection, mountJarvisTerms } from './terms.tsx'
export type { JarvisTermsInjected, JarvisTermsProps } from './terms.tsx'
export { USER_AGREEMENT_CN_ZH, USER_AGREEMENT_GLOBAL_EN } from './terms-text.ts'

/** Required services: the UI slot registry and the interface text runtime. */
export const inject = ['slots', 'locale']

/**
 * Rewrite an already-set `document.title` once at boot when upstream localized fallback strings appeared before plugin load.
 * @param doc - Document whose title is rewritten in place.
 * @param locale - Active locale id used to choose the product name.
 */
export function rewriteDocumentTitle(doc: Document, locale: string): void {
  if (!doc.title) return
  const name = productNameFor(locale)
  let next = doc.title
  for (const fallback of UPSTREAM_LOCAL_BUILD_TITLES) {
    next = next.split(fallback).join(name)
  }
  next = renameProduct(next, name)
  if (next !== doc.title) doc.title = next
}

/**
 * Name the product in all interface text, fill sidebar/hero brand slots, and mount skin, quick-fill, and terms extensions.
 * @param ctx - Client root context.
 */
export function apply(ctx: ClientContext): void {
  ctx.effect(
    () => ctx.locale.register(BRAND_LOCALE_NS, BRAND_LOCALES),
    'ui-brand-jarvis: brand settings dictionaries',
  )
  ctx.effect(
    () => ctx.locale.transformText(brandInterfaceText),
    'ui-brand-jarvis: product name in interface text',
  )
  ctx.effect(() => hideRunningWhale(document), 'ui-brand-jarvis: no DeepSeek whale in the running status')
  ctx.slots.inject('sidebar.brand.mark', () =>
    ctx.slots.inject('sidebar.brand.name', function* () {
      yield ctx.slots.register({ name: 'sidebar.brand.mark' }, JarvisBrandMark)
      yield ctx.slots.register({
        name: 'sidebar.brand.name',
        inject: () => ({ locale: ctx.locale.getSnapshot().active }),
      }, JarvisBrandName)
    }))
  // The home hero leads its headline with this mark instead of DeepSeek's whale.
  ctx.slots.inject('conversation.hero.brand.mark', () =>
    ctx.slots.register({ name: 'conversation.hero.brand.mark' }, JarvisBrandMark))

  mountJarvisSkin(ctx)
  mountJarvisTerms(ctx)
  mountModelQuickFill(ctx)

  if (typeof document !== 'undefined') {
    rewriteDocumentTitle(document, ctx.locale.getSnapshot().active)
  }
}
