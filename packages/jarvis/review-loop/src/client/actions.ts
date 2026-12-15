/** The review loop's card actions: ask the Host for a message, quote it in the Session's input, and report the outcome. */

import type { QuoteSummary } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { HostObservable, Translate } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { RemoteResult } from '@deepseek-ai/dsh-typert-protocol'
import type { ReviewLoopMessage } from '../types.ts'
import type { ReviewLoopKey } from './locales.ts'

/** What a card action hands to the agent: the change request's broken checks or its unresolved review threads. */
export type ReviewLoopKind = 'checks' | 'threads'

/** The `urjarvisReviewLoop` Remote methods the card actions call. */
export interface ReviewLoopRemote {
  /** Build the checks message of a change request bound to a Session. */
  readonly checksMessage: (sessionId: SessionId, url: string) => Promise<RemoteResult<ReviewLoopMessage>>
  /** Build the review threads message of a change request bound to a Session. */
  readonly threadsMessage: (sessionId: SessionId, url: string) => Promise<RemoteResult<ReviewLoopMessage>>
}

/** One shown notice. */
export interface ReviewLoopNotice {
  /** Dictionary key of the text. */
  readonly key: ReviewLoopKey
  /** Values the text interpolates. */
  readonly params: Readonly<Record<string, string | number>>
  /** `success` shows the success glyph; `failure` the warning glyph. */
  readonly tone: 'success' | 'failure'
  /** Increases with every notice, so a repeated text shows again. */
  readonly seq: number
}

/** The notice the app-wide toast shows. */
export interface ReviewLoopNotices {
  /** Current notice, or null while none shows; the renderer binds it as `useNotice`. */
  readonly hooks: { readonly notice: HostObservable<ReviewLoopNotice | null> }
  /**
   * Show one notice, replacing the shown one.
   * @param key - dictionary key of the text.
   * @param tone - glyph of the notice.
   * @param params - values the text interpolates.
   */
  readonly report: (key: ReviewLoopKey, tone: ReviewLoopNotice['tone'], params?: Readonly<Record<string, string | number>>) => void
  /** Clear the shown notice. */
  readonly dismiss: () => void
}

/**
 * Create the notice store.
 * @returns the store.
 */
export function createNotices(): ReviewLoopNotices {
  let notice: ReviewLoopNotice | null = null
  let seq = 0
  const listeners = new Set<() => void>()
  const publish = (next: ReviewLoopNotice | null): void => {
    notice = next
    for (const listener of [...listeners]) listener()
  }
  return {
    hooks: {
      notice: {
        getSnapshot: () => notice,
        subscribe(listener) {
          listeners.add(listener)
          return () => { listeners.delete(listener) }
        },
      },
    },
    report: (key, tone, params = {}) => { publish({ key, params, tone, seq: ++seq }) },
    dismiss: () => { publish(null) },
  }
}

/** The change request a card action acts on, as the card names it. */
export interface ReviewLoopTarget {
  /** Session the change request is bound to. */
  readonly sessionId: SessionId
  /** Binding URL of the change request. */
  readonly url: string
}

/** Services a card action uses. */
export interface ReviewLoopDeps {
  /** The Host Remote. */
  readonly remote: ReviewLoopRemote
  /**
   * Quote text in the main input of a Session and focus it.
   * @returns whether the input took the quote.
   */
  readonly quote: (sessionId: SessionId, text: string, summary: QuoteSummary) => boolean
  /** The notice store. */
  readonly notices: Pick<ReviewLoopNotices, 'report'>
  /** Copy of the review loop. */
  readonly t: Translate<ReviewLoopKey>
}

/** Run one card action; settles once its outcome is reported. */
export type ReviewLoopRun = (kind: ReviewLoopKind, target: ReviewLoopTarget) => Promise<void>

const COPY = {
  checks: { quote: 'quote.checks', detail: 'quote.checksDetail', added: 'toast.checksAdded', nothing: 'toast.noChecks' },
  threads: { quote: 'quote.threads', detail: 'quote.threadsDetail', added: 'toast.threadsAdded', nothing: 'toast.noThreads' },
} as const satisfies Record<ReviewLoopKind, Readonly<Record<string, ReviewLoopKey>>>

const FAILURES: Partial<Record<string, ReviewLoopKey>> = {
  'urjarvisReviewLoop/not-bound': 'toast.notBound',
}

/**
 * Create the card action runner. A message goes into the Session's input as one quote, so the user reads it, adds to
 * it, and sends it; nothing reaches the agent before that.
 * @param deps - the Host Remote, the input, the notices, and copy.
 * @returns the runner.
 */
export function reviewLoopActions(deps: ReviewLoopDeps): ReviewLoopRun {
  const { remote, quote, notices, t } = deps
  return async (kind, target) => {
    const result = kind === 'checks'
      ? await remote.checksMessage(target.sessionId, target.url)
      : await remote.threadsMessage(target.sessionId, target.url)
    const copy = COPY[kind]
    if (!result.ok) {
      const key = FAILURES[result.error.code]
      if (key === undefined) notices.report('toast.failed', 'failure', { message: result.error.message })
      else notices.report(key, 'failure')
      return
    }
    const message = result.value
    if (message.kind === 'nothing') {
      notices.report(copy.nothing, 'success')
      return
    }
    const summary: QuoteSummary = { label: t(copy.quote), title: target.url, detail: t(copy.detail, { count: message.items }), body: '' }
    if (quote(target.sessionId, message.text, summary)) notices.report(copy.added, 'success')
    else notices.report('toast.inputBusy', 'failure')
  }
}
