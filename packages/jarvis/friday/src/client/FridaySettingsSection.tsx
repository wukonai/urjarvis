/**
 * Dedicated Settings section for `@urjarvis/dsh-friday` (`settings.section` id `'friday'`).
 * Decouples Friday's vision model, custom OpenAI-compatible API, speed preset, custom instructions,
 * listening mode, safety confirmation toggle, and session memory reset from Jarvis chat defaults.
 */

import { useCallback, useEffect, useId, useMemo, useRef, useState, type ChangeEvent } from 'react'
import {
  Button,
  Input,
  SegmentedControl,
  Switch,
  Tag,
  type SegmentedControlOption,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { ObservableSnapshot } from '@deepseek-ai/dsh-client-store'
import type {
  FridayListeningMode,
  FridayModelChoice,
  FridayModelSource,
  FridayModelTestResult,
  FridaySettingsSnapshot,
  FridaySettingsUpdate,
  FridaySpeedPreset,
} from '../types.ts'
import { FRIDAY_KEYS, type NS } from './locales.ts'
import { FridayLogo } from './FridayLogo.tsx'
import type { FridayClientState } from './store.ts'
import css from './FridaySettingsSection.module.css'

/** Remote settings operations injected into {@link FridaySettingsSection}. */
export interface FridaySettingsOperations {
  getSettings(): Promise<FridaySettingsSnapshot>
  updateSettings(patch: FridaySettingsUpdate): Promise<FridaySettingsSnapshot>
  listAvailableModels(): Promise<readonly FridayModelChoice[]>
  testModelConnection(draft?: FridaySettingsUpdate): Promise<FridayModelTestResult>
  resetMemory(): Promise<unknown>
}

/** Services injected into {@link FridaySettingsSection} via the `settings.section` slot. */
export interface FridaySettingsSectionInjected {
  readonly hooks: {
    readonly friday: ObservableSnapshot<FridayClientState>
  }
  readonly settingsOperations: FridaySettingsOperations
}

/** Props composed by the Settings shell for the `friday` settings section. */
export type FridaySettingsSectionProps = PropsRuntime<'settings.section'>
  & PropsLocale<typeof NS>
  & InjectFace<FridaySettingsSectionInjected>

function formatChoiceKey(provider: string, model: string): string {
  return `${provider}/${model}`
}

function splitChoiceKey(value: string): { provider: string; model: string } | undefined {
  const slash = value.indexOf('/')
  if (slash <= 0 || slash >= value.length - 1) return undefined
  return {
    provider: value.slice(0, slash),
    model: value.slice(slash + 1),
  }
}

/** Navigation glyph rendered beside the Friday Settings nav item. */
export function FridaySettingsIcon({ size }: PropsRuntime<'settings.section.icon'>) {
  return <FridayLogo size={size} />
}

/**
 * Render the independent Friday settings section inside Jarvis Settings.
 * @param props - slot runtime props, Friday locale translator, store hook, and settings operations.
 */
export function FridaySettingsSection({
  useFriday,
  settingsOperations,
  t,
}: FridaySettingsSectionProps) {
  const clientState = useFriday(state => state)
  const snapshotSettings = clientState.view?.settings

  const sourceControlId = useId()
  const speedControlId = useId()
  const listeningControlId = useId()
  const modelSelectId = useId()
  const baseUrlInputId = useId()
  const customModelInputId = useId()
  const apiKeyInputId = useId()
  const instructionsInputId = useId()

  const [models, setModels] = useState<readonly FridayModelChoice[]>([])
  const [modelsLoaded, setModelsLoaded] = useState(false)
  const [modelsBusy, setModelsBusy] = useState(false)
  const [modelsFeedback, setModelsFeedback] = useState<{ kind: 'err'; text: string } | undefined>(undefined)

  const [modelSource, setModelSource] = useState<FridayModelSource>(snapshotSettings?.modelSource ?? 'follow')
  const [provider, setProvider] = useState(snapshotSettings?.provider ?? '')
  const [model, setModel] = useState(snapshotSettings?.model ?? '')
  const [customBaseUrl, setCustomBaseUrl] = useState(snapshotSettings?.customBaseUrl ?? '')
  const [customModel, setCustomModel] = useState(snapshotSettings?.customModel ?? '')
  const [customApiKeyDraft, setCustomApiKeyDraft] = useState('')
  const [clearCustomKey, setClearCustomKey] = useState(false)
  const [customKeyConfigured, setCustomKeyConfigured] = useState(snapshotSettings?.customApiKeyConfigured ?? false)
  const [effectiveLabel, setEffectiveLabel] = useState(snapshotSettings?.effectiveModelLabel ?? '')

  const [speed, setSpeed] = useState<FridaySpeedPreset>(snapshotSettings?.speed ?? 'fast')
  const [customInstructions, setCustomInstructions] = useState(snapshotSettings?.customInstructions ?? '')
  const [listeningMode, setListeningMode] = useState<FridayListeningMode>(
    snapshotSettings?.listeningMode ?? clientState.view?.listeningMode ?? 'natural',
  )
  const [confirmations, setConfirmations] = useState(snapshotSettings?.confirmations ?? false)

  const [hydrated, setHydrated] = useState(false)
  const [saving, setSaving] = useState(false)
  const [savingInstructions, setSavingInstructions] = useState(false)
  const [testing, setTesting] = useState(false)
  const [resettingMemory, setResettingMemory] = useState(false)
  const [saveFeedback, setSaveFeedback] = useState<{ kind: 'ok' | 'err'; text: string } | undefined>(undefined)
  const [testResult, setTestResult] = useState<FridayModelTestResult | undefined>(undefined)
  const [behaviorFeedback, setBehaviorFeedback] = useState<{ kind: 'ok' | 'err'; text: string } | undefined>(undefined)
  const serverSettingsRef = useRef<FridaySettingsSnapshot | undefined>(snapshotSettings)
  const behaviorRequestSeqRef = useRef(0)

  const applyServerSettings = useCallback((next: FridaySettingsSnapshot): void => {
    serverSettingsRef.current = next
    setModelSource(next.modelSource)
    setProvider(next.provider)
    setModel(next.model)
    setCustomBaseUrl(next.customBaseUrl)
    setCustomModel(next.customModel)
    setCustomKeyConfigured(next.customApiKeyConfigured)
    setEffectiveLabel(next.effectiveModelLabel)
    setSpeed(next.speed)
    setCustomInstructions(next.customInstructions)
    setListeningMode(next.listeningMode)
    setConfirmations(next.confirmations)
    setCustomApiKeyDraft('')
    setClearCustomKey(false)
  }, [])

  const refreshModels = useCallback(async () => {
    setModelsBusy(true)
    setModelsFeedback(undefined)
    try {
      const list = await settingsOperations.listAvailableModels()
      setModels(list)
      return list
    } catch (error: unknown) {
      const text = error instanceof Error ? error.message : String(error)
      setModelsFeedback({ kind: 'err', text })
      return undefined
    } finally {
      setModelsLoaded(true)
      setModelsBusy(false)
    }
  }, [settingsOperations])

  useEffect(() => {
    let active = true
    void settingsOperations.getSettings()
      .then((loadedSettings) => {
        if (!active) return
        applyServerSettings(loadedSettings)
      })
      .catch((error: unknown) => {
        if (!active) return
        setSaveFeedback({
          kind: 'err',
          text: error instanceof Error ? error.message : String(error),
        })
      })
      .finally(() => {
        if (active) setHydrated(true)
      })
    void refreshModels()
    return () => { active = false }
  }, [applyServerSettings, refreshModels, settingsOperations])

  useEffect(() => {
    if (!hydrated && snapshotSettings !== undefined) {
      setEffectiveLabel(snapshotSettings.effectiveModelLabel)
      setListeningMode(snapshotSettings.listeningMode)
    } else if (snapshotSettings !== undefined && modelSource === 'follow') {
      setEffectiveLabel(snapshotSettings.effectiveModelLabel)
    }
  }, [hydrated, modelSource, snapshotSettings])

  const sourceOptions = useMemo<readonly SegmentedControlOption<FridayModelSource>[]>(() => [
    { value: 'follow', label: t(FRIDAY_KEYS.settingsSourceFollow) },
    { value: 'provider', label: t(FRIDAY_KEYS.settingsSourceProvider) },
    { value: 'custom', label: t(FRIDAY_KEYS.settingsSourceCustom) },
  ], [t])

  const speedOptions = useMemo<readonly SegmentedControlOption<FridaySpeedPreset>[]>(() => [
    { value: 'fast', label: t(FRIDAY_KEYS.settingsSpeedFast) },
    { value: 'balanced', label: t(FRIDAY_KEYS.settingsSpeedBalanced) },
    { value: 'deep', label: t(FRIDAY_KEYS.settingsSpeedDeep) },
  ], [t])

  const listeningOptions = useMemo<readonly SegmentedControlOption<FridayListeningMode>[]>(() => [
    { value: 'natural', label: t(FRIDAY_KEYS.listeningNatural) },
    { value: 'wakeword', label: t(FRIDAY_KEYS.listeningWakeword) },
  ], [t])

  const selectedModelKey = useMemo(
    () => (provider && model ? formatChoiceKey(provider, model) : ''),
    [provider, model],
  )

  const selectedChoice = useMemo(
    () => models.find(item => item.provider === provider && item.model === model),
    [models, provider, model],
  )

  const handleSourceChange = useCallback((nextSource: FridayModelSource): void => {
    setModelSource(nextSource)
    setSaveFeedback(undefined)
    setTestResult(undefined)
    if (nextSource === 'provider' && (!provider || !model) && models.length > 0) {
      const preferred = models.find(item => item.supportsVision) ?? models[0]
      if (preferred !== undefined) {
        setProvider(preferred.provider)
        setModel(preferred.model)
      }
    }
  }, [model, models, provider])

  const handleModelSelectChange = useCallback((event: ChangeEvent<HTMLSelectElement>): void => {
    const parsed = splitChoiceKey(event.target.value)
    setSaveFeedback(undefined)
    setTestResult(undefined)
    if (parsed === undefined) {
      setProvider('')
      setModel('')
      return
    }
    setProvider(parsed.provider)
    setModel(parsed.model)
  }, [])

  const handleCustomBaseUrlChange = useCallback((event: ChangeEvent<HTMLInputElement>): void => {
    setCustomBaseUrl(event.target.value)
    setSaveFeedback(undefined)
    setTestResult(undefined)
  }, [])

  const handleCustomModelChange = useCallback((event: ChangeEvent<HTMLInputElement>): void => {
    setCustomModel(event.target.value)
    setSaveFeedback(undefined)
    setTestResult(undefined)
  }, [])

  const handleCustomApiKeyChange = useCallback((event: ChangeEvent<HTMLInputElement>): void => {
    setCustomApiKeyDraft(event.target.value)
    setClearCustomKey(false)
    setSaveFeedback(undefined)
    setTestResult(undefined)
  }, [])

  const handleClearKey = useCallback((): void => {
    setCustomApiKeyDraft('')
    setClearCustomKey(true)
    setSaveFeedback(undefined)
    setTestResult(undefined)
  }, [])

  const handleInstructionsChange = useCallback((event: ChangeEvent<HTMLTextAreaElement>): void => {
    setCustomInstructions(event.target.value)
    setBehaviorFeedback(undefined)
  }, [])

  const buildModelDraftUpdate = useCallback((): FridaySettingsUpdate => {
    const customApiKeyPatch = clearCustomKey
      ? ''
      : customApiKeyDraft.trim().length > 0
        ? customApiKeyDraft.trim()
        : undefined
    return {
      modelSource,
      provider,
      model,
      customBaseUrl,
      customModel,
      ...customApiKeyPatch === undefined ? {} : { customApiKey: customApiKeyPatch },
      speed,
      customInstructions,
      listeningMode,
      confirmations,
    }
  }, [
    clearCustomKey,
    confirmations,
    customApiKeyDraft,
    customBaseUrl,
    customInstructions,
    customModel,
    listeningMode,
    model,
    modelSource,
    provider,
    speed,
  ])

  const handleSave = useCallback((): void => {
    if (saving) return
    setSaving(true)
    setSaveFeedback(undefined)
    void settingsOperations.updateSettings(buildModelDraftUpdate())
      .then((saved) => {
        applyServerSettings(saved)
        setSaveFeedback({ kind: 'ok', text: t(FRIDAY_KEYS.settingsSavedNotice) })
      })
      .catch((error: unknown) => {
        setSaveFeedback({
          kind: 'err',
          text: error instanceof Error ? error.message : String(error),
        })
      })
      .finally(() => {
        setSaving(false)
      })
  }, [applyServerSettings, buildModelDraftUpdate, saving, settingsOperations, t])

  const handleTestConnection = useCallback((): void => {
    if (testing) return
    setTesting(true)
    setTestResult(undefined)
    void settingsOperations.testModelConnection(buildModelDraftUpdate())
      .then((result) => {
        setTestResult(result)
      })
      .catch((error: unknown) => {
        setTestResult({
          ok: false,
          latencyMs: 0,
          resolvedModel: customModel || model || effectiveLabel,
          visionSupported: false,
          error: error instanceof Error ? error.message : String(error),
        })
      })
      .finally(() => {
        setTesting(false)
      })
  }, [buildModelDraftUpdate, customModel, effectiveLabel, model, settingsOperations, testing])

  const persistBehaviorPatch = useCallback((patch: FridaySettingsUpdate): void => {
    setBehaviorFeedback(undefined)
    const seq = behaviorRequestSeqRef.current + 1
    behaviorRequestSeqRef.current = seq
    void settingsOperations.updateSettings(patch)
      .then((saved) => {
        if (seq !== behaviorRequestSeqRef.current) return
        serverSettingsRef.current = saved
        setSpeed(saved.speed)
        setListeningMode(saved.listeningMode)
        setConfirmations(saved.confirmations)
        setCustomInstructions(saved.customInstructions)
      })
      .catch((error: unknown) => {
        if (seq !== behaviorRequestSeqRef.current) return
        const previous = serverSettingsRef.current
        if (previous !== undefined) {
          setSpeed(previous.speed)
          setListeningMode(previous.listeningMode)
          setConfirmations(previous.confirmations)
          setCustomInstructions(previous.customInstructions)
        }
        setBehaviorFeedback({
          kind: 'err',
          text: error instanceof Error ? error.message : String(error),
        })
      })
  }, [settingsOperations])

  const handleSpeedChange = useCallback((nextSpeed: FridaySpeedPreset): void => {
    setSpeed(nextSpeed)
    persistBehaviorPatch({ speed: nextSpeed })
  }, [persistBehaviorPatch])

  const handleListeningModeChange = useCallback((nextMode: FridayListeningMode): void => {
    setListeningMode(nextMode)
    persistBehaviorPatch({ listeningMode: nextMode })
  }, [persistBehaviorPatch])

  const handleConfirmationsChange = useCallback((nextConfirm: boolean): void => {
    setConfirmations(nextConfirm)
    persistBehaviorPatch({ confirmations: nextConfirm })
  }, [persistBehaviorPatch])

  const handleSaveInstructions = useCallback((): void => {
    if (savingInstructions) return
    setSavingInstructions(true)
    setBehaviorFeedback(undefined)
    void settingsOperations.updateSettings({ customInstructions })
      .then((saved) => {
        serverSettingsRef.current = saved
        setCustomInstructions(saved.customInstructions)
        setBehaviorFeedback({ kind: 'ok', text: t(FRIDAY_KEYS.settingsSavedNotice) })
      })
      .catch((error: unknown) => {
        setBehaviorFeedback({
          kind: 'err',
          text: error instanceof Error ? error.message : String(error),
        })
      })
      .finally(() => {
        setSavingInstructions(false)
      })
  }, [customInstructions, savingInstructions, settingsOperations, t])

  const handleResetMemory = useCallback((): void => {
    if (resettingMemory) return
    setResettingMemory(true)
    setBehaviorFeedback(undefined)
    void settingsOperations.resetMemory()
      .then(() => {
        setBehaviorFeedback({ kind: 'ok', text: t(FRIDAY_KEYS.settingsMemoryResetDone) })
      })
      .catch((error: unknown) => {
        setBehaviorFeedback({
          kind: 'err',
          text: error instanceof Error ? error.message : String(error),
        })
      })
      .finally(() => {
        setResettingMemory(false)
      })
  }, [resettingMemory, settingsOperations, t])

  const handleRefreshModelsClick = useCallback((): void => {
    void refreshModels()
  }, [refreshModels])

  const testFeedbackText = useMemo(() => {
    if (testResult === undefined) return undefined
    if (testResult.ok) {
      return t(FRIDAY_KEYS.settingsTestSuccess, {
        model: testResult.resolvedModel || effectiveLabel || '-',
        ms: String(testResult.latencyMs),
        reply: testResult.reply || t(FRIDAY_KEYS.settingsTestReplyFallback),
      })
    }
    return t(FRIDAY_KEYS.settingsTestFailed, {
      error: testResult.error || t(FRIDAY_KEYS.settingsUnknownError),
    })
  }, [effectiveLabel, t, testResult])

  return (
    <section className={css.section} data-friday-settings="true">
      <header className={css.header}>
        <h2 className={css.title}>{t(FRIDAY_KEYS.title)}</h2>
        <p className={css.intro}>{t(FRIDAY_KEYS.settingsIntro)}</p>
      </header>

      <div className={css.card}>
        <div className={css.cardHeader}>
          <h3 className={css.cardTitle}>{t(FRIDAY_KEYS.settingsModelCardTitle)}</h3>
          <p className={css.cardDesc}>{t(FRIDAY_KEYS.settingsModelCardDesc)}</p>
        </div>

        <div className={css.field}>
          <span className={css.fieldLabel}>{t(FRIDAY_KEYS.settingsModelSourceLabel)}</span>
          <SegmentedControl
            id={sourceControlId}
            label={t(FRIDAY_KEYS.settingsModelSourceLabel)}
            value={modelSource}
            options={sourceOptions}
            onChange={handleSourceChange}
          />
        </div>

        {modelSource === 'follow' && (
          <div className={css.panel} id={`${sourceControlId}-follow-panel`} aria-labelledby={`${sourceControlId}-follow`}>
            <div className={css.followRow}>
              <span className={css.fieldLabel}>{t(FRIDAY_KEYS.settingsFollowActiveLabel)}</span>
              <Tag tone={effectiveLabel ? 'neutral' : 'outline'}>
                {effectiveLabel || t(FRIDAY_KEYS.settingsFollowUnset)}
              </Tag>
            </div>
            <p className={css.hint}>{t(FRIDAY_KEYS.settingsFollowHint)}</p>
          </div>
        )}

        {modelSource === 'provider' && (
          <div className={css.panel} id={`${sourceControlId}-provider-panel`} aria-labelledby={`${sourceControlId}-provider`}>
            <div className={css.field}>
              <label className={css.fieldLabel} htmlFor={modelSelectId}>
                {t(FRIDAY_KEYS.settingsSelectModelLabel)}
              </label>
              <div className={css.selectRow}>
                <select
                  id={modelSelectId}
                  className={css.select}
                  value={selectedModelKey}
                  disabled={!modelsLoaded && models.length === 0}
                  onChange={handleModelSelectChange}
                >
                  {models.length === 0 && (
                    <option value="">{t(FRIDAY_KEYS.settingsNoModelsFound)}</option>
                  )}
                  {models.map(item => (
                    <option
                      key={formatChoiceKey(item.provider, item.model)}
                      value={formatChoiceKey(item.provider, item.model)}
                    >
                      {`${item.providerName} · ${item.label} (${item.supportsVision ? t(FRIDAY_KEYS.settingsVisionSupportedTag) : t(FRIDAY_KEYS.settingsTextOnlyTag)})`}
                    </option>
                  ))}
                </select>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={modelsBusy}
                  onClick={handleRefreshModelsClick}
                >
                  {t(FRIDAY_KEYS.settingsRefreshModels)}
                </Button>
              </div>
              {selectedChoice !== undefined && !selectedChoice.supportsVision && (
                <p className={`${css.feedback} ${css.feedbackWarn}`} role="status">
                  {t(FRIDAY_KEYS.settingsTextOnlyWarn)}
                </p>
              )}
            </div>
          </div>
        )}

        {modelsFeedback !== undefined && (
          <p className={`${css.feedback} ${css.feedbackError}`} role="alert">
            {modelsFeedback.text}
          </p>
        )}

        {modelSource === 'custom' && (
          <div className={css.panel} id={`${sourceControlId}-custom-panel`} aria-labelledby={`${sourceControlId}-custom`}>
            <div className={css.fieldPair}>
              <div className={css.field}>
                <label className={css.fieldLabel} htmlFor={baseUrlInputId}>
                  {t(FRIDAY_KEYS.settingsCustomBaseUrlLabel)}
                </label>
                <Input
                  id={baseUrlInputId}
                  value={customBaseUrl}
                  placeholder={t(FRIDAY_KEYS.settingsCustomBaseUrlPlaceholder)}
                  onChange={handleCustomBaseUrlChange}
                />
              </div>
              <div className={css.field}>
                <label className={css.fieldLabel} htmlFor={customModelInputId}>
                  {t(FRIDAY_KEYS.settingsCustomModelLabel)}
                </label>
                <Input
                  id={customModelInputId}
                  value={customModel}
                  placeholder={t(FRIDAY_KEYS.settingsCustomModelPlaceholder)}
                  onChange={handleCustomModelChange}
                />
              </div>
            </div>
            <div className={css.field}>
              <label className={css.fieldLabel} htmlFor={apiKeyInputId}>
                {t(FRIDAY_KEYS.settingsCustomApiKeyLabel)}
              </label>
              <div className={css.keyRow}>
                <div className={css.keyInput}>
                  <Input
                    id={apiKeyInputId}
                    type="password"
                    value={customApiKeyDraft}
                    placeholder={
                      customKeyConfigured && !clearCustomKey
                        ? t(FRIDAY_KEYS.settingsCustomApiKeyConfiguredPlaceholder)
                        : t(FRIDAY_KEYS.settingsCustomApiKeyPlaceholder)
                    }
                    onChange={handleCustomApiKeyChange}
                  />
                </div>
                {(customKeyConfigured && !clearCustomKey) && (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={handleClearKey}
                  >
                    {t(FRIDAY_KEYS.settingsCustomApiKeyClear)}
                  </Button>
                )}
              </div>
            </div>
          </div>
        )}

        <div className={css.footer}>
          <div className={css.feedback} aria-live="polite">
            {testFeedbackText !== undefined && (
              <div className={testResult?.ok ? css.feedbackSuccess : css.feedbackError}>
                {testFeedbackText}
              </div>
            )}
            {saveFeedback !== undefined && (
              <div className={saveFeedback.kind === 'ok' ? css.feedbackSuccess : css.feedbackError}>
                {saveFeedback.text}
              </div>
            )}
          </div>
          <div className={css.actions}>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={testing || saving}
              onClick={handleTestConnection}
            >
              {testing ? t(FRIDAY_KEYS.settingsTestingVision) : t(FRIDAY_KEYS.settingsTestVision)}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="primary"
              disabled={saving || testing}
              onClick={handleSave}
            >
              {saving ? t(FRIDAY_KEYS.settingsSaving) : t(FRIDAY_KEYS.settingsSave)}
            </Button>
          </div>
        </div>
      </div>

      <div className={css.card}>
        <div className={css.cardHeader}>
          <h3 className={css.cardTitle}>{t(FRIDAY_KEYS.settingsBehaviorCardTitle)}</h3>
        </div>

        <div className={css.rowList}>
          <div className={css.row}>
            <div className={css.rowMeta}>
              <span className={css.rowTitle}>{t(FRIDAY_KEYS.settingsSpeedLabel)}</span>
              <p className={css.hint}>{t(FRIDAY_KEYS.settingsSpeedHint)}</p>
            </div>
            <div className={css.rowControl}>
              <SegmentedControl
                id={speedControlId}
                label={t(FRIDAY_KEYS.settingsSpeedLabel)}
                value={speed}
                options={speedOptions}
                onChange={handleSpeedChange}
              />
            </div>
          </div>

          <div className={css.rowStacked}>
            <div className={css.rowStackedHeader}>
              <label className={css.rowTitle} htmlFor={instructionsInputId}>
                {t(FRIDAY_KEYS.settingsCustomInstructionsLabel)}
              </label>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={handleSaveInstructions}
              >
                {t(FRIDAY_KEYS.settingsSave)}
              </Button>
            </div>
            <textarea
              id={instructionsInputId}
              className={css.textarea}
              rows={3}
              maxLength={2000}
              value={customInstructions}
              placeholder={t(FRIDAY_KEYS.settingsCustomInstructionsPlaceholder)}
              onChange={handleInstructionsChange}
            />
          </div>

          <div className={css.row}>
            <div className={css.rowMeta}>
              <span className={css.rowTitle}>{t(FRIDAY_KEYS.settingsListeningModeLabel)}</span>
              <p className={css.hint}>{t(FRIDAY_KEYS.settingsListeningModeHint)}</p>
            </div>
            <div className={css.rowControl}>
              <SegmentedControl
                id={listeningControlId}
                label={t(FRIDAY_KEYS.settingsListeningModeLabel)}
                value={listeningMode}
                options={listeningOptions}
                onChange={handleListeningModeChange}
              />
            </div>
          </div>

          <div className={css.row}>
            <div className={css.rowMeta}>
              <span className={css.rowTitle}>{t(FRIDAY_KEYS.settingsConfirmationsLabel)}</span>
              <p className={css.hint}>{t(FRIDAY_KEYS.settingsConfirmationsHint)}</p>
            </div>
            <div className={css.rowControl}>
              <Switch
                checked={confirmations}
                label={t(FRIDAY_KEYS.settingsConfirmationsLabel)}
                onChange={handleConfirmationsChange}
              />
            </div>
          </div>

          <div className={css.row}>
            <div className={css.rowMeta}>
              <span className={css.rowTitle}>{t(FRIDAY_KEYS.settingsMemoryLabel)}</span>
              <p className={css.hint}>{t(FRIDAY_KEYS.settingsMemoryHint)}</p>
            </div>
            <div className={css.rowControl}>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={resettingMemory}
                onClick={handleResetMemory}
              >
                {t(FRIDAY_KEYS.settingsResetMemory)}
              </Button>
            </div>
          </div>
        </div>

        {behaviorFeedback !== undefined && (
          <div
            className={`${css.feedback} ${behaviorFeedback.kind === 'ok' ? css.feedbackSuccess : css.feedbackError}`}
            role="status"
          >
            {behaviorFeedback.text}
          </div>
        )}
      </div>
    </section>
  )
}
