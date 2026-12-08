/**
 * A fake Linear GraphQL endpoint on loopback: each request is logged and answered by the spec's handler. The spec
 * closes it in teardown.
 */

import { createServer } from 'node:http'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'

/** One request the fake received. */
export interface LinearCall {
  /** The `Authorization` header. */
  readonly authorization: string | undefined
  /** The GraphQL query document. */
  readonly query: string
  /** The variables. */
  readonly variables: Record<string, unknown>
}

/** How the fake answers one request; `raw` writes the response itself. */
export type LinearAnswer =
  | { readonly status?: number; readonly json: unknown }
  | { readonly raw: (response: ServerResponse) => void }

/** The fake endpoint of a spec. */
export interface FakeLinear {
  /** Endpoint URL. */
  readonly url: string
  /** Requests so far, in order. */
  readonly calls: LinearCall[]
  /** Set how the fake answers each request from now on. */
  answer(handler: (call: LinearCall) => LinearAnswer): void
  /** Stop listening and drop open connections. */
  close(): Promise<void>
}

async function body(request: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = []
  for await (const chunk of request) chunks.push(chunk as Buffer)
  return Buffer.concat(chunks).toString('utf8')
}

/**
 * Start a fake endpoint that answers with `{ data: null }` until the spec sets a handler.
 * @returns the fake.
 */
export async function fakeLinear(): Promise<FakeLinear> {
  const calls: LinearCall[] = []
  let handler: (call: LinearCall) => LinearAnswer = () => ({ json: { data: null } })
  const server = createServer((request, response) => {
    void body(request).then((text) => {
      const parsed = JSON.parse(text) as { query: string; variables: Record<string, unknown> }
      const call = { authorization: request.headers.authorization, query: parsed.query, variables: parsed.variables }
      calls.push(call)
      const answer = handler(call)
      if ('raw' in answer) {
        answer.raw(response)
        return
      }
      response.writeHead(answer.status ?? 200, { 'Content-Type': 'application/json' })
      response.end(JSON.stringify(answer.json))
    })
  })
  await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve) })
  const { port } = server.address() as AddressInfo
  return {
    url: `http://127.0.0.1:${port}/graphql`,
    calls,
    answer(next) { handler = next },
    async close() {
      server.closeAllConnections()
      await new Promise<void>((resolve) => { server.close(() => { resolve() }) })
    },
  }
}
