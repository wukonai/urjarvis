// @vitest-environment jsdom
import { allowAllAccess, makeTranslate, responsiveHooks, themeHooks, contextMenuHook } from '@deepseek-ai/dsh-client-test-runtime'
import type { GlobalStandardProps } from '@deepseek-ai/dsh-client-ui-slots/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useSyncExternalStore } from 'react'
import type { FridayView } from '../src/types.ts'
import { FridayBrandButton } from '../src/client/FridayBrandButton.tsx'
import { FridayFloatingSurface } from '../src/client/FridayFloatingSurface.tsx'
import { zh, en, FRIDAY_KEYS } from '../src/client/locales.ts'
import { FridayStore, type FridayOperations } from '../src/client/store.ts'

afterEach(() => {
  cleanup()
})

function makeStandardProps() {
  const useResource = (() => ({ status: 'none' as const, value: undefined, failure: undefined, reload: () => {} })) as GlobalStandardProps['useResource']
  const neverHook = (() => { throw new Error('unused') }) as never
  const noAttention = new Map()
  return {
    ...responsiveHooks(),
    ...themeHooks(),
    useContextMenu: contextMenuHook(),
    useSessions: neverHook,
    useSessionStatus: ((selector: (v: unknown) => unknown) => selector(noAttention)) as never,
    useSessionRetainInfo: neverHook,
    usePanelInfo: ((selector: (v: { activePanelId: null }) => unknown) => selector({ activePanelId: null })) as never,
    usePanels: ((selector: (v: readonly []) => unknown) => selector([])) as never,
    useWorkspaces: neverHook,
    useResource,
    ...allowAllAccess,
    useStore: neverHook,
  }
}

function makeFridayHook(store: FridayStore) {
  return <R,>(selector: (state: ReturnType<FridayStore['getSnapshot']>) => R): R =>
    useSyncExternalStore(
      store.subscribe.bind(store),
      () => selector(store.getSnapshot()),
    )
}

function makeOperations() {
  const enter = vi.fn(async () => {})
  const exit = vi.fn(async () => {})
  const setMode = vi.fn(async () => {})
  const setListeningMode = vi.fn(async () => {})
  const stopTask = vi.fn(async () => {})
  const replyConfirm = vi.fn(async () => {})
  const submitText = vi.fn(async () => {})
  const toggleMute = vi.fn()
  const operations: FridayOperations = {
    enter,
    exit,
    setMode,
    setListeningMode,
    stopTask,
    replyConfirm,
    submitText,
    confirmEntry: vi.fn(async () => {}),
    dismissEntry: vi.fn(async () => {}),
    clearHistory: vi.fn(async () => {}),
    toggleMute,
    selectDevice: vi.fn(async () => {}),
    reportFloatingHeight: vi.fn(),
  }
  return { operations, enter, exit, setMode, setListeningMode, stopTask, replyConfirm, submitText, toggleMute }
}

function sampleView(over: Partial<FridayView> = {}): FridayView {
  return {
    active: true,
    busy: false,
    engineLabel: 'Listening',
    listeningMode: 'natural',
    executionMode: 'drive',
    availableModes: ['dry-run', 'guide', 'drive'],
    killswitch: 'esc_x2',
    engineReady: true,
    speechReady: true,
    entries: [],
    ...over,
  }
}

describe('Friday Skydive UI components', () => {
  it('renders Friday brand pill in expanded sidebar and calls enter() on click', () => {
    const store = new FridayStore(false, false)
    const { operations, enter } = makeOperations()
    const t = makeTranslate(zh)
    const base = makeStandardProps()

    const { rerender } = render(
      <FridayBrandButton
        wide={true}
        {...base}
        useFriday={makeFridayHook(store)}
        operations={operations}
        t={t}
      />,
    )

    fireEvent.click(screen.getByRole('button', { name: '星期五' }))
    expect(enter).toHaveBeenCalledOnce()

    rerender(
      <FridayBrandButton
        wide={false}
        {...base}
        useFriday={makeFridayHook(store)}
        operations={operations}
        t={t}
      />,
    )
    expect(screen.queryByRole('button', { name: '星期五' })).toBeNull()
  })

  it('defaults to minimal voice orb + capsule without chat box, and toggles mute or stops task directly', () => {
    const store = new FridayStore(false, false)
    store.publishView(sampleView())
    const { operations, toggleMute, stopTask, exit } = makeOperations()
    const t = makeTranslate(zh)
    const base = makeStandardProps()

    const { container, rerender } = render(
      <FridayFloatingSurface
        {...base}
        useFriday={makeFridayHook(store)}
        operations={operations}
        t={t}
      />,
    )

    const root = container.querySelector('[data-friday-active="true"]')!
    expect(root.getAttribute('data-friday-mode')).toBe('voice')
    expect(root.getAttribute('data-friday-phase')).toBe('listening')
    expect(container.querySelector('input')).toBeNull()
    expect(container.querySelector('select')).toBeNull()
    expect(container.querySelector('[data-friday-caption="true"]')).toBeNull()
    expect(screen.getByRole('status').textContent).toBe('聆听中')

    fireEvent.click(screen.getByRole('button', { name: zh[FRIDAY_KEYS.muteLabel] }))
    expect(toggleMute).toHaveBeenCalledOnce()

    store.publishView(sampleView({ busy: true, engineLabel: 'Working' }))
    rerender(<FridayFloatingSurface {...base} useFriday={makeFridayHook(store)} operations={operations} t={t} />)
    expect(root.getAttribute('data-friday-phase')).toBe('working')
    fireEvent.click(screen.getByRole('button', { name: zh[FRIDAY_KEYS.stopTask] }))
    expect(stopTask).toHaveBeenCalledOnce()

    fireEvent.click(screen.getByRole('button', { name: zh[FRIDAY_KEYS.exitToJarvis] }))
    expect(exit).toHaveBeenCalledOnce()
  })

  it('opens minimal command pill on orb click, submits directly back to voice mode, and handles Escape', () => {
    const store = new FridayStore(false, false)
    store.publishView(sampleView())
    const { operations, submitText } = makeOperations()
    const t = makeTranslate(zh)
    const base = makeStandardProps()

    const { container } = render(
      <FridayFloatingSurface
        {...base}
        useFriday={makeFridayHook(store)}
        operations={operations}
        t={t}
      />,
    )

    const root = container.querySelector('[data-friday-active="true"]')!
    fireEvent.click(screen.getByRole('button', { name: zh[FRIDAY_KEYS.title] }))
    expect(root.getAttribute('data-friday-mode')).toBe('command')

    const input = screen.getByPlaceholderText(zh[FRIDAY_KEYS.controlComputerPlaceholder])
    expect(document.activeElement).toBe(input)
    fireEvent.change(input, { target: { value: '打开计算器' } })
    fireEvent.submit(input.closest('form')!)

    expect(submitText).toHaveBeenCalledWith('打开计算器')
    expect(root.getAttribute('data-friday-mode')).toBe('voice')
    expect(document.activeElement).toBe(screen.getByRole('button', { name: zh[FRIDAY_KEYS.title] }))

    fireEvent.click(screen.getByRole('button', { name: zh[FRIDAY_KEYS.title] }))
    expect(root.getAttribute('data-friday-mode')).toBe('command')
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(root.getAttribute('data-friday-mode')).toBe('voice')
    expect(document.activeElement).toBe(screen.getByRole('button', { name: zh[FRIDAY_KEYS.title] }))
  })

  it('shows caption card when Friday speaks/answers text and supports double-Esc killswitch', () => {
    const store = new FridayStore(false, false)
    store.publishView(sampleView({
      busy: true,
      engineLabel: 'Thinking',
      entries: [
        {
          id: 'ignored-1',
          createdAt: 1,
          updatedAt: 2,
          source: 'voice',
          rawText: '呃。',
          commandText: '呃。',
          status: 'ignored',
          ignoreReason: 'filler',
          mode: 'drive',
          notes: [],
        },
        {
          id: 'e2',
          createdAt: 3,
          updatedAt: 4,
          source: 'voice',
          rawText: '不需要时会消失吗？',
          commandText: '不需要时会消失吗？',
          status: 'done',
          route: 'chat',
          mode: 'drive',
          notes: [],
          reply: '浮层不会自动消失，说“隐藏”我就移除',
        },
      ],
    }))
    const { operations, stopTask } = makeOperations()
    const t = makeTranslate(zh)
    const base = makeStandardProps()

    const { container } = render(
      <FridayFloatingSurface
        {...base}
        useFriday={makeFridayHook(store)}
        operations={operations}
        t={t}
      />,
    )

    const caption = container.querySelector('[data-friday-caption="true"]')
    expect(caption).not.toBeNull()
    expect(screen.getByText('你：不需要时会消失吗？')).toBeTruthy()
    expect(screen.getByText('星期五：浮层不会自动消失，说“隐藏”我就移除')).toBeTruthy()
    expect(screen.queryByText('呃。')).toBeNull()

    // Clickable dismiss button hides caption card without stopping task.
    fireEvent.click(screen.getByRole('button', { name: zh[FRIDAY_KEYS.dismissReply] }))
    expect(container.querySelector('[data-friday-caption="true"]')).toBeNull()
    expect(stopTask).not.toHaveBeenCalled()

    // Single Escape does not trigger killswitch; rapid double Escape triggers stopTask().
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(stopTask).not.toHaveBeenCalled()
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(stopTask).toHaveBeenCalledOnce()

    // Clickable Esc x 2 pill also triggers stopTask().
    fireEvent.click(screen.getByRole('button', { name: zh[FRIDAY_KEYS.killswitchHint] }))
    expect(stopTask).toHaveBeenCalledTimes(2)
  })

  it('maps real view and mic states cleanly and surfaces urgent errors/confirmations only when needed', () => {
    const store = new FridayStore(true, true)
    store.publishView(sampleView())
    const { operations, replyConfirm } = makeOperations()
    const t = makeTranslate(en)
    const base = makeStandardProps()

    const { container, rerender } = render(
      <FridayFloatingSurface
        {...base}
        useFriday={makeFridayHook(store)}
        operations={operations}
        t={t}
      />,
    )
    const root = container.querySelector('[data-friday-active="true"]')!
    expect(root.getAttribute('data-friday-phase')).toBe('listening')

    store.publishMic({ state: 'speaking', muted: false, deviceId: '', level: 0.5 })
    rerender(<FridayFloatingSurface {...base} useFriday={makeFridayHook(store)} operations={operations} t={t} />)
    expect(root.getAttribute('data-friday-phase')).toBe('speaking')
    expect(screen.getByRole('button', { name: en[FRIDAY_KEYS.title] }).getAttribute('style')).toContain('--friday-audio-scale: 1.07')

    store.publishMic({ state: 'muted', muted: true, deviceId: '', level: 0 })
    rerender(<FridayFloatingSurface {...base} useFriday={makeFridayHook(store)} operations={operations} t={t} />)
    expect(root.getAttribute('data-friday-phase')).toBe('muted')

    store.publishView(sampleView({
      lastError: 'Proxy error',
      pendingConfirm: {
        confirmId: 'c-1',
        summary: 'press cmd+q',
        countdownSeconds: 30,
        requestedAt: Date.now(),
      },
    }))
    rerender(<FridayFloatingSurface {...base} useFriday={makeFridayHook(store)} operations={operations} t={t} />)
    expect(root.getAttribute('data-friday-phase')).toBe('confirm')
    expect(screen.getByText('Proxy error')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: en[FRIDAY_KEYS.confirmApprove] }))
    expect(replyConfirm).toHaveBeenCalledWith('c-1', true)
  })
})
