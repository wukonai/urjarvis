/**
 * A fake worker for the sending side's failure paths: it pairs with any ticket and answers each request from a route
 * the spec scripts, so a spec can refuse, garble, hold, or cut off any reply.
 */

import { randomUUID } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { createServer } from 'node:https'
import type { Server } from 'node:https'
import { createTlsIdentity } from '../src/tls.ts'

/** A reply: status and JSON body; `hold` never answers, and `drop` closes the connection. */
export type Reply = readonly [number, unknown] | 'hold' | 'drop'
/** Answers one request from its body. */
export type Route = (body: Record<string, unknown>) => Reply

/** The fake worker's certificate and key. */
export const identity = createTlsIdentity()
/** The fake worker's ID. */
export const fakeId = randomUUID()

/**
 * Start a fake worker on a free port of 127.0.0.1. A path without a route gets an empty result.
 * @param routes - replies by path.
 * @param servers - list the server joins, for the spec to close.
 * @returns its address, every path it served with its body in order, the held replies, and the server.
 */
export async function fakeWorker(routes: Record<string, Route>, servers: Server[]) {
  const seen: string[] = []
  const bodies: { readonly path: string; readonly body: Record<string, unknown> }[] = []
  const held: ServerResponse[] = []
  const server = createServer({ cert: identity.cert, key: identity.key }, (incoming: IncomingMessage, response) => {
    const chunks: Buffer[] = []
    incoming.on('data', (chunk: Buffer) => { chunks.push(chunk) })
    incoming.on('end', () => {
      const path = incoming.url ?? ''
      seen.push(path)
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') as Record<string, unknown>
      bodies.push({ path, body })
      const route: Route = path === '/v1/pair'
        ? () => [200, { result: { id: fakeId, name: 'fake', token: 't'.repeat(43) } }]
        : routes[path] ?? (() => [200, { result: {} }])
      const reply = route(body)
      if (reply === 'hold') {
        held.push(response)
        return
      }
      if (reply === 'drop') {
        response.socket?.destroy()
        return
      }
      response.writeHead(reply[0], { 'content-type': 'application/json' })
      response.end(JSON.stringify(reply[1]))
    })
  })
  servers.push(server)
  await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve) })
  const address = `127.0.0.1:${(server.address() as { port: number }).port}`
  return { address, seen, bodies, held, server }
}
