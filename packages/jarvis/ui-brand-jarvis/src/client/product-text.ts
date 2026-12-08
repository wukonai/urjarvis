/**
 * Product naming for interface text. Mirrors `renameProduct` in apps/desktop/src/jarvis-brand.ts,
 * which names the product in the Electron shell; tests/brand.client.spec.tsx checks that both give
 * the same text.
 */

/** Product name in Simplified Chinese text. */
export const PRODUCT_NAME_ZH = '贾维斯'
/** Product name in English and every other language. */
export const PRODUCT_NAME = 'URJARVIS'

const UPSTREAM_PRODUCT_NAME = 'DeepSeek Harness'
const UPSTREAM_SHORT_PRODUCT_TEXT = /\bHarness\b/gu
const HAN_NAME = /^\p{Script=Han}+$/u
/** Han, kana and CJK or full-width punctuation: no space belongs between these and a Han name. */
const CJK_NEIGHBOUR = String.raw`[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\u3000-\u303f\uff00-\uffef]`

/**
 * Product name for one interface language.
 * @param locale - BCP 47-style locale id, such as `zh`, `zh-CN` or `en`.
 * @returns 贾维斯 for Chinese, URJARVIS otherwise.
 */
export function productNameFor(locale: string): string {
  return /^zh(?:-|$)/iu.test(locale) ? PRODUCT_NAME_ZH : PRODUCT_NAME
}

/**
 * Rename the upstream product inside one piece of interface text.
 * @param text - Upstream text.
 * @param name - Product name for this text's language.
 * @returns Text naming `name` wherever upstream named "DeepSeek Harness" or "Harness". A Han name
 *   also drops the spaces upstream put between the Latin product name and CJK text.
 */
export function renameProduct(text: string, name: string): string {
  const renamed = text.replaceAll(UPSTREAM_PRODUCT_NAME, name).replace(UPSTREAM_SHORT_PRODUCT_TEXT, name)
  if (!HAN_NAME.test(name) || renamed === text) return renamed
  return tightenHanName(renamed, name)
}

/** Drop the spaces upstream put between a Latin name and CJK text, now that the name is Han. */
function tightenHanName(text: string, name: string): string {
  return text
    .replace(new RegExp(String.raw`(?<=${CJK_NEIGHBOUR}) (?=${name})`, 'gu'), '')
    .replace(new RegExp(String.raw`(?<=${name}) (?=${CJK_NEIGHBOUR})`, 'gu'), '')
}

/**
 * The interface-text rewrite the brand plugin registers with the locale runtime. "DeepSeek" alone names
 * DeepSeek (for example as a model provider on the Models page) and stays.
 * @param text - Upstream template.
 * @param locale - Active locale id.
 * @param namespace - Dictionary namespace, absent for package text.
 * @returns The rewritten template.
 */
export function brandInterfaceText(text: string, locale: string, namespace?: string): string {
  const name = productNameFor(locale)
  if (namespace === HERO_NAMESPACE && UPSTREAM_HERO_SLOGANS.has(text)) return name
  if (namespace === SETTINGS_NAMESPACE) {
    const withoutTrajectory = UPSTREAM_TRAJECTORY_MENTIONS.get(text)
    if (withoutTrajectory !== undefined) return renameProduct(withoutTrajectory, name)
  }
  if (namespace === CHAT_NAMESPACE) {
    const plain = UPSTREAM_THINKING_PUNS.get(text)
    if (plain !== undefined) return plain
  }
  return renameProduct(text, name)
}

/** Namespace of the chat transcript (ui-chat). */
const CHAT_NAMESPACE = 'chat'

/**
 * The Chinese "thinking" indicator in the chat transcript (ui-chat `chat.deepDiving` and `chat.deepDivingFor`)
 * plays on DeepSeek's Chinese name, 深度求索. URJARVIS says 深度思考 instead. Other languages say "deep diving"
 * without the name and stay. Tests check the list against upstream's dictionary.
 */
export const UPSTREAM_THINKING_PUNS: ReadonlyMap<string, string> = new Map([
  ['深度求索中', '深度思考中'],
  ['深度求索中，用时 {duration} ···', '深度思考中，用时 {duration} ···'],
])

/** Namespace of the General settings page (ui-settings-general). */
const SETTINGS_NAMESPACE = 'settings'

/**
 * The developer-tools description on the General settings page in each upstream language, mapped to the same
 * list without the run trajectory view, which the URJARVIS bundle hides. Tests
 * check the list against upstream's dictionaries.
 */
export const UPSTREAM_TRAJECTORY_MENTIONS: ReadonlyMap<string, string> = new Map([
  ['开启后，显示轨迹、本轮代码差异，可选择完整的 Agent 预设切换', '开启后，显示本轮代码差异，可选择完整的 Agent 预设切换'],
  ['Shows trajectory, code diffs, and all Agent presets', 'Shows code diffs and all Agent presets'],
  ['軌跡、コード差分、すべてのエージェントプリセットを表示します', 'コード差分とすべてのエージェントプリセットを表示します'],
  [
    'Muestra la trayectoria, las diferencias de código y todos los ajustes preestablecidos del agente.',
    'Muestra las diferencias de código y todos los ajustes preestablecidos del agente.',
  ],
  ["Affiche la trajectoire, les différences de code et tous les préréglages d'agent", "Affiche les différences de code et tous les préréglages d'agent"],
  ['Zeigt Ausführungsverlauf, Codeunterschiede und alle Agentenvoreinstellungen an', 'Zeigt Codeunterschiede und alle Agentenvoreinstellungen an'],
  ['Показывает траекторию, различия в коде и все настройки агента.', 'Показывает различия в коде и все настройки агента.'],
  ['Mostra trajetória, diferenças de código e todas as predefinições do agente', 'Mostra diferenças de código e todas as predefinições do agente'],
])

/** Namespace of the home hero (ui-conversation). */
const HERO_NAMESPACE = 'conversation'

/**
 * DeepSeek's slogan, which upstream shows as the home headline (ui-conversation `hero.headline`) in each
 * language. The URJARVIS home names the product instead; tests check the list against upstream's dictionaries.
 */
export const UPSTREAM_HERO_SLOGANS: ReadonlySet<string> = new Set([
  '探索未至之境', 'Into the Unknown', '未知への挑戦', 'Hacia lo desconocido', "Dans l'inconnu", 'Ins Unbekannte',
  'В неизвестность', 'Para o desconhecido',
])
