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
 * Product name for one interface language and distribution edition.
 * Compiled CN builds (`DSH_CLIENT_JARVIS_EDITION === "cn"`) always name `贾维斯`;
 * compiled Global builds (`DSH_CLIENT_JARVIS_EDITION === "global"`) always name `URJARVIS`;
 * uncompiled test/dev runs follow `edition` when passed, else `locale` (`贾维斯` for `zh*`, `URJARVIS` otherwise).
 * @param locale - BCP 47-style locale id, such as `zh`, `zh-CN` or `en`.
 * @param edition - Optional explicit distribution edition (`cn` or `global`).
 * @returns `贾维斯` or `URJARVIS`.
 */
export function activeEditionFor(locale: string, edition?: 'cn' | 'global'): 'cn' | 'global' {
  if (process.env.DSH_CLIENT_JARVIS_EDITION === 'cn' || edition === 'cn') return 'cn'
  if (process.env.DSH_CLIENT_JARVIS_EDITION === 'global' || edition === 'global') return 'global'
  return /^zh(?:-|$)/iu.test(locale) ? 'cn' : 'global'
}

/**
 * Whether the active distribution edition or locale selects the Mainland China track.
 * @param locale - Active interface locale id.
 * @param edition - Optional explicit edition override.
 * @returns `true` for the Mainland China track.
 */
export function isCnEdition(locale: string, edition?: 'cn' | 'global'): boolean {
  return activeEditionFor(locale, edition) === 'cn'
}

/**
 * Resolve the product name displayed for one locale and optional edition.
 * @param locale - Active interface locale id.
 * @param edition - Optional explicit edition override.
 * @returns `贾维斯` for the CN track, otherwise `URJARVIS`.
 */
export function productNameFor(locale: string, edition?: 'cn' | 'global'): string {
  return isCnEdition(locale, edition) ? PRODUCT_NAME_ZH : PRODUCT_NAME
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
  if (UPSTREAM_LOCAL_BUILD_TITLES.has(text)) return name
  if (namespace === HERO_NAMESPACE) {
    if (UPSTREAM_HERO_SLOGANS.has(text)) return name
    if (UPSTREAM_HERO_PREVIEWS.has(text)) return ''
  }
  if (namespace === SETTINGS_NAMESPACE) {
    const withoutTrajectory = UPSTREAM_TRAJECTORY_MENTIONS.get(text)
    if (withoutTrajectory !== undefined) return renameProduct(withoutTrajectory, name)
  }
  if (namespace === CHAT_NAMESPACE) {
    const plain = UPSTREAM_THINKING_PUNS.get(text)
    if (plain !== undefined) return plain
    const accountFailure = UPSTREAM_CHAT_ACCOUNT_FAILURES.get(text)
    if (accountFailure !== undefined) {
      return HAN_NAME.test(name) ? tightenHanName(accountFailure.replaceAll('{product}', name), name) : accountFailure.replaceAll('{product}', name)
    }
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

/**
 * Upstream chat turn-failure templates (`ui-chat` `message.failure.accountSignedOut` and `accountSignInRequired`)
 * that named DeepSeek account sign-in; rewritten to name the active product (`贾维斯` or `URJARVIS`).
 */
export const UPSTREAM_CHAT_ACCOUNT_FAILURES: ReadonlyMap<string, string> = new Map([
  ['任务已因退出 DeepSeek 登录而停止。', '任务已因退出 {product} 登录而停止。'],
  ['请先登录 DeepSeek，并确认请求地址支持账号认证。', '请先登录 {product}，或在「设置 → 模型」中配置模型密钥。'],
  ['Stopped because you signed out of DeepSeek.', 'Stopped because you signed out of {product}.'],
  ['Sign in to DeepSeek and ensure the request destination supports account authentication.', 'Sign in to {product} or configure a model API key in Settings → Models.'],
  ['DeepSeekからログアウトしたため停止しました。', '{product}からログアウトしたため停止しました。'],
  ['DeepSeekにログインし、リクエスト先がアカウント認証に対応していることを確認してください。', '{product}にログインするか、設定 → モデルで API キーを設定してください。'],
  ['Se detuvo porque cerró sesión en DeepSeek.', 'Se detuvo porque cerró sesión en {product}.'],
  ['Inicie sesión en DeepSeek y asegúrese de que el destino de la solicitud admita la autenticación de la cuenta.', 'Inicie sesión en {product} o configure una clave de API en Ajustes → Modelos.'],
  ['Arrêté car vous vous êtes déconnecté de DeepSeek.', 'Arrêté car vous vous êtes déconnecté de {product}.'],
  ["Connectez-vous à DeepSeek et assurez-vous que la destination de la demande prend en charge l'authentification du compte.", 'Connectez-vous à {product} ou configurez une clé API dans Paramètres → Modèles.'],
  ['Gestoppt, weil Sie sich von DeepSeek abgemeldet haben.', 'Gestoppt, weil Sie sich von {product} abgemeldet haben.'],
  ['Melden Sie sich bei DeepSeek an und stellen Sie sicher, dass das Anforderungsziel die Kontoauthentifizierung unterstützt.', 'Melden Sie sich bei {product} an oder konfigurieren Sie einen API-Schlüssel unter Einstellungen → Modelle.'],
  ['Остановлено, поскольку вы вышли из DeepSeek.', 'Остановлено, поскольку вы вышли из {product}.'],
  ['Войдите в DeepSeek и убедитесь, что пункт назначения запроса поддерживает аутентификацию учетной записи.', 'Войдите в {product} или настройте ключ API в разделе «Настройки → Модели».'],
  ['Interrompido porque você saiu de DeepSeek.', 'Interrompido porque você saiu de {product}.'],
  ['Faça login em DeepSeek e verifique se o destino da solicitação suporta autenticação de conta.', 'Faça login em {product} ou configure uma chave de API em Configurações → Modelos.'],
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

/**
 * Upstream home hero preview badges (`ui-conversation` `hero.preview`) in each language, suppressed to `""` so no
 * Preview badge renders beside the product title.
 */
export const UPSTREAM_HERO_PREVIEWS: ReadonlySet<string> = new Set([
  '预览版', 'Preview', 'プレビュー', 'Vista previa', 'Aperçu', 'Vorschau', 'Предварительный просмотр', 'Visualização',
])

/** Upstream source-build fallback titles (`locale` `brand.localBuild`) replaced with the product name. */
export const UPSTREAM_LOCAL_BUILD_TITLES: ReadonlySet<string> = new Set([
  'DSH 本地构建', 'DSH Local Build',
])
