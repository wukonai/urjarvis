/**
 * URJARVIS (贾维斯) product identity for the Desktop shell.
 *
 * Keeps the DeepSeek Harness sources intact and applies the URJARVIS identity at the seams where
 * the shell reads a product name, application ID, URL scheme, artifact name or home directory.
 * Each seam asks `activeDesktopBrand()`.
 *
 * Upstream tests keep checking upstream behaviour unchanged: under Vitest (`VITEST` set) the
 * active brand is the upstream one unless `JARVIS_BRAND=jarvis` asks otherwise. Builds, packaging
 * and the running application use the URJARVIS brand. `tests/jarvis-brand.spec.ts` checks it.
 *
 * Keep this module free of Node imports: `locale.ts` reaches it from sandboxed preload bundles.
 */

/** Sealed URJARVIS distribution edition (`cn` for Mainland China, `global` for Global). */
export type JarvisEdition = 'cn' | 'global'

/** Environment variable that selects a URJARVIS distribution edition (`cn` or `global`). */
export const EDITION_ENV = 'URJARVIS_EDITION'

/** One complete product identity the shell can present. */
export interface DesktopBrand {
  readonly id: 'jarvis' | 'upstream'
  /** Sealed URJARVIS distribution edition (`cn` or `global`), or undefined for upstream DeepSeek Harness. */
  readonly edition: JarvisEdition | undefined
  /** Name the operating system shows: install folder, Start menu, Dock, uninstall list, installer pages. */
  readonly productName: string
  /** Executable and macOS `.app` bundle file name; undefined keeps electron-builder's `productName` default. */
  readonly executableName: string | undefined
  /** ASCII Windows `.exe` stem when `productName` contains CJK characters (keeping `dsh.cmd` codepage-safe). */
  readonly windowsExecutableName?: string | undefined
  /**
   * Electron `app.name`, written as `productName` into the packaged manifest. Electron keeps user data,
   * the Chromium profile and the single-instance lock under `<appData>/<applicationName>`, so it must
   * differ from every other product on the machine. Undefined keeps the manifest's package name.
   */
  readonly applicationName: string | undefined
  /** Name in Desktop UI text for English and every non-Chinese language. */
  readonly displayName: string
  /** Name in Desktop UI text for Simplified Chinese. */
  readonly displayNameZh: string
  /** Legal publisher shown in file properties and the installer. */
  readonly company: string
  /** Holder named by the copyright line; upstream names the product through electron-builder's macro. */
  readonly copyrightHolder: string
  /** Reverse-DNS application ID used when the packaging environment does not choose one. */
  readonly appId: string
  /** Custom URL scheme the packaged application registers (`<scheme>://open`). */
  readonly protocolScheme: string
  /** File-name prefix of installers, disk images and update archives. */
  readonly artifactPrefix: string
  /** Directory under the user's home that holds product data when `DSH_HOME` is unset. */
  readonly homeDirName: string
  /**
   * Profile bundles Desktop composes after the upstream web template's, in order; the last is the brand's
   * own layer. Profiles created before a release listed a bundle receive it once
   * (src/jarvis-profile-bundles.ts).
   */
  readonly bundles: readonly string[]
  /** HTTPS origin of the production update feed and installers, without a path. */
  readonly updateOrigin: string
  /** Path under `updateOrigin` that holds the feeds (`<prefix>/feeds/<target>/`) and binaries. */
  readonly updatePathPrefix: string
  /**
   * Windows name for the `dsh` command's ownership record (`HKCU\Software\<owner>\Command`) and its
   * lock; undefined keeps upstream's `DeepSeekHarness`. The command itself is still named `dsh`.
   */
  readonly commandOwner: string | undefined
  /**
   * Wordmark on the client's boot page, shown before any plugin loads (so the brand plugin cannot
   * reach it); undefined keeps upstream's `HARNESS`. Reaches the client as `DSH_CLIENT_BOOT_WORDMARK`
   * (scripts/client-build-environment.ts).
   */
  readonly bootWordmark: string | undefined
  /**
   * Whether the shell opens DeepSeek's native welcome window (DeepSeek sign-in or a DeepSeek API key) before the
   * workspace and follows DeepSeek's account stream. A brand without it enters the workspace directly so the user
   * configures models in Settings.
   */
  readonly nativeWelcome: boolean
}

/**
 * URJARVIS identity. The application ID, scheme, artifact prefix, home and user-data directories stay
 * distinct from DeepSeek Harness so both applications can be installed side by side on the same machine.
 */
export const JARVIS_BRAND: DesktopBrand = Object.freeze({
  id: 'jarvis',
  edition: 'global',
  productName: 'URJARVIS',
  executableName: 'URJARVIS',
  windowsExecutableName: 'URJARVIS',
  applicationName: 'URJARVIS Agent',
  displayName: 'URJARVIS',
  displayNameZh: 'URJARVIS',
  company: 'WukonAI',
  copyrightHolder: 'WukonAI',
  appId: 'com.wukonai.urjarvis',
  protocolScheme: 'urjarvis-agent',
  artifactPrefix: 'URJARVIS',
  homeDirName: '.urjarvis-agent',
  // forge-bundle enables worktree per Session, the Changes view with line comments, and pull request status.
  bundles: Object.freeze(['@deepseek-ai/dsh-experimental-forge-bundle', '@urjarvis/dsh-jarvis-bundle']),
  updateOrigin: 'https://wukonai.com',
  updatePathPrefix: 'downloads/urjarvis-agent',
  commandOwner: 'URJARVISAgent',
  bootWordmark: 'URJARVIS',
  nativeWelcome: false,
})

/**
 * Mainland China identity (`贾维斯`, `wukonai.cn` only). Uses its own Chinese `.app` bundle (`贾维斯.app`),
 * separate home/user-data directories, auto-updates from `https://wukonai.cn`, and seals `dshJarvisEdition: "cn"`.
 */
export const JARVIS_CN_BRAND: DesktopBrand = Object.freeze({
  ...JARVIS_BRAND,
  edition: 'cn',
  productName: '贾维斯',
  executableName: undefined,
  windowsExecutableName: 'Jiaweisi',
  applicationName: 'Jiaweisi Agent',
  displayName: '贾维斯',
  displayNameZh: '贾维斯',
  appId: 'cn.urjarvis.agent',
  protocolScheme: 'jiaweisi-agent',
  artifactPrefix: 'jiaweisi',
  homeDirName: '.jiaweisi-agent',
  updateOrigin: 'https://wukonai.cn',
  commandOwner: 'JiaweisiAgent',
  bootWordmark: '贾维斯',
})

/** The identity upstream DeepSeek Harness ships, kept so upstream tests and comparisons stay exact. */
export const UPSTREAM_BRAND: DesktopBrand = Object.freeze({
  id: 'upstream',
  edition: undefined,
  productName: 'DeepSeek Harness',
  executableName: undefined,
  applicationName: undefined,
  displayName: 'DeepSeek Harness',
  displayNameZh: 'DeepSeek Harness',
  company: 'Hangzhou DeepSeek Artificial Intelligence Co., Ltd.',
  copyrightHolder: '${productName}',
  appId: 'com.deepseek.harness',
  protocolScheme: 'dsh',
  artifactPrefix: 'deepseek-harness',
  homeDirName: '.dsh',
  bundles: Object.freeze([]),
  updateOrigin: 'https://download.deepseek.com',
  updatePathPrefix: 'dsh-desk',
  commandOwner: undefined,
  bootWordmark: undefined,
  nativeWelcome: true,
})

/** Environment variable that selects a brand explicitly: `jarvis`, `jarvis-cn`, or `upstream`. */
export const BRAND_ENV = 'JARVIS_BRAND'

type BrandEnvironment = Readonly<Record<string, string | undefined>>

/** `process.env` where the runtime has one; client bundles compile this module without Node types. */
function processEnvironment(): BrandEnvironment | undefined {
  return (globalThis as { readonly process?: { readonly env?: BrandEnvironment } }).process?.env
}

function selectJarvisEditionBrand(env: BrandEnvironment | undefined): DesktopBrand {
  const edition = env?.[EDITION_ENV]?.trim()
  if (edition === undefined || edition === '' || edition === 'global') return JARVIS_BRAND
  if (edition === 'cn') return JARVIS_CN_BRAND
  throw new Error(`${EDITION_ENV} must be "cn" or "global", not "${edition}"`)
}

/**
 * Select the identity for this process.
 * @param env - Environment to read; defaults to `process.env` when the runtime has one.
 * @returns The selected URJARVIS edition (`JARVIS_BRAND` or `JARVIS_CN_BRAND`), or upstream under Vitest.
 */
export function activeDesktopBrand(env: BrandEnvironment | undefined = processEnvironment()): DesktopBrand {
  const selected = env?.[BRAND_ENV]
  if (selected === 'jarvis-cn') return JARVIS_CN_BRAND
  if (selected === 'jarvis') return selectJarvisEditionBrand(env)
  if (selected === 'upstream') return UPSTREAM_BRAND
  if (selected !== undefined && selected !== '') {
    throw new Error(`${BRAND_ENV} must be "jarvis", "jarvis-cn" or "upstream", not "${selected}"`)
  }
  const underVitest = env?.VITEST !== undefined && env.VITEST !== ''
  return underVitest ? UPSTREAM_BRAND : selectJarvisEditionBrand(env)
}

const UPSTREAM_PRODUCT_TEXT = 'DeepSeek Harness'
const UPSTREAM_SHORT_PRODUCT_TEXT = /\bHarness\b/gu
const HAN_NAME = /^\p{Script=Han}+$/u
/** Han, kana and CJK or full-width punctuation: no space belongs between these and a Han name. */
const CJK_NEIGHBOUR = String.raw`[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\u3000-\u303f\uff00-\uffef]`

/**
 * Rename the upstream product inside one piece of UI text.
 * @param text - Upstream text.
 * @param name - Product name for this text's language.
 * @returns Text naming `name` wherever upstream named "DeepSeek Harness" or "Harness". A Han name
 *   also drops the spaces upstream put between the Latin product name and CJK text, so
 *   "关于 DeepSeek Harness" becomes "关于贾维斯" rather than "关于 贾维斯".
 */
export function renameProduct(text: string, name: string): string {
  const renamed = text.replaceAll(UPSTREAM_PRODUCT_TEXT, name).replace(UPSTREAM_SHORT_PRODUCT_TEXT, name)
  if (!HAN_NAME.test(name) || renamed === text) return renamed
  return renamed
    .replace(new RegExp(String.raw`(?<=${CJK_NEIGHBOUR}) (?=${name})`, 'gu'), '')
    .replace(new RegExp(String.raw`(?<=${name}) (?=${CJK_NEIGHBOUR})`, 'gu'), '')
}

/**
 * Rename the product in every Desktop dictionary.
 * @param dictionaries - Upstream dictionaries keyed by language (`zh` is Simplified Chinese).
 * @param brand - Identity to apply; the upstream identity returns the dictionaries unchanged.
 * @returns Frozen dictionaries with the same languages and keys.
 */
export function brandDesktopDictionaries<T extends Readonly<Record<string, Readonly<Record<string, string>>>>>(
  dictionaries: T,
  brand: DesktopBrand = activeDesktopBrand(),
): { readonly [Language in keyof T]: { readonly [Key in keyof T[Language]]: string } } {
  if (brand.id === 'upstream') return dictionaries
  const branded: Record<string, Readonly<Record<string, string>>> = {}
  for (const [language, messages] of Object.entries(dictionaries)) {
    const name = language === 'zh' ? brand.displayNameZh : brand.displayName
    const entries = Object.entries(messages).map(([key, text]) => [key, renameProduct(text, name)] as const)
    branded[language] = Object.freeze(Object.fromEntries(entries))
  }
  return Object.freeze(branded) as { readonly [Language in keyof T]: { readonly [Key in keyof T[Language]]: string } }
}

/**
 * Rename the product in one installer dictionary. Installer pages show the operating-system
 * product name in every language, so custom installer text uses the same name.
 * @param texts - Upstream installer text keyed by NSIS string name.
 * @param brand - Identity to apply.
 * @returns A new dictionary with the same keys.
 */
export function brandInstallerTexts(
  texts: Readonly<Record<string, string>>,
  brand: DesktopBrand = activeDesktopBrand(),
): Record<string, string> {
  if (brand.id === 'upstream') return { ...texts }
  return Object.fromEntries(Object.entries(texts).map(([key, text]) => [key, renameProduct(text, brand.productName)]))
}

/**
 * The copyright line electron-builder writes into file properties and the macOS bundle.
 * @param brand - Identity to apply.
 * @param year - Copyright year.
 * @returns Upstream keeps electron-builder's `${productName}` macro; URJARVIS names the company.
 */
export function desktopCopyright(brand: DesktopBrand = activeDesktopBrand(), year = new Date().getFullYear()): string {
  return `Copyright © ${year} ${brand.copyrightHolder}`
}

/**
 * Executable stem electron-builder uses for binaries and macOS `.app` bundles (`appInfo.productFilename`).
 * @param brand - Identity to apply.
 * @param platform - Target operating system (`darwin` or `win32`).
 * @returns Platform executable stem (`windowsExecutableName` on Windows when configured, else `executableName ?? productName`).
 */
export function desktopExecutableName(
  brand: DesktopBrand = activeDesktopBrand(),
  platform: string = (globalThis as { readonly process?: { readonly platform?: string } }).process?.platform ?? 'darwin',
): string {
  if (platform === 'win32' && brand.windowsExecutableName !== undefined) return brand.windowsExecutableName
  return brand.executableName ?? brand.productName
}

/**
 * macOS `.app` bundle directory name produced by electron-builder.
 * @param brand - Identity to apply.
 * @returns `<executableName|productName>.app`.
 */
export function desktopAppBundleName(brand: DesktopBrand = activeDesktopBrand()): string {
  return `${desktopExecutableName(brand, 'darwin')}.app`
}
