/**
 * The plugin's durable records, kept in the credential store because they hold the worker's private key and the
 * sender's tokens. The worker record holds whether the user turned accepting on, the worker identity, and the SHA-256
 * hash of each paired sender's token; the sender record holds its own identity and each paired worker with its pinned
 * certificate and token. Each record is read once and then written whole by the one role that owns it.
 */

import type { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import { credentialKey } from '@deepseek-ai/dsh-credentials'
import type { CredentialKey } from '@deepseek-ai/dsh-credentials'
import { z } from 'zod'
import type { CoordinatorId, MachineId } from './types.ts'

/** Credential-store scope of the records. */
export const SCOPE = 'urjarvis-remote-workers'

/** Key of the worker record. */
export const WORKER_KEY: CredentialKey = credentialKey(SCOPE, 'worker')
/** Key of the sender record. */
export const SENDER_KEY: CredentialKey = credentialKey(SCOPE, 'sender')

const uuid = z.uuid()

const workerRecord = z.object({
  version: z.literal(1),
  accepting: z.boolean(),
  permissionMode: z.enum(['workspace-write', 'full-access']).optional(),
  id: uuid.transform(value => brandString<MachineId>(value)),
  tls: z.object({ cert: z.string().min(1), key: z.string().min(1), fingerprint: z.string().min(1) }),
  coordinators: z.array(z.object({
    id: uuid.transform(value => brandString<CoordinatorId>(value)),
    name: z.string(),
    tokenHash: z.string().regex(/^[0-9a-f]{64}$/),
    pairedAt: z.number().int().nonnegative(),
  })),
})

const senderRecord = z.object({
  version: z.literal(1),
  id: uuid.transform(value => brandString<CoordinatorId>(value)),
  machines: z.array(z.object({
    id: uuid.transform(value => brandString<MachineId>(value)),
    name: z.string(),
    address: z.string().min(1),
    cert: z.string().min(1),
    fingerprint: z.string().min(1),
    token: z.string().min(1),
    pairedAt: z.number().int().nonnegative(),
  })),
})

/** The worker record. */
export type WorkerRecord = z.output<typeof workerRecord>
/** One paired sender in the worker record. */
export type StoredCoordinator = WorkerRecord['coordinators'][number]
/** The sender record. */
export type SenderRecord = z.output<typeof senderRecord>
/** One paired worker in the sender record. */
export type StoredMachine = SenderRecord['machines'][number]

/**
 * Read the worker record.
 * @param ctx - context with the credential store.
 * @returns the record, undefined when there is none, or `invalid` when it cannot be read.
 */
export async function readWorker(ctx: Context): Promise<WorkerRecord | undefined | 'invalid'> {
  return parseRecord(await ctx.credentials.readRecord(WORKER_KEY), workerRecord)
}

/**
 * Read the sender record.
 * @param ctx - context with the credential store.
 * @returns the record, undefined when there is none, or `invalid` when it cannot be read.
 */
export async function readSender(ctx: Context): Promise<SenderRecord | undefined | 'invalid'> {
  return parseRecord(await ctx.credentials.readRecord(SENDER_KEY), senderRecord)
}

/**
 * Replace a record.
 * @param ctx - context with the credential store.
 * @param key - {@link WORKER_KEY} or {@link SENDER_KEY}.
 * @param record - the whole record.
 */
export async function writeRecord(ctx: Context, key: CredentialKey, record: WorkerRecord | SenderRecord): Promise<void> {
  await ctx.credentials.modifyRecord(key, () => Promise.resolve({ kind: 'grant', payload: record }))
}

function parseRecord<Schema extends z.ZodType>(
  record: Awaited<ReturnType<Context['credentials']['readRecord']>>, schema: Schema,
): z.output<Schema> | undefined | 'invalid' {
  if (record === undefined) return undefined
  if (record.kind !== 'grant') return 'invalid'
  const parsed = schema.safeParse(record.payload)
  return parsed.success ? parsed.data : 'invalid'
}
