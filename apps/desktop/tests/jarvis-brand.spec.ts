/**
 * The URJARVIS (贾维斯) identity the shell, installer and packaging apply.
 * Upstream suites run with the upstream identity under Vitest; this suite selects URJARVIS.
 */

import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { AppInfo, Packager } from 'app-builder-lib'
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import {
  activeDesktopBrand,
  brandDesktopDictionaries,
  brandInstallerTexts,
  desktopAppBundleName,
  desktopCopyright,
  desktopExecutableName,
  JARVIS_BRAND,
  JARVIS_CN_BRAND,
  renameProduct,
  UPSTREAM_BRAND,
} from '../src/jarvis-brand.ts'
import { desktopJarvisEdition } from '../src/update-channel.ts'
import { applyBrandHome, applyPackagedEdition } from '../src/jarvis-brand-environment.ts'
import { OFFERED_BRAND_BUNDLES_FILE, offerBrandBundles } from '../src/jarvis-profile-bundles.ts'
import { connectDesktopWelcome } from '../src/welcome-backend.ts'
import { brandClientBuildEnvironment } from '../../../scripts/client-build-environment.ts'
import { de, en, ja, zh } from '../src/locale.ts'

afterEach(() => {
  vi.unstubAllEnvs()
  vi.resetModules()
})

const FORGE_BUNDLE = '@deepseek-ai/dsh-experimental-forge-bundle'

interface BuilderConfigView {
  readonly win: { readonly icon: string }
  readonly nsis: { readonly installerIcon: string; readonly uninstallerIcon: string }
  readonly publish: unknown
}

function builderConfigView(config: object): BuilderConfigView {
  return config as BuilderConfigView
}

function profileBundles(directory: string): string[] {
  const manifest = JSON.parse(readFileSync(join(directory, 'package.json'), 'utf8')) as { dsh: { profile: { bundles: string[] } } }
  return manifest.dsh.profile.bundles
}

/** A profile directory as an earlier release left it, with one profile-installed theme. */
function legacyProfile(bundles: string[]): string {
  const directory = mkdtempSync(join(tmpdir(), 'jarvis-profile-'))
  onTestFinished(() => { rmSync(directory, { recursive: true, force: true }) })
  writeFileSync(join(directory, 'package.json'), JSON.stringify({ name: 'dsh-profile-dsh', private: true, dependencies: { 'my-theme': '1.0.0' }, dsh: { profile: { bundles } } }))
  return directory
}

describe('brand selection', () => {
  it('ships URJARVIS and keeps the upstream identity for upstream suites under Vitest', () => {
    expect(activeDesktopBrand({})).toBe(JARVIS_BRAND)
    expect(activeDesktopBrand({ VITEST: '' })).toBe(JARVIS_BRAND)
    expect(activeDesktopBrand({ VITEST: 'true' })).toBe(UPSTREAM_BRAND)
    expect(activeDesktopBrand({ VITEST: 'true', JARVIS_BRAND: '' })).toBe(UPSTREAM_BRAND)
    expect(activeDesktopBrand({ VITEST: 'true', JARVIS_BRAND: 'jarvis' })).toBe(JARVIS_BRAND)
    expect(activeDesktopBrand({ VITEST: 'true', JARVIS_BRAND: 'jarvis', URJARVIS_EDITION: 'cn' })).toBe(JARVIS_CN_BRAND)
    expect(activeDesktopBrand({ VITEST: 'true', JARVIS_BRAND: 'jarvis-cn' })).toBe(JARVIS_CN_BRAND)
    expect(activeDesktopBrand({ URJARVIS_EDITION: 'cn' })).toBe(JARVIS_CN_BRAND)
    expect(activeDesktopBrand({ JARVIS_BRAND: 'upstream' })).toBe(UPSTREAM_BRAND)
    expect(() => activeDesktopBrand({ JARVIS_BRAND: 'deepseek' })).toThrow('JARVIS_BRAND must be "jarvis", "jarvis-cn" or "upstream"')
    expect(() => activeDesktopBrand({ JARVIS_BRAND: 'jarvis', URJARVIS_EDITION: 'auto' })).toThrow('URJARVIS_EDITION must be "cn" or "global"')
  })

  it('reads the process environment by default', () => {
    vi.stubEnv('JARVIS_BRAND', 'jarvis')
    expect(activeDesktopBrand()).toBe(JARVIS_BRAND)
    vi.stubEnv('JARVIS_BRAND', '')
    expect(activeDesktopBrand()).toBe(UPSTREAM_BRAND)
  })

  it('names the company and keeps every URJARVIS and 贾维斯 identifier apart from DeepSeek Harness and each other', () => {
    expect(JARVIS_BRAND).toMatchObject({
      productName: 'URJARVIS', executableName: 'URJARVIS', windowsExecutableName: 'URJARVIS',
      applicationName: 'URJARVIS Agent', displayName: 'URJARVIS', displayNameZh: 'URJARVIS',
      company: 'WukonAI', appId: 'com.wukonai.urjarvis', protocolScheme: 'urjarvis-agent',
      artifactPrefix: 'URJARVIS', homeDirName: '.urjarvis-agent', bootWordmark: 'URJARVIS',
    })
    expect(JARVIS_BRAND.homeDirName).not.toBe('.urjarvis')
    expect(JARVIS_BRAND.applicationName).not.toBe('URJARVIS')
    expect(UPSTREAM_BRAND.applicationName).toBeUndefined()
    for (const key of ['appId', 'protocolScheme', 'artifactPrefix', 'homeDirName'] as const) {
      expect(JARVIS_BRAND[key]).not.toBe(UPSTREAM_BRAND[key])
      expect(JARVIS_CN_BRAND[key]).not.toBe(JARVIS_BRAND[key])
    }
    expect(desktopCopyright(JARVIS_BRAND, 2026)).toBe('Copyright © 2026 WukonAI')
    expect(desktopCopyright(UPSTREAM_BRAND, 2026)).toBe('Copyright © 2026 ${productName}')
    expect(JARVIS_BRAND.edition).toBe('global')
    expect(JARVIS_CN_BRAND).toMatchObject({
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
    expect(desktopAppBundleName(JARVIS_BRAND)).toBe('URJARVIS.app')
    expect(desktopAppBundleName(JARVIS_CN_BRAND)).toBe('贾维斯.app')
    expect(desktopExecutableName(JARVIS_CN_BRAND, 'darwin')).toBe('贾维斯')
    expect(desktopExecutableName(JARVIS_CN_BRAND, 'win32')).toBe('Jiaweisi')
    expect(desktopJarvisEdition({ dshJarvisEdition: 'cn' }, {})).toBe('cn')
    expect(desktopJarvisEdition({ dshJarvisEdition: 'global' }, {})).toBe('global')
    expect(() => desktopJarvisEdition({ dshJarvisEdition: 'auto' }, {})).toThrow(/invalid packaged edition/u)
  })
})

describe('sign-in', () => {
  it("skips DeepSeek's welcome and account for URJARVIS only", () => {
    expect(JARVIS_BRAND.nativeWelcome).toBe(false)
    expect(UPSTREAM_BRAND.nativeWelcome).toBe(true)
  })

  it('reads startup state without the DeepSeek account when the brand mounts none', async () => {
    const methods: string[] = []
    const send = vi.fn<NonNullable<Parameters<typeof connectDesktopWelcome>[2]>>(async (_input, init) => {
      const { rpcId, method, payload } = JSON.parse(init!.body as string) as {
        rpcId: string
        method: string
        payload: { args: { refs?: string[] } }
      }
      methods.push(method)
      let value: unknown
      if (method === 'settings/describe') value = { namespaces: [{ ns: 'locale', value: {} }] }
      else if (method === 'llm/listConfigurableProviders') value = []
      else if (method === 'account/getState') throw new Error('no DeepSeek account is mounted')
      else value = Object.fromEntries((payload.args.refs ?? []).map(ref => [ref, { configured: false, writable: true }]))
      return Response.json({ type: 'server-response', rpcId, result: { ok: true, value } })
    })
    const state = await connectDesktopWelcome('http://127.0.0.1:19387/', 'dsh-auth-fixture=signed', send, { account: false }).read()
    expect(state).toMatchObject({ loggedIn: false })
    expect(methods).not.toContain('account/getState')
  })
})

describe('product text', () => {
  it('renames the full and short upstream names and tightens spacing around a Han name', () => {
    expect(renameProduct('About DeepSeek Harness', 'URJARVIS')).toBe('About URJARVIS')
    expect(renameProduct('Configure official DeepSeek models to start using Harness', 'URJARVIS'))
      .toBe('Configure official DeepSeek models to start using URJARVIS')
    expect(renameProduct('关于 DeepSeek Harness', '贾维斯')).toBe('关于贾维斯')
    expect(renameProduct('退出 DeepSeek Harness？', '贾维斯')).toBe('退出贾维斯？')
    expect(renameProduct('DeepSeek Harness 无法使用', '贾维斯')).toBe('贾维斯无法使用')
    expect(renameProduct('DeepSeek Harness を起動できませんでした', '贾维斯')).toBe('贾维斯を起動できませんでした')
    expect(renameProduct('DeepSeek Harness is running', '贾维斯')).toBe('贾维斯 is running')
    expect(renameProduct('配置 DeepSeek 官方模型，即可开始使用', '贾维斯')).toBe('配置 DeepSeek 官方模型，即可开始使用')
  })

  it('brands every shell dictionary without changing its keys', () => {
    const upstream = { en, zh, ja, de }
    const globalBranded = brandDesktopDictionaries(upstream, JARVIS_BRAND)
    const cnBranded = brandDesktopDictionaries(upstream, JARVIS_CN_BRAND)
    for (const branded of [globalBranded, cnBranded]) {
      for (const [language, messages] of Object.entries(branded)) {
        expect(Object.keys(messages)).toEqual(Object.keys(upstream[language as keyof typeof upstream]))
        for (const text of Object.values(messages)) {
          expect(text).not.toContain('DeepSeek Harness')
          expect(text).not.toMatch(/\bHarness\b/u)
        }
        expect(Object.isFrozen(messages)).toBe(true)
      }
    }
    expect(globalBranded.en.aboutMenu).toBe('About URJARVIS')
    expect(globalBranded.en.quitTitle).toBe('Quit URJARVIS?')
    expect(globalBranded.zh.aboutMenu).toBe('关于 URJARVIS')
    expect(cnBranded.zh.aboutMenu).toBe('关于贾维斯')
    expect(cnBranded.zh.openApplication).toBe('打开贾维斯')
    expect(cnBranded.zh.welcomeBrand).toBe('贾维斯')
    expect(cnBranded.zh.updateTitle).toBe('贾维斯更新')
    expect(globalBranded.ja.aboutMenu).toBe('URJARVIS について')
    expect(brandDesktopDictionaries(upstream, UPSTREAM_BRAND)).toBe(upstream)
  })

  it('serves branded dictionaries through the shell locale resolver', async () => {
    vi.stubEnv('JARVIS_BRAND', 'jarvis-cn')
    const cnLocale = await import('../src/locale.ts')
    expect(cnLocale.resolveDesktopLocale('zh-CN').messages.quitApplication).toBe('退出贾维斯')
    vi.resetModules()
    vi.stubEnv('JARVIS_BRAND', 'jarvis')
    const { resolveDesktopLocale } = await import('../src/locale.ts')
    expect(resolveDesktopLocale('en-US').messages.openApplication).toBe('Open URJARVIS')
    expect(resolveDesktopLocale('xx').messages.aboutProduct).toBe('URJARVIS')
  })

  it('names the operating-system product in every installer language', async () => {
    expect(brandInstallerTexts({ A: 'DeepSeek Harness 正在运行' }, JARVIS_CN_BRAND)).toEqual({ A: '贾维斯正在运行' })
    expect(brandInstallerTexts({ A: 'DeepSeek Harness is running' }, JARVIS_BRAND)).toEqual({ A: 'URJARVIS is running' })
    const upstreamTexts = { A: 'DeepSeek Harness is running' }
    const unchanged = brandInstallerTexts(upstreamTexts, UPSTREAM_BRAND)
    expect(unchanged).toEqual(upstreamTexts)
    expect(unchanged).not.toBe(upstreamTexts)
    vi.stubEnv('JARVIS_BRAND', 'jarvis-cn')
    const { readInstallerLocales, renderInstallerStrings } = await import('../scripts/installer-locales.mjs')
    const locales = readInstallerLocales()
    const chinese = locales.find(locale => locale.id === 'zh_CN')!
    expect(chinese.strings.INSTALLER_RUNNING).toBe('贾维斯正在运行，请先在系统托盘中退出应用后重试。')
    const english = locales.find(locale => locale.id === 'en_US')!
    expect(english.strings.INSTALLER_RUNNING).toBe('贾维斯 is running. Quit it from the system tray and try again.')
    expect(renderInstallerStrings(locales)).not.toContain('DeepSeek Harness')
  })
})

describe('packaging identity', () => {
  it.each(['win32', 'darwin'] as const)('builds the URJARVIS installer identity on %s', async (platform) => {
    const env = {
      DSH_DESKTOP_APP_ID: 'com.wukonai.urjarvis',
      DSH_DESKTOP_MANDATORY_UPDATE_TEST_ORIGIN: 'https://policy.example.com',
      DSH_DESKTOP_MANDATORY_UPDATE_CONFIG: JSON.stringify({ allowedAuthOrigins: ['https://login.example.com'] }),
      DSH_DESKTOP_TARGET_PLATFORM: platform,
      DSH_DESKTOP_TARGET_ARCH: 'x64',
      DSH_DESKTOP_UNSIGNED: '1',
    }
    for (const [name, value] of Object.entries({ ...env, JARVIS_BRAND: 'jarvis' })) vi.stubEnv(name, value)
    const { createElectronBuilderConfig } = await import('../scripts/electron-builder-config.mjs')
    const config = createElectronBuilderConfig(env, platform, 'x64')
    // The declared config type lists only the fields upstream tests read; view the rest untyped.
    const fields: Readonly<Record<string, unknown>> = { ...config }
    const metadata: Readonly<Record<string, unknown>> = { ...config.extraMetadata }
    expect(fields.productName).toBe('URJARVIS')
    expect(fields.executableName).toBeUndefined()
    expect(config.appId).toBe('com.wukonai.urjarvis')
    expect(config.protocols).toEqual([{ name: 'URJARVIS', schemes: ['urjarvis-agent'] }])
    expect(config.artifactName).toMatch(/^URJARVIS-\$\{version\}-\$\{os\}-\$\{arch\}/u)
    expect(metadata.author).toEqual({ name: 'WukonAI' })
    expect(metadata.dshJarvisEdition).toBe('global')
    // Electron's app.name, user-data directory and single-instance lock; installer names still use productName.
    expect(metadata.productName).toBe('URJARVIS Agent')

    const cnConfig = createElectronBuilderConfig({ ...env, DSH_DESKTOP_APP_ID: 'cn.urjarvis.agent', URJARVIS_EDITION: 'cn' }, platform, 'x64')
    const cnFields: Readonly<Record<string, unknown>> = { ...cnConfig }
    expect(cnFields.productName).toBe('贾维斯')
    expect(cnFields.executableName).toBe(platform === 'win32' ? 'Jiaweisi' : undefined)
    expect(cnConfig.artifactName).toMatch(/^jiaweisi-\$\{version\}-\$\{os\}-\$\{arch\}/u)
    expect(({ ...cnConfig.extraMetadata } as Readonly<Record<string, unknown>>).dshJarvisEdition).toBe('cn')
    expect(({ ...cnConfig.extraMetadata } as Readonly<Record<string, unknown>>).productName).toBe('Jiaweisi Agent')

    const packager = new Packager({ projectDir: tmpdir() })
    const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as Record<string, unknown>
    Object.defineProperties(packager, {
      config: { value: config },
      metadata: { value: { ...manifest, ...metadata } },
    })
    const appInfo = new AppInfo(packager, undefined)
    expect(appInfo.companyName).toBe('WukonAI')
    expect(appInfo.copyright).toBe(`Copyright © ${new Date().getFullYear()} WukonAI`)
    expect(appInfo.productName).toBe('URJARVIS')
    expect(appInfo.productFilename).toBe('URJARVIS')
    expect(desktopExecutableName(JARVIS_BRAND, platform)).toBe(appInfo.productFilename)
    expect(desktopAppBundleName(JARVIS_BRAND)).toBe(`${appInfo.productFilename}.app`)
    expect(desktopAppBundleName(JARVIS_CN_BRAND)).toBe('贾维斯.app')
    expect(desktopAppBundleName(UPSTREAM_BRAND)).toBe('DeepSeek Harness.app')
  })

  it('renders CLI launchers with the active brand executable name', async () => {
    vi.stubEnv('JARVIS_BRAND', 'jarvis')
    const { prepareDesktopCli } = await import('../scripts/prepare-cli.ts')
    const directory = mkdtempSync(join(tmpdir(), 'jarvis-cli-'))
    onTestFinished(() => { rmSync(directory, { recursive: true, force: true }) })
    prepareDesktopCli(directory, 'darwin', JARVIS_BRAND)
    prepareDesktopCli(directory, 'win32', JARVIS_BRAND)
    expect(readFileSync(join(directory, 'bin', 'dsh'), 'utf8')).toContain('../MacOS/URJARVIS')
    expect(readFileSync(join(directory, 'bin', 'dsh.cmd'), 'utf8')).toContain('URJARVIS.exe')
    prepareDesktopCli(directory, 'darwin', JARVIS_CN_BRAND)
    prepareDesktopCli(directory, 'win32', JARVIS_CN_BRAND)
    expect(readFileSync(join(directory, 'bin', 'dsh'), 'utf8')).toContain('../MacOS/贾维斯')
    expect(readFileSync(join(directory, 'bin', 'dsh.cmd'), 'utf8')).toContain('Jiaweisi.exe')
  })

  it('uses the brand application ID for local unsigned macOS packages', async () => {
    vi.stubEnv('JARVIS_BRAND', 'jarvis')
    const { localUnsignedPackageEnvironment } = await import('../scripts/desktop-package-environment.mjs')
    expect(localUnsignedPackageEnvironment({}).DSH_DESKTOP_APP_ID).toBe('com.wukonai.urjarvis')
    expect(localUnsignedPackageEnvironment({ URJARVIS_EDITION: 'cn' }).DSH_DESKTOP_APP_ID).toBe('cn.urjarvis.agent')
  })

  it('ships a standard DIB+PNG Windows application icon and wires NSIS/Windows update config', async () => {
    const icoPath = fileURLToPath(new URL('../resources/icon-windows.ico', import.meta.url))
    const ico = readFileSync(icoPath)
    expect(ico.readUInt16LE(0)).toBe(0)
    expect(ico.readUInt16LE(2)).toBe(1)
    const count = ico.readUInt16LE(4)
    expect(count).toBeGreaterThanOrEqual(7)
    const entries = new Map<number, Buffer>()
    for (let i = 0; i < count; i++) {
      const at = 6 + i * 16
      const width = ico.readUInt8(at) || 256
      const size = ico.readUInt32LE(at + 8)
      const offset = ico.readUInt32LE(at + 12)
      entries.set(width, ico.subarray(offset, offset + size))
    }
    for (const dibSize of [16, 24, 32, 48, 64, 128]) {
      const entry = entries.get(dibSize)
      expect(entry?.readUInt32LE(0)).toBe(40)
    }
    expect(entries.get(256)?.subarray(0, 4)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47]))

    const baseEnv = {
      DSH_DESKTOP_APP_ID: 'com.wukonai.urjarvis',
      DSH_DESKTOP_AUTO_UPDATE_ENV: 'production',
      DSH_DESKTOP_MANDATORY_UPDATE_PROD_ORIGIN: 'https://wukonai.com',
      DSH_DESKTOP_TARGET_PLATFORM: 'win32',
      DSH_DESKTOP_TARGET_ARCH: 'x64',
      DSH_DESKTOP_UNSIGNED: '1',
    }
    for (const [name, value] of Object.entries({ ...baseEnv, JARVIS_BRAND: 'jarvis' })) vi.stubEnv(name, value)
    const { createElectronBuilderConfig } = await import('../scripts/electron-builder-config.mjs')

    const plain = builderConfigView(createElectronBuilderConfig(baseEnv, 'win32', 'x64'))
    expect(plain.win.icon).toBe(icoPath)
    expect(plain.nsis.installerIcon).toBe(icoPath)
    expect(plain.nsis.uninstallerIcon).toBe(icoPath)
    expect(plain.publish).toBeNull()

    const globalWin = builderConfigView(
      createElectronBuilderConfig({ ...baseEnv, URJARVIS_WINDOWS_AUTO_UPDATE: '1' }, 'win32', 'x64'),
    )
    expect(globalWin.publish).toEqual([{
      provider: 'generic',
      url: 'https://wukonai.com/downloads/urjarvis-agent/feeds/win-x64/',
      channel: 'stable',
    }])

    const cnWin = builderConfigView(createElectronBuilderConfig({
      ...baseEnv,
      DSH_DESKTOP_APP_ID: 'cn.urjarvis.agent',
      DSH_DESKTOP_MANDATORY_UPDATE_PROD_ORIGIN: 'https://wukonai.cn',
      URJARVIS_EDITION: 'cn',
      URJARVIS_WINDOWS_AUTO_UPDATE: '1',
    }, 'win32', 'x64'))
    expect(cnWin.publish).toEqual([{
      provider: 'generic',
      url: 'https://wukonai.cn/downloads/urjarvis-agent/feeds/win-x64/',
      channel: 'stable',
    }])
  })

  it('ships a 164x314 URJARVIS uninstaller sidebar image without the upstream whale', async () => {
    const { default: sharp } = await import('sharp')
    const sidebarPath = fileURLToPath(new URL('../installer/assets/uninstaller-sidebar.png', import.meta.url))
    const image = sharp(sidebarPath)
    const meta = await image.metadata()
    expect(meta.width).toBe(164)
    expect(meta.height).toBe(314)
    // Sample a red tile pixel near (36, 120) inside the centered 116x116 icon to ensure it is URJARVIS red, not monochrome whale.
    const { data } = await image.ensureAlpha().raw().toBuffer({ resolveWithObject: true })
    const off = (120 * 164 + 36) * 4
    expect(data[off]).toBeGreaterThan(180)
    expect(data[off + 1]).toBeLessThan(80)
    expect(data[off + 2]).toBeLessThan(60)
  })
})

describe('product home', () => {
  it('gives URJARVIS its own home unless DSH_HOME is chosen', () => {
    const fresh: NodeJS.ProcessEnv = {}
    expect(applyBrandHome(fresh, JARVIS_BRAND, '/home/user')).toBe(join('/home/user', '.urjarvis-agent'))
    expect(fresh.DSH_HOME).toBe(join('/home/user', '.urjarvis-agent'))

    const blank: NodeJS.ProcessEnv = { DSH_HOME: '  ' }
    expect(applyBrandHome(blank, JARVIS_BRAND, '/home/user')).toBe(join('/home/user', '.urjarvis-agent'))

    const chosen: NodeJS.ProcessEnv = { DSH_HOME: '/data/dsh' }
    expect(applyBrandHome(chosen, JARVIS_BRAND, '/home/user')).toBeUndefined()
    expect(chosen.DSH_HOME).toBe('/data/dsh')

    const freshCn: NodeJS.ProcessEnv = {}
    expect(applyBrandHome(freshCn, JARVIS_CN_BRAND, '/home/user')).toBe(join('/home/user', '.jiaweisi-agent'))
    expect(freshCn.DSH_HOME).toBe(join('/home/user', '.jiaweisi-agent'))

    const manifestDir = mkdtempSync(join(tmpdir(), 'jarvis-manifest-'))
    onTestFinished(() => { rmSync(manifestDir, { recursive: true, force: true }) })
    const manifestPath = join(manifestDir, 'package.json')
    writeFileSync(manifestPath, JSON.stringify({ dshJarvisEdition: 'cn' }))
    const packagedEnv: NodeJS.ProcessEnv = {}
    expect(applyPackagedEdition(packagedEnv, manifestPath)).toBe('cn')
    expect(packagedEnv.URJARVIS_EDITION).toBe('cn')
    expect(applyBrandHome(packagedEnv, activeDesktopBrand(packagedEnv), '/home/user')).toBe(join('/home/user', '.jiaweisi-agent'))
  })

  it('defaults to the process environment and leaves upstream suites on ~/.dsh', () => {
    vi.stubEnv('DSH_HOME', '')
    expect(applyBrandHome()).toBeUndefined()
    vi.stubEnv('JARVIS_BRAND', 'jarvis')
    expect(applyBrandHome()).toMatch(/\.urjarvis-agent$/u)
  })
})

describe('profile, update feed and command ownership', () => {
  it('composes the forge bundle and then the URJARVIS bundle after the upstream web bundles', async () => {
    vi.stubEnv('JARVIS_BRAND', 'jarvis')
    const { createPluginProfile } = await import('../src/project-manager.ts')
    const directory = mkdtempSync(join(tmpdir(), 'jarvis-profile-'))
    onTestFinished(() => { rmSync(directory, { recursive: true, force: true }) })
    createPluginProfile(directory)
    expect(profileBundles(directory)).toEqual([
      '@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', '@deepseek-ai/dsh-desktop-host', FORGE_BUNDLE, '@urjarvis/dsh-jarvis-bundle',
    ])
    expect(UPSTREAM_BRAND.bundles).toEqual([])
  })

  it('offers a brand bundle once to a profile created before the release listed it', () => {
    const directory = legacyProfile(['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', '@urjarvis/dsh-jarvis-bundle', 'my-theme'])
    expect(offerBrandBundles(directory, JARVIS_BRAND.bundles)).toEqual([FORGE_BUNDLE])
    expect(profileBundles(directory)).toEqual([
      '@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', FORGE_BUNDLE, '@urjarvis/dsh-jarvis-bundle', 'my-theme',
    ])
    const manifest = JSON.parse(readFileSync(join(directory, 'package.json'), 'utf8')) as { dependencies: Record<string, string> }
    expect(manifest.dependencies).toEqual({ 'my-theme': '1.0.0' })
    expect(JSON.parse(readFileSync(join(directory, OFFERED_BRAND_BUNDLES_FILE), 'utf8'))).toEqual({ offered: [...JARVIS_BRAND.bundles] })
  })

  it('leaves a brand bundle off once the person switched it off', () => {
    const directory = legacyProfile(['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', '@urjarvis/dsh-jarvis-bundle'])
    offerBrandBundles(directory, JARVIS_BRAND.bundles)
    const switchedOff = ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', '@urjarvis/dsh-jarvis-bundle']
    writeFileSync(join(directory, 'package.json'), JSON.stringify({ dependencies: {}, dsh: { profile: { bundles: switchedOff } } }))
    expect(offerBrandBundles(directory, JARVIS_BRAND.bundles)).toEqual([])
    expect(profileBundles(directory)).toEqual(switchedOff)
  })

  it('records a new profile as offered without changing its list', async () => {
    vi.stubEnv('JARVIS_BRAND', 'jarvis')
    const { createPluginProfile } = await import('../src/project-manager.ts')
    const directory = mkdtempSync(join(tmpdir(), 'jarvis-profile-'))
    onTestFinished(() => { rmSync(directory, { recursive: true, force: true }) })
    createPluginProfile(directory)
    const created = profileBundles(directory)
    expect(offerBrandBundles(directory, JARVIS_BRAND.bundles)).toEqual([])
    expect(profileBundles(directory)).toEqual(created)
    expect(existsSync(join(directory, OFFERED_BRAND_BUNDLES_FILE))).toBe(true)
  })

  it('leaves upstream profiles untouched and stops on an unreadable record', () => {
    const upstream = legacyProfile(['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app'])
    expect(offerBrandBundles(upstream, UPSTREAM_BRAND.bundles)).toEqual([])
    expect(existsSync(join(upstream, OFFERED_BRAND_BUNDLES_FILE))).toBe(false)

    const broken = legacyProfile(['@urjarvis/dsh-jarvis-bundle'])
    writeFileSync(join(broken, OFFERED_BRAND_BUNDLES_FILE), '{"offered": "all"}')
    expect(() => offerBrandBundles(broken, JARVIS_BRAND.bundles)).toThrow(/delete it to offer the brand bundles again/u)
    expect(profileBundles(broken)).toEqual(['@urjarvis/dsh-jarvis-bundle'])
  })

  it('points the production update feed at the URJARVIS download origin', async () => {
    vi.stubEnv('JARVIS_BRAND', 'jarvis')
    const { resolveDesktopAutoUpdateConfig } = await import('@deepseek-ai/dsh-desktop-publisher/desktop-auto-update-environment.mjs')
    const update = resolveDesktopAutoUpdateConfig({ DSH_DESKTOP_AUTO_UPDATE_ENV: 'production' }, 'win32', 'x64')
    expect(update.origin).toBe('https://wukonai.com')
    expect(update.publicUrl).toBe('https://wukonai.com/downloads/urjarvis-agent/feeds/win-x64/')
    expect(update.binaryKeyPrefix).toBe('downloads/urjarvis-agent/bin/win-x64/stable')
    expect(UPSTREAM_BRAND.updateOrigin).toBe('https://download.deepseek.com')
    expect(UPSTREAM_BRAND.updatePathPrefix).toBe('dsh-desk')
  })

  it('keeps the publisher update destination equal to the active brand in every selection', async () => {
    const { activeUpdateBrand } = await import('@deepseek-ai/dsh-desktop-publisher/desktop-auto-update-environment.mjs')
    for (const env of [
      { JARVIS_BRAND: 'jarvis' },
      { JARVIS_BRAND: 'jarvis', URJARVIS_EDITION: 'cn' },
      { JARVIS_BRAND: 'jarvis-cn' },
      { JARVIS_BRAND: 'upstream' },
      { VITEST: 'true' },
      {},
      { URJARVIS_EDITION: 'cn' },
    ]) {
      const { updateOrigin, updatePathPrefix } = activeDesktopBrand(env)
      expect(activeUpdateBrand(env)).toEqual({ updateOrigin, updatePathPrefix })
    }
    expect(() => activeUpdateBrand({ JARVIS_BRAND: 'other' })).toThrow(/JARVIS_BRAND/u)
  })

  it('keeps the Windows command ownership record apart from DeepSeek Harness', () => {
    expect(JARVIS_BRAND.commandOwner).toBe('URJARVISAgent')
    expect(JARVIS_BRAND.commandOwner).toMatch(/^[A-Za-z][A-Za-z0-9]{0,63}$/u)
    expect(UPSTREAM_BRAND.commandOwner).toBeUndefined()
    expect(readFileSync(new URL('../scripts/command-path.ps1', import.meta.url), 'utf8'))
      .toContain("$ownerName = if ($inputValue.owner) { [string]$inputValue.owner } else { 'DeepSeekHarness' }")
  })

  it('names the boot page wordmark and sealed edition in client builds per brand', () => {
    expect(brandClientBuildEnvironment(JARVIS_BRAND)).toEqual({
      DSH_CLIENT_BOOT_WORDMARK: 'URJARVIS',
      DSH_CLIENT_JARVIS_EDITION: 'global',
    })
    expect(brandClientBuildEnvironment(JARVIS_CN_BRAND)).toEqual({
      DSH_CLIENT_BOOT_WORDMARK: '贾维斯',
      DSH_CLIENT_JARVIS_EDITION: 'cn',
    })
    expect(brandClientBuildEnvironment(UPSTREAM_BRAND)).toEqual({})
    expect(readFileSync(new URL('../../../packages/client/web/src/boot-page.ts', import.meta.url), 'utf8'))
      .toContain("process.env.DSH_CLIENT_BOOT_WORDMARK ?? 'HARNESS'")
  })
})
