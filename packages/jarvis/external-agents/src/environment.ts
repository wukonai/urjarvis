/**
 * Shared environment-scrubbing helpers for external agent probes and child executions.
 * Preserves the harness credential-scrub boundary while allowing explicit overrides
 * (such as orchestrator CLI tokens and user-configured agent env vars).
 */

import { scrubbedParentEnv } from '@deepseek-ai/dsh-subprocess'

/**
 * Translate the shared parent-env scrub plus explicit overrides into OAR's overlay format
 * (where `null` explicitly removes an inherited variable).
 * @param extra - explicit overrides layered after the scrubbed environment.
 * @returns overlay map of kept, added, and removed environment variables.
 */
export function buildOarEnvOverlay(
  extra?: Readonly<Record<string, string | null>>,
): Record<string, string | null> {
  const scrubbed = scrubbedParentEnv()
  const overlay: Record<string, string | null> = {}
  for (const key of Object.keys(process.env)) {
    if (!Object.hasOwn(scrubbed, key)) overlay[key] = null
  }
  for (const [key, value] of Object.entries(scrubbed)) {
    if (process.env[key] !== value) overlay[key] = value
  }
  if (extra !== undefined) {
    for (const [key, value] of Object.entries(extra)) {
      overlay[key] = value
    }
  }
  return overlay
}

/**
 * Translate nullable env overrides into the `NodeJS.ProcessEnv` overlay expected by `ctx.subprocess.spawn`
 * (where `undefined` acts as a tombstone removing an inherited variable).
 * @param layers - env layers applied in order, later values winning.
 * @returns process-env overlay for subprocess spawns.
 */
export function buildSubprocessEnvOverlay(
  ...layers: readonly (Readonly<Record<string, string | null>> | undefined)[]
): NodeJS.ProcessEnv {
  const result: NodeJS.ProcessEnv = {}
  for (const layer of layers) {
    if (layer === undefined) continue
    for (const [key, value] of Object.entries(layer)) {
      result[key] = value === null ? undefined : value
    }
  }
  return result
}

/**
 * Translate nullable env overrides into a plain string map for `ctx.subprocess.spawnTerminal`
 * (which accepts only string values layered onto its scrubbed base).
 * @param layers - env layers applied in order, `null` removing previously set keys.
 * @returns string-only env overlay for terminal spawns.
 */
export function buildTerminalEnvOverlay(
  ...layers: readonly (Readonly<Record<string, string | null>> | undefined)[]
): Record<string, string> {
  const result: Record<string, string> = {}
  for (const layer of layers) {
    if (layer === undefined) continue
    for (const [key, value] of Object.entries(layer)) {
      if (value === null) Reflect.deleteProperty(result, key)
      else result[key] = value
    }
  }
  return result
}

/**
 * Merge multiple nullable env layers into one record.
 * @param layers - env layers applied in order, later values winning.
 * @returns combined nullable env record.
 */
export function mergeEnvLayers(
  ...layers: readonly (Readonly<Record<string, string | null>> | undefined)[]
): Record<string, string | null> {
  const merged: Record<string, string | null> = {}
  for (const layer of layers) {
    if (layer === undefined) continue
    for (const [key, value] of Object.entries(layer)) {
      merged[key] = value
    }
  }
  return merged
}
