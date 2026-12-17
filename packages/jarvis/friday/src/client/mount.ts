/**
 * Browser & Electron lifecycle for `@urjarvis/dsh-friday`:
 * - Mounts the `urjarvisFriday` Typert Remote namespace and subscribes to live snapshots.
 * - Registers the `星期五` / `Friday` button in `sidebar.brand.action` beside `贾维斯`.
 * - Registers the Skydive `FridayFloatingSurface` in `shell.overlay`, ensuring only a single
 *   window (never Electron's hidden `mainWindow`) opens the continuous AEC+VAD microphone.
 */

import type { Context } from '@deepseek-ai/cordis'
import type { TypertRemoteContribution, TypertRemoteNamespaceMap } from '@deepseek-ai/dsh-typert-protocol'
import type {} from '@deepseek-ai/dsh-api-remote-access/client'
import type {} from '@deepseek-ai/dsh-api-remotes/client'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-layout/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
import type { FridayView } from '../types.ts'
import { FridayBrandButton, type FridayBrandButtonInjected } from './FridayBrandButton.tsx'
import { FridayFloatingSurface, type FridayFloatingSurfaceInjected } from './FridayFloatingSurface.tsx'
import { de, en, es, fr, ja, NS, pt, ru, zh } from './locales.ts'
import {
  createFridayOperations,
  detectDesktopFridayBridge,
  detectFloatingSurface,
  FridayStore,
} from './store.ts'
import { VadListener } from './vad-listener.ts'

type MountedFridayRemote = TypertRemoteNamespaceMap['urjarvisFriday']

/** Client Cordis services required by the Friday companion plugin. */
export const inject = ['slots', 'locale', 'remote', 'remoteAccess'] as const

/**
 * Mount the `urjarvisFriday` Typert Remote namespace, top-left sidebar trigger, and Skydive surface.
 * @param ctx - Client runtime context.
 * @param contribution - generated Typert client contribution definition.
 * @returns disposer tearing down UI slots, continuous mic capture, and Remote mount.
 */
export async function mountFriday(
  ctx: Context,
  contribution: TypertRemoteContribution,
): Promise<() => Promise<void>> {
  const unmount = await ctx.remote.$mount(contribution)
  ctx.effect(() => ctx.locale.register(NS, { zh, en, ja, es, fr, de, ru, pt }), 'urjarvis-friday: copy')
  const remote = ctx.get('remote.urjarvisFriday') as MountedFridayRemote | undefined
  if (remote === undefined) {
    throw new Error('urjarvis-friday: mounted urjarvisFriday namespace is not registered')
  }

  const desktopBridge = detectDesktopFridayBridge()
  const isFloatingSurface = detectFloatingSurface()
  const hasDesktopShell = desktopBridge !== undefined
  const shouldOwnMic = isFloatingSurface || !hasDesktopShell

  const store = new FridayStore(isFloatingSurface, hasDesktopShell)
  const uploadAbort = new AbortController()
  const vad = shouldOwnMic
    ? new VadListener(async (audioBase64) => {
      if (uploadAbort.signal.aborted) return
      const result = await remote.submitAudio({ audioBase64 }, uploadAbort.signal)
      if (result.ok) {
        store.publishView(result.value)
      }
    })
    : undefined

  if (vad !== undefined) {
    ctx.effect(() => vad.subscribe(() => {
      store.publishMic(vad.getSnapshot())
    }), 'urjarvis-friday: mic store bridge')
    ctx.effect(() => () => {
      uploadAbort.abort()
      return vad.stop()
    }, 'urjarvis-friday: vad lifecycle')
  } else {
    ctx.effect(() => () => { uploadAbort.abort() }, 'urjarvis-friday: upload abort lifecycle')
  }

  const operations = createFridayOperations(remote, store, vad, desktopBridge, isFloatingSurface)

  ctx.remoteAccess.whenAccess('urjarvisFriday/watch', function* () {
    const stream = ctx.remote.$stream<FridayView>({
      name: 'urjarvis friday',
      open: signal => remote.watch(signal),
      ended: () => new Error('urjarvis friday stream ended'),
    })
    const grant = { ended: false }
    yield () => {
      grant.ended = true
      if (vad !== undefined) void vad.stop()
      store.publishView(undefined)
      return stream.dispose()
    }
    void (async () => {
      for await (const frame of stream) {
        if (grant.ended) return
        if (vad !== undefined && !frame.value.active && vad.getSnapshot().state !== 'off') {
          void vad.stop()
        }
        store.publishView(frame.value)
      }
    })().catch((error: unknown) => {
      ctx.logger.error('urjarvis-friday: state stream stopped', error)
    })

    if (!isFloatingSurface) {
      yield ctx.slots.inject('sidebar.brand.action', () => ctx.slots.register({
        name: 'sidebar.brand.action',
        id: 'urjarvis-friday-brand-trigger',
        locale: NS,
        inject: (): FridayBrandButtonInjected => ({ hooks: { friday: store }, operations }),
      }, FridayBrandButton))
    }

    if (isFloatingSurface || !hasDesktopShell) {
      yield ctx.slots.inject('shell.overlay', () => ctx.slots.register({
        name: 'shell.overlay',
        id: 'urjarvis-friday-floating-surface',
        locale: NS,
        inject: (): FridayFloatingSurfaceInjected => ({ hooks: { friday: store }, operations }),
      }, FridayFloatingSurface))
    }

    if (isFloatingSurface) {
      let lastExitAt = 0
      const originalExit = operations.exit.bind(operations)
      const resumeIfIdle = (): void => {
        if (grant.ended || document.hidden) return
        if (Date.now() - lastExitAt < 600) return
        if (store.getSnapshot().view?.active === true) return
        void operations.enter().catch((error: unknown) => {
          ctx.logger.error('urjarvis-friday: floating window resume failed', error)
        })
      }
      operations.exit = async () => {
        lastExitAt = Date.now()
        await originalExit()
      }
      window.addEventListener('focus', resumeIfIdle)
      document.addEventListener('visibilitychange', resumeIfIdle)
      yield () => {
        window.removeEventListener('focus', resumeIfIdle)
        document.removeEventListener('visibilitychange', resumeIfIdle)
      }
      void operations.enter().catch((error: unknown) => {
        ctx.logger.error('urjarvis-friday: floating window auto-start failed', error)
      })
    }
  })

  return unmount
}
