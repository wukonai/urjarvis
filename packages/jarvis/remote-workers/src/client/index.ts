/**
 * Cross-computer dispatch, browser half: the Multi-computer dispatch panel in the sidebar, the composer's
 * quick-dispatch menu, and the Other computers page in Settings.
 */
import type { Context } from '@deepseek-ai/cordis'
// This package mounts its own namespace, so no shared Remote assembly has to know it.
import remoteWorkersRemote from '@urjarvis/dsh-remote-workers/remote'
import { mountRemoteWorkers } from './mount.ts'

export { inject, mountRemoteWorkers, REMOTE_WORKERS_PANEL, SECTION_ID } from './mount.ts'
export { DispatchButton } from './DispatchButton.tsx'
export type { DispatchButtonInjected, DispatchButtonProps } from './DispatchButton.tsx'
export { formatDispatchQuote } from './format.ts'
export { RemoteWorkersNavCount, RemoteWorkersNavIcon } from './RemoteWorkersNav.tsx'
export type { RemoteWorkersNavCountInjected, RemoteWorkersNavCountProps } from './RemoteWorkersNav.tsx'
export { RemoteWorkersPage } from './RemoteWorkersPage.tsx'
export type { RemoteWorkersPageProps } from './RemoteWorkersPage.tsx'
export { RemoteWorkersSection } from './RemoteWorkersSection.tsx'
export type { RemoteWorkersSectionInjected, RemoteWorkersSectionProps } from './RemoteWorkersSection.tsx'
export { SectionIcon } from './SectionIcon.tsx'
export { RemoteWorkersStore, remoteWorkersOperations } from './store.ts'
export type { Outcome, RemoteWorkersOperations, RemoteWorkersRemote, RemoteWorkersSnapshot } from './store.ts'
export { de, en, es, fr, ja, NS, pt, ru, zh } from './locales.ts'
export type { RemoteWorkersKey } from './locales.ts'

/**
 * Mount the Remote, the Multi-computer dispatch panel, the composer quick-dispatch button, and the Settings page.
 * @param ctx - client root context.
 * @returns the namespace disposer.
 */
export async function apply(ctx: Context): Promise<() => Promise<void>> {
  return await mountRemoteWorkers(ctx, remoteWorkersRemote)
}
