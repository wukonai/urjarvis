/**
 * Minimal Skydive ambient floating surface shared by Electron's always-on-top window and Web `shell.overlay`.
 * Renders an overlapping voice orb + frosted status pill (`voice`), a compact command pill (`command`),
 * and a dismissible dark caption card whenever Friday produces text for the user.
 */

import clsx from 'clsx'
import { useCallback, useEffect, useId, useRef, useState, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent, type SyntheticEvent } from 'react'
import {
  Button,
  IconCloseOutlineRegular,
  IconMicrophoneOutlineRegular,
  IconSendOutlineRegular,
  IconStopFillRegular,
  Tooltip,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { ObservableSnapshot } from '@deepseek-ai/dsh-client-store'
import type { FridayView } from '../types.ts'
import { FRIDAY_KEYS, type FridayLocaleKey, type NS } from './locales.ts'
import { FridayLogo } from './FridayLogo.tsx'
import type { FridayClientState, FridayOperations } from './store.ts'
import type { MicErrorKind, MicSnapshot } from './vad-listener.ts'
import css from './FridayFloatingSurface.module.css'

/** Services injected into {@link FridayFloatingSurface}. */
export interface FridayFloatingSurfaceInjected {
  readonly hooks: {
    readonly friday: ObservableSnapshot<FridayClientState>
  }
  readonly operations: FridayOperations
}

/** Component props composed by the slot runtime for `shell.overlay`. */
export type FridayFloatingSurfaceProps = PropsRuntime<'shell.overlay'>
  & PropsLocale<typeof NS>
  & InjectFace<FridayFloatingSurfaceInjected>

/** Component props composed by the slot runtime when rendered directly in Electron's `'root'` floating slot. */
export type FridayFloatingRootProps = PropsRuntime<'root'>
  & PropsLocale<typeof NS>
  & InjectFace<FridayFloatingSurfaceInjected>

type FridayFloatingSurfaceBaseProps = PropsLocale<typeof NS> & InjectFace<FridayFloatingSurfaceInjected>

type FridaySurfaceMode = 'voice' | 'command'

type FridayVisualPhase = 'idle' | 'listening' | 'speaking' | 'thinking' | 'working' | 'confirm' | 'paused' | 'muted' | 'error'

const DOUBLE_ESC_WINDOW_MS = 600

function deriveVisualPhase(view: FridayView | undefined, mic: MicSnapshot, rpcError: string | undefined): FridayVisualPhase {
  if (view?.pendingConfirm !== undefined) return 'confirm'
  if (view?.busy) {
    const label = view.engineLabel.toLowerCase()
    return label.includes('work') || label.includes('act') ? 'working' : 'thinking'
  }
  if (mic.state === 'error' || view?.lastError !== undefined || rpcError !== undefined) return 'error'
  if (mic.state === 'speaking') return 'speaking'
  if (mic.state === 'muted' || mic.muted) return 'muted'
  if (mic.state === 'starting') return 'thinking'
  if (view?.engineLabel.toLowerCase().includes('pause')) return 'paused'
  if (mic.state === 'listening' || view?.active) return 'listening'
  return 'idle'
}

function statusLabelKey(phase: FridayVisualPhase): FridayLocaleKey {
  switch (phase) {
    case 'idle': return FRIDAY_KEYS.statusIdle
    case 'listening': return FRIDAY_KEYS.statusListening
    case 'speaking': return FRIDAY_KEYS.statusSpeaking
    case 'thinking': return FRIDAY_KEYS.statusThinking
    case 'working': return FRIDAY_KEYS.statusWorking
    case 'confirm': return FRIDAY_KEYS.statusWaitingConfirm
    case 'paused': return FRIDAY_KEYS.statusPaused
    case 'muted': return FRIDAY_KEYS.statusMuted
    case 'error': return FRIDAY_KEYS.statusError
  }
}

function micErrorKey(kind: MicErrorKind | undefined): FridayLocaleKey {
  switch (kind) {
    case 'permission': return FRIDAY_KEYS.micPermissionError
    case 'interrupted':
    case 'deviceMissing':
    case 'unavailable':
    case undefined:
      return FRIDAY_KEYS.micUnavailableError
  }
}

/**
 * Render Friday's minimal Skydive floating overlay:
 * - State 1 (`voice`): glowing orb overlapping the dark frosted status capsule (`Listening` + white Stop circle).
 * - State 2 (`command`): top-left `×`, `"Control computer"` input pill, mic toggle, and white Stop/Send button.
 * - State 3: conditional dark subtitle card below when Friday speaks or answers in text.
 */
export function FridayFloatingSurface({ useFriday, operations, t }: FridayFloatingSurfaceProps) {
  return <FridayFloatingSurfaceBody useFriday={useFriday} operations={operations} t={t} />
}

/**
 * Root-slot wrapper used exclusively by Electron's dedicated floating Friday window (`?fridaySurface=floating`).
 * @param props - Root slot runtime, Friday locale, and injected Friday store/operations.
 */
export function FridayFloatingRoot({ useFriday, operations, t }: FridayFloatingRootProps) {
  return <FridayFloatingSurfaceBody useFriday={useFriday} operations={operations} t={t} />
}

function FridayFloatingSurfaceBody({ useFriday, operations, t }: FridayFloatingSurfaceBaseProps) {
  const { view, mic, rpcError, isFloatingSurface, hasDesktopShell } = useFriday(state => state)
  const [surfaceMode, setSurfaceMode] = useState<FridaySurfaceMode>('voice')
  const [draft, setDraft] = useState('')
  const [dismissedCaptionKey, setDismissedCaptionKey] = useState<string | undefined>(undefined)
  const contentRef = useRef<HTMLDivElement>(null)
  const orbBtnRef = useRef<HTMLButtonElement>(null)
  const commandInputRef = useRef<HTMLInputElement>(null)
  const confirmDialogRef = useRef<HTMLDivElement>(null)
  const confirmDenyRef = useRef<HTMLButtonElement>(null)
  const confirmAllowRef = useRef<HTMLButtonElement>(null)
  const confirmWasOpenRef = useRef(false)
  const confirmReturnFocusRef = useRef<HTMLElement | null>(null)
  const confirmTitleId = useId()
  const confirmSummaryId = useId()
  const pendingOrbFocusRef = useRef(false)
  const lastEscAtRef = useRef(0)

  const surfaceVisible = isFloatingSurface || view?.active === true
  const isBusy = view?.busy === true
  const hasPendingConfirm = view?.pendingConfirm !== undefined

  const allEntries = view?.entries ?? []
  const latestCaptionEntry = [...allEntries]
    .reverse()
    .find(entry => entry.status !== 'ignored' && entry.status !== 'held'
      && (entry.reply !== undefined || entry.error !== undefined))
  const captionText = latestCaptionEntry?.reply ?? latestCaptionEntry?.error
  const captionKey = latestCaptionEntry !== undefined && captionText !== undefined
    ? `${latestCaptionEntry.id}:${captionText}`
    : undefined
  // On Electron Desktop floating mode, Freefall's native full-screen OverlayPanel renders replies;
  // the DOM caption stays suppressed there (covered by the dedicated suppression test) while
  // `rpcError` and `view.lastError` still surface in the compact notice stack below.
  const showCaption = !(isFloatingSurface && hasDesktopShell)
    && captionKey !== undefined
    && dismissedCaptionKey !== captionKey

  useEffect(() => {
    if (!isFloatingSurface || contentRef.current === null || typeof ResizeObserver === 'undefined') return
    const target = contentRef.current
    const report = (entry?: ResizeObserverEntry): void => {
      const rect = target.getBoundingClientRect()
      const width = Math.max(entry?.contentRect.width ?? 0, rect.width, target.scrollWidth)
      const height = Math.max(entry?.contentRect.height ?? 0, rect.height, target.scrollHeight)
      operations.reportFloatingSize(width + 28, height + 24)
    }
    report()
    const observer = new ResizeObserver((entries) => { report(entries[0]) })
    observer.observe(target)
    return () => { observer.disconnect() }
  }, [isFloatingSurface, operations])

  useEffect(() => {
    if (surfaceMode === 'command') {
      commandInputRef.current?.focus()
    } else if (pendingOrbFocusRef.current) {
      pendingOrbFocusRef.current = false
      orbBtnRef.current?.focus()
    }
  }, [surfaceMode])

  useEffect(() => {
    const wasOpen = confirmWasOpenRef.current
    confirmWasOpenRef.current = hasPendingConfirm
    if (hasPendingConfirm && !wasOpen) {
      const active = document.activeElement
      confirmReturnFocusRef.current = active instanceof HTMLElement ? active : null
      confirmDenyRef.current?.focus()
      return
    }
    if (!hasPendingConfirm && wasOpen) {
      const previous = confirmReturnFocusRef.current
      confirmReturnFocusRef.current = null
      if (previous !== null && previous.isConnected) {
        previous.focus()
      } else if (surfaceMode === 'command') {
        commandInputRef.current?.focus()
      } else {
        orbBtnRef.current?.focus()
      }
    }
  }, [hasPendingConfirm, surfaceMode])

  const handleConfirmDialogKeyDown = useCallback((event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      const id = view?.pendingConfirm?.confirmId
      if (id !== undefined) void operations.replyConfirm(id, false)
      return
    }
    if (event.key === 'Enter') {
      const active = document.activeElement
      if (active !== confirmDenyRef.current && active !== confirmAllowRef.current) return
      event.preventDefault()
      const id = view?.pendingConfirm?.confirmId
      if (id !== undefined) void operations.replyConfirm(id, active === confirmAllowRef.current)
      return
    }
    if (event.key !== 'Tab') return
    const deny = confirmDenyRef.current
    const allow = confirmAllowRef.current
    if (deny === null || allow === null) return
    const active = document.activeElement
    const first = deny
    const last = allow
    if (event.shiftKey) {
      if (active === first || !confirmDialogRef.current?.contains(active)) {
        event.preventDefault()
        last.focus()
      }
    } else if (active === last || !confirmDialogRef.current?.contains(active)) {
      event.preventDefault()
      first.focus()
    }
  }, [operations, view?.pendingConfirm?.confirmId])

  useEffect(() => {
    if (!surfaceVisible) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.repeat || event.isComposing) return
      const now = Date.now()
      const doublePressed = now - lastEscAtRef.current <= DOUBLE_ESC_WINDOW_MS
      lastEscAtRef.current = doublePressed ? 0 : now

      if (doublePressed && isBusy) {
        event.preventDefault()
        void operations.stopTask()
        return
      }
      if (surfaceMode === 'command') {
        event.preventDefault()
        if (isFloatingSurface) {
          operations.yieldFloatingFocus()
        } else {
          pendingOrbFocusRef.current = true
        }
        setSurfaceMode('voice')
        return
      }
      if (showCaption) {
        event.preventDefault()
        setDismissedCaptionKey(captionKey)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => { window.removeEventListener('keydown', onKeyDown) }
  }, [captionKey, isBusy, operations, showCaption, surfaceMode, surfaceVisible])

  const handleEnterCommand = useCallback(() => {
    setSurfaceMode('command')
  }, [])

  const handleReturnToVoice = useCallback(() => {
    if (mic.muted) operations.toggleMute()
    if (isFloatingSurface) {
      operations.yieldFloatingFocus()
    } else {
      pendingOrbFocusRef.current = true
    }
    setSurfaceMode('voice')
  }, [isFloatingSurface, mic.muted, operations])

  const handlePrimaryStopOrMute = useCallback(() => {
    if (isBusy) {
      void operations.stopTask()
      return
    }
    operations.toggleMute()
  }, [isBusy, operations])

  const handleStopTaskClick = useCallback(() => {
    void operations.stopTask()
  }, [operations])

  const handleExitClick = useCallback(() => {
    setDraft('')
    setSurfaceMode('voice')
    void operations.exit()
  }, [operations])

  const handleDraftChange = useCallback((event: SyntheticEvent<HTMLInputElement>) => {
    setDraft(event.currentTarget.value)
  }, [])

  const handleSubmit = useCallback((event: SyntheticEvent) => {
    event.preventDefault()
    if (!draft.trim()) return
    const text = draft
    setDraft('')
    setDismissedCaptionKey(undefined)
    if (isFloatingSurface) {
      operations.yieldFloatingFocus()
    } else {
      pendingOrbFocusRef.current = true
    }
    setSurfaceMode('voice')
    void operations.submitText(text)
  }, [draft, isFloatingSurface, operations])

  const handleDismissCaption = useCallback(() => {
    if (captionKey !== undefined) setDismissedCaptionKey(captionKey)
  }, [captionKey])

  const handleConfirmAllow = useCallback(() => {
    const id = view?.pendingConfirm?.confirmId
    if (id !== undefined) void operations.replyConfirm(id, true)
  }, [operations, view?.pendingConfirm?.confirmId])

  const handleConfirmDeny = useCallback(() => {
    const id = view?.pendingConfirm?.confirmId
    if (id !== undefined) void operations.replyConfirm(id, false)
  }, [operations, view?.pendingConfirm?.confirmId])

  if (!surfaceVisible) {
    return null
  }

  const phase = deriveVisualPhase(view, mic, rpcError)
  const labelKey = statusLabelKey(phase)
  const audioScale = phase === 'speaking'
    ? Number((1 + Math.min(Math.max(mic.level, 0), 1) * 0.14).toFixed(3))
    : 1
  const orbStyle = { '--friday-audio-scale': String(audioScale) } as CSSProperties
  const stopOrMuteKey = isBusy
    ? FRIDAY_KEYS.stopTask
    : (mic.muted ? FRIDAY_KEYS.unmuteLabel : FRIDAY_KEYS.muteLabel)
  const hasDraft = draft.trim().length > 0 && !isBusy
  const hasUrgent = view?.pendingConfirm !== undefined
    || mic.state === 'error'
    || view?.lastError !== undefined
    || rpcError !== undefined
  const orbExpanded = surfaceMode === 'command'

  return (
    <div
      className={isFloatingSurface ? css.windowRoot : css.overlayRoot}
      data-friday-active="true"
      data-friday-mode={surfaceMode}
      data-friday-phase={phase}
    >
      <div ref={contentRef} className={css.surfaceStack}>
        {surfaceMode === 'voice' ? (
          <div className={clsx(css.voiceStack, isFloatingSurface && css.headerDraggable)}>
            <Tooltip label={t(FRIDAY_KEYS.switchToText)} side="right" portal>
              <button
                ref={orbBtnRef}
                type="button"
                className={css.orbButton}
                data-phase={phase}
                style={orbStyle}
                aria-label={t(FRIDAY_KEYS.switchToText)}
                aria-expanded={orbExpanded}
                onClick={handleEnterCommand}
              >
                <span className={css.orbRing} aria-hidden="true" />
                <span className={css.orbBody}>
                  <FridayLogo size={24} />
                </span>
              </button>
            </Tooltip>

            <div className={css.statusCapsuleWrap}>
              <Tooltip label={t(FRIDAY_KEYS.exitToJarvis)} side="left" portal>
                <button
                  type="button"
                  className={css.closeBadge}
                  aria-label={t(FRIDAY_KEYS.exitToJarvis)}
                  onClick={handleExitClick}
                >
                  <IconCloseOutlineRegular size={11} />
                </button>
              </Tooltip>

              <div className={css.statusCapsule} data-phase={phase}>
                <button
                  type="button"
                  className={css.statusLabelBtn}
                  onClick={handleEnterCommand}
                >
                  <span role="status" aria-live="polite">{t(labelKey)}</span>
                </button>

                <Tooltip label={t(stopOrMuteKey)} side="right" portal>
                  <button
                    type="button"
                    className={clsx(css.stopCircleBtn, mic.muted && !isBusy && css.stopCircleBtnMuted)}
                    aria-label={t(stopOrMuteKey)}
                    aria-pressed={mic.muted}
                    onClick={handlePrimaryStopOrMute}
                  >
                    {isBusy ? <IconStopFillRegular size={10} /> : <IconMicrophoneOutlineRegular size={12} />}
                  </button>
                </Tooltip>
              </div>
            </div>

            {isBusy && (
              <button
                type="button"
                className={css.killswitchPill}
                aria-label={t(FRIDAY_KEYS.killswitchHint)}
                onClick={handleStopTaskClick}
              >
                <IconStopFillRegular size={10} />
                <span>{t(FRIDAY_KEYS.killswitchBadge)}</span>
              </button>
            )}
          </div>
        ) : (
          <div className={clsx(css.commandWrap, isFloatingSurface && css.headerDraggable)}>
            <Tooltip label={t(FRIDAY_KEYS.exitToJarvis)} side="left" portal>
              <button
                type="button"
                className={css.closeBadgeAlways}
                aria-label={t(FRIDAY_KEYS.exitToJarvis)}
                onClick={handleExitClick}
              >
                <IconCloseOutlineRegular size={11} />
              </button>
            </Tooltip>

            <form className={css.commandPill} onSubmit={handleSubmit}>
              <input
                ref={commandInputRef}
                type="text"
                className={css.commandInput}
                value={draft}
                placeholder={t(FRIDAY_KEYS.controlComputerPlaceholder)}
                aria-label={t(FRIDAY_KEYS.controlComputerPlaceholder)}
                onChange={handleDraftChange}
              />

              <Tooltip label={t(FRIDAY_KEYS.switchToVoice)} side="bottom" portal>
                <button
                  type="button"
                  className={clsx(css.micCircleBtn, mic.muted && css.micCircleBtnMuted)}
                  aria-label={t(FRIDAY_KEYS.switchToVoice)}
                  aria-pressed={mic.muted}
                  onClick={handleReturnToVoice}
                >
                  <IconMicrophoneOutlineRegular size={15} />
                </button>
              </Tooltip>

              {hasDraft ? (
                <Tooltip label={t(FRIDAY_KEYS.send)} side="bottom" portal>
                  <button
                    type="submit"
                    className={css.stopCircleBtnLg}
                    aria-label={t(FRIDAY_KEYS.send)}
                  >
                    <IconSendOutlineRegular size={13} />
                  </button>
                </Tooltip>
              ) : (
                <Tooltip label={t(stopOrMuteKey)} side="bottom" portal>
                  <button
                    type="button"
                    className={clsx(css.stopCircleBtnLg, mic.muted && !isBusy && css.stopCircleBtnMuted)}
                    aria-label={t(stopOrMuteKey)}
                    aria-pressed={mic.muted}
                    onClick={handlePrimaryStopOrMute}
                  >
                    {isBusy ? <IconStopFillRegular size={11} /> : <IconMicrophoneOutlineRegular size={13} />}
                  </button>
                </Tooltip>
              )}
            </form>
          </div>
        )}

        {showCaption && latestCaptionEntry !== undefined && captionText !== undefined && (
          <div className={css.captionCard} role="region" aria-live="polite" data-friday-caption="true">
            <Tooltip label={t(FRIDAY_KEYS.dismissReply)} side="left" portal>
              <button
                type="button"
                className={css.captionCloseBtn}
                aria-label={t(FRIDAY_KEYS.dismissReply)}
                onClick={handleDismissCaption}
              >
                <IconCloseOutlineRegular size={12} />
              </button>
            </Tooltip>
            <div className={css.captionUserLine}>
              {t(FRIDAY_KEYS.captionUserPrefix)}
              {latestCaptionEntry.rawText}
            </div>
            <div className={css.captionReplyLine}>
              {t(FRIDAY_KEYS.captionFridayPrefix)}
              {captionText}
            </div>
          </div>
        )}

        {hasUrgent && (
          <div className={css.compactNoticeStack}>
            {view?.pendingConfirm !== undefined && (
              <div
                ref={confirmDialogRef}
                className={css.confirmCard}
                role="alertdialog"
                aria-modal="true"
                aria-labelledby={confirmTitleId}
                aria-describedby={confirmSummaryId}
                onKeyDown={handleConfirmDialogKeyDown}
              >
                <div className={css.confirmHeader}>
                  <span id={confirmTitleId}>{t(FRIDAY_KEYS.confirmTitle)}</span>
                  <span>{t(FRIDAY_KEYS.confirmCountdown, { seconds: view.pendingConfirm.countdownSeconds })}</span>
                </div>
                <div id={confirmSummaryId} className={css.confirmSummary}>{view.pendingConfirm.summary}</div>
                <div className={css.confirmActions}>
                  <Button ref={confirmDenyRef} size="sm" variant="outline" onClick={handleConfirmDeny}>
                    {t(FRIDAY_KEYS.confirmDeny)}
                  </Button>
                  <Button ref={confirmAllowRef} size="sm" variant="primary" onClick={handleConfirmAllow}>
                    {t(FRIDAY_KEYS.confirmApprove)}
                  </Button>
                </div>
              </div>
            )}

            {mic.state === 'error' && (
              <div className={css.errorBanner} role="alert">{t(micErrorKey(mic.errorKind))}</div>
            )}
            {view?.lastError !== undefined && (
              <div className={css.errorBanner} role="alert">{view.lastError}</div>
            )}
            {view?.lastError === undefined && rpcError !== undefined && (
              <div className={css.errorBanner} role="alert">{rpcError}</div>
            )}
          </div>
        )}
      </div>
    </div>
  )
}
