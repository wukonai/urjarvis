/**
 * Shared types for external agent discovery, custom CLI registration, hybrid execution,
 * lightweight session-resume mapping, and orchestrator MCP injection.
 * @module @urjarvis/dsh-external-agents/types
 */

/** Protocol used to drive an external agent process. */
export type ExternalAgentProtocol = 'oar' | 'acp' | 'stream-json' | 'pty'

/** Product category shown in catalogs and UI filters. */
export type ExternalAgentCategory = 'coding' | 'office' | 'custom'

/** Authentication readiness reported by a local installation probe. */
export type ExternalAgentAuthState = 'logged_in' | 'logged_out' | 'unknown'

/** Permission policy applied to an external agent invocation. */
export type ExternalPermissionMode = 'ask' | 'workspace-write' | 'auto'

/** Capabilities supported by an external agent driver. */
export interface ExternalAgentCapabilities {
  /** Whether the runtime supports resuming an existing native session id. */
  readonly resume: boolean
  /** Whether the runtime accepts session-scoped MCP server injection. */
  readonly mcp: boolean
  /** Whether the runtime can safely run inside an isolated Git worktree. */
  readonly worktree: boolean
  /** Whether output arrives as structured stream events rather than raw terminal text. */
  readonly structuredStream: boolean
}

/** One discovered or user-registered external agent on this machine. */
export interface ExternalAgentDescriptor {
  /** Stable identifier (e.g. `claude`, `codex`, `gemini`, `workbuddy`, or a custom slug). */
  readonly id: string
  /** Display name shown in model pickers and orchestrator catalogs. */
  readonly name: string
  /** Functional grouping (`coding`, `office`, or `custom`). */
  readonly category: ExternalAgentCategory
  /** Execution protocol used when launching this agent. */
  readonly protocol: ExternalAgentProtocol
  /** Whether the executable or runtime was found on this machine. */
  readonly available: boolean
  /** Authentication state reported by the native CLI when probeable. */
  readonly authState: ExternalAgentAuthState
  /** Native CLI version string when available. */
  readonly version?: string
  /** Resolved executable path or command name. */
  readonly command?: string
  /** Fixed leading arguments inserted before protocol flags (e.g. a bundled `.mjs` entrypoint). */
  readonly prefixArgs?: readonly string[]
  /** Extra CLI flags appended for this agent. */
  readonly launchArgs?: readonly string[]
  /** Optional MCP config CLI flag (e.g. `--mcp-config`) for ACP/CLI agents that take a config file/JSON. */
  readonly mcpConfigFlag?: string
  /** Optional resume CLI flag (e.g. `--resume`) for non-OAR agents. */
  readonly resumeFlag?: string
  /** Optional working-directory flag (e.g. `-C`) for PTY/CLI agents that take an explicit cwd flag. */
  readonly cwdFlag?: string
  /** Optional non-interactive prompt flag (e.g. `-p`) for CLI fallback agents. */
  readonly promptFlag?: string
  /** Whether the entry is built-in or added by the user. */
  readonly source: 'builtin' | 'custom'
  /** Feature flags advertised by this agent. */
  readonly capabilities: ExternalAgentCapabilities
  /** Extra human-readable status note (e.g. login hint or probe error). */
  readonly detail?: string
  /** Explicit environment overrides configured for this agent. */
  readonly env?: Readonly<Record<string, string | null>>
}

/** User-registered custom CLI agent persisted in the local credential/config store. */
export interface CustomExternalAgentConfig {
  /** Stable slug (`^[a-z0-9][a-z0-9_-]{0,63}$`). */
  readonly id: string
  /** Human-readable display name. */
  readonly name: string
  /** Executable path or command name on PATH. */
  readonly command: string
  /** Default arguments passed before protocol-specific flags. */
  readonly args?: readonly string[]
  /** Protocol used to drive this CLI (`acp`, `stream-json`, or `pty`). */
  readonly protocol: Exclude<ExternalAgentProtocol, 'oar'>
  /** Category label (`coding`, `office`, or `custom`). */
  readonly category?: ExternalAgentCategory
  /** Optional flag for passing a prompt in CLI/PTY mode (e.g. `-p`). */
  readonly promptFlag?: string
  /** Optional flag for passing the working directory (e.g. `-C`). */
  readonly cwdFlag?: string
  /** Optional flag for resuming a native session id (e.g. `--resume`). */
  readonly resumeFlag?: string
  /** Optional flag for passing an MCP config file/JSON (e.g. `--mcp-config`). */
  readonly mcpConfigFlag?: string
  /** Optional environment overrides for this agent. */
  readonly env?: Readonly<Record<string, string | null>>
  /** Whether this custom entry is enabled (defaults to true). */
  readonly enabled?: boolean
}

/** MCP server attachment injected into an external agent session. */
export type ExternalMcpServer =
  | {
    readonly name: string
    readonly type: 'http'
    readonly url: string
    readonly headers?: Readonly<Record<string, string>>
  }
  | {
    readonly name: string
    readonly type: 'stdio'
    readonly command: string
    readonly args?: readonly string[]
    readonly env?: Readonly<Record<string, string>>
  }

/** Context supplied to an orchestrator MCP provider when preparing an external agent session. */
export interface ExternalMcpInjectionContext {
  /** Role of the external agent (`coordinator` for main sessions, `worker` for delegated runs). */
  readonly role: 'coordinator' | 'worker'
  /** Target external agent descriptor. */
  readonly agent: ExternalAgentDescriptor
  /** Working directory of the run. */
  readonly cwd: string
  /** Optional URJARVIS session or worker identifier. */
  readonly sessionId?: string
  /** Optional worker identifier when `role === 'worker'`. */
  readonly workerId?: string
}

/** MCP servers and environment variables contributed by an orchestrator plugin. */
export interface ExternalMcpInjection {
  readonly mcpServers?: readonly ExternalMcpServer[]
  readonly env?: Readonly<Record<string, string>>
  readonly systemInstruction?: string
}

/** Callback registered by an orchestrator plugin to attach its MCP server & CLI env to external agents. */
export type ExternalMcpProvider = (
  context: ExternalMcpInjectionContext,
) => ExternalMcpInjection | undefined | Promise<ExternalMcpInjection | undefined>

/** Incremental event emitted during an external agent turn. */
export type ExternalAgentDelta =
  | { readonly kind: 'text'; readonly text: string }
  | { readonly kind: 'reasoning'; readonly text: string }
  | { readonly kind: 'tool'; readonly name: string; readonly status: 'started' | 'completed' | 'failed'; readonly detail?: string }
  | { readonly kind: 'terminal'; readonly text: string }

/** Permission prompt escalated by an external agent during execution. */
export interface ExternalPermissionRequest {
  /** External agent identifier. */
  readonly agentId: string
  /** Tool or operation kind (e.g. `execute`, `edit`, `delete`, `other`). */
  readonly toolKind: string
  /** Human-readable title or summary of the requested action. */
  readonly title: string
  /** Optional raw details for inspection. */
  readonly detail?: string
}

/** Input to execute one turn on an external agent. */
export interface ExternalAgentRunRequest {
  /** Target external agent id. */
  readonly agentId: string
  /** User or coordinator prompt text. */
  readonly prompt: string
  /** Absolute working directory for the run. */
  readonly cwd: string
  /** Optional native session id to resume from a previous turn. */
  readonly resumeSessionId?: string
  /** Optional role used to select MCP tool injection (`coordinator` or `worker`). */
  readonly role?: 'coordinator' | 'worker'
  /** Optional URJARVIS session id associated with this run. */
  readonly sessionId?: string
  /** Optional worker id when launched by an orchestrator. */
  readonly workerId?: string
  /** Optional native model override. */
  readonly model?: string
  /** Optional native reasoning effort override. */
  readonly effort?: string
  /** Extra MCP servers explicitly requested by the caller. */
  readonly mcpServers?: readonly ExternalMcpServer[]
  /** Extra environment overrides applied after credential scrubbing. */
  readonly env?: Readonly<Record<string, string | null>>
  /** Permission policy for this run (defaults to `workspace-write`). */
  readonly permissionMode?: ExternalPermissionMode
  /** Optional per-turn timeout in milliseconds. */
  readonly timeoutMs?: number
  /** Optional cancellation signal for the turn. */
  readonly signal?: AbortSignal
  /** Streaming delta observer. */
  readonly onDelta?: (delta: ExternalAgentDelta) => void
  /** Optional handler for escalated permission prompts; returns `allow` or `deny`. */
  readonly onPermissionRequest?: (request: ExternalPermissionRequest) => Promise<'allow' | 'deny'>
}

/** Terminal outcome of one external agent turn. */
export interface ExternalAgentRunResult {
  /** Final assistant text returned by the external agent. */
  readonly answer: string
  /** Native session identifier returned by the runtime for subsequent `resume` calls. */
  readonly nativeSessionId?: string
  /** Normalized stop reason. */
  readonly stopReason: 'completed' | 'aborted' | 'error'
  /** Safe diagnostic summary on failure or truncation. */
  readonly diagnostic?: string
}

/** Lightweight durable mapping linking a URJARVIS session/worker to an external agent's native session. */
export interface ExternalSessionMapping {
  /** Mapping key (URJARVIS session id or orchestrator worker id). */
  readonly id: string
  /** Whether this mapping belongs to a main coordinator session or a dispatched worker. */
  readonly role: 'coordinator' | 'worker'
  /** External agent id (e.g. `claude`, `codex`, `workbuddy`). */
  readonly agentId: string
  /** Protocol used to drive this session. */
  readonly protocol: ExternalAgentProtocol
  /** Native session id for resuming context across turns and restarts. */
  readonly nativeSessionId?: string
  /** Absolute working directory or worktree path. */
  readonly cwd: string
  /** Optional Git branch when running in an isolated worktree. */
  readonly branch?: string
  /** Optional Git worktree path. */
  readonly worktreePath?: string
  /** Human-readable task or session title. */
  readonly title?: string
  /** Concise summary of the last completed turn. */
  readonly lastSummary?: string
  /** Last known lifecycle status. */
  readonly status: 'running' | 'idle' | 'waiting_input' | 'completed' | 'cancelled' | 'error'
  /** Epoch milliseconds when created. */
  readonly createdAt: number
  /** Epoch milliseconds when last updated. */
  readonly updatedAt: number
}

/** Configuration for `@urjarvis/dsh-external-agents`. */
export interface Config {
  /** LLM provider route name registered on `ctx.llm` (default `external-agent`). */
  providerRoute?: string
  /** Subagent backend name registered on `ctx.subagents` (default `external-agent`). */
  subagentProvider?: string
  /** Probe cache lifetime in milliseconds (default 30_000). */
  probeCacheMs?: number
  /** Per-probe timeout in milliseconds (default 8_000). */
  probeTimeoutMs?: number
  /** Default turn timeout in milliseconds; omitted leaves turns bounded only by cancellation. */
  defaultTimeoutMs?: number
  /** Static custom CLI agent entries layered before stored user entries. */
  customAgents?: readonly CustomExternalAgentConfig[]
  /** Whether to check native auth status during discovery probes (default true). */
  checkAuthStatus?: boolean
}
