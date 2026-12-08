/**
 * The URJARVIS (贾维斯) brand for the web app built from this fork, applied at build time so
 * Rakazo's own sources and catalogs stay as upstream ships them.
 *
 * - Every translated message: "Rakazo" becomes 贾维斯 in Chinese and URJARVIS in other languages.
 * - The page title and the installed app's name.
 * - Simplified Chinese is the default language for anyone who hasn't chosen one.
 *
 * Off under Vitest, so Rakazo's tests keep checking upstream text, and with URJARVIS_BRAND=off.
 */
import type { Plugin } from "vite";

/** Product name in Chinese text (Simplified and Traditional, as in the zero desktop app). */
export const PRODUCT_NAME_ZH = "贾维斯";
/** Product name in English and every other language. */
export const PRODUCT_NAME = "URJARVIS";
/** Language for people who haven't chosen one; `VITE_DEFAULT_UI_LOCALE` overrides it. */
export const DEFAULT_UI_LOCALE = "zh-CN";

const UPSTREAM_NAME = /Rakazo/gu;
/** Han, kana and CJK or full-width punctuation: no space belongs between these and a Han name. */
const CJK_NEIGHBOUR = String.raw`[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}　-〿＀-￯]`;
const SPACE_BEFORE_HAN_NAME = new RegExp(
  String.raw`(?<=${CJK_NEIGHBOUR}) (?=${PRODUCT_NAME_ZH})`,
  "gu",
);
const SPACE_AFTER_HAN_NAME = new RegExp(
  String.raw`(?<=${PRODUCT_NAME_ZH}) (?=${CJK_NEIGHBOUR})`,
  "gu",
);
/** A compiled Lingui catalog module, such as packages/i18n/locales/zh-CN/messages.po. */
const CATALOG_MODULE =
  /[\\/]locales[\\/]([A-Za-z]{2,3}(?:-[A-Za-z0-9]+)*)[\\/]messages\.po(?:\?.*)?$/u;
const MANIFEST_FILE = "site.webmanifest";

/** @returns 贾维斯 for Chinese, URJARVIS otherwise. */
export function productNameFor(locale: string): string {
  return /^zh(?:-|$)/iu.test(locale) ? PRODUCT_NAME_ZH : PRODUCT_NAME;
}

/**
 * Renames the product in one piece of text, or in the code of a compiled catalog: message ids
 * are hashes, so "Rakazo" only ever appears in message text. A Han name also drops the spaces
 * upstream put between the Latin name and CJK text ("登录 Rakazo" becomes "登录贾维斯").
 */
export function brandText(text: string, locale: string): string {
  const name = productNameFor(locale);
  const renamed = text.replace(UPSTREAM_NAME, name);
  if (name !== PRODUCT_NAME_ZH || renamed === text) return renamed;
  return renamed.replace(SPACE_BEFORE_HAN_NAME, "").replace(SPACE_AFTER_HAN_NAME, "");
}

/** The locale of a compiled catalog module, or undefined for any other module. */
export function catalogLocale(id: string): string | undefined {
  return CATALOG_MODULE.exec(id)?.[1];
}

/** The page shell names the product before any catalog loads, so it uses the default language. */
export function brandIndexHtml(html: string): string {
  return brandText(html, DEFAULT_UI_LOCALE);
}

/** The installed app's name, in the default language. */
export function brandManifest(source: string): string {
  const manifest = JSON.parse(source) as { name?: string; short_name?: string };
  return JSON.stringify(
    {
      ...manifest,
      name: `${PRODUCT_NAME_ZH} ${PRODUCT_NAME}`,
      short_name: productNameFor(DEFAULT_UI_LOCALE),
    },
    null,
    2,
  );
}

export function brandEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.VITEST === undefined && env.URJARVIS_BRAND !== "off";
}

/** List after rakazoPwa: the manifest is renamed after that plugin emits it. */
export function urjarvisBrand(enabled = brandEnabled()): Plugin {
  return {
    name: "urjarvis-brand",
    enforce: "post",
    config() {
      // Vite reads VITE_* from the environment after the config hooks run.
      if (enabled) process.env.VITE_DEFAULT_UI_LOCALE ??= DEFAULT_UI_LOCALE;
    },
    transform(code, id) {
      const locale = enabled ? catalogLocale(id) : undefined;
      if (locale === undefined || !code.includes("Rakazo")) return null;
      return { code: brandText(code, locale), map: null };
    },
    transformIndexHtml(html) {
      return enabled ? brandIndexHtml(html) : html;
    },
    generateBundle(_options, bundle) {
      const manifest = bundle[MANIFEST_FILE];
      if (!enabled || manifest?.type !== "asset") return;
      const source = manifest.source;
      manifest.source = brandManifest(
        typeof source === "string" ? source : new TextDecoder().decode(source),
      );
    },
  };
}
