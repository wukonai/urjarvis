/**
 * Local external-agent discovery across OAR coding runtimes, Gemini CLI,
 * domestic office agents (WorkBuddy, Qwen Office, Doubao Office), and
 * user-registered custom CLI agents.
 *
 * Strictly read-only and local: no network calls, no telemetry, and no hidden
 * defaults — only agents present on this machine (or configured by the user)
 * are reported as `available: true`.
 */

import { execFile } from 'node:child_process'
import { accessSync, constants, existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { defaultRuntimes, type AvailableInstallation, type Runtime } from '@botiverse/oar'
import which from 'which'
import { buildOarEnvOverlay, mergeEnvLayers } from './environment.ts'
import type {
  CustomExternalAgentConfig,
  ExternalAgentAuthState,
  ExternalAgentCategory,
  ExternalAgentDescriptor,
} from './types.ts'

/** Default timeout (ms) for each individual CLI installation or auth probe. */
export const DEFAULT_PROBE_TIMEOUT_MS = 8_000

/** Built-in OAR runtime display metadata in preferred order. */
const OAR_RUNTIME_META: Readonly<Record<string, { readonly name: string; readonly category: ExternalAgentCategory }>> = {
  claude: { name: 'Claude Code', category: 'coding' },
  codex: { name: 'Codex CLI', category: 'coding' },
  opencode: { name: 'OpenCode', category: 'coding' },
  kimi: { name: 'Kimi CLI', category: 'coding' },
  grok: { name: 'Grok CLI', category: 'coding' },
  pi: { name: 'Pi Coding Agent', category: 'coding' },
  antigravity: { name: 'Antigravity', category: 'coding' },
}

/** Optional overrides used primarily by tests for deterministic discovery. */
export interface DiscoveryOptions {
  /** Whether to query native auth status on discovered runtimes (default true). */
  readonly checkAuthStatus?: boolean
  /** Per-probe timeout in milliseconds (default 8_000). */
  readonly probeTimeoutMs?: number
  /** Custom CLI agents (static config merged with persisted user agents). */
  readonly customAgents?: readonly CustomExternalAgentConfig[]
  /** Override OAR runtime list (testing). */
  readonly oarRuntimes?: readonly Runtime[]
  /** Override platform (`darwin`, `win32`, `linux`). */
  readonly platform?: NodeJS.Platform
  /** Override home directory path. */
  readonly homeDir?: string
  /** Override environment map used for PATH & Windows AppData resolution. */
  readonly env?: Readonly<Record<string, string | undefined>>
  /** Override executable probe function (testing). */
  readonly resolveCommand?: (command: string, pathEnv?: string) => Promise<string | undefined>
  /** Override filesystem existence check (testing). */
  readonly pathExists?: (filePath: string) => boolean
  /** Override CLI version reader (testing). */
  readonly readVersion?: (
    command: string,
    args: readonly string[],
    timeoutMs: number,
  ) => Promise<string | undefined>
}

interface BuiltinCliProbeSpec {
  readonly id: string
  readonly name: string
  readonly category: ExternalAgentCategory
  readonly protocol: 'acp' | 'stream-json' | 'pty'
  readonly pathCommands: readonly string[]
  readonly nodeEntryCandidates?: (
    platform: NodeJS.Platform,
    home: string,
    env: Readonly<Record<string, string | undefined>>,
  ) => readonly string[]
  readonly binaryCandidates?: (
    platform: NodeJS.Platform,
    home: string,
    env: Readonly<Record<string, string | undefined>>,
  ) => readonly string[]
  readonly launchArgs?: readonly string[]
  readonly mcpConfigFlag?: string
  readonly resumeFlag?: string
  readonly cwdFlag?: string
  readonly promptFlag?: string
  readonly versionArgs: readonly string[]
  readonly capabilities: ExternalAgentDescriptor['capabilities']
  readonly checkAuth?: (
    home: string,
    env: Readonly<Record<string, string | undefined>>,
    exists: (p: string) => boolean,
  ) => ExternalAgentAuthState
}

const BUILTIN_CLI_SPECS: readonly BuiltinCliProbeSpec[] = [
  {
    id: 'gemini',
    name: 'Gemini CLI',
    category: 'coding',
    protocol: 'acp',
    pathCommands: ['gemini'],
    launchArgs: ['--experimental-acp'],
    resumeFlag: '--resume',
    versionArgs: ['--version'],
    capabilities: {
      resume: true,
      mcp: true,
      worktree: true,
      structuredStream: true,
    },
    checkAuth: (home, env, exists) => {
      if ((env.GEMINI_API_KEY ?? '').length > 0 || (env.GOOGLE_API_KEY ?? '').length > 0) return 'logged_in'
      if (exists(join(home, '.gemini', 'oauth_creds.json')) || exists(join(home, '.gemini', 'google_accounts.json'))) {
        return 'logged_in'
      }
      return 'unknown'
    },
  },
  {
    id: 'workbuddy',
    name: 'WorkBuddy (腾讯)',
    category: 'office',
    protocol: 'stream-json',
    pathCommands: ['workbuddy', 'codebuddy'],
    nodeEntryCandidates: (platform, home, env) => {
      if (platform === 'darwin') {
        return [
          '/Applications/WorkBuddy.app/Contents/Resources/app.asar.unpacked/cli/dist/codebuddy-lite-wb.mjs',
          join(home, 'Applications', 'WorkBuddy.app', 'Contents', 'Resources', 'app.asar.unpacked', 'cli', 'dist', 'codebuddy-lite-wb.mjs'),
        ]
      }
      if (platform === 'win32') {
        const localAppData = env.LOCALAPPDATA ?? join(home, 'AppData', 'Local')
        const programFiles = env.ProgramFiles ?? 'C:\\Program Files'
        return [
          join(localAppData, 'Programs', 'WorkBuddy', 'resources', 'app.asar.unpacked', 'cli', 'dist', 'codebuddy-lite-wb.mjs'),
          join(programFiles, 'WorkBuddy', 'resources', 'app.asar.unpacked', 'cli', 'dist', 'codebuddy-lite-wb.mjs'),
        ]
      }
      return []
    },
    launchArgs: ['-p', '--output-format', 'stream-json'],
    mcpConfigFlag: '--mcp-config',
    resumeFlag: '--resume',
    versionArgs: ['--version'],
    capabilities: {
      resume: true,
      mcp: true,
      worktree: true,
      structuredStream: true,
    },
    checkAuth: (home, _env, exists) => {
      if (exists(join(home, '.codebuddy')) || exists(join(home, '.workbuddy'))) return 'logged_in'
      return 'unknown'
    },
  },
  {
    id: 'qianwen-work',
    name: '千问办公 (阿里)',
    category: 'office',
    protocol: 'acp',
    pathCommands: ['qoderclicn', 'qoder', 'qwen-code', 'qianwen'],
    binaryCandidates: (platform, home, env) => {
      if (platform === 'darwin') {
        return [
          '/Applications/Qoder.app/Contents/Resources/bin/qoder',
          join(home, 'Applications', 'Qoder.app', 'Contents', 'Resources', 'bin', 'qoder'),
          '/Applications/Qianwen.app/Contents/Resources/bin/qianwen',
          '/Applications/千问.app/Contents/Resources/bin/qianwen',
        ]
      }
      if (platform === 'win32') {
        const localAppData = env.LOCALAPPDATA ?? join(home, 'AppData', 'Local')
        return [
          join(localAppData, 'Programs', 'Qoder', 'resources', 'bin', 'qoder.exe'),
          join(localAppData, 'Programs', 'Qianwen', 'resources', 'bin', 'qianwen.exe'),
        ]
      }
      return []
    },
    launchArgs: ['--acp'],
    resumeFlag: '--resume',
    versionArgs: ['--version'],
    capabilities: {
      resume: true,
      mcp: true,
      worktree: true,
      structuredStream: true,
    },
  },
  {
    id: 'doubao-work',
    name: '豆包办公 (字节)',
    category: 'office',
    protocol: 'pty',
    pathCommands: ['doubao-work', 'doubao-cli', 'doubao'],
    binaryCandidates: (platform, home, env) => {
      if (platform === 'darwin') {
        return [
          '/Applications/Doubao.app/Contents/Resources/bin/doubao',
          join(home, 'Applications', 'Doubao.app', 'Contents', 'Resources', 'bin', 'doubao'),
          '/Applications/豆包.app/Contents/Resources/bin/doubao',
        ]
      }
      if (platform === 'win32') {
        const localAppData = env.LOCALAPPDATA ?? join(home, 'AppData', 'Local')
        return [
          join(localAppData, 'Programs', 'Doubao', 'resources', 'bin', 'doubao.exe'),
        ]
      }
      return []
    },
    promptFlag: '-p',
    cwdFlag: '-C',
    versionArgs: ['--version'],
    capabilities: {
      resume: false,
      mcp: false,
      worktree: true,
      structuredStream: false,
    },
  },
]

function isReadableFile(filePath: string): boolean {
  try {
    accessSync(filePath, constants.R_OK)
    return existsSync(filePath)
  } catch {
    return false
  }
}

async function defaultResolveCommand(command: string, pathEnv?: string): Promise<string | undefined> {
  if (isAbsolute(command)) {
    return isReadableFile(command) ? command : undefined
  }
  try {
    const resolved = await which(command, {
      nothrow: true,
      ...pathEnv === undefined ? {} : { path: pathEnv },
    })
    return typeof resolved === 'string' && resolved.length > 0 ? resolved : undefined
  } catch {
    return undefined
  }
}

function defaultReadVersion(
  command: string,
  args: readonly string[],
  timeoutMs: number,
): Promise<string | undefined> {
  return new Promise((resolve) => {
    execFile(
      command,
      [...args],
      {
        timeout: timeoutMs,
        windowsHide: true,
        maxBuffer: 64 * 1024,
      },
      (error, stdout, stderr) => {
        if (error !== null && stdout.trim().length === 0) {
          resolve(undefined)
          return
        }
        const combined = `${stdout}\n${stderr}`.trim()
        if (combined.length === 0) {
          resolve(undefined)
          return
        }
        const semver = combined.match(/\d+\.\d+\.\d+(?:[-+][\w.-]+)?/)
        if (semver !== null) {
          resolve(semver[0])
          return
        }
        const firstLine = combined.split(/\r?\n/, 1)[0]?.trim()
        resolve(firstLine !== undefined && firstLine.length > 0 ? firstLine.slice(0, 64) : undefined)
      },
    )
  })
}

async function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      promise,
      new Promise<undefined>((resolve) => {
        timer = setTimeout(() => { resolve(undefined) }, timeoutMs)
      }),
    ])
  } catch {
    return undefined
  } finally {
    if (timer !== undefined) clearTimeout(timer)
  }
}

async function probeOarRuntime(
  runtime: Runtime,
  checkAuthStatus: boolean,
  timeoutMs: number,
): Promise<ExternalAgentDescriptor> {
  const meta = OAR_RUNTIME_META[runtime.id] ?? {
    name: runtime.id,
    category: 'coding' as const,
  }
  const refused = runtime.refusedSessionOptions
  const supportsMcp = refused?.mcpServers === undefined && refused?.mcpServerCredentials === undefined
  const baseCapabilities = {
    resume: true,
    mcp: supportsMcp,
    worktree: true,
    structuredStream: true,
  }

  let installation: AvailableInstallation | undefined
  let detail: string | undefined
  if (runtime.installation !== undefined) {
    const snapshot = await withTimeout(
      runtime.installation({ env: buildOarEnvOverlay() }),
      timeoutMs,
    )
    if (snapshot === undefined) {
      detail = 'installation probe timed out'
    } else if (snapshot.kind === 'available') {
      installation = snapshot
    } else if (snapshot.kind === 'unsupported') {
      detail = snapshot.reason
    }
  }

  if (installation === undefined) {
    return {
      id: runtime.id,
      name: meta.name,
      category: meta.category,
      protocol: 'oar',
      available: false,
      authState: 'unknown',
      source: 'builtin',
      capabilities: baseCapabilities,
      ...detail === undefined ? {} : { detail },
    }
  }

  let authState: ExternalAgentAuthState = 'unknown'
  if (checkAuthStatus && runtime.authStatus !== undefined) {
    const auth = await withTimeout(
      runtime.authStatus(installation, { timeoutMs }),
      timeoutMs + 500,
    )
    if (auth !== undefined) {
      authState = auth.kind
      if (auth.kind === 'unknown' && auth.detail !== undefined) detail = auth.detail
    }
  }

  const command = installation.via === 'executable' ? installation.command : undefined
  const version = installation.via === 'executable' ? installation.version : undefined

  return {
    id: runtime.id,
    name: meta.name,
    category: meta.category,
    protocol: 'oar',
    available: true,
    authState,
    ...version === undefined ? {} : { version },
    ...command === undefined ? {} : { command },
    source: 'builtin',
    capabilities: baseCapabilities,
    ...detail === undefined ? {} : { detail },
  }
}

async function probeBuiltinCli(
  spec: BuiltinCliProbeSpec,
  options: Required<Pick<DiscoveryOptions, 'platform' | 'homeDir' | 'probeTimeoutMs' | 'checkAuthStatus' | 'resolveCommand' | 'pathExists' | 'readVersion'>> & {
    readonly env: Readonly<Record<string, string | undefined>>
  },
): Promise<ExternalAgentDescriptor> {
  let command: string | undefined
  let prefixArgs: readonly string[] | undefined

  // Prefer bundled desktop app entrypoints (e.g. WorkBuddy's unpacked CLI script) when present.
  const nodeEntries = spec.nodeEntryCandidates?.(options.platform, options.homeDir, options.env) ?? []
  for (const candidate of nodeEntries) {
    if (options.pathExists(candidate)) {
      command = process.execPath
      prefixArgs = [candidate]
      break
    }
  }

  // Fallback to dedicated binary bundle candidates.
  if (command === undefined) {
    const binaries = spec.binaryCandidates?.(options.platform, options.homeDir, options.env) ?? []
    for (const candidate of binaries) {
      if (options.pathExists(candidate)) {
        command = candidate
        break
      }
    }
  }

  // Fallback to PATH commands.
  if (command === undefined) {
    const pathEnv = options.env.PATH ?? options.env.Path
    for (const cmd of spec.pathCommands) {
      const resolved = await options.resolveCommand(cmd, pathEnv)
      if (resolved !== undefined) {
        command = resolved
        break
      }
    }
  }

  if (command === undefined) {
    return {
      id: spec.id,
      name: spec.name,
      category: spec.category,
      protocol: spec.protocol,
      available: false,
      authState: 'unknown',
      ...spec.launchArgs === undefined ? {} : { launchArgs: spec.launchArgs },
      ...spec.mcpConfigFlag === undefined ? {} : { mcpConfigFlag: spec.mcpConfigFlag },
      ...spec.resumeFlag === undefined ? {} : { resumeFlag: spec.resumeFlag },
      ...spec.cwdFlag === undefined ? {} : { cwdFlag: spec.cwdFlag },
      ...spec.promptFlag === undefined ? {} : { promptFlag: spec.promptFlag },
      source: 'builtin',
      capabilities: spec.capabilities,
    }
  }

  const versionArgs = [...(prefixArgs ?? []), ...spec.versionArgs]
  const version = await options.readVersion(command, versionArgs, options.probeTimeoutMs)
  const authState = options.checkAuthStatus && spec.checkAuth !== undefined
    ? spec.checkAuth(options.homeDir, options.env, options.pathExists)
    : 'unknown'

  return {
    id: spec.id,
    name: spec.name,
    category: spec.category,
    protocol: spec.protocol,
    available: true,
    authState,
    ...version === undefined ? {} : { version },
    command,
    ...prefixArgs === undefined ? {} : { prefixArgs },
    ...spec.launchArgs === undefined ? {} : { launchArgs: spec.launchArgs },
    ...spec.mcpConfigFlag === undefined ? {} : { mcpConfigFlag: spec.mcpConfigFlag },
    ...spec.resumeFlag === undefined ? {} : { resumeFlag: spec.resumeFlag },
    ...spec.cwdFlag === undefined ? {} : { cwdFlag: spec.cwdFlag },
    ...spec.promptFlag === undefined ? {} : { promptFlag: spec.promptFlag },
    source: 'builtin',
    capabilities: spec.capabilities,
  }
}

async function probeCustomAgent(
  entry: CustomExternalAgentConfig,
  resolveCommand: (command: string, pathEnv?: string) => Promise<string | undefined>,
  pathEnv?: string,
): Promise<ExternalAgentDescriptor> {
  const resolved = await resolveCommand(entry.command, pathEnv)
  const available = resolved !== undefined
  return {
    id: entry.id,
    name: entry.name,
    category: entry.category ?? 'custom',
    protocol: entry.protocol,
    available,
    authState: 'unknown',
    command: resolved ?? entry.command,
    ...entry.args === undefined ? {} : { launchArgs: entry.args },
    ...entry.mcpConfigFlag === undefined ? {} : { mcpConfigFlag: entry.mcpConfigFlag },
    ...entry.resumeFlag === undefined ? {} : { resumeFlag: entry.resumeFlag },
    ...entry.cwdFlag === undefined ? {} : { cwdFlag: entry.cwdFlag },
    ...entry.promptFlag === undefined ? {} : { promptFlag: entry.promptFlag },
    ...entry.env === undefined ? {} : { env: mergeEnvLayers(entry.env) },
    source: 'custom',
    capabilities: {
      resume: entry.protocol === 'acp' || entry.resumeFlag !== undefined,
      mcp: entry.protocol === 'acp' || entry.mcpConfigFlag !== undefined,
      worktree: true,
      structuredStream: entry.protocol === 'acp' || entry.protocol === 'stream-json',
    },
    ...available ? {} : { detail: `executable not found: ${entry.command}` },
  }
}

/**
 * Discover all built-in and custom external agents on this machine in parallel.
 * Custom entries with the same id as a built-in entry override the built-in descriptor.
 * @param options - optional probe settings and injectable environment overrides.
 * @returns descriptors for every built-in and custom agent found or configured.
 */
export async function discoverExternalAgents(
  options: DiscoveryOptions = {},
): Promise<readonly ExternalAgentDescriptor[]> {
  const checkAuthStatus = options.checkAuthStatus ?? true
  const probeTimeoutMs = options.probeTimeoutMs ?? DEFAULT_PROBE_TIMEOUT_MS
  const platform = options.platform ?? process.platform
  const homeDir = options.homeDir ?? homedir()
  const env = options.env ?? process.env
  const resolveCommand = options.resolveCommand ?? defaultResolveCommand
  const pathExists = options.pathExists ?? isReadableFile
  const readVersion = options.readVersion ?? defaultReadVersion
  const runtimes = options.oarRuntimes ?? defaultRuntimes.list()
  const pathEnv = env.PATH ?? env.Path

  const enabledCustom = (options.customAgents ?? []).filter(entry => entry.enabled !== false)

  const [oarResults, cliResults, customResults] = await Promise.all([
    Promise.all(runtimes.map(runtime => probeOarRuntime(runtime, checkAuthStatus, probeTimeoutMs))),
    Promise.all(BUILTIN_CLI_SPECS.map(spec => probeBuiltinCli(spec, {
      platform,
      homeDir,
      probeTimeoutMs,
      checkAuthStatus,
      resolveCommand,
      pathExists,
      readVersion,
      env,
    }))),
    Promise.all(enabledCustom.map(entry => probeCustomAgent(entry, resolveCommand, pathEnv))),
  ])

  const byId = new Map<string, ExternalAgentDescriptor>()
  for (const descriptor of [...oarResults, ...cliResults]) {
    byId.set(descriptor.id, descriptor)
  }
  for (const custom of customResults) {
    byId.set(custom.id, custom)
  }
  return [...byId.values()]
}
