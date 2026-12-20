/**
 * The worker side: a computer that accepts tasks from paired computers. Accepting is off until the user turns it on;
 * while it is on, an HTTPS listener serves the worker's self-signed certificate. A pairing code holds a one-time ticket
 * that expires; the computer that redeems it gets a random token, of which the worker keeps only the SHA-256 hash, one
 * per paired computer. Revoking a computer deletes its hash, so its token stops working at once.
 */

import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { createServer } from 'node:https'
import type { Server } from 'node:https'
import type { AddressInfo } from 'node:net'
import { networkInterfaces } from 'node:os'
import type { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import { RemoteError } from '@deepseek-ai/dsh-typert-protocol'
import { z } from 'zod'
import { encodePairingCode, formatAddress, PROTOCOL_VERSION } from './pairing.ts'
import { readWorker, WORKER_KEY, writeRecord } from './store.ts'
import type { StoredCoordinator, WorkerRecord } from './store.ts'
import { Serial } from './serial.ts'
import { createTlsIdentity, isTrustAnchor } from './tls.ts'
import type { CoordinatorId, ListeningView, MachineId, PairingCode, RemotePermissionMode, WorkerView } from './types.ts'
import { readBody, replyError, replyResult, WireError } from './wire.ts'
import type { WorkerTasks } from './worker-tasks.ts'

/** What the worker side needs from the plugin's configuration. */
export interface WorkerOptions {
  readonly port: number
  readonly host: string
  readonly name: string
  readonly pairingTtlMs: number
  readonly requestTimeoutMs: number
  readonly maxBodyBytes: number
  /** Largest body of a borrowed model's output batch. */
  readonly maxModelBytes: number
}

/** Body of a pairing request. */
const pairRequest = z.object({
  ticket: z.string().min(1).max(200),
  coordinator: z.object({ id: z.uuid(), name: z.string().min(1).max(200) }),
})

/** Reply to a pairing request. */
export interface PairReply {
  readonly id: string
  readonly name: string
  readonly token: string
}

/** Reply to a `hello` request. */
export interface HelloReply {
  readonly protocol: number
  readonly id: string
  readonly name: string
}

/** SHA-256 of a secret, as lower-case hex. */
function hashOf(secret: string): string {
  return createHash('sha256').update(secret).digest('hex')
}

/**
 * The worker side of one Host.
 */
export class WorkerSide {
  private record: WorkerRecord | undefined
  private server: Server | undefined
  private listening: ListeningView | null = null
  private failure: string | null = null
  private readonly tickets = new Map<string, number>()
  private readonly serial = new Serial()
  private readonly listeners = new Set<() => void>()

  /**
   * @param ctx - Host with the credential store.
   * @param options - listener and limits.
   * @param tasks - the tasks paired computers send.
   */
  constructor(private readonly ctx: Context, private readonly options: WorkerOptions, private readonly tasks: WorkerTasks) {}

  /** Read the record and start the listener when the user left accepting on. */
  async load(): Promise<void> {
    await this.serial.run(async () => {
      const record = await readWorker(this.ctx)
      if (record === 'invalid') {
        this.ctx.logger.warn('remote-workers: the stored worker settings cannot be read; accepting tasks stays off until it is turned on again')
        return
      }
      if (record === undefined) {
        this.changed()
        return
      }
      const checked = this.ensureTrustAnchor(record)
      this.record = checked.record
      if (checked.rotated) await this.save(checked.record)
      if (checked.record.accepting) {
        try {
          await this.listen(checked.record)
        } catch (error) {
          this.failure = String(error instanceof Error ? error.message : error)
          this.ctx.logger.warn('remote-workers: the listener did not start: %s', this.failure)
        }
      }
      this.changed()
    })
  }

  /**
   * Default permission mode applied to remote tasks running on this computer.
   * @returns configured permission mode or `workspace-write`.
   */
  permissionMode(): RemotePermissionMode {
    return this.record?.permissionMode ?? 'workspace-write'
  }

  /**
   * Describe the worker side.
   * @returns it as its settings show it.
   */
  view(): WorkerView {
    return {
      accepting: this.record?.accepting === true,
      listening: this.listening,
      failure: this.record?.accepting === true && this.listening === null ? this.failure : null,
      name: this.options.name,
      permissionMode: this.permissionMode(),
      coordinators: (this.record?.coordinators ?? []).map(({ id, name, pairedAt }) => ({ id, name, pairedAt })),
    }
  }

  /**
   * Follow changes of {@link view}: accepting, the listener, and the paired computers.
   * @param listener - called after each change; it must not throw.
   * @returns the function that stops the calls.
   */
  watch(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  /**
   * Turn accepting tasks on or off. Turning it on generates the worker identity the first time, starts the listener,
   * and then records the choice; turning it off records the choice, stops the listener, and drops unused pairing codes.
   * Paired computers stay paired either way.
   * @param accepting - the user's choice.
   * @returns the worker side afterwards.
   * @throws `urjarvisRemoteWorkers/listen-failed` when the listener cannot start; the choice is then not recorded.
   */
  async setAccepting(accepting: boolean): Promise<WorkerView> {
    await this.serial.run(() => this.changing(async () => {
      if (!accepting) {
        if (this.record !== undefined) await this.save({ ...this.record, accepting: false })
        this.tickets.clear()
        await this.stop()
        return
      }
      const record: WorkerRecord = this.record === undefined
        ? { version: 1, accepting: false, permissionMode: 'workspace-write', id: brandString<MachineId>(randomUUID()), tls: createTlsIdentity(), coordinators: [] }
        : this.ensureTrustAnchor(this.record).record
      if (this.server === undefined) {
        try {
          await this.listen(record)
        } catch (error) {
          throw new RemoteError('urjarvisRemoteWorkers/listen-failed',
            `The listener did not start on port ${this.options.port}: ${error instanceof Error ? error.message : String(error)}`, {})
        }
      }
      try {
        await this.save({ ...record, accepting: true })
      } catch (error) {
        await this.stop()
        throw error
      }
    }))
    return this.view()
  }

  /**
   * Persist the default permission mode for remote tasks dispatched to this computer.
   * @param mode - `'workspace-write'` or `'full-access'`.
   * @returns the updated worker view.
   * @throws `urjarvisRemoteWorkers/invalid-permission-mode` when `mode` is not supported.
   */
  async setPermissionMode(mode: RemotePermissionMode): Promise<WorkerView> {
    const raw: unknown = mode
    if (raw !== 'workspace-write' && raw !== 'full-access') {
      throw new RemoteError('urjarvisRemoteWorkers/invalid-permission-mode', `Invalid permission mode "${String(raw)}"`, {})
    }
    await this.serial.run(() => this.changing(async () => {
      const record: WorkerRecord = this.record === undefined
        ? {
          version: 1,
          accepting: false,
          permissionMode: mode,
          id: brandString<MachineId>(randomUUID()),
          tls: createTlsIdentity(),
          coordinators: [],
        }
        : { ...this.ensureTrustAnchor(this.record).record, permissionMode: mode }
      await this.save(record)
    }))
    return this.view()
  }

  /**
   * Make a pairing code for another computer. The code works once, until it expires; earlier unused codes keep working
   * until theirs expire.
   * @returns the code and when it expires.
   * @throws `urjarvisRemoteWorkers/not-accepting` while accepting tasks is off or the listener is not running.
   */
  createPairingCode(): PairingCode {
    const record = this.record
    const listening = this.listening
    if (record?.accepting !== true || listening === null) {
      throw new RemoteError('urjarvisRemoteWorkers/not-accepting', 'Turn on accepting tasks before pairing', {})
    }
    const now = Date.now()
    for (const [hash, expiresAt] of this.tickets) if (expiresAt <= now) this.tickets.delete(hash)
    const ticket = randomBytes(32).toString('base64url')
    const expiresAt = now + this.options.pairingTtlMs
    this.tickets.set(hashOf(ticket), expiresAt)
    const addresses = listening.addresses.length > 0 ? listening.addresses : [formatAddress('127.0.0.1', listening.port)]
    const code = encodePairingCode({
      v: PROTOCOL_VERSION, id: record.id, name: this.options.name, addresses: addresses.slice(0, 16),
      fingerprint: record.tls.fingerprint, ticket,
    })
    return { code, expiresAt }
  }

  /**
   * Unpair a computer: its token stops working for the next request.
   * @param id - the computer.
   * @returns the worker side afterwards.
   * @throws `urjarvisRemoteWorkers/unknown-computer` when it is not paired.
   */
  async revoke(id: CoordinatorId): Promise<WorkerView> {
    await this.serial.run(() => this.changing(async () => {
      const record = this.record
      if (record?.coordinators.some(entry => entry.id === id) !== true) {
        throw new RemoteError('urjarvisRemoteWorkers/unknown-computer', 'That computer is not paired with this one', {})
      }
      await this.save({ ...record, coordinators: record.coordinators.filter(entry => entry.id !== id) })
      this.tasks.forget(id)
    }))
    return this.view()
  }

  /** Upgrade a legacy non-CA certificate when no paired computers depend on its pinned fingerprint. */
  private ensureTrustAnchor(record: WorkerRecord): { readonly record: WorkerRecord; readonly rotated: boolean } {
    if (record.coordinators.length > 0 || isTrustAnchor(record.tls.cert)) return { record, rotated: false }
    return { record: { ...record, tls: createTlsIdentity() }, rotated: true }
  }

  /** Stop the listener; the record is unchanged. */
  async close(): Promise<void> {
    await this.serial.run(() => this.stop())
  }

  private async listen(record: WorkerRecord): Promise<void> {
    const server = createServer({ cert: record.tls.cert, key: record.tls.key }, (request, response) => {
      void this.handle(request, response)
    })
    server.requestTimeout = this.options.requestTimeoutMs
    server.headersTimeout = Math.min(this.options.requestTimeoutMs, 60_000)
    const { promise, resolve, reject } = Promise.withResolvers<void>()
    server.once('error', reject)
    server.listen(this.options.port, this.options.host, () => { resolve() })
    await promise
    server.off('error', reject)
    server.on('error', (error) => { this.ctx.logger.warn('remote-workers: listener error: %s', error.message) })
    this.server = server
    const port = (server.address() as AddressInfo).port
    this.listening = { port, addresses: addressesOf(this.options.host, port) }
    this.failure = null
  }

  private async stop(): Promise<void> {
    const server = this.server
    this.server = undefined
    this.listening = null
    if (server === undefined) return
    const { promise, resolve } = Promise.withResolvers<void>()
    server.close(() => { resolve() })
    server.closeAllConnections()
    await promise
  }

  private async handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    // A sender that stops waiting closes the connection; work done for its request stops with it.
    const stopped = new AbortController()
    response.once('close', () => { stopped.abort(new Error('the sender closed the request')) })
    try {
      replyResult(response, await this.route(request, stopped.signal))
    } catch (error) {
      if (error instanceof WireError) {
        replyError(response, error)
        return
      }
      this.ctx.logger.warn('remote-workers: a request failed: %s', String(error))
      replyError(response, new WireError('internal', 'The computer could not handle the request'))
    }
  }

  private async route(request: IncomingMessage, signal: AbortSignal): Promise<unknown> {
    if (request.method !== 'POST') throw new WireError('not-found', 'Only POST requests are served')
    const path = request.url ?? ''
    if (path === '/v1/pair') return this.pair(await this.body(request, this.options.maxBodyBytes))
    // Authorize before reading the body, so an unpaired sender cannot make the worker buffer one.
    const { record, coordinator } = this.authorize(request)
    const body = await this.body(request, path.startsWith('/v1/model/') ? this.options.maxModelBytes : this.options.maxBodyBytes)
    switch (path) {
      case '/v1/hello': return { protocol: PROTOCOL_VERSION, id: record.id, name: this.options.name } satisfies HelloReply
      case '/v1/unpair': {
        await this.revoke(coordinator.id).catch((error: unknown) => {
          // Revoked meanwhile by the user: the sender is unpaired either way.
          void error
        })
        return {}
      }
      default: {
        const reply = this.tasks.handle(path, coordinator, body, signal)
        if (reply === undefined) throw new WireError('not-found', `No request ${path}`)
        return reply
      }
    }
  }

  private async body(request: IncomingMessage, maxBytes: number): Promise<unknown> {
    const body = await readBody(request, maxBytes)
    if (body.kind === 'failed') throw body.error
    return body.value
  }

  private authorize(request: IncomingMessage): { readonly record: WorkerRecord; readonly coordinator: StoredCoordinator } {
    const header = request.headers.authorization ?? ''
    const token = header.startsWith('Bearer ') ? header.slice('Bearer '.length) : ''
    const hash = Buffer.from(hashOf(token), 'hex')
    const record = this.record
    const coordinator = record?.accepting === true
      ? record.coordinators.find(entry => timingSafeEqual(Buffer.from(entry.tokenHash, 'hex'), hash))
      : undefined
    if (record === undefined || coordinator === undefined) throw new WireError('unauthorized', 'This computer does not accept the token; pair again')
    return { record, coordinator }
  }

  private async pair(body: unknown): Promise<PairReply> {
    const parsed = pairRequest.safeParse(body)
    if (!parsed.success) throw new WireError('bad-request', 'The pairing request is malformed')
    const { ticket, coordinator } = parsed.data
    const hash = hashOf(ticket)
    const expiresAt = this.tickets.get(hash)
    this.tickets.delete(hash)
    if (expiresAt === undefined || expiresAt <= Date.now()) {
      throw new WireError('ticket-invalid', 'The pairing code was used already or has expired; make a new one')
    }
    const token = randomBytes(32).toString('base64url')
    const id = brandString<CoordinatorId>(coordinator.id)
    return this.serial.run(() => this.changing(async () => {
      const record = this.record
      if (record?.accepting !== true) throw new WireError('unauthorized', 'This computer stopped accepting tasks')
      const entry: StoredCoordinator = { id, name: coordinator.name, tokenHash: hashOf(token), pairedAt: Date.now() }
      await this.save({ ...record, coordinators: [...record.coordinators.filter(other => other.id !== id), entry] })
      return { id: record.id, name: this.options.name, token }
    }))
  }

  private async save(record: WorkerRecord): Promise<void> {
    await writeRecord(this.ctx, WORKER_KEY, record)
    this.record = record
  }

  /** Run one serialized operation, then tell the followers, whether or not it succeeded. */
  private async changing<T>(operation: () => Promise<T>): Promise<T> {
    try {
      return await operation()
    } finally {
      this.changed()
    }
  }

  private changed(): void {
    for (const listener of this.listeners) listener()
  }
}

/**
 * The addresses other computers can reach a listener at: the bound address itself, or for a wildcard bind every
 * non-internal address of its family, IPv4 first, without IPv6 link-local addresses, which need a zone.
 * @param host - bound address.
 * @param port - bound port.
 * @returns `host:port` addresses.
 */
export function addressesOf(host: string, port: number): string[] {
  const wildcard = host === '0.0.0.0' || host === '::'
  if (!wildcard) return [formatAddress(host, port)]
  const all = Object.values(networkInterfaces()).flatMap(entries => entries ?? []).filter(entry => !entry.internal)
  const v4 = all.filter(entry => entry.family === 'IPv4').map(entry => formatAddress(entry.address, port))
  const v6 = host === '::'
    ? all.filter(entry => entry.family === 'IPv6' && !/^fe[89ab]/i.test(entry.address)).map(entry => formatAddress(entry.address, port))
    : []
  return [...new Set([...v4, ...v6])]
}
