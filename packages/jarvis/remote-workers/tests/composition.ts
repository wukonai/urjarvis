/**
 * The remote workers plugin's real Loader composition for its specs: the local credential store and the plugin. Each
 * spec boots one composition per computer, each with its own store, and the two reach each other over loopback.
 */

import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { Context } from '@deepseek-ai/cordis'
import Include from '@deepseek-ai/cordis-plugin-include'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import LocalCredentialProvider from '@deepseek-ai/dsh-credentials-local'
import RemoteWorkersService from '../src/index.ts'

/**
 * Boot one computer from a test cordis.yml written into `root`; the caller disposes the returned context's fiber.
 * @param root - directory of the cordis.yml and the credential store.
 * @param config - `config` lines of the plugin; the listener binds 127.0.0.1 on a free port unless they say otherwise.
 * @returns the booted context.
 */
export async function compose(root: string, config: readonly string[] = []): Promise<Context> {
  const lines = [
    ...config.some(line => line.startsWith('host:')) ? [] : ['host: 127.0.0.1'],
    ...config.some(line => line.startsWith('port:')) ? [] : ['port: 0'],
    ...config,
  ]
  const configPath = join(root, 'cordis.yml')
  await writeFile(configPath, [
    "- name: 'cordis:@deepseek-ai/dsh-credentials-local'",
    '  config:',
    `    path: ${JSON.stringify(join(root, 'credentials.yaml'))}`,
    '    watch: false',
    "- name: 'cordis:@urjarvis/dsh-remote-workers'",
    '  config:',
    ...lines.map(line => `    ${line}`),
    '',
  ].join('\n'))
  const ctx = new Context()
  try {
    ctx.baseUrl = pathToFileURL(root).href + '/'
    await ctx.plugin(Loader)
    ctx.loader.builtins.include = Include
    ctx.loader.builtins['@deepseek-ai/dsh-credentials-local'] = LocalCredentialProvider
    ctx.loader.builtins['@urjarvis/dsh-remote-workers'] = RemoteWorkersService
    await ctx.loader.create({ name: 'cordis:include', config: { path: pathToFileURL(configPath).href } })
    await ctx.loader.await()
    for (const entry of ctx.loader.entries()) await entry.fiber?.await()
    return ctx
  } catch (error) {
    await ctx.fiber.dispose()
    throw error
  }
}

/**
 * The failure of an operation that must reject.
 * @param operation - the operation.
 * @returns its error, read as a Remote failure.
 */
export async function failure(operation: Promise<unknown> | (() => unknown)): Promise<{ code: string; message: string }> {
  try {
    await (typeof operation === 'function' ? operation() : operation)
  } catch (error) {
    return error as { code: string; message: string }
  }
  throw new Error('the operation fulfilled')
}
