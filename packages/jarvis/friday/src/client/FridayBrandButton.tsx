/** Compact `星期五` / `Friday` Skydive launcher mounted beside `贾维斯` in `sidebar.brand.action`. */

import clsx from 'clsx'
import { useCallback, useState } from 'react'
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
 * Clicking toggles Friday's independent always-on-top Skydive HUD without disrupting Jarvis.
 */
export function FridayBrandButton({ wide, useFriday, operations, t }: FridayBrandButtonProps) {
  const clientState = useFriday(state => state)
  const [launching, setLaunching] = useState(false)
  const active = clientState.view?.active === true

  const handleClick = useCallback(() => {
    if (launching) return
    setLaunching(true)
    const pending = active ? operations.exit() : operations.enter()
    void pending
      .catch((error: unknown) => {
        // Store operations record RPC/transport failures through publishRpcError; catch here only
        // to keep the launch state from leaving an unhandled rejection.
        void error
      })
      .finally(() => { setLaunching(false) })
  }, [active, launching, operations])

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
        <FridayLogo size={24} />
        <span>{t(FRIDAY_KEYS.brandButton)}</span>
        {active && <StateDot state="done" size={6} />}
      </button>
    </Tooltip>
  )
}
