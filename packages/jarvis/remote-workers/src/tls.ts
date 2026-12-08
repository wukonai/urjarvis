/**
 * The worker's TLS identity and the sender's pin on it. The worker serves a self-signed certificate it generates once;
 * the pairing code carries the certificate's SHA-256 fingerprint. The sender fetches the certificate once while
 * pairing, refuses it unless the fingerprint matches, and from then on trusts that certificate alone and checks the
 * fingerprint again on every connection, so no other certificate authority and no host name is involved.
 */

import { X509Certificate } from 'node:crypto'
import type { PeerCertificate } from 'node:tls'
import { connect } from 'node:tls'
import { generate } from 'selfsigned'

/** A worker's certificate, its private key, and the certificate's fingerprint. */
export interface TlsIdentity {
  /** PEM certificate. */
  readonly cert: string
  /** PEM private key. */
  readonly key: string
  /** SHA-256 fingerprint, upper-case hex pairs separated by colons. */
  readonly fingerprint: string
}

/**
 * Generate a worker identity: an RSA 2048 key and a self-signed SHA-256 certificate valid for ten years.
 * @returns the identity.
 */
export function createTlsIdentity(): TlsIdentity {
  const { cert, private: key } = generate([{ name: 'commonName', value: 'urjarvis-remote-worker' }], {
    keySize: 2048,
    days: 3650,
    algorithm: 'sha256',
    extensions: [
      // Electron's BoringSSL rejects a self-signed certificate passed as `ca` unless it is marked as a CA.
      { name: 'basicConstraints', cA: true, pathLenConstraint: 0 },
      { name: 'keyUsage', digitalSignature: true, keyEncipherment: true, keyCertSign: true },
      { name: 'extKeyUsage', serverAuth: true },
    ],
  })
  return { cert, key, fingerprint: fingerprintOf(cert) }
}

/**
 * Report whether a PEM certificate can act as its own trust anchor under strict TLS stacks such as BoringSSL.
 * @param cert - PEM certificate.
 * @returns true when the certificate parses and sets the X.509 CA basic constraint.
 */
export function isTrustAnchor(cert: string): boolean {
  try {
    return new X509Certificate(cert).ca
  } catch {
    return false
  }
}

/**
 * The SHA-256 fingerprint of a certificate.
 * @param cert - PEM certificate.
 * @returns upper-case hex pairs separated by colons.
 */
export function fingerprintOf(cert: string): string {
  return new X509Certificate(cert).fingerprint256
}

/** TLS options of a request to a paired worker. */
export interface PinnedTls {
  readonly ca: string
  readonly checkServerIdentity: (host: string, peer: PeerCertificate) => Error | undefined
}

/**
 * TLS options that trust only the pinned certificate, whatever host name or address reaches it.
 * @param cert - the worker's PEM certificate.
 * @param fingerprint - its fingerprint.
 * @returns the options.
 */
export function pinnedTls(cert: string, fingerprint: string): PinnedTls {
  return {
    ca: cert,
    checkServerIdentity: (_host, peer) => peer.fingerprint256 === fingerprint
      ? undefined
      : new Error('the computer presented a certificate other than the paired one'),
  }
}

/** Outcome of fetching a worker's certificate. */
export type ProbeResult =
  | { readonly kind: 'ok'; readonly cert: string }
  | { readonly kind: 'mismatch' }
  | { readonly kind: 'unreachable'; readonly reason: string }

/**
 * Fetch the certificate a worker presents and compare its fingerprint with the pairing code's. No request is sent.
 * @param host - host name or IP address.
 * @param port - port.
 * @param fingerprint - fingerprint from the pairing code.
 * @param timeoutMs - limit of the connection.
 * @param signal - cancellation.
 * @returns the certificate when its fingerprint matches.
 */
export function probeCertificate(
  host: string, port: number, fingerprint: string, timeoutMs: number, signal: AbortSignal,
): Promise<ProbeResult> {
  const { promise, resolve } = Promise.withResolvers<ProbeResult>()
  // The certificate is checked against the pinned fingerprint below; no certificate authority vouches for it.
  const socket = connect({ host, port, rejectUnauthorized: false, timeout: timeoutMs })
  const abort = (): void => { socket.destroy(new Error('cancelled')) }
  signal.addEventListener('abort', abort, { once: true })
  socket.once('close', () => { signal.removeEventListener('abort', abort) })
  socket.once('secureConnect', () => {
    const peer = socket.getPeerX509Certificate()
    resolve(peer?.fingerprint256 === fingerprint ? { kind: 'ok', cert: peer.toString() } : { kind: 'mismatch' })
    socket.destroy()
  })
  socket.once('timeout', () => {
    resolve({ kind: 'unreachable', reason: `no answer within ${timeoutMs} ms` })
    socket.destroy()
  })
  socket.once('error', (error: Error) => { resolve({ kind: 'unreachable', reason: error.message }) })
  return promise
}
