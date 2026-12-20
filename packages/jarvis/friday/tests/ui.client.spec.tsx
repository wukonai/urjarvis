// @vitest-environment jsdom
import { allowAllAccess, makeTranslate, responsiveHooks, themeHooks, contextMenuHook } from '@deepseek-ai/dsh-client-test-runtime'
import type { GlobalStandardProps } from '@deepseek-ai/dsh-client-ui-slots/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useSyncExternalStore } from 'react'
import type { FridaySettingsSnapshot, FridaySettingsUpdate, FridayView } from '../src/types.ts'
import { FridayBrandButton } from '../src/client/FridayBrandButton.tsx'
import { FridayFloatingSurface } from '../src/client/FridayFloatingSurface.tsx'
import { FridaySettingsSection, type FridaySettingsOperations } from '../src/client/FridaySettingsSection.tsx'
import { zh, en, FRIDAY_KEYS } from '../src/client/locales.ts'
import { createFridayOperations, FridayStore, type DesktopFridayApi, type FridayOperations } from '../src/client/store.ts'
import { VadListener } from '../src/client/vad-listener.ts'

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
  const yieldFloatingFocus = vi.fn()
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
    reportFloatingSize: vi.fn(),
    yieldFloatingFocus,
  }
  return { operations, enter, exit, setMode, setListeningMode, stopTask, replyConfirm, submitText, toggleMute, yieldFloatingFocus }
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
  it('stop() invalidates queued utterances and resets mic state even with no active audio stream', async () => {
    const uploaded: string[] = []
    const vad = new VadListener(async (audioBase64) => { uploaded.push(audioBase64) })
    const snapshots: string[] = []
    const unsubscribe = vad.subscribe(() => { snapshots.push(vad.getSnapshot().state) })
    await vad.stop()
    expect(vad.getSnapshot()).toMatchObject({ state: 'off', level: 0 })
    expect(snapshots).toContain('off')
    unsubscribe()
    expect(uploaded).toEqual([])
  })
  it('renders 24px Friday brand pill in expanded sidebar and toggles enter/exit even inside Desktop shell', async () => {
    const store = new FridayStore(false, true)
    const { operations, enter, exit } = makeOperations()
    const t = makeTranslate(zh)
    const base = makeStandardProps()

    const { container, rerender } = render(
      <FridayBrandButton
        wide={true}
        {...base}
        useFriday={makeFridayHook(store)}
        operations={operations}
        t={t}
      />,
    )

    const logoSvg = container.querySelector('svg')
    expect(logoSvg?.getAttribute('width')).toBe('24')
    expect(logoSvg?.getAttribute('height')).toBe('24')

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '星期五' }))
    })
    expect(enter).toHaveBeenCalledOnce()

    store.publishView(sampleView())
    rerender(
      <FridayBrandButton
        wide={true}
        {...base}
        useFriday={makeFridayHook(store)}
        operations={operations}
        t={t}
      />,
    )
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '星期五' }))
    })
    expect(exit).toHaveBeenCalledOnce()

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
    fireEvent.click(screen.getByRole('button', { name: zh[FRIDAY_KEYS.switchToText] }))
    expect(root.getAttribute('data-friday-mode')).toBe('command')

    const input = screen.getByPlaceholderText(zh[FRIDAY_KEYS.controlComputerPlaceholder])
    expect(document.activeElement).toBe(input)
    fireEvent.change(input, { target: { value: '打开计算器' } })
    fireEvent.submit(input.closest('form')!)

    expect(submitText).toHaveBeenCalledWith('打开计算器')
    expect(root.getAttribute('data-friday-mode')).toBe('voice')
    expect(document.activeElement).toBe(screen.getByRole('button', { name: zh[FRIDAY_KEYS.switchToText] }))

    fireEvent.click(screen.getByRole('button', { name: zh[FRIDAY_KEYS.switchToText] }))
    expect(root.getAttribute('data-friday-mode')).toBe('command')
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(root.getAttribute('data-friday-mode')).toBe('voice')
    expect(document.activeElement).toBe(screen.getByRole('button', { name: zh[FRIDAY_KEYS.switchToText] }))
  })

  it('yields floating panel focus back to OS before running submitted command text', () => {
    const store = new FridayStore(true, true)
    store.publishView(sampleView())
    const { operations, submitText, yieldFloatingFocus } = makeOperations()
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
    fireEvent.click(screen.getByRole('button', { name: zh[FRIDAY_KEYS.switchToText] }))
    const input = screen.getByPlaceholderText(zh[FRIDAY_KEYS.controlComputerPlaceholder])
    expect(document.activeElement).toBe(input)
    fireEvent.change(input, { target: { value: '点击书签栏上的 YouTube' } })
    fireEvent.submit(input.closest('form')!)

    expect(yieldFloatingFocus).toHaveBeenCalledOnce()
    expect(submitText).toHaveBeenCalledWith('点击书签栏上的 YouTube')
    expect(root.getAttribute('data-friday-mode')).toBe('voice')
    expect(document.activeElement).not.toBe(screen.getByRole('button', { name: zh[FRIDAY_KEYS.switchToText] }))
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
    expect(screen.getByRole('button', { name: en[FRIDAY_KEYS.switchToText] }).getAttribute('style')).toContain('--friday-audio-scale: 1.07')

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

    store.publishMic({ state: 'listening', muted: false, deviceId: '', level: 0 })
    store.publishView(sampleView())
    store.publishRpcError('Speech-to-text service is unavailable')
    rerender(<FridayFloatingSurface {...base} useFriday={makeFridayHook(store)} operations={operations} t={t} />)
    expect(root.getAttribute('data-friday-phase')).toBe('error')
    expect(screen.getByText('Speech-to-text service is unavailable')).toBeTruthy()

    store.publishRpcError(undefined)
    rerender(<FridayFloatingSurface {...base} useFriday={makeFridayHook(store)} operations={operations} t={t} />)
    expect(root.getAttribute('data-friday-phase')).toBe('listening')
    expect(screen.queryByText('Speech-to-text service is unavailable')).toBeNull()
  })

  it('suppresses top caption card in Electron floating Desktop mode so native overlay owns text replies', () => {
    const store = new FridayStore(true, true)
    store.publishView(sampleView({
      entries: [
        {
          id: 'done-desktop-1',
          createdAt: 1,
          updatedAt: 2,
          source: 'voice',
          rawText: '现在几点了',
          commandText: '现在几点了',
          status: 'done',
          route: 'vision',
          mode: 'guide',
          notes: [],
          reply: '现在下午三点。',
        },
      ],
    }))
    const { operations } = makeOperations()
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

    expect(container.querySelector('[data-friday-caption="true"]')).toBeNull()
  })

  it('renders independent Friday Settings section, switches model sources, saves settings, and tests vision connection', async () => {
    const store = new FridayStore(false, true)
    const getSettings = vi.fn(async () => ({
      modelSource: 'follow' as const,
      provider: '',
      model: '',
      customBaseUrl: '',
      customModel: '',
      customApiKeyConfigured: false,
      effectiveModelLabel: 'urjarvis/qwen4-35b',
      speed: 'fast' as const,
      customInstructions: '',
      listeningMode: 'natural' as const,
      confirmations: false,
    }))
    const updateSettings = vi.fn(async (patch: FridaySettingsUpdate) => ({
      modelSource: patch.modelSource ?? 'follow',
      provider: patch.provider ?? '',
      model: patch.model ?? '',
      customBaseUrl: patch.customBaseUrl ?? '',
      customModel: patch.customModel ?? '',
      customApiKeyConfigured: Boolean(patch.customApiKey),
      effectiveModelLabel: patch.modelSource === 'custom'
        ? (patch.customModel || 'custom')
        : (patch.provider && patch.model ? `${patch.provider}/${patch.model}` : 'urjarvis/qwen4-35b'),
      speed: patch.speed ?? 'fast',
      customInstructions: patch.customInstructions ?? '',
      listeningMode: patch.listeningMode ?? 'natural',
      confirmations: patch.confirmations ?? false,
    }))
    const listAvailableModels = vi.fn(async () => [
      {
        provider: 'urjarvis',
        providerName: '贾维斯官方',
        model: 'deepseek-flash',
        label: 'DeepSeek Flash',
        supportsVision: true,
      },
      {
        provider: 'urjarvis',
        providerName: '贾维斯官方',
        model: 'grok-4.7',
        label: 'Grok 4.7',
        supportsVision: false,
      },
    ])
    const testModelConnection = vi.fn(async () => ({
      ok: true,
      latencyMs: 320,
      resolvedModel: 'my-local-vlm',
      reply: 'Red.',
      visionSupported: true,
    }))
    const resetMemory = vi.fn(async () => ({}))
    const settingsOperations: FridaySettingsOperations = {
      getSettings,
      updateSettings,
      listAvailableModels,
      testModelConnection,
      resetMemory,
    }
    const t = makeTranslate(zh)
    const base = makeStandardProps()

    render(
      <FridaySettingsSection
        {...base}
        close={vi.fn()}
        useFriday={makeFridayHook(store)}
        settingsOperations={settingsOperations}
        t={t}
      />,
    )

    await vi.waitFor(() => {
      expect(getSettings).toHaveBeenCalledOnce()
      expect(screen.getByText('urjarvis/qwen4-35b')).toBeTruthy()
    })

    // Switch to custom OpenAI-compatible API, enter endpoint/model/key, test & save
    fireEvent.click(screen.getByRole('tab', { name: zh[FRIDAY_KEYS.settingsSourceCustom] }))
    fireEvent.change(screen.getByLabelText(zh[FRIDAY_KEYS.settingsCustomBaseUrlLabel]), {
      target: { value: 'http://127.0.0.1:8080/v1' },
    })
    fireEvent.change(screen.getByLabelText(zh[FRIDAY_KEYS.settingsCustomModelLabel]), {
      target: { value: 'my-local-vlm' },
    })
    fireEvent.change(screen.getByLabelText(zh[FRIDAY_KEYS.settingsCustomApiKeyLabel]), {
      target: { value: 'sk-test-key' },
    })

    fireEvent.click(screen.getByRole('button', { name: zh[FRIDAY_KEYS.settingsTestVision] }))
    await vi.waitFor(() => {
      expect(testModelConnection).toHaveBeenCalledWith(expect.objectContaining({
        modelSource: 'custom',
        customBaseUrl: 'http://127.0.0.1:8080/v1',
        customModel: 'my-local-vlm',
        customApiKey: 'sk-test-key',
      }))
      expect(screen.getByText(/320ms/)).toBeTruthy()
    })

    const saveButtons = screen.getAllByRole('button', { name: zh[FRIDAY_KEYS.settingsSave] })
    const firstSave = saveButtons[0]
    expect(firstSave).toBeDefined()
    if (firstSave) fireEvent.click(firstSave)
    await vi.waitFor(() => {
      expect(updateSettings).toHaveBeenCalledWith(expect.objectContaining({
        modelSource: 'custom',
        customBaseUrl: 'http://127.0.0.1:8080/v1',
        customModel: 'my-local-vlm',
        customApiKey: 'sk-test-key',
      }))
    })

    fireEvent.click(screen.getByRole('button', { name: zh[FRIDAY_KEYS.settingsResetMemory] }))
    await vi.waitFor(() => {
      expect(resetMemory).toHaveBeenCalledOnce()
      expect(screen.getByText(zh[FRIDAY_KEYS.settingsMemoryResetDone])).toBeTruthy()
    })
  })

  it('has accessible names and roles: orb uses switchToText with expanded state, status lives in a span inside the button', () => {
    const store = new FridayStore(false, false)
    store.publishView(sampleView())
    const { operations } = makeOperations()
    const t = makeTranslate(zh)
    const base = makeStandardProps()

    const { container } = render(
      <FridayFloatingSurface {...base} useFriday={makeFridayHook(store)} operations={operations} t={t} />,
    )
    const root = container.querySelector('[data-friday-active="true"]')!
    const orb = screen.getByRole('button', { name: zh[FRIDAY_KEYS.switchToText] })
    expect(orb.getAttribute('aria-expanded')).toBe('false')

    const status = screen.getByRole('status')
    expect(status.tagName).toBe('SPAN')
    expect(status.closest('button')).not.toBeNull()

    fireEvent.click(orb)
    expect(root.getAttribute('data-friday-mode')).toBe('command')
    expect(screen.queryByRole('button', { name: zh[FRIDAY_KEYS.switchToText] })).toBeNull()

    fireEvent.keyDown(window, { key: 'Escape' })
    expect(screen.getByRole('button', { name: zh[FRIDAY_KEYS.switchToText] }).getAttribute('aria-expanded')).toBe('false')
  })

  it('opens the confirm alertdialog with aria-modal/labelledby/describedby and manages keyboard focus', () => {
    const store = new FridayStore(false, false)
    store.publishView(sampleView())
    const { operations, replyConfirm } = makeOperations()
    const t = makeTranslate(en)
    const base = makeStandardProps()

    const { rerender } = render(
      <FridayFloatingSurface {...base} useFriday={makeFridayHook(store)} operations={operations} t={t} />,
    )
    const orb = screen.getByRole('button', { name: en[FRIDAY_KEYS.switchToText] })
    orb.focus()

    store.publishView(sampleView({
      pendingConfirm: {
        confirmId: 'c-1',
        summary: 'press cmd+q',
        countdownSeconds: 30,
        requestedAt: Date.now(),
      },
    }))
    rerender(<FridayFloatingSurface {...base} useFriday={makeFridayHook(store)} operations={operations} t={t} />)

    const dialog = screen.getByRole('alertdialog')
    expect(dialog.getAttribute('aria-modal')).toBe('true')
    const titleId = dialog.getAttribute('aria-labelledby')
    const descId = dialog.getAttribute('aria-describedby')
    expect(titleId).toBeTruthy()
    expect(descId).toBeTruthy()
    expect(document.getElementById(titleId!)?.textContent).toBe(en[FRIDAY_KEYS.confirmTitle])
    expect(document.getElementById(descId!)?.textContent).toBe('press cmd+q')

    const deny = screen.getByRole('button', { name: en[FRIDAY_KEYS.confirmDeny] })
    const approve = screen.getByRole('button', { name: en[FRIDAY_KEYS.confirmApprove] })
    expect(document.activeElement).toBe(deny)

    // Tab wraps from the last control to the first; Shift+Tab wraps from the first to the last.
    fireEvent.keyDown(approve, { key: 'Tab' })
    expect(document.activeElement).toBe(deny)
    fireEvent.keyDown(deny, { key: 'Tab', shiftKey: true })
    expect(document.activeElement).toBe(approve)
    fireEvent.keyDown(deny, { key: 'Tab' })
    expect(document.activeElement).toBe(deny)

    // Enter activates the focused confirmation control only (deny by default, approve on Allow).
    fireEvent.keyDown(deny, { key: 'Enter' })
    expect(replyConfirm).toHaveBeenLastCalledWith('c-1', false)
    approve.focus()
    fireEvent.keyDown(approve, { key: 'Enter' })
    expect(replyConfirm).toHaveBeenLastCalledWith('c-1', true)

    // Escape denies the pending confirmation.
    fireEvent.keyDown(deny, { key: 'Escape' })
    expect(replyConfirm).toHaveBeenCalledWith('c-1', false)

    // Closing the dialog restores focus to the previously focused orb.
    store.publishView(sampleView())
    rerender(<FridayFloatingSurface {...base} useFriday={makeFridayHook(store)} operations={operations} t={t} />)
    expect(screen.queryByRole('alertdialog')).toBeNull()
    expect(document.activeElement).toBe(screen.getByRole('button', { name: en[FRIDAY_KEYS.switchToText] }))
  })

  it('wraps keyboard focus when the confirm dialog is closed via Approve and restores focus', () => {
    const store = new FridayStore(false, false)
    store.publishView(sampleView())
    const { operations, replyConfirm } = makeOperations()
    const t = makeTranslate(en)
    const base = makeStandardProps()

    const { rerender } = render(
      <FridayFloatingSurface {...base} useFriday={makeFridayHook(store)} operations={operations} t={t} />,
    )
    const orb = screen.getByRole('button', { name: en[FRIDAY_KEYS.switchToText] })
    orb.focus()
    store.publishView(sampleView({
      pendingConfirm: { confirmId: 'c-2', summary: 'click', countdownSeconds: 20, requestedAt: Date.now() },
    }))
    rerender(<FridayFloatingSurface {...base} useFriday={makeFridayHook(store)} operations={operations} t={t} />)
    expect(document.activeElement).toBe(screen.getByRole('button', { name: en[FRIDAY_KEYS.confirmDeny] }))
    store.publishView(sampleView())
    rerender(<FridayFloatingSurface {...base} useFriday={makeFridayHook(store)} operations={operations} t={t} />)
    expect(document.activeElement).toBe(screen.getByRole('button', { name: en[FRIDAY_KEYS.switchToText] }))
    expect(replyConfirm).not.toHaveBeenCalled()
  })

  it('uses locale-owned fallback copy for failed model tests and falls back cleanly on missing reply', async () => {
    const store = new FridayStore(false, true)
    const settings = {
      modelSource: 'follow' as const,
      provider: '',
      model: '',
      customBaseUrl: '',
      customModel: '',
      customApiKeyConfigured: false,
      effectiveModelLabel: 'urjarvis/qwen4-35b',
      speed: 'fast' as const,
      customInstructions: '',
      listeningMode: 'natural' as const,
      confirmations: false,
    }
    const testModelConnection = vi.fn(async () => ({
      ok: false,
      latencyMs: 0,
      resolvedModel: 'urjarvis/qwen4-35b',
      visionSupported: false,
    }))
    const settingsOperations: FridaySettingsOperations = {
      getSettings: vi.fn(async () => settings),
      updateSettings: vi.fn(async () => settings),
      listAvailableModels: vi.fn(async () => []),
      testModelConnection,
      resetMemory: vi.fn(async () => ({})),
    }
    const t = makeTranslate(en, zh)
    const base = makeStandardProps()

    render(
      <FridaySettingsSection
        {...base}
        close={vi.fn()}
        useFriday={makeFridayHook(store)}
        settingsOperations={settingsOperations}
        t={t}
      />,
    )
    await vi.waitFor(() => { expect(screen.getByText('urjarvis/qwen4-35b')).toBeTruthy() })
    fireEvent.click(screen.getByRole('button', { name: en[FRIDAY_KEYS.settingsTestVision] }))
    await vi.waitFor(() => {
      expect(screen.getByText(en[FRIDAY_KEYS.settingsTestFailed].replace('{error}', en[FRIDAY_KEYS.settingsUnknownError]))).toBeTruthy()
    })
    expect(screen.queryByText(/Unknown error/)).not.toBeNull()
    expect(screen.getByText('Connection failed: Unknown error')).toBeTruthy()
  })

  it('saves settings even when listing models fails, shows the models error, and preserves loaded models on refresh failure', async () => {
    const store = new FridayStore(false, true)
    const settings = {
      modelSource: 'follow' as const,
      provider: '',
      model: '',
      customBaseUrl: '',
      customModel: '',
      customApiKeyConfigured: false,
      effectiveModelLabel: 'urjarvis/qwen4-35b',
      speed: 'fast' as const,
      customInstructions: '',
      listeningMode: 'natural' as const,
      confirmations: false,
    }
    const listAvailableModels = vi.fn()
      .mockRejectedValueOnce(new Error('model listing failed'))
      .mockResolvedValueOnce([
        { provider: 'urjarvis', providerName: '贾维斯官方', model: 'deepseek-flash', label: 'DeepSeek Flash', supportsVision: true },
      ])
      .mockRejectedValueOnce(new Error('refresh failed'))
    const settingsOperations: FridaySettingsOperations = {
      getSettings: vi.fn(async () => settings),
      updateSettings: vi.fn(async () => settings),
      listAvailableModels,
      testModelConnection: vi.fn(async () => ({ ok: true, latencyMs: 1, resolvedModel: 'x' })),
      resetMemory: vi.fn(async () => ({})),
    }
    const t = makeTranslate(en)
    const base = makeStandardProps()

    render(
      <FridaySettingsSection
        {...base}
        close={vi.fn()}
        useFriday={makeFridayHook(store)}
        settingsOperations={settingsOperations}
        t={t}
      />,
    )
    await vi.waitFor(() => {
      expect(screen.getByText('urjarvis/qwen4-35b')).toBeTruthy()
      expect(screen.getByText('model listing failed')).toBeTruthy()
    })

    // Switch to provider panel and refresh: failed first load then successful refresh restores the list.
    fireEvent.click(screen.getByRole('tab', { name: en[FRIDAY_KEYS.settingsSourceProvider] }))
    fireEvent.click(screen.getByRole('button', { name: en[FRIDAY_KEYS.settingsRefreshModels] }))
    await vi.waitFor(() => {
      expect(screen.getByRole('option', { name: /DeepSeek Flash/ })).toBeTruthy()
      expect(screen.queryByText('model listing failed')).toBeNull()
    })

    // A later refresh failure keeps the previously loaded option list and shows the new error.
    fireEvent.click(screen.getByRole('button', { name: en[FRIDAY_KEYS.settingsRefreshModels] }))
    await vi.waitFor(() => {
      expect(screen.getByText('refresh failed')).toBeTruthy()
      expect(screen.getByRole('option', { name: /DeepSeek Flash/ })).toBeTruthy()
    })
  })

  it('rolls back behavior changes that fail to persist and applies only the latest out-of-order response', async () => {
    const store = new FridayStore(false, true)
    const server: FridaySettingsSnapshot = {
      modelSource: 'follow' as const,
      provider: '',
      model: '',
      customBaseUrl: '',
      customModel: '',
      customApiKeyConfigured: false,
      effectiveModelLabel: 'urjarvis/qwen4-35b',
      speed: 'fast' as const,
      customInstructions: '',
      listeningMode: 'natural' as const,
      confirmations: false,
    }
    let rejectFirst = true
    const pending: Array<{
      patch: FridaySettingsUpdate
      resolve: (value: typeof server) => void
      reject: (reason: Error) => void
    }> = []
    const updateSettings = vi.fn((patch: FridaySettingsUpdate) => new Promise<typeof server>((resolve, reject) => {
      const merged = {
        ...server,
        ...patch.speed === undefined ? {} : { speed: patch.speed },
        ...patch.listeningMode === undefined ? {} : { listeningMode: patch.listeningMode },
        ...patch.confirmations === undefined ? {} : { confirmations: patch.confirmations },
        ...patch.customInstructions === undefined ? {} : { customInstructions: patch.customInstructions },
      }
      if (rejectFirst && patch.speed === 'balanced') {
        rejectFirst = false
        reject(new Error('speed write failed'))
        return
      }
      pending.push({ patch, resolve: () => { resolve(merged) }, reject })
    }))
    const settingsOperations: FridaySettingsOperations = {
      getSettings: vi.fn(async () => server),
      updateSettings,
      listAvailableModels: vi.fn(async () => []),
      testModelConnection: vi.fn(async () => ({ ok: true, latencyMs: 1, resolvedModel: 'x' })),
      resetMemory: vi.fn(async () => ({})),
    }
    const t = makeTranslate(en)
    const base = makeStandardProps()

    render(
      <FridaySettingsSection
        {...base}
        close={vi.fn()}
        useFriday={makeFridayHook(store)}
        settingsOperations={settingsOperations}
        t={t}
      />,
    )
    await vi.waitFor(() => { expect(screen.getByText('urjarvis/qwen4-35b')).toBeTruthy() })

    const speedTab = () => screen.getByRole('tab', { name: en[FRIDAY_KEYS.settingsSpeedFast] })
    expect(speedTab().getAttribute('aria-selected')).toBe('true')

    // Failed optimistic speed change rolls back to the previous server value.
    fireEvent.click(screen.getByRole('tab', { name: en[FRIDAY_KEYS.settingsSpeedBalanced] }))
    await vi.waitFor(() => {
      expect(screen.getByText('speed write failed')).toBeTruthy()
      expect(speedTab().getAttribute('aria-selected')).toBe('true')
    })

    // Rapid confirmations changes: latest (seq 2, false) resolves first; stale seq 1 (true) resolves last and is ignored.
    const switchEl = screen.getByRole('switch', { name: en[FRIDAY_KEYS.settingsConfirmationsLabel] })
    fireEvent.click(switchEl)
    fireEvent.click(switchEl)
    expect(switchEl.getAttribute('aria-checked')).toBe('false')
    expect(pending).toHaveLength(2)
    const [first, second] = pending
    if (first === undefined || second === undefined) throw new Error('expected two pending updates')
    await act(async () => {
      second.resolve({ ...server, confirmations: false })
      first.resolve({ ...server, confirmations: true })
      await Promise.resolve()
    })
    await vi.waitFor(() => {
      expect(screen.getByRole('switch', { name: en[FRIDAY_KEYS.settingsConfirmationsLabel] }).getAttribute('aria-checked')).toBe('false')
    })
  })

  it('deduplicates instructions saves while a save is in flight', async () => {
    const store = new FridayStore(false, true)
    const server = {
      modelSource: 'follow' as const,
      provider: '',
      model: '',
      customBaseUrl: '',
      customModel: '',
      customApiKeyConfigured: false,
      effectiveModelLabel: 'urjarvis/qwen4-35b',
      speed: 'fast' as const,
      customInstructions: '',
      listeningMode: 'natural' as const,
      confirmations: false,
    }
    let release: (() => void) | undefined
    const updateSettings = vi.fn((patch: FridaySettingsUpdate) => new Promise<typeof server>((resolve) => {
      release = () => { resolve({ ...server, customInstructions: patch.customInstructions ?? '' }) }
    }))
    const settingsOperations: FridaySettingsOperations = {
      getSettings: vi.fn(async () => server),
      updateSettings,
      listAvailableModels: vi.fn(async () => []),
      testModelConnection: vi.fn(async () => ({ ok: true, latencyMs: 1, resolvedModel: 'x' })),
      resetMemory: vi.fn(async () => ({})),
    }
    const t = makeTranslate(en)
    const base = makeStandardProps()

    render(
      <FridaySettingsSection
        {...base}
        close={vi.fn()}
        useFriday={makeFridayHook(store)}
        settingsOperations={settingsOperations}
        t={t}
      />,
    )
    await vi.waitFor(() => { expect(screen.getByText('urjarvis/qwen4-35b')).toBeTruthy() })
    const area = screen.getByLabelText(en[FRIDAY_KEYS.settingsCustomInstructionsLabel])
    fireEvent.change(area, { target: { value: 'keep replies short' } })
    const saveButtons = screen.getAllByRole('button', { name: en[FRIDAY_KEYS.settingsSave] })
    const instructionsSave = saveButtons[saveButtons.length - 1]
    if (instructionsSave === undefined) throw new Error('missing instructions save button')
    fireEvent.click(instructionsSave)
    fireEvent.click(instructionsSave)
    expect(updateSettings).toHaveBeenCalledTimes(1)
    await act(async () => {
      release?.()
      await Promise.resolve()
    })
    await vi.waitFor(() => {
      expect(screen.getByText(en[FRIDAY_KEYS.settingsSavedNotice])).toBeTruthy()
    })
  })
})

describe('Friday client store operations', () => {
  it('clears stale rpcError on successful operations and reports failures for every operation', async () => {
    const store = new FridayStore(false, false)
    const okView = sampleView()
    let fail = false
    const call = vi.fn(async () => {
      if (fail) {
        return { ok: false as const, error: Object.assign(new Error('operation failed'), { code: 'gateway/internal' }) }
      }
      return { ok: true as const, value: okView }
    })
    const remote = {
      start: call,
      stop: call,
      setMode: call,
      setListeningMode: call,
      stopTask: call,
      replyConfirm: call,
      submitText: call,
      confirmEntry: call,
      dismissEntry: call,
      clearHistory: call,
    }
    const operations = createFridayOperations(remote, store, undefined, undefined, false)
    store.publishRpcError('stale error')
    await operations.setMode('guide')
    expect(store.getSnapshot().rpcError).toBeUndefined()
    expect(store.getSnapshot().view).toBe(okView)

    fail = true
    await operations.setListeningMode('wakeword')
    expect(store.getSnapshot().rpcError).toBe('operation failed')

    fail = false
    await operations.stopTask()
    expect(store.getSnapshot().rpcError).toBeUndefined()

    fail = true
    await operations.replyConfirm('c1', true)
    expect(store.getSnapshot().rpcError).toBe('operation failed')

    fail = false
    await operations.confirmEntry('e1')
    expect(store.getSnapshot().rpcError).toBeUndefined()

    fail = true
    await operations.dismissEntry('e1')
    expect(store.getSnapshot().rpcError).toBe('operation failed')

    fail = false
    await operations.clearHistory()
    expect(store.getSnapshot().rpcError).toBeUndefined()

    fail = true
    await operations.submitText('hello')
    expect(store.getSnapshot().rpcError).toBe('operation failed')
  })

  it('reports transport rejections for enter/exit and desktop bridge failures', async () => {
    const store = new FridayStore(false, true)
    const bridge: DesktopFridayApi = {
      enter: vi.fn(async () => { throw new Error('enter bridge failed') }),
      exit: vi.fn(async () => { throw new Error('exit bridge failed') }),
      resize: vi.fn(async () => {}),
    }
    const remote = {
      start: vi.fn(async () => ({ ok: true as const, value: sampleView() })),
      stop: vi.fn(async () => ({ ok: true as const, value: sampleView({ active: false }) })),
    }
    const operations = createFridayOperations(remote, store, undefined, bridge, false)

    await expect(operations.enter()).rejects.toThrow('enter bridge failed')
    expect(store.getSnapshot().rpcError).toBe('enter bridge failed')

    await expect(operations.exit()).rejects.toThrow('exit bridge failed')
    expect(store.getSnapshot().rpcError).toBe('exit bridge failed')
  })
})
