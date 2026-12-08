/**
 * Pairing codes: what a computer that accepts tasks hands to the computer that will send them. A code names the worker,
 * the addresses it listens on, the SHA-256 fingerprint of its certificate, which the sender pins, and a one-time
 * ticket. It is text the user copies, so it carries no secret beyond the ticket, which stops working once used or
 * expired.
 */

import { z } from 'zod'

/** Prefix of every pairing code. */
export const CODE_PREFIX = 'urjarvis-pair:'

/** Version of the code and of the requests between the two computers. */
export const PROTOCOL_VERSION = 1

const FINGERPRINT = /^(?:[0-9A-F]{2}:){31}[0-9A-F]{2}$/
const TICKET = /^[A-Za-z0-9_-]{43}$/

const payload = z.object({
  v: z.literal(PROTOCOL_VERSION),
  id: z.uuid(),
  name: z.string().min(1).max(200),
  addresses: z.array(z.string().min(1).max(300)).min(1).max(16),
  fingerprint: z.string().regex(FINGERPRINT),
  ticket: z.string().regex(TICKET),
})

/** What a pairing code says. */
export type PairingOffer = z.infer<typeof payload>

/**
 * Write a pairing code.
 * @param offer - the worker, its addresses, its certificate fingerprint, and the ticket.
 * @returns the code.
 */
export function encodePairingCode(offer: PairingOffer): string {
  return CODE_PREFIX + Buffer.from(JSON.stringify(offer)).toString('base64url')
}

/**
 * Read a pairing code the user pasted; surrounding whitespace is ignored.
 * @param text - pasted text.
 * @returns the offer, or undefined when the text is not a code of this version.
 */
export function decodePairingCode(text: string): PairingOffer | undefined {
  const trimmed = text.trim()
  if (!trimmed.startsWith(CODE_PREFIX) || trimmed.length > 8192) return undefined
  let parsed: unknown
  try {
    parsed = JSON.parse(Buffer.from(trimmed.slice(CODE_PREFIX.length), 'base64url').toString('utf8'))
  } catch (error) {
    // Text that is not base64url JSON is not a code.
    void error
    return undefined
  }
  const result = payload.safeParse(parsed)
  return result.success ? result.data : undefined
}

/**
 * Read a `host:port` address, with an IPv6 host in brackets.
 * @param address - the address.
 * @returns the host without brackets and the port, or undefined when it is not one.
 */
export function parseAddress(address: string): { readonly host: string; readonly port: number } | undefined {
  const text = address.trim()
  const [, host, digits] = /^\[([0-9A-Fa-f:.]+)\]:(\d{1,5})$/.exec(text) ?? /^([A-Za-z0-9.-]+):(\d{1,5})$/.exec(text) ?? []
  if (host === undefined || digits === undefined) return undefined
  const port = Number(digits)
  return port >= 1 && port <= 65_535 ? { host, port } : undefined
}

/**
 * Write a `host:port` address, with an IPv6 host in brackets.
 * @param host - host name or IP address.
 * @param port - port.
 * @returns the address.
 */
export function formatAddress(host: string, port: number): string {
  return host.includes(':') ? `[${host}]:${port}` : `${host}:${port}`
}
