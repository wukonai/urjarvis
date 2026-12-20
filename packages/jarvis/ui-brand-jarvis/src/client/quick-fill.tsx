/**
 * Settings -> Models Quick-Fill & One-Click Switcher panel for URJARVIS.
 * Provides:
 * - Local-only privacy guarantee bar
 * - Top active provider/model pill switcher (syncs `agent-default-model` + recent sessions)
 * - Edition-ordered official BYOK presets + Coding Plan endpoints + Custom API card
 * - Smart Clipboard Import (API keys, .env snippets, JSON configs, ccswitch:// links)
 * - Endpoint speed test & model discovery (`remote.llm.discoverModels`)
 */

import type { Context as ClientContext } from '@deepseek-ai/cordis'
import type { CredentialInfo, LlmModelDiscoveryRequest, SettingsNamespaceView, SettingsPathOpView } from '@deepseek-ai/dsh-api-remotes/client'
import type { ModelProviderGroup } from '@deepseek-ai/dsh-api-settings-controller/types'
import type { LocaleSnapshot } from '@deepseek-ai/dsh-client-locale/client'
import type { InjectFace, PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-client-ui-settings-models/client'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import type { ObservableSnapshot } from '@deepseek-ai/dsh-client-store'
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { BRAND_LOCALE_NS, type JarvisBrandLocaleKey } from './locales.ts'
import { activeEditionFor, productNameFor } from './product-text.ts'
import {
  deriveKeyRef,
  effectiveRouteFor,
  matchPresetForBaseURL,
  normalizeBaseUrl,
  orderedGroupsForEdition,
  orderedPresetsForEdition,
  parseClipboardPayload,
  OFFICIAL_MODEL_PRESETS,
  type ModelProtocol,
  type OfficialModelPreset,
  type QuickFillTab,
} from './quick-fill-utils.ts'

const QUICK_FILL_STYLE_ID = 'urjarvis-quickfill-css'

const QUICK_FILL_CSS = `
[data-urjarvis-models-sec="1"] { gap: 16px !important; }
[data-urjarvis-models-sec="1"] > :first-child { order: -3; }
[data-urjarvis-models-sec="1"] > [data-urjarvis-quickfill-slot="1"] { order: -2; }
[data-urjarvis-models-sec="1"] > ul > li[class*="setupCard"] { display: none !important; }
[data-urjarvis-models-sec="1"] > ul:empty { display: none; }

.jqf-root {
  display: flex;
  flex-direction: column;
  gap: 12px;
  color: var(--dsw-alias-label-primary);
}
.jqf-active-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 9px 12px;
  border-radius: var(--dsw-radius-xl, 12px);
  border: 0.5px solid var(--dsw-alias-settings-card-stroke, rgba(127,127,127,0.2));
  background: var(--dsw-alias-settings-card-fill, rgba(127,127,127,0.03));
}
.jqf-switch-pills {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  align-items: center;
}
.jqf-switch-pill {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 26px;
  padding: 0 9px;
  border-radius: 999px;
  border: 0.5px solid var(--dsw-alias-border-l2, rgba(127,127,127,0.2));
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
  transition: border-color 0.14s ease, background 0.14s ease, color 0.14s ease;
}
.jqf-switch-pill:hover {
  border-color: var(--dsw-alias-border-l1, rgba(127,127,127,0.34));
  color: var(--dsw-alias-label-primary);
}
.jqf-switch-pill[data-active="true"] {
  border-color: var(--jvs-accent, #f97316);
  background: var(--jvs-accent-soft, rgba(249, 115, 22, 0.12));
  color: var(--dsw-alias-label-primary);
}
.jqf-card {
  display: flex;
  flex-direction: column;
  gap: 11px;
  padding: 14px;
  border-radius: var(--dsw-radius-xl, 12px);
  border: 0.5px solid var(--dsw-alias-settings-card-stroke, rgba(127,127,127,0.2));
  background: var(--dsw-alias-settings-card-fill, rgba(127,127,127,0.03));
}
.jqf-toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.jqf-tabs {
  display: inline-flex;
  gap: 2px;
  padding: 2px;
  border-radius: 8px;
  background: var(--dsw-alias-bg-layer-2, rgba(127,127,127,0.06));
  border: 0.5px solid var(--dsw-alias-border-l3, rgba(127,127,127,0.14));
}
.jqf-tab {
  border: none;
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
  line-height: 18px;
  padding: 3px 9px;
  border-radius: 6px;
  cursor: pointer;
  font-weight: 500;
}
.jqf-tab[data-selected="true"] {
  background: var(--dsw-alias-bg-layer-3, rgba(127,127,127,0.14));
  color: var(--dsw-alias-label-primary);
}
.jqf-grid {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 6px;
}
@media (max-width: 600px) {
  .jqf-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
}
.jqf-preset {
  text-align: left;
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 7px 9px;
  border-radius: 8px;
  border: 0.5px solid var(--dsw-alias-border-l3, rgba(127,127,127,0.16));
  background: var(--dsw-alias-bg-layer-1, rgba(127,127,127,0.03));
  color: var(--dsw-alias-label-primary);
  cursor: pointer;
  transition: border-color 0.12s ease, background 0.12s ease;
}
.jqf-preset:hover {
  border-color: var(--dsw-alias-border-l2, rgba(127,127,127,0.28));
  background: var(--dsw-alias-bg-layer-2, rgba(127,127,127,0.06));
}
.jqf-preset[data-selected="true"] {
  border-color: var(--jvs-accent, #f97316);
  background: var(--jvs-accent-soft, rgba(249, 115, 22, 0.1));
}
.jqf-form {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 12px;
  border-radius: 10px;
  border: 0.5px solid var(--dsw-alias-border-l3, rgba(127,127,127,0.14));
  background: var(--dsw-alias-bg-layer-1, rgba(127,127,127,0.03));
}
.jqf-input, .jqf-select {
  width: 100%;
  box-sizing: border-box;
  height: 32px;
  padding: 0 10px;
  border-radius: 7px;
  border: 0.5px solid var(--dsw-alias-border-l2, rgba(127,127,127,0.22));
  background: var(--dsw-alias-bg-layer-2, rgba(127,127,127,0.05));
  color: var(--dsw-alias-label-primary);
  font-size: 13px;
  outline: none;
}
.jqf-input:focus, .jqf-select:focus {
  border-color: var(--jvs-accent, var(--dsw-alias-label-secondary, rgba(127,127,127,0.45)));
}
.jqf-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  height: 32px;
  padding: 0 11px;
  border-radius: 7px;
  border: 0.5px solid var(--dsw-alias-border-l2, rgba(127,127,127,0.24));
  background: transparent;
  color: var(--dsw-alias-label-primary);
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
  white-space: nowrap;
}
.jqf-btn:hover:not(:disabled) {
  background: var(--dsw-alias-bg-layer-2, rgba(127,127,127,0.08));
}
.jqf-btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}
.jqf-btn-primary {
  background: var(--dsw-alias-label-primary, #111);
  color: var(--dsw-alias-bg-base, #fff);
  border-color: transparent;
  font-weight: 600;
  padding: 0 14px;
}
.jqf-btn-primary:hover:not(:disabled) {
  opacity: 0.9;
  background: var(--dsw-alias-label-primary, #111);
}
.jqf-chip {
  display: inline-flex;
  align-items: center;
  height: 23px;
  padding: 0 8px;
  border-radius: 6px;
  border: 0.5px solid var(--dsw-alias-border-l2, rgba(127,127,127,0.22));
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  font-size: 11.5px;
  cursor: pointer;
}
.jqf-chip[data-selected="true"] {
  border-color: var(--jvs-accent, #f97316);
  color: var(--dsw-alias-label-primary);
  background: var(--jvs-accent-soft, rgba(249, 115, 22, 0.12));
}
.jqf-dot {
  width: 6.5px;
  height: 6.5px;
  border-radius: 50%;
  flex: none;
}
.jqf-privacy-bar {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  padding: 9px 12px;
  border-radius: 9px;
  border: 0.5px solid var(--dsw-alias-border-l3, rgba(127, 127, 127, 0.18));
  background: var(--dsw-alias-bg-layer-2, rgba(127, 127, 127, 0.05));
  font-size: 12px;
  line-height: 18px;
  color: var(--dsw-alias-label-secondary);
}
`

type ProtocolOption = {
  readonly id: ModelProtocol
  readonly labelKey: JarvisBrandLocaleKey
  readonly shortKey: JarvisBrandLocaleKey
}

const PROTOCOL_OPTIONS: readonly ProtocolOption[] = [
  { id: 'openai-completions', labelKey: 'qf.protocol.openaiCompletions', shortKey: 'qf.protocol.openaiCompletions.short' },
  { id: 'anthropic-messages', labelKey: 'qf.protocol.anthropicMessages', shortKey: 'qf.protocol.anthropicMessages.short' },
  { id: 'openai-responses', labelKey: 'qf.protocol.openaiResponses', shortKey: 'qf.protocol.openaiResponses.short' },
  { id: 'google-generative-ai', labelKey: 'qf.protocol.googleGenerativeAi', shortKey: 'qf.protocol.googleGenerativeAi.short' },
]

function presetShortKey(id: string): JarvisBrandLocaleKey {
  return `qf.preset.${id}.short` as JarvisBrandLocaleKey
}

function presetNameKey(id: string): JarvisBrandLocaleKey {
  return `qf.preset.${id}.name` as JarvisBrandLocaleKey
}

function presetSubKey(id: string): JarvisBrandLocaleKey {
  return `qf.preset.${id}.sub` as JarvisBrandLocaleKey
}

function injectQuickFillStyles(doc: Document): () => void {
  if (doc.querySelector(`style[data-id="${QUICK_FILL_STYLE_ID}"]`)) return () => {}
  const style = doc.createElement('style')
  style.dataset.id = QUICK_FILL_STYLE_ID
  style.textContent = QUICK_FILL_CSS
  doc.head.append(style)
  return () => { style.remove() }
}

/** Stored `llm-pi-ai.providers` profile subset read by Quick-Fill. */
export interface PiAiStoredProfile {
  readonly displayName?: string
  readonly apiKeyEnv?: string
  readonly api?: string
  readonly baseURL?: string
  readonly defaultInput?: readonly string[]
  readonly models?: readonly { readonly id?: string; readonly name?: string }[]
}

/** Snapshot of settings, credentials, default model, and catalog groups rendered by Quick-Fill. */
export interface QuickFillSnapshot {
  readonly piAiProviders: Readonly<Record<string, PiAiStoredProfile>>
  readonly credentials: Readonly<Record<string, CredentialInfo>>
  readonly defaultSel: { readonly provider: string; readonly model: string } | null
  readonly catalogGroups: readonly ModelProviderGroup[]
}

/** Outcome of activating one default provider/model pair. */
export type ActivateDefaultModelResult =
  | { readonly ok: true; readonly model: string; readonly warning?: string }
  | { readonly ok: false; readonly message: string }

/** Host operations bound to Quick-Fill UI so components never read `ctx`. */
export interface QuickFillOperations {
  loadSnapshot(refs: readonly string[]): Promise<QuickFillSnapshot>
  discoverModels(
    settingsNs: string,
    request: LlmModelDiscoveryRequest,
  ): Promise<{ ok: true; models: readonly string[] } | { ok: false; message: string }>
  savePiAiProfile(
    route: string,
    profile: Record<string, JsonValue>,
    keyRef?: string,
    apiKey?: string,
  ): Promise<{ ok: true } | { ok: false; message: string }>
  activateDefaultModel(
    provider: string,
    targetModel: string,
  ): Promise<ActivateDefaultModelResult>
  subscribe(listener: () => void): () => void
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function safeHost(raw: string): string | undefined {
  try {
    return new URL(raw).host
  } catch {
    return undefined
  }
}

function asPiAiProviders(namespace: SettingsNamespaceView | undefined): Readonly<Record<string, PiAiStoredProfile>> {
  const val = namespace?.value
  if (typeof val !== 'object' || val === null) return {}
  const providers = (val as { providers?: unknown }).providers
  if (typeof providers !== 'object' || providers === null) return {}
  return providers as Readonly<Record<string, PiAiStoredProfile>>
}

function asDefaultSelection(namespace: SettingsNamespaceView | undefined): { provider: string; model: string } | null {
  const val = namespace?.value
  if (typeof val !== 'object' || val === null) return null
  const provider = (val as { provider?: unknown }).provider
  const model = (val as { model?: unknown }).model
  if (typeof provider !== 'string' || provider.length === 0) return null
  return { provider, model: typeof model === 'string' ? model : '' }
}

/**
 * Bind Quick-Fill host operations directly to the Cordis Remote namespaces so components never read `ctx`.
 */
export function createQuickFillOperations(ctx: ClientContext): QuickFillOperations {
  return {
    async loadSnapshot(refs) {
      const [settingsRes, catalogRes] = await Promise.all([
        ctx.remote.settings.describe(),
        ctx.remote.models.catalog(),
      ])
      const namespaces = new Map(
        settingsRes.ok ? settingsRes.value.namespaces.map(view => [view.ns, view]) : [],
      )
      const piAiProviders = asPiAiProviders(namespaces.get('llm-pi-ai'))
      const catalogGroups = catalogRes.ok ? catalogRes.value.groups : []
      let defaultSel = asDefaultSelection(namespaces.get('agent-default-model'))
      if (defaultSel === null && catalogRes.ok && catalogRes.value.default.provider.length > 0) {
        defaultSel = {
          provider: catalogRes.value.default.provider,
          model: catalogRes.value.default.model,
        }
      }
      const refSet = new Set(refs)
      for (const [route, profile] of Object.entries(piAiProviders)) {
        refSet.add(profile.apiKeyEnv || deriveKeyRef(route))
      }
      const uniqueRefs = [...refSet].slice(0, 64)
      const credRes = uniqueRefs.length > 0 ? await ctx.remote.credentials.describe(uniqueRefs) : { ok: true as const, value: {} }
      const credentials = credRes.ok ? credRes.value : {}
      return { piAiProviders, credentials, defaultSel, catalogGroups }
    },

    async discoverModels(settingsNs, request) {
      const res = await ctx.remote.llm.discoverModels(settingsNs, request)
      if (!res.ok) return { ok: false, message: res.error.message }
      return { ok: true, models: res.value.map(item => item.id).filter(Boolean) }
    },

    async savePiAiProfile(route, profile, keyRef, apiKey) {
      const ops: SettingsPathOpView[] = [{ op: 'set', path: ['providers', route], value: profile }]
      const written = await ctx.remote.settings.mutate('llm-pi-ai', ops, undefined)
      if (!written.ok) return { ok: false, message: written.error.message }
      if (keyRef !== undefined && apiKey !== undefined && apiKey.length > 0) {
        const stored = await ctx.remote.credentials.set(keyRef, apiKey)
        if (!stored.ok) return { ok: false, message: stored.error.message }
      }
      return { ok: true }
    },

    async activateDefaultModel(provider, targetModel) {
      let chosenModel = targetModel
      const freshCat = await ctx.remote.models.catalog()
      if (freshCat.ok) {
        const group = freshCat.value.groups.find(g => g.id === provider)
        if (group !== undefined && group.models.length > 0) {
          const firstGroupModel = group.models[0]
          if ((!chosenModel || !group.models.some(m => m.id === chosenModel)) && firstGroupModel !== undefined) {
            chosenModel = firstGroupModel.id
          }
        }
      }
      if (!chosenModel) return { ok: false, message: '' }

      const written = await ctx.remote.settings.mutate(
        'agent-default-model',
        [
          { op: 'set', path: ['provider'], value: provider },
          { op: 'set', path: ['model'], value: chosenModel },
        ],
        undefined,
      )
      if (!written.ok) return { ok: false, message: written.error.message }

      const failedSessions: string[] = []
      try {
        const listed = await ctx.remote.session.list({})
        if (listed.ok) {
          for (const item of listed.value.items.slice(0, 3)) {
            const selected = await ctx.remote.session.selectModel({
              sessionId: item.sessionId,
              provider,
              model: chosenModel,
            })
            if (!selected.ok) failedSessions.push(selected.error.message)
          }
        } else {
          failedSessions.push(listed.error.message)
        }
      } catch (error) {
        // Keep the persisted default model even when sessions cannot be listed or updated.
        failedSessions.push(errorText(error))
      }
      const warning = failedSessions.length > 0 ? failedSessions[0] : undefined
      return warning === undefined
        ? { ok: true, model: chosenModel }
        : { ok: true, model: chosenModel, warning }
    },

    subscribe(listener) {
      const disposers = [
        ctx.remote.$on('settings/document-updated', listener),
        ctx.remote.$on('credentials/record-updated', listener),
        ctx.remote.$on('credentials/reference-updated', listener),
        ctx.remote.$on('llm/adapters-updated', listener),
        ctx.remote.$on('llm/models-updated', listener),
      ]
      return () => { for (const dispose of disposers) dispose() }
    },
  }
}

/** Injected services for {@link ModelQuickFillPanel}. */
export interface ModelQuickFillInjected {
  readonly hooks: {
    /** Observable locale snapshot so edition ordering follows live language switches. */
    readonly locale: ObservableSnapshot<LocaleSnapshot>
  }
  readonly operations: QuickFillOperations
}

/** Props composed by the slot runtime for {@link ModelQuickFillPanel}. */
export type ModelQuickFillProps = PropsLocale<typeof BRAND_LOCALE_NS> & InjectFace<ModelQuickFillInjected>

/**
 * Render the Model Quick-Fill panel inside Settings → Models.
 * @param props - locale namespace seat, live locale hook, injected operations, and translator.
 * @returns Quick-Fill panel markup.
 */
export function ModelQuickFillPanel({ useLocale, operations, t }: ModelQuickFillProps): ReactNode {
  const locale = useLocale(state => state.active)
  const edition = activeEditionFor(locale)
  const productName = productNameFor(locale)
  const orderedPresets = useMemo(() => orderedPresetsForEdition(edition), [edition])
  const tabOrder = useMemo(() => orderedGroupsForEdition(edition), [edition])
  const initialPreset = orderedPresets[0] ?? OFFICIAL_MODEL_PRESETS[0]
  if (initialPreset === undefined) return null

  const rootRef = useRef<HTMLDivElement | null>(null)
  const [group, setGroup] = useState<QuickFillTab>('popular')
  const [selectedId, setSelectedId] = useState<string>(initialPreset.id)
  const [snapshot, setSnapshot] = useState<QuickFillSnapshot>({
    piAiProviders: {},
    credentials: {},
    defaultSel: null,
    catalogGroups: [],
  })
  const [keyText, setKeyText] = useState('')
  const [showKey, setShowKey] = useState(false)
  const [customName, setCustomName] = useState('')
  const [baseURL, setBaseURL] = useState(initialPreset.baseURL)
  const [protocol, setProtocol] = useState<ModelProtocol>(initialPreset.api)
  const [modelId, setModelId] = useState(initialPreset.models[0] ?? '')
  const [discovered, setDiscovered] = useState<readonly string[]>([])
  const [showEndpoint, setShowEndpoint] = useState(false)
  const [activateNow, setActivateNow] = useState(true)
  const [busy, setBusy] = useState(false)
  const [probing, setProbing] = useState(false)
  const [notice, setNotice] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null)
  const selectionSeqRef = useRef(0)

  // Mark the hosting Models settings section so the stylesheet can order this slot and hide the
  // legacy provider setup cards. The heuristic lives here because upstream ModelsSection owns
  // those class names; attributes are removed when the panel unmounts.
  useEffect(() => {
    const el = rootRef.current
    if (!el) return
    let cur: HTMLElement = el
    while (cur.parentElement) {
      const parent: HTMLElement = cur.parentElement
      if (parent.firstElementChild?.querySelector('h2')) {
        const previousSection = parent.getAttribute('data-urjarvis-models-sec')
        const previousSlot = cur.getAttribute('data-urjarvis-quickfill-slot')
        parent.setAttribute('data-urjarvis-models-sec', '1')
        cur.setAttribute('data-urjarvis-quickfill-slot', '1')
        return () => {
          if (previousSection === null) parent.removeAttribute('data-urjarvis-models-sec')
          else parent.setAttribute('data-urjarvis-models-sec', previousSection)
          if (previousSlot === null) cur.removeAttribute('data-urjarvis-quickfill-slot')
          else cur.setAttribute('data-urjarvis-quickfill-slot', previousSlot)
        }
      }
      cur = parent
    }
    return undefined
  }, [])

  const allPresetRefs = useMemo(
    () => orderedPresets.map(p => deriveKeyRef(p.route)),
    [orderedPresets],
  )

  const loadState = useCallback(async () => {
    try {
      const next = await operations.loadSnapshot(allPresetRefs)
      setSnapshot(next)
    } catch (error) {
      setNotice({ kind: 'err', text: t('qf.loadFailed', { error: errorText(error) }) })
    }
  }, [allPresetRefs, operations, t])

  useEffect(() => {
    void loadState()
    return operations.subscribe(() => { void loadState() })
  }, [loadState, operations])

  const preset = useMemo(
    () => orderedPresets.find(p => p.id === selectedId) ?? initialPreset,
    [orderedPresets, selectedId, initialPreset],
  )

  const isRouteReady = useCallback((route: string): boolean => {
    const profile = snapshot.piAiProviders[route]
    if (profile === undefined) return false
    const ref = profile.apiKeyEnv || deriveKeyRef(route)
    return snapshot.credentials[ref]?.configured === true
  }, [snapshot.credentials, snapshot.piAiProviders])

  const selectPreset = useCallback((next: OfficialModelPreset) => {
    setSelectedId(next.id)
    setKeyText('')
    setDiscovered([])
    setNotice(null)
    const route = effectiveRouteFor(next, customName)
    const saved = snapshot.piAiProviders[route]
    const nextUrl = saved?.baseURL || next.baseURL || ''
    const nextApi = (saved?.api as ModelProtocol | undefined) || next.api
    setBaseURL(nextUrl)
    setProtocol(nextApi)
    setShowEndpoint(next.kind === 'custom-user')
    const catGroup = snapshot.catalogGroups.find(g => g.id === route)
    const savedModels = saved?.models?.map(m => m.id).filter((id): id is string => typeof id === 'string' && id.length > 0) ?? []
    const catModels = catGroup?.models.map(m => m.id).filter(Boolean) ?? []
    const firstModel = (snapshot.defaultSel?.provider === route && snapshot.defaultSel.model)
      || next.models[0]
      || savedModels[0]
      || catModels[0]
      || ''
    setModelId(firstModel)
  }, [customName, snapshot.catalogGroups, snapshot.defaultSel, snapshot.piAiProviders])

  const readyGroups = useMemo(() => {
    const out: { provider: string; name: string; models: ModelProviderGroup['models'] }[] = []
    for (const g of snapshot.catalogGroups) {
      if (g.models.length === 0) continue
      const matched = orderedPresets.find(p => p.route === g.id)
      out.push({
        provider: g.id,
        name: matched ? t(presetShortKey(matched.id)) : (g.name || g.id),
        models: g.models,
      })
    }
    return out
  }, [orderedPresets, snapshot.catalogGroups, t])

  const applyActiveSelection = useCallback(async (provider: string, targetModel: string) => {
    const seq = ++selectionSeqRef.current
    let res: ActivateDefaultModelResult
    try {
      res = await operations.activateDefaultModel(provider, targetModel)
    } catch (error) {
      const message = errorText(error) || t('qf.noModelsErr')
      if (seq === selectionSeqRef.current) setNotice({ kind: 'err', text: t('qf.switchFailed', { error: message }) })
      return { ok: false as const, message }
    }
    if (seq !== selectionSeqRef.current) return { ok: false as const, message: '' }
    if (!res.ok) {
      const message = res.message || t('qf.noModelsErr')
      setNotice({ kind: 'err', text: t('qf.switchFailed', { error: message }) })
      return { ok: false as const, message }
    }
    await loadState()
    if (res.warning !== undefined) {
      setNotice({ kind: 'ok', text: t('qf.switchPartial', { error: res.warning }) })
      return { ok: false as const, message: res.warning }
    }
    return { ok: true as const, model: res.model }
  }, [loadState, operations, t])

  const handleSmartPaste = async () => {
    setNotice(null)
    try {
      const raw = await navigator.clipboard.readText()
      const parsed = parseClipboardPayload(raw)
      if (!parsed) {
        setNotice({ kind: 'err', text: t('qf.smartPasteEmpty') })
        return
      }
      let pastedNotice = t('qf.smartPasteOkKey')
      if (parsed.baseURL) {
        const hit = matchPresetForBaseURL(parsed.baseURL, orderedPresets)
        if (hit !== undefined) {
          const nextApi = (parsed.api as ModelProtocol | undefined) || hit.api
          setSelectedId(hit.id)
          setProtocol(nextApi)
          setBaseURL(normalizeBaseUrl(parsed.baseURL, nextApi))
          if (parsed.model) setModelId(parsed.model)
          else if (hit.models[0]) setModelId(hit.models[0])
          pastedNotice = t('qf.smartPasteOkUrl')
        } else {
          const nextApi = (parsed.api as ModelProtocol | undefined) || 'openai-completions'
          setSelectedId('custom-relay')
          setGroup('popular')
          if (parsed.name) setCustomName(parsed.name)
          setProtocol(nextApi)
          setBaseURL(normalizeBaseUrl(parsed.baseURL, nextApi))
          setShowEndpoint(true)
          if (parsed.model) setModelId(parsed.model)
          const host = safeHost(parsed.baseURL)
          pastedNotice = host !== undefined
            ? t('qf.smartPasteOkCustom', { host })
            : t('qf.smartPasteOkUrl')
        }
      }
      if (parsed.apiKey) setKeyText(parsed.apiKey.trim())
      setNotice({ kind: 'ok', text: pastedNotice })
    } catch (error) {
      // A clipboard permission denial is reported through the localized notice; the rejection value is not displayed.
      void error
      setNotice({ kind: 'err', text: t('qf.smartPasteReadErr') })
    }
  }

  const handleProbeModels = async () => {
    setProbing(true)
    setNotice(null)
    try {
      const targetRoute = effectiveRouteFor(preset, customName)
      const normUrl = normalizeBaseUrl(baseURL || preset.baseURL, protocol)
      const res = await operations.discoverModels('llm-pi-ai', {
        provider: targetRoute,
        ...(normUrl ? { baseURL: normUrl } : {}),
        api: protocol,
        ...(keyText.trim() ? { apiKey: keyText.trim() } : {}),
      })
      if (!res.ok) {
        setNotice({ kind: 'err', text: t('qf.probeFailed', { error: res.message }) })
        return
      }
      setDiscovered(res.models)
      const firstDiscovered = res.models[0]
      if (firstDiscovered !== undefined && (!modelId || !res.models.includes(modelId))) {
        setModelId(firstDiscovered)
      }
      setNotice({ kind: 'ok', text: t('qf.probeOk', { count: res.models.length }) })
    } catch (error) {
      setNotice({ kind: 'err', text: t('qf.probeError', { error: errorText(error) }) })
    } finally {
      setProbing(false)
    }
  }

  const handleSave = async () => {
    setBusy(true)
    setNotice(null)
    try {
      const targetRoute = effectiveRouteFor(preset, customName)
      const targetName = preset.kind === 'custom-user'
        ? (customName.trim() || t('qf.customFallbackName'))
        : t(presetNameKey(preset.id))
      const keyVal = keyText.trim()
      const alreadyHasKey = isRouteReady(targetRoute)
      if (!keyVal && !alreadyHasKey) {
        setNotice({ kind: 'err', text: t('qf.missingKeyErr', { name: targetName }) })
        return
      }

      const keyRef = deriveKeyRef(targetRoute)
      const normUrl = normalizeBaseUrl(baseURL || preset.baseURL, protocol)
      const existing = snapshot.piAiProviders[targetRoute]
      let profile: Record<string, JsonValue>
      if (preset.kind === 'catalog' && (!normUrl || normUrl === preset.baseURL) && !modelId.trim() && preset.models.length === 0) {
        profile = {
          ...(existing as Record<string, JsonValue> | undefined),
          apiKeyEnv: keyRef,
        }
      } else {
        if (!normUrl) {
          setNotice({ kind: 'err', text: t('qf.missingUrlErr') })
          return
        }
        const existingModelIds = existing?.models
          ?.map(m => m.id)
          .filter((id): id is string => typeof id === 'string' && id.length > 0) ?? []
        const mergedIds = [...new Set([
          ...(modelId.trim() ? [modelId.trim()] : []),
          ...preset.models,
          ...discovered.slice(0, 12),
          ...existingModelIds,
        ])]
        if (mergedIds.length === 0) {
          setNotice({ kind: 'err', text: t('qf.missingModelsListErr') })
          return
        }
        profile = {
          ...(existing as Record<string, JsonValue> | undefined),
          displayName: targetName,
          apiKeyEnv: keyRef,
          api: protocol,
          baseURL: normUrl,
          defaultInput: ['text', 'image'],
          models: mergedIds.map(id => ({ id, name: id })),
        }
      }

      const saved = await operations.savePiAiProfile(targetRoute, profile, keyRef, keyVal || undefined)
      if (!saved.ok) {
        setNotice({ kind: 'err', text: saved.message })
        return
      }

      setKeyText('')
      if (activateNow) {
        const sw = await applyActiveSelection(targetRoute, modelId.trim())
        if (sw.ok) {
          setNotice({ kind: 'ok', text: t('qf.savedAndActivated', { name: targetName, model: sw.model }) })
        } else {
          await loadState()
          setNotice({ kind: 'ok', text: t('qf.savedWithNotice', { name: targetName, notice: sw.message }) })
        }
      } else {
        await loadState()
        setNotice({ kind: 'ok', text: t('qf.savedOnly', { name: targetName }) })
      }
    } finally {
      setBusy(false)
    }
  }

  const visiblePresets = useMemo(() => {
    if (group === 'popular') return orderedPresets.filter(p => p.popular)
    if (group === 'cn') return orderedPresets.filter(p => p.group === 'cn' || p.id === 'custom-relay')
    return orderedPresets.filter(p => p.group === 'global' || p.id === 'custom-relay')
  }, [orderedPresets, group])

  const candidateModels = useMemo(() => {
    const route = effectiveRouteFor(preset, customName)
    const saved = snapshot.piAiProviders[route]
    const savedIds = saved?.models?.map(m => m.id).filter((id): id is string => typeof id === 'string' && id.length > 0) ?? []
    const catGroup = snapshot.catalogGroups.find(g => g.id === route)
    const catIds = catGroup?.models.slice(0, 6).map(m => m.id).filter(Boolean) ?? []
    return [...new Set([...discovered.slice(0, 8), ...preset.models, ...savedIds, ...catIds])]
  }, [customName, discovered, preset, snapshot.catalogGroups, snapshot.piAiProviders])

  const activeProvider = snapshot.defaultSel?.provider ?? ''
  const activeModel = snapshot.defaultSel?.model ?? ''
  const activeGroup = readyGroups.find(g => g.provider === activeProvider)
  const currentEffectiveRoute = effectiveRouteFor(preset, customName)
  const currentPresetReady = isRouteReady(currentEffectiveRoute)

  return (
    <div ref={rootRef} className="jqf-root" data-urjarvis-quickfill="1">
      <div className="jqf-privacy-bar" data-urjarvis-privacy-note="1">
        <svg
          width={15}
          height={15}
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth={1.7}
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
          style={{ flex: 'none', marginTop: 2, color: 'var(--dsw-alias-state-success-primary, #2a9d4b)' }}
        >
          <rect x="4" y="11" width="16" height="10" rx="2" />
          <path d="M8 11V7a4 4 0 0 1 8 0v4" />
        </svg>
        <span>
          <strong style={{ color: 'var(--dsw-alias-label-primary)', fontWeight: 600 }}>{t('qf.privacyTitle')}</strong>
          {t('qf.privacyBody', { product: productName })}
        </span>
      </div>

      {readyGroups.length > 0 && (
        <div className="jqf-active-bar" data-urjarvis-active-bar="1">
          <div style={{ display: 'flex', alignItems: 'center', gap: 7, flexWrap: 'wrap', minWidth: 0 }}>
            <span className="jqf-dot" style={{ background: activeGroup ? '#2a9d4b' : '#c98a00' }} />
            <span style={{ fontSize: 12, color: 'var(--dsw-alias-label-secondary)' }}>{t('qf.currentDefault')}</span>
            <strong style={{ fontSize: 13, fontWeight: 600 }}>
              {activeGroup ? activeGroup.name : (activeProvider || t('qf.unselected'))}
            </strong>
            {activeGroup && activeGroup.models.length > 0 && (
              <select
                className="jqf-select"
                style={{ width: 'auto', maxWidth: 230, height: 26, fontSize: 12, padding: '0 8px' }}
                value={activeModel || (activeGroup.models[0]?.id ?? '')}
                onChange={(e) => { void applyActiveSelection(activeGroup.provider, e.target.value) }}
              >
                {activeGroup.models.map(m => (
                  <option key={m.id} value={m.id}>{m.name || m.id}</option>
                ))}
              </select>
            )}
          </div>
          <div className="jqf-switch-pills">
            {readyGroups.map((g) => {
              const isAct = g.provider === activeProvider
              return (
                <button
                  key={g.provider}
                  type="button"
                  className="jqf-switch-pill"
                  data-active={isAct ? 'true' : 'false'}
                  title={isAct ? t('qf.activeBadge') : t('qf.switchTooltip', { name: g.name })}
                  onClick={() => {
                    if (!isAct && g.models[0]) void applyActiveSelection(g.provider, g.models[0].id)
                  }}
                >
                  <span className="jqf-dot" style={{ background: '#2a9d4b' }} />
                  {g.name}
                  {isAct && <span style={{ fontSize: 11, color: 'var(--jvs-accent, #f97316)' }}>{t('qf.activeBadge')}</span>}
                </button>
              )
            })}
          </div>
        </div>
      )}

      <div className="jqf-card">
        <div className="jqf-toolbar">
          <div className="jqf-tabs" role="tablist">
            {tabOrder.map(tabId => (
              <button
                key={tabId}
                type="button"
                role="tab"
                aria-selected={group === tabId}
                className="jqf-tab"
                data-selected={group === tabId ? 'true' : 'false'}
                onClick={() => { setGroup(tabId) }}
              >
                {t(`qf.tab.${tabId}`)}
              </button>
            ))}
          </div>
          <button
            type="button"
            className="jqf-btn"
            style={{ height: 28, fontSize: 12 }}
            onClick={() => { void handleSmartPaste() }}
            title={t('qf.smartPasteTitle')}
          >
            {t('qf.smartPaste')}
          </button>
        </div>

        <div className="jqf-grid">
          {visiblePresets.map((p) => {
            const ready = isRouteReady(p.route)
            const isActive = activeProvider === p.route && ready
            const isSel = preset.id === p.id
            return (
              <button
                key={p.id}
                type="button"
                className="jqf-preset"
                data-selected={isSel ? 'true' : 'false'}
                data-preset-id={p.id}
                onClick={() => { selectPreset(p) }}
              >
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 4, width: '100%' }}>
                  <span style={{ fontSize: 12.5, fontWeight: 600, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                    {t(presetShortKey(p.id))}
                  </span>
                  {isActive
                    ? (
                      <span
                        style={{
                          fontSize: 10, padding: '0 4px', borderRadius: 4,
                          background: 'var(--jvs-accent-soft, rgba(249,115,22,0.16))',
                          color: 'var(--jvs-accent, #f97316)', fontWeight: 600, flex: 'none',
                        }}
                      >
                        {t('qf.defaultBadge')}
                      </span>
                    )
                    : ready
                      ? <span className="jqf-dot" title={t('qf.configuredBadge')} style={{ background: '#2a9d4b' }} />
                      : null}
                </div>
                <span style={{ fontSize: 11, color: 'var(--dsw-alias-label-tertiary)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', width: '100%' }}>
                  {t(presetSubKey(p.id))}
                </span>
              </button>
            )
          })}
        </div>

        <div className="jqf-form">
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <span style={{ fontSize: 13.5, fontWeight: 600 }}>{t(presetNameKey(preset.id))}</span>
              <span
                style={{
                  fontSize: 11, padding: '1px 7px', borderRadius: 999,
                  border: '0.5px solid var(--dsw-alias-border-l2)', color: 'var(--dsw-alias-label-secondary)',
                }}
              >
                {t((PROTOCOL_OPTIONS.find(x => x.id === protocol) ?? PROTOCOL_OPTIONS[0])?.shortKey ?? 'qf.protocol.openaiCompletions.short')}
              </span>
              {currentPresetReady && (
                <span style={{ fontSize: 11, color: '#2a9d4b' }}>{t('qf.keyConfiguredInline')}</span>
              )}
            </div>
            {preset.keyUrl && (
              <a
                href={preset.keyUrl}
                target="_blank"
                rel="noopener noreferrer"
                style={{ fontSize: 12, color: 'var(--jvs-accent, #f97316)', textDecoration: 'none', fontWeight: 500 }}
              >
                {t('qf.getApiKey')}
              </a>
            )}
          </div>

          {preset.kind === 'custom-user' && (
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
              <input
                className="jqf-input"
                type="text"
                placeholder={t('qf.customNamePlaceholder')}
                value={customName}
                onChange={(e) => { setCustomName(e.target.value) }}
              />
              <select
                className="jqf-select"
                value={protocol}
                onChange={(e) => { setProtocol(e.target.value as ModelProtocol) }}
              >
                {PROTOCOL_OPTIONS.map(pt => (
                  <option key={pt.id} value={pt.id}>{t(pt.labelKey)}</option>
                ))}
              </select>
            </div>
          )}

          {preset.altEndpoints && preset.altEndpoints.length > 0 && (
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
              <span style={{ fontSize: 11.5, color: 'var(--dsw-alias-label-secondary)' }}>{t('qf.endpointLabel')}</span>
              {preset.altEndpoints.map(ep => (
                <button
                  key={ep.url}
                  type="button"
                  className="jqf-chip"
                  data-selected={baseURL === ep.url ? 'true' : 'false'}
                  onClick={() => { setBaseURL(ep.url) }}
                >
                  {t(ep.labelKey)}
                </button>
              ))}
            </div>
          )}

          <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
            <input
              className="jqf-input"
              type={showKey ? 'text' : 'password'}
              autoComplete="off"
              spellCheck={false}
              data-urjarvis-quickfill-key="1"
              placeholder={currentPresetReady
                ? t('qf.keyPlaceholderConfigured')
                : t('qf.keyPlaceholderNew', { name: t(presetShortKey(preset.id)) })}
              value={keyText}
              onChange={(e) => { setKeyText(e.target.value) }}
            />
            <button
              type="button"
              className="jqf-btn"
              onClick={() => { setShowKey(v => !v) }}
            >
              {showKey ? t('qf.hide') : t('qf.show')}
            </button>
            <button
              type="button"
              className="jqf-btn jqf-btn-primary"
              disabled={busy}
              data-urjarvis-quickfill-save="1"
              onClick={() => { void handleSave() }}
            >
              {busy
                ? t('qf.saving')
                : (!keyText.trim() && currentPresetReady && activateNow ? t('qf.setDefault') : t('qf.saveAndEnable'))}
            </button>
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 5, flexWrap: 'wrap' }}>
                <span style={{ fontSize: 11.5, color: 'var(--dsw-alias-label-secondary)' }}>{t('qf.defaultModelLabel')}</span>
                {candidateModels.length > 0
                  ? candidateModels.slice(0, 4).map(m => (
                    <button
                      key={m}
                      type="button"
                      className="jqf-chip"
                      data-selected={modelId === m ? 'true' : 'false'}
                      onClick={() => { setModelId(m) }}
                    >
                      {m}
                    </button>
                  ))
                  : <span style={{ fontSize: 11.5, color: 'var(--dsw-alias-label-tertiary)' }}>{t('qf.catalogAutoLoad')}</span>}
              </div>
              <button
                type="button"
                className="jqf-btn"
                style={{ height: 24, padding: '0 8px', fontSize: 11 }}
                disabled={probing || (!keyText.trim() && !currentPresetReady)}
                onClick={() => { void handleProbeModels() }}
              >
                {probing ? t('qf.probingModels') : t('qf.probeModels')}
              </button>
            </div>
            {preset.hasEndpointHint && (
              <div style={{ fontSize: 11, color: 'var(--dsw-alias-label-tertiary)' }}>{t('qf.volcengineHint')}</div>
            )}
            {(preset.kind !== 'catalog' || Boolean(modelId)) && (
              <input
                className="jqf-input"
                style={{ height: 29, fontSize: 12 }}
                type="text"
                placeholder={t('qf.modelPlaceholder')}
                value={modelId}
                onChange={(e) => { setModelId(e.target.value) }}
              />
            )}
          </div>

          {(showEndpoint || preset.kind === 'custom-user') && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <input
                className="jqf-input"
                style={{ height: 30, fontSize: 12 }}
                type="url"
                placeholder={protocol === 'anthropic-messages'
                  ? t('qf.baseUrlPlaceholderAnthropic')
                  : t('qf.baseUrlPlaceholderOpenai')}
                value={baseURL}
                onChange={(e) => { setBaseURL(e.target.value) }}
              />
            </div>
          )}

          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap', fontSize: 11.5, color: 'var(--dsw-alias-label-tertiary)' }}>
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: 5, cursor: 'pointer', color: 'var(--dsw-alias-label-secondary)' }}>
              <input
                type="checkbox"
                checked={activateNow}
                onChange={(e) => { setActivateNow(e.target.checked) }}
              />
              {t('qf.activateNow')}
            </label>
            {!showEndpoint && preset.kind !== 'custom-user' && (
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                <span>{baseURL || preset.baseURL}</span>
                <button
                  type="button"
                  style={{ border: 'none', background: 'none', color: 'var(--dsw-alias-label-secondary)', fontSize: 11.5, cursor: 'pointer', padding: 0, textDecoration: 'underline' }}
                  onClick={() => { setShowEndpoint(true) }}
                >
                  {t('qf.changeEndpoint')}
                </button>
              </span>
            )}
          </div>

          {notice && (
            <div
              role="status"
              style={{
                fontSize: 12,
                lineHeight: '18px',
                padding: '7px 10px',
                borderRadius: 7,
                background: notice.kind === 'ok' ? 'rgba(42, 157, 75, 0.14)' : 'rgba(217, 48, 37, 0.14)',
                color: notice.kind === 'ok'
                  ? 'var(--dsw-alias-state-success-primary, #3ec464)'
                  : 'var(--dsw-alias-state-error-primary, #ff6b6b)',
              }}
            >
              {notice.text}
            </div>
          )}
        </div>
      </div>
    </div>
  )
}

/**
 * Mount the Quick-Fill panel into `settings.models.footer` once the Remote services and slot are ready.
 * Uses a child `ctx.inject` fiber so root plugin activation stays non-blocking.
 */
export function mountModelQuickFill(ctx: ClientContext): void {
  ctx.inject(
    ['slots', 'locale', 'remote', 'remote.credentials', 'remote.llm', 'remote.models', 'remote.settings', 'remote.session'],
    (sub) => {
      if (typeof document !== 'undefined') {
        sub.effect(() => injectQuickFillStyles(document), 'ui-brand-jarvis: quick-fill styles')
      }
      const operations = createQuickFillOperations(sub)
      sub.slots.inject('settings.models.footer', () =>
        sub.slots.register({
          name: 'settings.models.footer',
          id: 'urjarvis-model-quick-fill',
          order: -10,
          locale: BRAND_LOCALE_NS,
          inject: (): ModelQuickFillInjected => ({
            hooks: { locale: sub.locale },
            operations,
          }),
        }, ModelQuickFillPanel))
    },
  )
}
