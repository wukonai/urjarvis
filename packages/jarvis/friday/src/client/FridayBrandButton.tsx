/** Compact `星期五` / `Friday` Skydive launcher mounted beside `贾维斯` in `sidebar.brand.action`. */

import clsx from 'clsx'
import { useCallback, useEffect, useState } from 'react'
import { StateDot, Tooltip } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { ObservableSnapshot } from '@deepseek-ai/dsh-client-store'
import { FRIDAY_KEYS, type NS } from './locales.ts'
import { FridayLogo } from './FridayLogo.tsx'
import type { FridayClientState, FridayOperations } from './store.ts'
import css from './FridayBrandButton.module.css'

/** Services injected into {@link FridayBrandButton} via the sidebar brand-action slot. */
export interface FridayBrandButtonInjected {
  readonly hooks: {
    readonly friday: ObservableSnapshot<FridayClientState>
  }
  readonly operations: FridayOperations
}

/** Component props composed by the slot runtime for `sidebar.brand.action`. */
export type FridayBrandButtonProps = PropsRuntime<'sidebar.brand.action'>
  & PropsLocale<typeof NS>
  & InjectFace<FridayBrandButtonInjected>

/**
 * Render the `星期五` (`Friday`) pill beside `贾维斯` in the expanded sidebar header.
 * Clicking activates Skydive companion mode (hiding the main Desktop window into the floating bar).
 */
export function FridayBrandButton({ wide, useFriday, operations, t }: FridayBrandButtonProps) {
  const clientState = useFriday(state => state)
  const [launching, setLaunching] = useState(false)
  const active = clientState.view?.active === true

  useEffect(() => {
    if (!launching) return
    const timer = window.setTimeout(() => { setLaunching(false) }, 1200)
    return () => { window.clearTimeout(timer) }
  }, [launching])

  const handleClick = useCallback(() => {
    setLaunching(true)
    if (active && !clientState.hasDesktopShell) {
      void operations.exit()
      return
    }
    void operations.enter()
  }, [active, clientState.hasDesktopShell, operations])

  if (!wide) return null

  return (
    <Tooltip label={t(FRIDAY_KEYS.brandButtonTooltip)} delayMs={400} side="bottom">
      <button
        type="button"
        data-friday-brand-trigger="true"
        aria-pressed={active}
        className={clsx(css.brandPill, active && css.brandPillActive)}
        disabled={launching}
        onClick={handleClick}
      >
        <FridayLogo size={16} />
        <span>{t(FRIDAY_KEYS.brandButton)}</span>
        {active && <StateDot state="done" size={6} />}
      </button>
    </Tooltip>
  )
}
