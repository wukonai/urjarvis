/** App-wide notice of the Issues page, rendered outside the page so it outlives a navigation to the started Session. */

import type { ReactNode } from 'react'
import { IconWarningOutlineRegular, Toast } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { InjectFace, PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { TaskIntakeNotices } from './actions.ts'
import type { NS } from './locales.ts'

/** Full props of the `shell.overlay` entry. */
export type TaskIntakeToastProps = PropsLocale<typeof NS> & InjectFace<Omit<TaskIntakeNotices, 'report'>>

/**
 * Render the current notice: a success notice, or a failure warning.
 * @param props - notice hook, dismissal, and copy.
 * @returns the toast, or nothing while no notice shows.
 */
export function TaskIntakeToast({ useNotice, dismiss, t }: TaskIntakeToastProps): ReactNode {
  const notice = useNotice(current => current)
  if (notice === null) return null
  return (
    <Toast
      key={`urjarvis-task-intake-${String(notice.seq)}`}
      text={t(notice.key, notice.params)}
      {...notice.tone === 'success' ? { tone: 'success' as const } : { icon: <IconWarningOutlineRegular /> }}
      onDone={dismiss}
    />
  )
}
