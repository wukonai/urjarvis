/** Shared wire types between the `@urjarvis/dsh-friday` Host service and Skydive Client UI. */

import type {} from '@deepseek-ai/dsh-typert-protocol'

/** Active execution mode for the embedded Freefall engine (`drive` operates OS input, `guide` answers without acting). */
export type FridayExecutionMode = 'drive' | 'guide' | 'dry-run'

/** Listening gate strategy (`natural` filters bystander chatter intelligently, `wakeword` requires calling Friday/Jarvis first). */
export type FridayListeningMode = 'natural' | 'wakeword'

/** Where Friday resolves its vision and text routing model (`follow` mirrors Jarvis's active model). */
export type FridayModelSource = 'follow' | 'provider' | 'custom'

/** Friday thinking/speed preset controlling model reasoning budget. */
export type FridaySpeedPreset = 'fast' | 'balanced' | 'deep'

/** Selectable provider/model option exposed in the Friday settings panel. */
export interface FridayModelChoice {
  readonly provider: string
  readonly providerName: string
  readonly model: string
  readonly label: string
  readonly supportsVision: boolean
}

/** Persisted and effective Friday settings snapshot (secrets redacted to boolean flags). */
export interface FridaySettingsSnapshot {
  readonly modelSource: FridayModelSource
  readonly provider: string
  readonly model: string
  readonly customBaseUrl: string
  readonly customModel: string
  readonly customApiKeyConfigured: boolean
  readonly effectiveModelLabel: string
  readonly speed: FridaySpeedPreset
  readonly customInstructions: string
  readonly listeningMode: FridayListeningMode
  readonly confirmations: boolean
}

/** Partial update accepted by `FridayService.updateSettings` and `testModelConnection`. */
export interface FridaySettingsUpdate {
  readonly modelSource?: FridayModelSource
  readonly provider?: string
  readonly model?: string
  readonly customBaseUrl?: string
  readonly customModel?: string
  /** Non-empty string stores a new key, `""` clears the stored key, `undefined` keeps the existing key. */
  readonly customApiKey?: string
  readonly speed?: FridaySpeedPreset
  readonly customInstructions?: string
  readonly listeningMode?: FridayListeningMode
  readonly confirmations?: boolean
}

/** Live single-turn vision probe result returned by `FridayService.testModelConnection`. */
export interface FridayModelTestResult {
  readonly ok: boolean
  readonly latencyMs: number
  readonly resolvedModel: string
  readonly reply?: string
  readonly visionSupported?: boolean
  readonly error?: string
}

/** Execution path chosen for one user request. */
export type FridayRoute = 'instant' | 'chat' | 'vision' | 'guide'

/** Why an utterance was automatically suppressed in the feed. */
export type FridayIgnoreReason = 'filler' | 'wakeword' | 'bystander' | 'dismissed'

/** Lifecycle state of a Friday feed item. */
export type FridayEntryStatus = 'running' | 'done' | 'stopped' | 'error' | 'held' | 'ignored'

/** Active SafetyGate confirmation prompt waiting for the user (`allow` / `deny`). */
export interface FridayPendingConfirm {
  readonly confirmId: string
  readonly cmdId?: string
  readonly summary: string
  readonly countdownSeconds: number
  readonly requestedAt: number
}

/** Single utterance or typed instruction entry displayed in the Friday feed. */
export interface FridayEntry {
  readonly id: string
  readonly createdAt: number
  readonly updatedAt: number
  readonly source: 'voice' | 'text'
  readonly rawText: string
  readonly commandText: string
  readonly status: FridayEntryStatus
  readonly route?: FridayRoute
  readonly instant?: boolean
  readonly ignoreReason?: FridayIgnoreReason
  readonly mode: FridayExecutionMode
  readonly taskId?: number
  readonly notes: readonly string[]
  readonly reply?: string
  readonly error?: string
  readonly sttMs?: number
  readonly elapsedMs?: number
}

/** Snapshot streamed by `FridayService` to Electron floating bar and Web UI clients. */
export interface FridayView {
  readonly active: boolean
  readonly busy: boolean
  readonly engineLabel: string
  readonly listeningMode: FridayListeningMode
  readonly executionMode: FridayExecutionMode
  readonly availableModes: readonly FridayExecutionMode[]
  readonly killswitch: string | null
  readonly engineReady: boolean
  readonly speechReady: boolean
  readonly speechProvider?: string
  readonly activeTaskId?: number
  readonly pendingConfirm?: FridayPendingConfirm
  readonly wakeActiveUntil?: number
  readonly pendingFragment?: string
  readonly lastError?: string
  readonly settings?: FridaySettingsSnapshot
  readonly entries: readonly FridayEntry[]
}

/** Recorded 16 kHz mono WAV utterance submitted from the browser VAD capture pipeline. */
export interface FridayAudioInput {
  readonly audioBase64: string
  readonly language?: string
}

/** Screen observation returned to native Jarvis `friday_observe` tool. */
export interface FridayObserveResult {
  readonly jpegBase64: string
  readonly seq: number
  readonly width: number
  readonly height: number
  readonly mode: FridayExecutionMode
  readonly modes: readonly FridayExecutionMode[]
  readonly killswitch: string | null
}

/** Result returned to native Jarvis `friday_act` tool. */
export interface FridayActResult {
  readonly results: readonly string[]
  readonly changed?: boolean
  readonly observation?: FridayObserveResult
}

declare module '@deepseek-ai/dsh-typert-protocol' {
  interface RemoteErrorDetailsMap {
    /** Embedded Python or Freefall engine runtime is unavailable or missing required binaries. */
    'friday/engine-unavailable': Record<never, never>
    /** Starting the embedded WebSocket engine failed. */
    'friday/start-failed': { readonly reason: string }
    /** Requested execution mode is unsupported on this host. */
    'friday/mode-unavailable': { readonly reason?: string }
    /** URJARVIS speech-to-text service is unavailable. */
    'friday/speech-unavailable': Record<never, never>
    /** Audio upload was not a valid canonical 16 kHz mono WAV within configured limits. */
    'friday/invalid-audio': { readonly reason?: string }
    /** Upstream speech-to-text transcription request failed. */
    'friday/transcription-failed': { readonly reason: string }
    /** No matching SafetyGate confirmation is active. */
    'friday/confirm-unavailable': Record<never, never>
  }
}
