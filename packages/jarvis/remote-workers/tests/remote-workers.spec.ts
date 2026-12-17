/**
 * The `urjarvisRemoteWorkers` Remote through the real Loader composition of `composition.ts`, with one composition for
 * the worker and one for the computer that pairs with it: accepting is off until turned on, pairing codes work once and
 * expire, the sender pins the worker's certificate, and a revoked or removed pairing stops working.
 */

import { createHash, randomUUID, X509Certificate } from 'node:crypto'
import { createServer } from 'node:net'
import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { generate } from 'selfsigned'
import { afterEach, describe, expect, it } from 'vitest'
import type { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import { decodePairingCode, encodePairingCode } from '../src/pairing.ts'
import type { CoordinatorId, MachineId, RemoteWorkersView } from '../src/index.ts'
import { readSender, readWorker, SENDER_KEY, WORKER_KEY } from '../src/store.ts'
import type { WorkerRecord } from '../src/store.ts'
import { fingerprintOf, isTrustAnchor, pinnedTls } from '../src/tls.ts'
import { call } from '../src/wire.ts'
import type { WireResult } from '../src/wire.ts'
import { compose, failure } from './composition.ts'

const contexts: Context[] = []
const roots: string[] = []

afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true })
})

const signal = () => new AbortController().signal

async function computer(config: readonly string[] = [], root?: string): Promise<{ ctx: Context; root: string }> {
  const dir = root ?? await realpath(await mkdtemp(join(tmpdir(), 'urjarvis-remote-workers-')))
  if (root === undefined) roots.push(dir)
  const ctx = await compose(dir, config)
  contexts.push(ctx)
  return { ctx, root: dir }
}

async function stored(ctx: Context): Promise<WorkerRecord> {
  const record = await readWorker(ctx)
  if (record === undefined || record === 'invalid') throw new Error('no worker record')
  return record
}

async function request(ctx: Context, path: string, body: unknown, token: string | undefined): Promise<WireResult> {
  const record = await stored(ctx)
  const port = ctx.urjarvisRemoteWorkers.worker().listening!.port
  const target = { host: '127.0.0.1', port, tls: pinnedTls(record.tls.cert, record.tls.fingerprint), token }
  return call(target, path, body, { timeoutMs: 5_000, maxBodyBytes: 65_536, signal: signal() })
}

/** The token the sender keeps for its one paired worker. */
async function senderToken(ctx: Context): Promise<string> {
  const record = await readSender(ctx)
  if (record === undefined || record === 'invalid' || record.machines[0] === undefined) throw new Error('no paired worker')
  return record.machines[0].token
}

/** A port nothing listens on now. */
async function freePort(): Promise<number> {
  const server = createServer()
  await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve) })
  const port = (server.address() as { port: number }).port
  await new Promise<void>((resolve) => { server.close(() => { resolve() }) })
  return port
}

/** A worker that accepts tasks and a sender paired with it. */
async function paired(config: readonly string[] = []): Promise<{ worker: Context; sender: Context; workerRoot: string }> {
  const { ctx: worker, root: workerRoot } = await computer(['machineName: worker-box', 'maxBodyBytes: 65536', ...config])
  const { ctx: sender } = await computer(['machineName: sender-box'])
  await worker.urjarvisRemoteWorkers.setAccepting(true, signal())
  const { code } = worker.urjarvisRemoteWorkers.createPairingCode(signal())
  await sender.urjarvisRemoteWorkers.pair(code, '', signal())
  return { worker, sender, workerRoot }
}

describe('accepting tasks', () => {
  it('is off until the user turns it on, and then makes pairing codes', async () => {
    const { ctx } = await computer(['machineName: worker-box'])
    expect(ctx.urjarvisRemoteWorkers.worker()).toEqual({
      accepting: false, listening: null, failure: null, name: 'worker-box', permissionMode: 'workspace-write', coordinators: [],
    })
    expect(await failure(() => ctx.urjarvisRemoteWorkers.createPairingCode(signal()))).toMatchObject({ code: 'urjarvisRemoteWorkers/not-accepting' })
    expect(await ctx.credentials.readRecord(WORKER_KEY)).toBeUndefined()

    const view = await ctx.urjarvisRemoteWorkers.setAccepting(true, signal())
    expect(view.accepting).toBe(true)
    expect(view.listening?.addresses).toEqual([`127.0.0.1:${view.listening?.port}`])
    const { code, expiresAt } = ctx.urjarvisRemoteWorkers.createPairingCode(signal())
    expect(expiresAt).toBeGreaterThan(Date.now())
    const offer = decodePairingCode(code)
    const record = await stored(ctx)
    expect(offer).toMatchObject({ v: 1, id: record.id, name: 'worker-box', addresses: view.listening?.addresses, fingerprint: record.tls.fingerprint })
  })

  it('stays on across a restart, and off once turned off', async () => {
    const { ctx, root } = await computer()
    await ctx.urjarvisRemoteWorkers.setAccepting(true, signal())
    await ctx.fiber.dispose()
    contexts.splice(contexts.indexOf(ctx), 1)

    const again = (await computer([], root)).ctx
    expect(again.urjarvisRemoteWorkers.worker()).toMatchObject({ accepting: true, failure: null })
    expect(again.urjarvisRemoteWorkers.worker().listening).not.toBeNull()

    const off = await again.urjarvisRemoteWorkers.setAccepting(false, signal())
    expect(off).toMatchObject({ accepting: false, listening: null })
    await again.fiber.dispose()
    contexts.splice(contexts.indexOf(again), 1)
    expect((await computer([], root)).ctx.urjarvisRemoteWorkers.worker()).toMatchObject({ accepting: false, listening: null })
  })

  it('persists permissionMode across restarts and rejects invalid modes', async () => {
    const { ctx, root } = await computer()
    expect(ctx.urjarvisRemoteWorkers.worker().permissionMode).toBe('workspace-write')
    const updated = await ctx.urjarvisRemoteWorkers.setPermissionMode('full-access', signal())
    expect(updated.permissionMode).toBe('full-access')
    await expect(failure(ctx.urjarvisRemoteWorkers.setPermissionMode('bad-mode' as never, signal())))
      .resolves.toMatchObject({ code: 'urjarvisRemoteWorkers/invalid-permission-mode' })

    await ctx.fiber.dispose()
    contexts.splice(contexts.indexOf(ctx), 1)
    const reloaded = (await computer([], root)).ctx
    expect(reloaded.urjarvisRemoteWorkers.worker().permissionMode).toBe('full-access')
  })

  it('stays off when the listener cannot start', async () => {
    const blocker = createServer()
    await new Promise<void>((resolve) => { blocker.listen(0, '127.0.0.1', resolve) })
    try {
      const port = (blocker.address() as { port: number }).port
      const { ctx } = await computer([`port: ${port}`])
      expect(await failure(ctx.urjarvisRemoteWorkers.setAccepting(true, signal()))).toMatchObject({ code: 'urjarvisRemoteWorkers/listen-failed' })
      expect(ctx.urjarvisRemoteWorkers.worker()).toMatchObject({ accepting: false, listening: null })
      expect(await ctx.credentials.readRecord(WORKER_KEY)).toBeUndefined()
    } finally {
      await new Promise<void>((resolve) => { blocker.close(() => { resolve() }) })
    }
  })

  it('reports a listener that cannot start after a restart, and stops listening when the plugin unloads', async () => {
    const { ctx, root } = await computer()
    await ctx.urjarvisRemoteWorkers.setAccepting(true, signal())
    const port = ctx.urjarvisRemoteWorkers.worker().listening!.port
    const blocker = (await computer([`port: ${port}`], root)).ctx
    expect(blocker.urjarvisRemoteWorkers.worker()).toMatchObject({ accepting: true, listening: null })
    expect(blocker.urjarvisRemoteWorkers.worker().failure).toMatch(/EADDRINUSE/)

    await ctx.fiber.dispose()
    contexts.splice(contexts.indexOf(ctx), 1)
    const probe = createServer()
    await new Promise<void>((resolve, reject) => { probe.once('error', reject).listen(port, '127.0.0.1', resolve) })
    await new Promise<void>((resolve) => { probe.close(() => { resolve() }) })
  })

  it('treats an unreadable record as off, and replaces it when turned on', async () => {
    const { ctx } = await computer()
    await ctx.credentials.modifyRecord(WORKER_KEY, () => Promise.resolve({ kind: 'grant', payload: { version: 9 } }))
    await ctx.fiber.dispose()
    contexts.splice(contexts.indexOf(ctx), 1)
    const root = roots[0]!
    const again = (await computer([], root)).ctx
    expect(again.urjarvisRemoteWorkers.worker()).toMatchObject({ accepting: false, listening: null })
    await again.urjarvisRemoteWorkers.setAccepting(true, signal())
    expect((await stored(again)).accepting).toBe(true)
  })

  it('rotates legacy non-CA certificates on load when unpaired, and waits until existing coordinators are revoked', async () => {
    const { cert: legacyCert, private: legacyKey } = generate([{ name: 'commonName', value: 'legacy-worker' }], {
      keySize: 2048,
      days: 30,
      algorithm: 'sha256',
      extensions: [
        { name: 'basicConstraints', cA: false },
        { name: 'keyUsage', digitalSignature: true, keyEncipherment: true },
        { name: 'extKeyUsage', serverAuth: true },
      ],
    })
    const legacyFp = fingerprintOf(legacyCert)
    const legacyTls = { cert: legacyCert, key: legacyKey, fingerprint: legacyFp }

    const { ctx: initial, root: unpairedRoot } = await computer()
    await initial.credentials.modifyRecord(WORKER_KEY, () => Promise.resolve({
      kind: 'grant',
      payload: { version: 1, accepting: true, id: brandString<MachineId>(randomUUID()), tls: legacyTls, coordinators: [] },
    }))
    await initial.fiber.dispose()
    contexts.splice(contexts.indexOf(initial), 1)

    const rotated = (await computer([], unpairedRoot)).ctx
    const rotatedRecord = await stored(rotated)
    expect(rotatedRecord.tls.fingerprint).not.toBe(legacyFp)
    expect(isTrustAnchor(rotatedRecord.tls.cert)).toBe(true)
    expect(new X509Certificate(rotatedRecord.tls.cert).ca).toBe(true)

    const { ctx: withCoord, root: pairedRoot } = await computer()
    const coordinatorId = brandString<CoordinatorId>(randomUUID())
    const tokenHash = createHash('sha256').update('t'.repeat(43)).digest('hex')
    await withCoord.credentials.modifyRecord(WORKER_KEY, () => Promise.resolve({
      kind: 'grant',
      payload: {
        version: 1,
        accepting: false,
        id: brandString<MachineId>(randomUUID()),
        tls: legacyTls,
        coordinators: [{ id: coordinatorId, name: 'peer', tokenHash, pairedAt: Date.now() }],
      },
    }))
    await withCoord.fiber.dispose()
    contexts.splice(contexts.indexOf(withCoord), 1)

    const reloaded = (await computer([], pairedRoot)).ctx
    expect((await stored(reloaded)).tls.fingerprint).toBe(legacyFp)
    await reloaded.urjarvisRemoteWorkers.revokeComputer(coordinatorId, signal())
    await reloaded.urjarvisRemoteWorkers.setAccepting(true, signal())
    const upgraded = await stored(reloaded)
    expect(upgraded.tls.fingerprint).not.toBe(legacyFp)
    expect(isTrustAnchor(upgraded.tls.cert)).toBe(true)
  })
})

describe('pairing', () => {
  it('pairs once per code, pins the certificate, and lists both sides', async () => {
    const { worker, sender } = await paired()
    const [machine] = await sender.urjarvisRemoteWorkers.machines()
    const record = await stored(worker)
    expect(machine).toMatchObject({ id: record.id, name: 'worker-box', address: worker.urjarvisRemoteWorkers.worker().listening!.addresses[0] })
    expect(worker.urjarvisRemoteWorkers.worker().coordinators).toEqual([expect.objectContaining({ name: 'sender-box' })])
    expect(await sender.urjarvisRemoteWorkers.checkMachine(machine!.id, signal())).toEqual({ kind: 'reachable', name: 'worker-box' })
    // The worker keeps a hash, never the token.
    const token = await senderToken(sender)
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/)
    expect(JSON.stringify(await worker.credentials.readRecord(WORKER_KEY))).not.toContain(token)
  })

  it('refuses a used, expired, or malformed code', async () => {
    const { ctx: worker } = await computer(['pairingTtlMs: 250'])
    const { ctx: sender } = await computer()
    await worker.urjarvisRemoteWorkers.setAccepting(true, signal())
    const { code } = worker.urjarvisRemoteWorkers.createPairingCode(signal())
    await sender.urjarvisRemoteWorkers.pair(code, '', signal())
    expect(await failure(sender.urjarvisRemoteWorkers.pair(code, '', signal()))).toMatchObject({ code: 'urjarvisRemoteWorkers/code-used' })

    const late = worker.urjarvisRemoteWorkers.createPairingCode(signal()).code
    await new Promise(resolve => setTimeout(resolve, 300))
    expect(await failure(sender.urjarvisRemoteWorkers.pair(late, '', signal()))).toMatchObject({ code: 'urjarvisRemoteWorkers/code-used' })

    expect(await failure(sender.urjarvisRemoteWorkers.pair('hello', '', signal()))).toMatchObject({ code: 'urjarvisRemoteWorkers/invalid-code' })
    const fresh = worker.urjarvisRemoteWorkers.createPairingCode(signal()).code
    expect(await failure(sender.urjarvisRemoteWorkers.pair(fresh, 'not an address', signal())))
      .toMatchObject({ code: 'urjarvisRemoteWorkers/invalid-address' })
  })

  it('refuses a computer whose certificate is not the one of the code', async () => {
    const { ctx: worker } = await computer()
    const { ctx: impostor } = await computer()
    const { ctx: sender } = await computer()
    await worker.urjarvisRemoteWorkers.setAccepting(true, signal())
    await impostor.urjarvisRemoteWorkers.setAccepting(true, signal())
    const offer = decodePairingCode(worker.urjarvisRemoteWorkers.createPairingCode(signal()).code)!
    const forged = encodePairingCode({ ...offer, addresses: [...impostor.urjarvisRemoteWorkers.worker().listening!.addresses] })
    expect(await failure(sender.urjarvisRemoteWorkers.pair(forged, '', signal())))
      .toMatchObject({ code: 'urjarvisRemoteWorkers/certificate-mismatch' })
    expect(await sender.urjarvisRemoteWorkers.machines()).toEqual([])
  })

  it('tries each address of the code, or the one the user typed', async () => {
    const { ctx: worker } = await computer()
    const { ctx: sender } = await computer()
    await worker.urjarvisRemoteWorkers.setAccepting(true, signal())
    const offer = decodePairingCode(worker.urjarvisRemoteWorkers.createPairingCode(signal()).code)!
    const real = offer.addresses[0]!
    const dead = encodePairingCode({ ...offer, addresses: ['127.0.0.1:1'] })
    expect(await failure(sender.urjarvisRemoteWorkers.pair(dead, '', signal()))).toMatchObject({ code: 'urjarvisRemoteWorkers/unreachable' })
    const typed = await sender.urjarvisRemoteWorkers.pair(dead, ` ${real} `, signal())
    expect(typed.address).toBe(real)

    const second = decodePairingCode(worker.urjarvisRemoteWorkers.createPairingCode(signal()).code)!
    const both = encodePairingCode({ ...second, addresses: ['127.0.0.1:1', real] })
    expect((await sender.urjarvisRemoteWorkers.pair(both, '', signal())).address).toBe(real)
    expect(await sender.urjarvisRemoteWorkers.machines()).toHaveLength(1)
    expect(worker.urjarvisRemoteWorkers.worker().coordinators).toHaveLength(1)
  })
})

describe('unpairing', () => {
  it('refuses a revoked computer at once', async () => {
    const { worker, sender } = await paired()
    const [machine] = await sender.urjarvisRemoteWorkers.machines()
    const [coordinator] = worker.urjarvisRemoteWorkers.worker().coordinators
    expect((await worker.urjarvisRemoteWorkers.revokeComputer(coordinator!.id, signal())).coordinators).toEqual([])
    expect(await sender.urjarvisRemoteWorkers.checkMachine(machine!.id, signal())).toMatchObject({ kind: 'refused' })
    expect(await failure(worker.urjarvisRemoteWorkers.revokeComputer(coordinator!.id, signal())))
      .toMatchObject({ code: 'urjarvisRemoteWorkers/unknown-computer' })
  })

  it('keeps pairings while accepting is off, and serves them again once on', async () => {
    const { worker, sender } = await paired([`port: ${await freePort()}`])
    const [machine] = await sender.urjarvisRemoteWorkers.machines()
    await worker.urjarvisRemoteWorkers.setAccepting(false, signal())
    expect(await sender.urjarvisRemoteWorkers.checkMachine(machine!.id, signal())).toMatchObject({ kind: 'unreachable' })
    await worker.urjarvisRemoteWorkers.setAccepting(true, signal())
    expect(await sender.urjarvisRemoteWorkers.checkMachine(machine!.id, signal())).toEqual({ kind: 'reachable', name: 'worker-box' })
  })

  it('forgets a removed computer on both sides', async () => {
    const { worker, sender } = await paired()
    const [machine] = await sender.urjarvisRemoteWorkers.machines()
    await sender.urjarvisRemoteWorkers.removeMachine(machine!.id, signal())
    expect(await sender.urjarvisRemoteWorkers.machines()).toEqual([])
    expect(worker.urjarvisRemoteWorkers.worker().coordinators).toEqual([])
    expect(await failure(sender.urjarvisRemoteWorkers.checkMachine(machine!.id, signal())))
      .toMatchObject({ code: 'urjarvisRemoteWorkers/unknown-computer' })
  })

  it('forgets a removed computer that does not answer', async () => {
    const { worker, sender } = await paired()
    const [machine] = await sender.urjarvisRemoteWorkers.machines()
    await worker.urjarvisRemoteWorkers.setAccepting(false, signal())
    await sender.urjarvisRemoteWorkers.removeMachine(machine!.id, signal())
    expect(await sender.urjarvisRemoteWorkers.machines()).toEqual([])
    expect(worker.urjarvisRemoteWorkers.worker().coordinators).toHaveLength(1)
  })
})

describe('requests', () => {
  it('refuses requests without a paired token, other methods and paths, and oversized bodies', async () => {
    const { worker } = await paired()
    expect(await request(worker, '/v1/hello', {}, undefined)).toMatchObject({ kind: 'failed', code: 'unauthorized' })
    expect(await request(worker, '/v1/hello', {}, 'x'.repeat(43))).toMatchObject({ kind: 'failed', code: 'unauthorized' })
    expect(await request(worker, '/v1/pair', { ticket: 1 }, undefined)).toMatchObject({ kind: 'failed', code: 'bad-request' })
    expect(await request(worker, '/v1/pair', { ticket: 'a'.repeat(43), coordinator: { id: randomUUID(), name: 'x' } }, undefined))
      .toMatchObject({ kind: 'failed', code: 'ticket-invalid' })
    expect(await request(worker, '/v1/pair', 'x'.repeat(70_000), undefined)).toMatchObject({ kind: 'failed', code: 'too-large' })
  })

  it('answers a paired computer and refuses an unknown path', async () => {
    const { worker, sender } = await paired()
    const token = await senderToken(sender)
    expect(await request(worker, '/v1/nothing', {}, token)).toMatchObject({ kind: 'failed', code: 'not-found' })
    expect(await request(worker, '/v1/hello', {}, token)).toMatchObject({ kind: 'ok', result: { protocol: 1, name: 'worker-box' } })
  })

  it('reads the stored list of paired computers or names it unreadable', async () => {
    const { ctx: sender, root } = await computer()
    await sender.credentials.modifyRecord(SENDER_KEY, () => Promise.resolve({ kind: 'grant', payload: { version: 2 } }))
    await sender.fiber.dispose()
    contexts.splice(contexts.indexOf(sender), 1)
    const again = (await computer([], root)).ctx
    expect(await failure(again.urjarvisRemoteWorkers.machines())).toMatchObject({ code: 'urjarvisRemoteWorkers/store-unreadable' })
  })
})

describe('following changes', () => {
  it('sends the state first, then each change of either side once', async () => {
    const { ctx: worker } = await computer(['machineName: worker-box'])
    const { ctx: sender } = await computer(['machineName: sender-box'])
    const stop = new AbortController()
    const workerFrames = worker.urjarvisRemoteWorkers.watch(stop.signal)[Symbol.asyncIterator]()
    const senderFrames = sender.urjarvisRemoteWorkers.watch(stop.signal)[Symbol.asyncIterator]()
    const next = async (frames: AsyncIterator<RemoteWorkersView>) => (await frames.next()).value as RemoteWorkersView
    expect(await next(workerFrames)).toEqual({
      worker: { accepting: false, listening: null, failure: null, name: 'worker-box', permissionMode: 'workspace-write', coordinators: [] },
      machines: [],
      pendingApprovals: [],
    })
    expect((await next(senderFrames)).machines).toEqual([])

    await worker.urjarvisRemoteWorkers.setAccepting(true, signal())
    const on = await next(workerFrames)
    expect(on.worker).toMatchObject({ accepting: true, listening: { addresses: [expect.stringMatching(/^127\.0\.0\.1:\d+$/)] } })

    // A failed change leaves the state as it was, so followers see nothing until pairing changes it.
    const pairedFrame = next(workerFrames)
    expect(await failure(worker.urjarvisRemoteWorkers.revokeComputer(brandString<CoordinatorId>(randomUUID()), signal())))
      .toMatchObject({ code: 'urjarvisRemoteWorkers/unknown-computer' })
    const { code } = worker.urjarvisRemoteWorkers.createPairingCode(signal())
    await sender.urjarvisRemoteWorkers.pair(code, '', signal())
    const coordinators = (await pairedFrame).worker.coordinators
    expect(coordinators).toEqual([expect.objectContaining({ name: 'sender-box' })])
    const machines = (await next(senderFrames)).machines
    expect(machines).toEqual([expect.objectContaining({ name: 'worker-box' })])

    await worker.urjarvisRemoteWorkers.revokeComputer(coordinators[0]!.id, signal())
    expect((await next(workerFrames)).worker.coordinators).toEqual([])
    await sender.urjarvisRemoteWorkers.removeMachine(machines![0]!.id, signal())
    expect((await next(senderFrames)).machines).toEqual([])

    await worker.urjarvisRemoteWorkers.setAccepting(false, signal())
    expect((await next(workerFrames)).worker).toMatchObject({ accepting: false, listening: null })
    stop.abort()
    expect(await workerFrames.next()).toEqual({ done: true, value: undefined })
    expect(await senderFrames.next()).toEqual({ done: true, value: undefined })
  })

  it('names an unreadable list of paired computers, and ends when the plugin unloads', async () => {
    const { ctx: sender, root } = await computer()
    await sender.credentials.modifyRecord(SENDER_KEY, () => Promise.resolve({ kind: 'grant', payload: { version: 2 } }))
    await sender.fiber.dispose()
    contexts.splice(contexts.indexOf(sender), 1)
    const again = (await computer([], root)).ctx
    const frames = again.urjarvisRemoteWorkers.watch(signal())[Symbol.asyncIterator]()
    expect(((await frames.next()).value as RemoteWorkersView).machines).toBeNull()
    const ended = frames.next()
    await again.fiber.dispose()
    contexts.splice(contexts.indexOf(again), 1)
    expect(await ended).toEqual({ done: true, value: undefined })
  })
})
