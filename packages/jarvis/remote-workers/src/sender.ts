/**
 * The sending side: the computer that pairs with workers and sends them tasks. Pairing tries each address of
 * the code, or the one the user typed, fetches the certificate there, and redeems the ticket only when the
 * certificate's fingerprint matches the code. It keeps each worker's certificate and token, and every later request
 * trusts that certificate alone.
 */

import { randomUUID } from 'node:crypto'
import { hostname } from 'node:os'
import type { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import { RemoteError } from '@deepseek-ai/dsh-typert-protocol'
import { z } from 'zod'
import { decodePairingCode, parseAddress, PROTOCOL_VERSION } from './pairing.ts'
import { readSender, SENDER_KEY, writeRecord } from './store.ts'
import type { SenderRecord, StoredMachine } from './store.ts'
import { Serial } from './serial.ts'
import { pinnedTls, probeCertificate } from './tls.ts'
import type { CoordinatorId, MachineCheck, MachineId, MachineView } from './types.ts'
import { call } from './wire.ts'
import type { WireResult, WireTarget } from './wire.ts'

/** What the sending side needs from the plugin's configuration. */
export interface SenderOptions {
  readonly name: string
  readonly requestTimeoutMs: number
  readonly maxBodyBytes: number
}

/** Limits of one request that differ from the configured ones. */
export interface RequestLimits {
  /** Longest silence before the request fails, in milliseconds. */
  readonly timeoutMs?: number
  /** Largest reply, in bytes. */
  readonly maxBodyBytes?: number
}

const pairReply = z.object({ id: z.uuid(), name: z.string().min(1).max(200), token: z.string().min(32).max(200) })
const helloReply = z.object({ protocol: z.number().int(), id: z.string(), name: z.string().min(1).max(200) })

/**
 * The sending side of one Host.
 */
export class SenderSide {
  private record: SenderRecord | undefined
  private loaded = false
  private readonly serial = new Serial()
  private readonly listeners = new Set<(machines: readonly MachineView[] | Error) => void>()

  /** @param ctx - Host with the credential store. @param options - name and limits. */
  constructor(private readonly ctx: Context, private readonly options: SenderOptions) {}

  /**
   * List the paired computers.
   * @returns them, in pairing order.
   * @throws `urjarvisRemoteWorkers/store-unreadable` when the stored list cannot be read.
   */
  async machines(): Promise<MachineView[]> {
    return (await this.current())?.machines.map(viewOf) ?? []
  }

  /**
   * Pair with a computer that accepts tasks.
   * @param code - the pairing code it showed.
   * @param address - `host:port` to reach it at instead of the code's addresses, for a network the code cannot know.
   * @param signal - cancellation.
   * @returns the paired computer.
   * @throws `urjarvisRemoteWorkers/invalid-code` when the text is not a pairing code; `invalid-address` when the address
   * is not `host:port`; `certificate-mismatch` when the computer at an address is not the one of the code;
   * `unreachable` when no address answers; `code-used` when the code was used or expired; `pair-failed` otherwise.
   */
  async pair(code: string, address: string | undefined, signal: AbortSignal): Promise<MachineView> {
    const offer = decodePairingCode(code)
    if (offer === undefined) throw new RemoteError('urjarvisRemoteWorkers/invalid-code', 'The text is not a pairing code', {})
    const addresses = address === undefined || address.trim() === '' ? offer.addresses : [address.trim()]
    const failures: string[] = []
    let mismatch = false
    for (const candidate of addresses) {
      const parsed = parseAddress(candidate)
      if (parsed === undefined) {
        if (address !== undefined) throw new RemoteError('urjarvisRemoteWorkers/invalid-address', `${candidate} is not host:port`, {})
        failures.push(`${candidate}: not host:port`)
        continue
      }
      const probe = await probeCertificate(parsed.host, parsed.port, offer.fingerprint, this.options.requestTimeoutMs, signal)
      signal.throwIfAborted()
      if (probe.kind === 'mismatch') {
        mismatch = true
        failures.push(`${candidate}: another computer answered`)
        continue
      }
      if (probe.kind === 'unreachable') {
        failures.push(`${candidate}: ${probe.reason}`)
        continue
      }
      const sender = await this.identity()
      const target: WireTarget = { ...parsed, tls: pinnedTls(probe.cert, offer.fingerprint), token: undefined }
      const result = await this.send(target, '/v1/pair', { ticket: offer.ticket, coordinator: { id: sender.id, name: this.options.name } }, signal)
      if (result.kind === 'unreachable') {
        failures.push(`${candidate}: ${result.reason}`)
        continue
      }
      if (result.kind === 'failed') {
        if (result.code === 'ticket-invalid') throw new RemoteError('urjarvisRemoteWorkers/code-used', result.message, {})
        throw new RemoteError('urjarvisRemoteWorkers/pair-failed', result.message, {})
      }
      const reply = pairReply.safeParse(result.result)
      if (!reply.success || reply.data.id !== offer.id) {
        throw new RemoteError('urjarvisRemoteWorkers/pair-failed', 'The computer replied with another identity than its code', {})
      }
      const machine: StoredMachine = {
        id: brandString<MachineId>(reply.data.id), name: reply.data.name, address: candidate, cert: probe.cert,
        fingerprint: offer.fingerprint, token: reply.data.token, pairedAt: Date.now(),
      }
      await this.serial.run(async () => {
        const record = await this.identity()
        await this.save({ ...record, machines: [...record.machines.filter(other => other.id !== machine.id), machine] })
      })
      return viewOf(machine)
    }
    if (mismatch) {
      throw new RemoteError('urjarvisRemoteWorkers/certificate-mismatch',
        `The computer at an address of the code is not the one that made it: ${failures.join('; ')}`, {})
    }
    throw new RemoteError('urjarvisRemoteWorkers/unreachable', `No address of the code answered: ${failures.join('; ')}`, {})
  }

  /**
   * Reach a paired computer.
   * @param id - the computer.
   * @param signal - cancellation.
   * @returns its name when it answers, or why it did not.
   * @throws `urjarvisRemoteWorkers/unknown-computer` when it is not paired.
   */
  async check(id: MachineId, signal: AbortSignal): Promise<MachineCheck> {
    const machine = await this.machine(id)
    const result = await this.send(targetOf(machine), '/v1/hello', {}, signal)
    switch (result.kind) {
      case 'unreachable': return { kind: 'unreachable', reason: result.reason }
      case 'failed': return { kind: result.code === 'unauthorized' ? 'refused' : 'unreachable', reason: result.message }
      case 'ok': {
        const reply = helloReply.safeParse(result.result)
        if (!reply.success || reply.data.id !== machine.id) return { kind: 'unreachable', reason: 'Another computer answered' }
        if (reply.data.protocol !== PROTOCOL_VERSION) {
          return { kind: 'unreachable', reason: `The computer speaks protocol ${reply.data.protocol}, this one ${PROTOCOL_VERSION}; update both` }
        }
        return { kind: 'reachable', name: reply.data.name }
      }
    }
  }

  /**
   * Forget a paired computer, and ask it to drop this computer's token when it answers.
   * @param id - the computer.
   * @param signal - cancellation of the request to it; the computer is forgotten either way.
   * @throws `urjarvisRemoteWorkers/unknown-computer` when it is not paired.
   */
  async remove(id: MachineId, signal: AbortSignal): Promise<void> {
    const machine = await this.machine(id)
    await this.serial.run(async () => {
      const record = await this.identity()
      await this.save({ ...record, machines: record.machines.filter(other => other.id !== id) })
    })
    // An unreachable computer keeps the token until its user unpairs this one; the token is gone here.
    await this.send(targetOf(machine), '/v1/unpair', {}, signal)
  }

  /**
   * Follow the paired computers: the listener gets them once read, then after each change, in order.
   * @param listener - gets the computers, or the error when the stored list cannot be read; it must not throw.
   * @returns the function that stops the calls, including a first one that has not happened yet.
   */
  watch(listener: (machines: readonly MachineView[] | Error) => void): () => void {
    this.listeners.add(listener)
    void this.serial.run(async () => {
      const machines = await this.machines().catch((error: unknown) => new Error('The paired computers cannot be read', { cause: error }))
      if (this.listeners.has(listener)) listener(machines)
    })
    return () => { this.listeners.delete(listener) }
  }

  /**
   * Send a task request to a paired computer.
   * @param id - the computer.
   * @param path - request path.
   * @param body - JSON body.
   * @param signal - cancellation.
   * @param limits - longest silence before the request fails, and largest reply; `requestTimeoutMs` and
   * `maxBodyBytes` where absent.
   * @returns the reply, the computer's failure, or why it could not be reached.
   * @throws `urjarvisRemoteWorkers/unknown-computer` when it is not paired.
   */
  async request(id: MachineId, path: string, body: unknown, signal: AbortSignal, limits: RequestLimits = {}): Promise<WireResult> {
    const machine = await this.machine(id)
    return this.send(targetOf(machine), path, body, signal, limits)
  }

  private async machine(id: MachineId): Promise<StoredMachine> {
    const found = (await this.current())?.machines.find(entry => entry.id === id)
    if (found === undefined) throw new RemoteError('urjarvisRemoteWorkers/unknown-computer', 'That computer is not paired with this one', {})
    return found
  }

  private send(target: WireTarget, path: string, body: unknown, signal: AbortSignal, limits: RequestLimits = {}): Promise<WireResult> {
    const { requestTimeoutMs, maxBodyBytes } = this.options
    return call(target, path, body, {
      timeoutMs: limits.timeoutMs ?? requestTimeoutMs, maxBodyBytes: limits.maxBodyBytes ?? maxBodyBytes, signal,
    })
  }

  private async current(): Promise<SenderRecord | undefined> {
    if (!this.loaded) {
      const record = await readSender(this.ctx)
      if (record === 'invalid') {
        throw new RemoteError('urjarvisRemoteWorkers/store-unreadable', 'The stored list of paired computers cannot be read', {})
      }
      this.record = record
      this.loaded = true
    }
    return this.record
  }

  /** The record, minting this computer's identity in memory the first time; the first pairing stores it. */
  private async identity(): Promise<SenderRecord> {
    const record: SenderRecord = (await this.current()) ?? { version: 1, id: brandString<CoordinatorId>(randomUUID()), machines: [] }
    this.record = record
    return record
  }

  private async save(record: SenderRecord): Promise<void> {
    await writeRecord(this.ctx, SENDER_KEY, record)
    this.record = record
    const machines = record.machines.map(viewOf)
    for (const listener of this.listeners) listener(machines)
  }
}

/**
 * The name a computer shows when the configuration names none: its host name.
 * @returns the name.
 */
export function defaultName(): string {
  return hostname()
}

function viewOf(machine: StoredMachine): MachineView {
  return { id: machine.id, name: machine.name, address: machine.address, pairedAt: machine.pairedAt }
}

function targetOf(machine: StoredMachine): WireTarget {
  const parsed = parseAddress(machine.address)
  if (parsed === undefined) throw new RemoteError('urjarvisRemoteWorkers/invalid-address', `${machine.address} is not host:port`, {})
  return { ...parsed, tls: pinnedTls(machine.cert, machine.fingerprint), token: machine.token }
}
