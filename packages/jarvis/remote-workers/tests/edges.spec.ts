/**
 * The plugin's failure paths that a well-behaved worker never produces: pairing codes and addresses that do not parse,
 * a fake worker that replies with garbage, other identities, or another protocol, a listener that never finishes the
 * TLS handshake, configuration the plugin refuses, and a caller other than the owner.
 */

import { randomUUID, X509Certificate } from 'node:crypto'
import { mkdtemp, realpath, rm } from 'node:fs/promises'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { createServer } from 'node:https'
import type { Server } from 'node:https'
import { createServer as createTcpServer } from 'node:net'
import type { Server as TcpServer, Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { generate } from 'selfsigned'
import { afterEach, describe, expect, it } from 'vitest'
import type { Context } from '@deepseek-ai/cordis'
import type { PeerId, RemoteInvocation } from '@deepseek-ai/dsh-typert-protocol'
import { brandString } from '@deepseek-ai/dsh-brand'
import { CODE_PREFIX, decodePairingCode, encodePairingCode, formatAddress, parseAddress } from '../src/pairing.ts'
import type { MachineId } from '../src/index.ts'
import { readWorker, SENDER_KEY, WORKER_KEY } from '../src/store.ts'
import { createTlsIdentity, fingerprintOf, isTrustAnchor, pinnedTls, probeCertificate } from '../src/tls.ts'
import { call, readBody } from '../src/wire.ts'
import { addressesOf } from '../src/worker.ts'
import { compose, failure } from './composition.ts'

declare module '@deepseek-ai/dsh-typert-protocol' {
  interface PrincipalMap {
    /** A caller other than the owner, for these specs. */
    testGuest: { readonly kind: 'test-guest' }
  }
}

const identity = createTlsIdentity()
const servers: Array<Server | TcpServer> = []
const contexts: Context[] = []
const roots: string[] = []

afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
  for (const server of servers.splice(0)) {
    await new Promise<void>((resolve) => { server.close(() => { resolve() }) })
  }
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true })
})

const signal = () => new AbortController().signal

async function computer(config: readonly string[] = []): Promise<Context> {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'urjarvis-remote-workers-')))
  roots.push(root)
  const ctx = await compose(root, config)
  contexts.push(ctx)
  return ctx
}

/** A fake worker serving `identity` that answers every request with `answer`. */
async function fakeWorker(answer: (path: string, response: ServerResponse) => void): Promise<string> {
  const server = createServer({ cert: identity.cert, key: identity.key }, (request: IncomingMessage, response) => {
    request.resume()
    request.on('end', () => { answer(request.url ?? '', response) })
  })
  servers.push(server)
  await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve) })
  return `127.0.0.1:${(server.address() as { port: number }).port}`
}

function json(response: ServerResponse, status: number, body: unknown): void {
  response.writeHead(status, { 'content-type': 'application/json' })
  response.end(typeof body === 'string' ? body : JSON.stringify(body))
}

const workerId = randomUUID()

function code(address: string): string {
  return encodePairingCode({ v: 1, id: workerId, name: 'fake', addresses: [address], fingerprint: identity.fingerprint, ticket: 'a'.repeat(43) })
}

describe('pairing codes and addresses', () => {
  it('round-trips a code and refuses other text', () => {
    const offer = { v: 1 as const, id: workerId, name: 'box', addresses: ['10.0.0.2:47615'], fingerprint: identity.fingerprint, ticket: 'b'.repeat(43) }
    expect(decodePairingCode(`  ${encodePairingCode(offer)}\n`)).toEqual(offer)
    expect(decodePairingCode(`${CODE_PREFIX}%%%`)).toBeUndefined()
    expect(decodePairingCode(`${CODE_PREFIX}${Buffer.from('{').toString('base64url')}`)).toBeUndefined()
    expect(decodePairingCode(CODE_PREFIX + 'a'.repeat(9000))).toBeUndefined()
    expect(decodePairingCode(encodePairingCode({ ...offer, ticket: 'short' }))).toBeUndefined()
  })

  it('reads and writes host:port with IPv6 hosts in brackets', () => {
    expect(parseAddress('box.tail1234.ts.net:47615')).toEqual({ host: 'box.tail1234.ts.net', port: 47_615 })
    expect(parseAddress('[fd7a:115c::1]:80')).toEqual({ host: 'fd7a:115c::1', port: 80 })
    expect(parseAddress('box:0')).toBeUndefined()
    expect(parseAddress('box:70000')).toBeUndefined()
    expect(parseAddress('box')).toBeUndefined()
    expect(formatAddress('fd7a:115c::1', 80)).toBe('[fd7a:115c::1]:80')
    expect(formatAddress('10.0.0.2', 80)).toBe('10.0.0.2:80')
  })

  it('lists every non-internal address of a wildcard bind, and the bound address otherwise', () => {
    expect(addressesOf('192.168.1.5', 9)).toEqual(['192.168.1.5:9'])
    for (const address of addressesOf('0.0.0.0', 9)) expect(address).toMatch(/^\d+\.\d+\.\d+\.\d+:9$/)
    for (const address of addressesOf('::', 9)) expect(address).not.toMatch(/^\[fe[89ab]/i)
  })
})

describe('a worker that misbehaves', () => {
  it('names a failed pairing, a garbled reply, and another identity', async () => {
    const sender = await computer()
    const failing = await fakeWorker((_path, response) => { json(response, 500, { error: { code: 'internal', message: 'boom' } }) })
    expect(await failure(sender.urjarvisRemoteWorkers.pair(code(failing), '', signal()))).toEqual(expect.objectContaining({
      code: 'urjarvisRemoteWorkers/pair-failed', message: 'boom',
    }))
    const garbled = await fakeWorker((_path, response) => { json(response, 200, '{"nothing":1}') })
    expect(await failure(sender.urjarvisRemoteWorkers.pair(code(garbled), '', signal())))
      .toMatchObject({ code: 'urjarvisRemoteWorkers/pair-failed' })
    const other = await fakeWorker((_path, response) => {
      json(response, 200, { result: { id: randomUUID(), name: 'other', token: 't'.repeat(43) } })
    })
    expect(await failure(sender.urjarvisRemoteWorkers.pair(code(other), '', signal())))
      .toMatchObject({ code: 'urjarvisRemoteWorkers/pair-failed', message: 'The computer replied with another identity than its code' })
    const notJson = await fakeWorker((_path, response) => { json(response, 400, 'not json') })
    expect(await failure(sender.urjarvisRemoteWorkers.pair(code(notJson), '', signal())))
      .toMatchObject({ code: 'urjarvisRemoteWorkers/pair-failed' })
    expect(await sender.urjarvisRemoteWorkers.machines()).toEqual([])
  })

  it('skips an address that closes the connection after the handshake', async () => {
    const sender = await computer()
    const hangup = await fakeWorker((_path, response) => { response.socket?.destroy() })
    const offer = decodePairingCode(code(hangup))!
    const twice = encodePairingCode({ ...offer, addresses: ['not an address', hangup] })
    const error = await failure(sender.urjarvisRemoteWorkers.pair(twice, '', signal()))
    expect(error).toMatchObject({ code: 'urjarvisRemoteWorkers/unreachable' })
    expect(error.message).toContain('not an address: not host:port')
  })

  it('reports a paired worker that answers as another computer, another protocol, or with a failure', async () => {
    const sender = await computer()
    let hello: (response: ServerResponse) => void = () => undefined
    const address = await fakeWorker((path, response) => {
      if (path === '/v1/pair') json(response, 200, { result: { id: workerId, name: 'fake', token: 't'.repeat(43) } })
      else hello(response)
    })
    const machine = await sender.urjarvisRemoteWorkers.pair(code(address), '', signal())
    hello = (response) => { json(response, 200, { result: { protocol: 1, id: randomUUID(), name: 'x' } }) }
    expect(await sender.urjarvisRemoteWorkers.checkMachine(machine.id, signal())).toEqual({ kind: 'unreachable', reason: 'Another computer answered' })
    hello = (response) => { json(response, 200, { result: { protocol: 2, id: workerId, name: 'fake' } }) }
    const old = await sender.urjarvisRemoteWorkers.checkMachine(machine.id, signal())
    expect(old.kind === 'unreachable' ? old.reason : '').toMatch(/protocol 2/)
    hello = (response) => { json(response, 404, { error: { code: 'not-found', message: 'old worker' } }) }
    expect(await sender.urjarvisRemoteWorkers.checkMachine(machine.id, signal())).toEqual({ kind: 'unreachable', reason: 'old worker' })
    const [server] = servers.splice(0)
    await new Promise<void>((resolve) => { server!.close(() => { resolve() }) })
    expect(await sender.urjarvisRemoteWorkers.checkMachine(machine.id, signal())).toMatchObject({ kind: 'unreachable' })
  })

  it('refuses a stored address that is not host:port', async () => {
    const sender = await computer()
    const address = await fakeWorker((_path, response) => {
      json(response, 200, { result: { id: workerId, name: 'fake', token: 't'.repeat(43) } })
    })
    const machine = await sender.urjarvisRemoteWorkers.pair(code(address), '', signal())
    const record = await sender.credentials.readRecord(SENDER_KEY)
    const payload = (record as { payload: { machines: Array<Record<string, unknown>> } }).payload
    await sender.credentials.modifyRecord(SENDER_KEY, () => Promise.resolve({
      kind: 'grant', payload: { ...payload, machines: payload.machines.map(entry => ({ ...entry, address: 'nowhere' })) },
    }))
    const again = await computerSharing(sender)
    expect(await failure(again.urjarvisRemoteWorkers.checkMachine(machine.id, signal())))
      .toMatchObject({ code: 'urjarvisRemoteWorkers/invalid-address' })
    expect(await failure(again.urjarvisRemoteWorkers.checkMachine(brandString<MachineId>(randomUUID()), signal())))
      .toMatchObject({ code: 'urjarvisRemoteWorkers/unknown-computer' })
  })
})

/** Reboot the computer of `ctx` on the same store, so it reads the record afresh. */
async function computerSharing(ctx: Context): Promise<Context> {
  const index = contexts.indexOf(ctx)
  const root = roots[index]!
  await ctx.fiber.dispose()
  const again = await compose(root, [])
  contexts[index] = again
  return again
}

describe('the TLS handshake', () => {
  it('gives up on a listener that never answers it, and stops when cancelled', async () => {
    const held: Socket[] = []
    const silent = createTcpServer((socket) => { held.push(socket) })
    servers.push(silent)
    await new Promise<void>((resolve) => { silent.listen(0, '127.0.0.1', resolve) })
    const port = (silent.address() as { port: number }).port
    expect(await probeCertificate('127.0.0.1', port, identity.fingerprint, 50, signal())).toEqual({ kind: 'unreachable', reason: 'no answer within 50 ms' })
    const abort = new AbortController()
    const pending = probeCertificate('127.0.0.1', port, identity.fingerprint, 10_000, abort.signal)
    abort.abort()
    expect(await pending).toEqual({ kind: 'unreachable', reason: 'cancelled' })
    for (const socket of held) socket.destroy()
  })

  it('times out a request whose reply never comes, and refuses an oversized reply', async () => {
    const stalled = await fakeWorker(() => undefined)
    const parsed = parseAddress(stalled)!
    const target = { ...parsed, tls: pinnedTls(identity.cert, identity.fingerprint), token: undefined }
    expect(await call(target, '/v1/hello', {}, { timeoutMs: 50, maxBodyBytes: 100, signal: signal() }))
      .toEqual({ kind: 'unreachable', reason: 'no answer within 50 ms' })
    const big = parseAddress(await fakeWorker((_path, response) => { json(response, 200, { result: 'x'.repeat(500) }) }))!
    expect(await call({ ...target, ...big }, '/v1/hello', {}, { timeoutMs: 5_000, maxBodyBytes: 100, signal: signal() }))
      .toMatchObject({ kind: 'failed', code: 'bad-reply' })
    const torn = parseAddress(await fakeWorker((_path, response) => {
      response.writeHead(200, { 'content-length': '100' })
      response.write('{"res')
      response.socket?.destroy()
    }))!
    expect(await call({ ...target, ...torn }, '/v1/hello', {}, { timeoutMs: 5_000, maxBodyBytes: 1000, signal: signal() }))
      .toMatchObject({ kind: 'unreachable' })
  })

  it('marks generated certificates as self-signed trust anchors and detects legacy non-CA certificates', () => {
    expect(isTrustAnchor(identity.cert)).toBe(true)
    expect(new X509Certificate(identity.cert).ca).toBe(true)
    const { cert: legacy } = generate([{ name: 'commonName', value: 'legacy' }], {
      keySize: 2048,
      days: 30,
      algorithm: 'sha256',
      extensions: [{ name: 'basicConstraints', cA: false }],
    })
    expect(fingerprintOf(legacy)).toMatch(/^[0-9A-F:]+$/)
    expect(isTrustAnchor(legacy)).toBe(false)
    expect(isTrustAnchor('not-a-cert')).toBe(false)
  })
})

describe('bodies and records', () => {
  it('names a body that was cut off', async () => {
    async function* torn(): AsyncGenerator<Buffer> {
      yield Buffer.from('{"a"')
      throw new Error('connection reset')
    }
    expect(await readBody(torn(), 100)).toMatchObject({ kind: 'failed', error: { code: 'bad-request', message: 'The body was cut off: Error: connection reset' } })
  })

  it('refuses a certificate other than the pinned one', async () => {
    const other = createTlsIdentity()
    const address = parseAddress(await fakeWorker((_path, response) => { json(response, 200, { result: {} }) }))!
    const target = { ...address, tls: pinnedTls(identity.cert, other.fingerprint), token: undefined }
    expect(await call(target, '/v1/hello', {}, { timeoutMs: 5_000, maxBodyBytes: 100, signal: signal() }))
      .toEqual({ kind: 'unreachable', reason: 'the computer presented a certificate other than the paired one' })
  })

  it('reads a record of another kind as unreadable', async () => {
    const ctx = await computer()
    await ctx.credentials.modifyRecord(WORKER_KEY, () => Promise.resolve({ kind: 'api-key', key: 'x' }))
    expect(await readWorker(ctx)).toBe('invalid')
  })
})

describe('the plugin', () => {
  it('refuses an empty host and timeouts above the timer limit', async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'urjarvis-remote-workers-')))
    roots.push(root)
    await expect(compose(root, ["host: ' '"])).rejects.toThrow()
    await expect(compose(root, ['requestTimeoutMs: 3000000000'])).rejects.toThrow()
  })

  it('names the computer after its host name unless configured', async () => {
    const ctx = await computer()
    expect(ctx.urjarvisRemoteWorkers.worker().name).not.toBe('')
  })

  it('lets only the owner change pairing', async () => {
    const ctx = await computer()
    const invocation: RemoteInvocation = {
      request: { namespace: 'urjarvisRemoteWorkers', method: 'setAccepting', args: {} }, service: 'urjarvisRemoteWorkers', signal: signal(),
      peer: { id: 'guest' as PeerId, ctx, principal: { kind: 'test-guest' }, interactions: 'none', signal: signal(), dispose: async () => {} },
      uplink: () => { throw new Error('no uplink') },
    }
    const guest = ctx.extend({ invocation })
    const owner = 'urjarvisRemoteWorkers/owner-only'
    expect(await failure(guest.urjarvisRemoteWorkers.setAccepting(true, signal()))).toMatchObject({ code: owner })
    expect(await failure(() => guest.urjarvisRemoteWorkers.createPairingCode(signal()))).toMatchObject({ code: owner })
    expect(await failure(guest.urjarvisRemoteWorkers.pair('x', '', signal()))).toMatchObject({ code: owner })
    expect(ctx.urjarvisRemoteWorkers.worker().accepting).toBe(false)
  })
})
