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
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
import type { FridayView } from '../types.ts'
import { FridayBrandButton, type FridayBrandButtonInjected } from './FridayBrandButton.tsx'
import {
  FridayFloatingRoot,
  FridayFloatingSurface,
  type FridayFloatingSurfaceInjected,
} from './FridayFloatingSurface.tsx'
import {
  FridaySettingsIcon,
  FridaySettingsSection,
  type FridaySettingsOperations,
  type FridaySettingsSectionInjected,
} from './FridaySettingsSection.tsx'
import { de, en, es, fr, FRIDAY_KEYS, ja, NS, pt, ru, zh } from './locales.ts'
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

  if (isFloatingSurface) {
    ctx.effect(() => {
      document.documentElement.dataset.fridaySurface = 'floating'
      return () => { delete document.documentElement.dataset.fridaySurface }
    }, 'urjarvis-friday: floating surface marker')
  }

  const store = new FridayStore(isFloatingSurface, hasDesktopShell)
  const uploadAbort = new AbortController()
  const vad = shouldOwnMic
    ? new VadListener(async (audioBase64) => {
      if (uploadAbort.signal.aborted) return
      const result = await remote.submitAudio({ audioBase64 }, uploadAbort.signal)
      if (result.ok) {
        store.publishRpcError(undefined)
        store.publishView(result.value)
      } else {
        ctx.logger.warn('urjarvis-friday: submitAudio failed: %s', result.error.message)
        store.publishRpcError(result.error.message)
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

  const t = ctx.locale.bind(NS)
  const settingsOperations: FridaySettingsOperations = {
    getSettings: async () => {
      const result = await remote.getSettings()
      if (!result.ok) throw new Error(result.error.message)
      return result.value
    },
    updateSettings: async (patch) => {
      const result = await remote.updateSettings(patch)
      if (!result.ok) throw new Error(result.error.message)
      const current = store.getSnapshot().view
      if (current !== undefined) {
        store.publishView({
          ...current,
          listeningMode: result.value.listeningMode,
          settings: result.value,
        })
      }
      return result.value
    },
    listAvailableModels: async () => {
      const result = await remote.listAvailableModels()
      if (!result.ok) throw new Error(result.error.message)
      return result.value
    },
    testModelConnection: async (draft) => {
      const result = await remote.testModelConnection(draft)
      if (!result.ok) throw new Error(result.error.message)
      return result.value
    },
    resetMemory: async () => {
      const result = await remote.resetMemory()
      if (!result.ok) throw new Error(result.error.message)
      store.publishView(result.value)
      return result.value
    },
  }

  const operations = createFridayOperations(remote, store, vad, desktopBridge, isFloatingSurface)

  ctx.remoteAccess.whenAccess('urjarvisFriday/watch', function* () {
    const stream = ctx.remote.$stream<FridayView>({
      name: 'urjarvis friday',
      open: signal => remote.watch(signal),
      ended: () => new Error('urjarvis friday stream ended'),
    })
    const grant = { ended: false }
    // One serialized controller owns mic start/stop transitions across stream frames and grant teardown.
    let vadDesired: boolean | undefined
    let vadChain: Promise<void> = Promise.resolve()
    const reconcileVad = (desired: boolean): void => {
      if (vad === undefined || grant.ended) return
      if (vadDesired === desired) return
      vadDesired = desired
      vadChain = vadChain.then(async () => {
        if (grant.ended) return
        if (vadDesired !== desired) return
        try {
          if (desired) {
            await vad.start()
          } else {
            await vad.stop()
          }
        } catch (error) {
          ctx.logger.error('urjarvis-friday: floating mic transition failed', error)
        }
      })
    }
    const stopVad = async (): Promise<void> => {
      grant.ended = true
      vadDesired = false
      if (vad === undefined) return
      await vadChain
      await vad.stop()
    }
    if (isFloatingSurface) {
      yield ctx.slots.register({
        name: 'root',
        priority: -100,
        locale: NS,
        inject: (): FridayFloatingSurfaceInjected => ({ hooks: { friday: store }, operations }),
      }, FridayFloatingRoot)
    }
    yield () => {
      store.publishView(undefined)
      return Promise.all([stream.dispose(), stopVad()]).then(() => {})
    }
    void (async () => {
      for await (const frame of stream) {
        if (grant.ended) return
        store.publishView(frame.value)
        reconcileVad(frame.value.active)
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
      yield ctx.slots.inject('settings.section', () => ctx.slots.register({
        name: 'settings.section',
        id: 'friday',
        order: 15,
        label: () => t(FRIDAY_KEYS.title),
        locale: NS,
        inject: (): FridaySettingsSectionInjected => ({ hooks: { friday: store }, settingsOperations }),
      }, FridaySettingsSection))
      yield ctx.slots.inject('settings.section.icon', () => ctx.slots.register({
        name: 'settings.section.icon',
        id: 'friday',
        locale: NS,
      }, FridaySettingsIcon))
    }

    if (!isFloatingSurface && !hasDesktopShell) {
      yield ctx.slots.inject('shell.overlay', () => ctx.slots.register({
        name: 'shell.overlay',
        id: 'urjarvis-friday-floating-surface',
        locale: NS,
        inject: (): FridayFloatingSurfaceInjected => ({ hooks: { friday: store }, operations }),
      }, FridayFloatingSurface))
    }
  })

  return unmount
}
