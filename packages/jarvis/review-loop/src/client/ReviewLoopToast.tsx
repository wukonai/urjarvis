/** App-wide notice of the review loop's card actions, rendered outside the Session panel so it outlives the panel. */

import type { ReactNode } from 'react'
import { IconWarningOutlineRegular, Toast } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { InjectFace, PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { ReviewLoopNotices } from './actions.ts'
import type { NS } from './locales.ts'

/** Full props of the `shell.overlay` entry. */
export type ReviewLoopToastProps = PropsLocale<typeof NS> & InjectFace<Omit<ReviewLoopNotices, 'report'>>

/**
 * Render the current notice: a success notice, or a failure warning.
 * @param props - notice hook, dismissal, and copy.
 * @returns the toast, or nothing while no notice shows.
 */
export function ReviewLoopToast({ useNotice, dismiss, t }: ReviewLoopToastProps): ReactNode {
  const notice = useNotice(current => current)
  if (notice === null) return null
  return (
    <Toast
      key={`urjarvis-review-loop-${String(notice.seq)}`}
      text={t(notice.key, notice.params)}
      {...notice.tone === 'success' ? { tone: 'success' as const } : { icon: <IconWarningOutlineRegular /> }}
      onDone={dismiss}
    />
  )
}
