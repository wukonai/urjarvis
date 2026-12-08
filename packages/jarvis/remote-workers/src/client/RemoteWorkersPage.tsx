/** Full main panel for Multi-computer dispatch, reusing the Settings section cards. */

import clsx from 'clsx'
import type { ReactNode } from 'react'
import { RemoteWorkersSection, type RemoteWorkersSectionProps } from './RemoteWorkersSection.tsx'
import css from './RemoteWorkersPage.module.css'

/** Full props of the top-level Multi-computer dispatch panel. */
export type RemoteWorkersPageProps = RemoteWorkersSectionProps

/**
 * Render the standalone Multi-computer dispatch panel reached from the sidebar or composer.
 * @param props - remote-workers store hook, operations, locale getter, and localized copy.
 * @returns the main panel layout containing pairing controls and paired computers.
 */
export function RemoteWorkersPage({ useRemoteWorkers, operations, locale, t }: RemoteWorkersPageProps): ReactNode {
  return (
    <div className={clsx(css.page)}>
      <div className={clsx(css.pageScroll)}>
        <div className={clsx(css.pageContent)}>
          <header className={clsx(css.pageHeading)}>
            <h1>{t('panel')}</h1>
            <p className={clsx(css.subtitle)}>{t('panel.subtitle')}</p>
          </header>
          <RemoteWorkersSection useRemoteWorkers={useRemoteWorkers} operations={operations} locale={locale} t={t} />
        </div>
      </div>
    </div>
  )
}
