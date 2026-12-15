/** Navigation icon of the Other computers page, reused from the shared icon set. */
import { IconLinkOutlineMedium } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
// Type-only: pulls the settings SlotMap merge (the 'settings.section.icon' entry).
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'

/**
 * Draw the icon.
 * @param props - the requested size.
 * @returns the icon.
 */
export function SectionIcon({ size }: Pick<PropsRuntime<'settings.section.icon'>, 'size'>) {
  return <IconLinkOutlineMedium size={size} />
}
