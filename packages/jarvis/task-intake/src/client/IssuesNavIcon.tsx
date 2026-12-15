/** Decorative occupant of the Issues page's sidebar row. */
import type { ReactNode } from 'react'
import { IconChecklistOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'

/**
 * Render the checklist glyph at the size the sidebar asks for; the sidebar owns the row's accessible label.
 * @param props - the sidebar's icon share.
 * @returns decorative checklist icon.
 */
export function IssuesNavIcon({ size }: PropsRuntime<'sidebar.panellist'>): ReactNode {
  return <IconChecklistOutlineRegular size={size} />
}
