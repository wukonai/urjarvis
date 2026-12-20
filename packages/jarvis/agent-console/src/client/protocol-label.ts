/** Localized protocol label keys for Agent Console and Engine Switcher views. */

import type { AgentConsoleKey } from './locales.ts'

/**
 * Map a wire protocol identifier to its Agent Console locale key.
 * @param protocol - protocol advertised by an external agent descriptor.
 * @returns locale key naming the protocol.
 */
export function protocolLabelKey(protocol: string): AgentConsoleKey {
  switch (protocol) {
    case 'oar': return 'protocol.oar'
    case 'acp': return 'protocol.acp'
    case 'stream-json': return 'protocol.stream-json'
    case 'pty': return 'protocol.pty'
    default: return 'protocol.acp'
  }
}
