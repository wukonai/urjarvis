/**
 * The Other computers page in Settings. The first card is this computer as a worker: the switch that accepts tasks,
 * which only the user turns on, the pairing code another computer pastes, and the computers that can send tasks here.
 * The second card lists the computers this one sends tasks to, with a check and a remove button each, and the form
 * that pairs with another computer from its code.
 */
import { useEffect, useId, useState, type SyntheticEvent } from 'react'
import clsx from 'clsx'
import { Button, IconLoadingOutlineRegular, Input, SegmentedControl, Switch, useClipboardCopy } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { InjectFace, PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { ObservableSnapshot } from '@deepseek-ai/dsh-client-store'
import type {
  MachineCheck, MachineId, MachineView, PairingCode, RemoteApprovalDecision, RemoteApprovalView,
  RemotePermissionMode, WorkerView,
} from '../types.ts'
import type { RemoteWorkersKey } from './locales.ts'
import type { RemoteWorkersOperations, RemoteWorkersSnapshot } from './store.ts'
import css from './RemoteWorkersSection.module.css'

/** Registrant-private face of the page. */
export type RemoteWorkersSectionInjected = {
  operations: RemoteWorkersOperations
  /** Active locale id, for dates and times. */
  locale: () => string
  hooks: { remoteWorkers: ObservableSnapshot<RemoteWorkersSnapshot> }
}

/** Page props: the page copy and the injected face. */
export type RemoteWorkersSectionProps = PropsLocale<'urjarvis.remoteWorkers'> & InjectFace<RemoteWorkersSectionInjected>

type Translate = RemoteWorkersSectionProps['t']

/**
 * The pairing code another computer pastes, with its copy button and expiry.
 * @param props - the code, the locale, and copy.
 * @returns the code block.
 */
function CodeBlock({ code, locale, t }: { code: PairingCode; locale: string; t: Translate }) {
  const { copied, onCopy } = useClipboardCopy(code.code)
  const time = new Intl.DateTimeFormat(locale, { timeStyle: 'short' }).format(code.expiresAt)
  return (
    <div className={clsx(css.codeBlock)}>
      <code className={clsx(css.code)}>{code.code}</code>
      <div className={clsx(css.row)}>
        <span className={clsx(css.secondary)}>{t('code.expires', { time })}</span>
        <Button variant="outline" className={clsx(css.button)} onClick={onCopy}>{copied ? t('code.copied') : t('code.copy')}</Button>
      </div>
    </div>
  )
}

/**
 * This computer as a worker: the switch, the pairing code, and the computers that can send tasks here.
 * @param props - the worker side, operations, the locale, and copy.
 * @returns the card.
 */
function WorkerCard({ worker, operations, locale, t }: {
  worker: WorkerView
  operations: RemoteWorkersOperations
  locale: string
  t: Translate
}) {
  const hintId = useId()
  const permissionControlId = useId()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<RemoteWorkersKey | undefined>(undefined)
  const [code, setCode] = useState<{ readonly code: PairingCode; readonly paired: number } | undefined>(undefined)
  const paired = worker.coordinators.length
  // A code works once: it goes when a computer pairs with it, when accepting goes off, and when it expires.
  const stale = code !== undefined && (paired > code.paired || !worker.accepting)
  useEffect(() => { if (stale) setCode(undefined) }, [stale])
  useEffect(() => {
    if (code === undefined) return undefined
    const timer = setTimeout(() => { setCode(undefined) }, Math.max(0, code.code.expiresAt - Date.now()))
    return () => { clearTimeout(timer) }
  }, [code])
  const run = async (operation: () => Promise<{ readonly ok: boolean; readonly error?: RemoteWorkersKey }>) => {
    setBusy(true)
    setError(undefined)
    const outcome = await operation()
    setBusy(false)
    if (!outcome.ok) setError(outcome.error)
  }
  const createCode = () => run(async () => {
    const outcome = await operations.createPairingCode()
    if (outcome.ok) setCode({ code: outcome.value, paired })
    return outcome
  })
  const dateFormat = new Intl.DateTimeFormat(locale, { dateStyle: 'medium' })
  const failure: RemoteWorkersKey | undefined = error ?? (worker.failure === null ? undefined : 'error.notListening')
  return (
    <div className={clsx(css.card)}>
      <div className={clsx(css.row)}>
        <div className={clsx(css.copy)}>
          <span className={clsx(css.title)}>{t('accept.title')}</span>
          <span id={hintId} className={clsx(css.secondary)}>{t('accept.hint')}</span>
        </div>
        <Switch
          checked={worker.accepting} disabled={busy} label={t('accept.label')} describedBy={hintId}
          onChange={(next) => { void run(() => operations.setAccepting(next)) }}
        />
      </div>
      {!worker.accepting && <span className={clsx(css.secondary)} role="status">{t('accept.off')}</span>}
      <div className={clsx(css.divider)} />
      <div className={clsx(css.permissionRow)}>
        <div className={clsx(css.copy)}>
          <span className={clsx(css.title)}>{t('permission.title')}</span>
          <span className={clsx(css.secondary)}>{t('permission.hint')}</span>
        </div>
        <SegmentedControl<RemotePermissionMode>
          id={permissionControlId}
          label={t('permission.label')}
          value={worker.permissionMode}
          disabled={busy}
          className={clsx(css.permissionControl)}
          options={[
            { value: 'workspace-write', label: t('permission.workspaceWrite') },
            { value: 'full-access', label: t('permission.fullAccess') },
          ]}
          onChange={(next) => { void run(() => operations.setPermissionMode(next)) }}
        />
      </div>
      {worker.permissionMode === 'full-access' && (
        <span className={clsx(css.warning)} role="note">{t('permission.fullAccessWarn')}</span>
      )}
      {worker.listening !== null && (
        <div className={clsx(css.copy)}>
          <span className={clsx(css.secondary)}>{t('accept.name', { name: worker.name })}</span>
          <span className={clsx(css.secondary)}>{t('accept.addresses', { addresses: worker.listening.addresses.join(', ') })}</span>
        </div>
      )}
      {failure !== undefined && <p className={clsx(css.error)} role="alert">{t(failure)}</p>}
      {worker.listening !== null && (
        <>
          <div className={clsx(css.divider)} />
          <div className={clsx(css.row)}>
            <div className={clsx(css.copy)}>
              <span className={clsx(css.title)}>{t('code.title')}</span>
              <span className={clsx(css.secondary)}>{t('code.hint')}</span>
            </div>
            <Button variant="outline" className={clsx(css.button)} disabled={busy} onClick={() => { void createCode() }}>{t('code.create')}</Button>
          </div>
          {code !== undefined && !stale && <CodeBlock code={code.code} locale={locale} t={t} />}
        </>
      )}
      <div className={clsx(css.divider)} />
      <span className={clsx(css.title)}>{t('senders.title')}</span>
      {worker.coordinators.length === 0
        ? <span className={clsx(css.secondary)}>{t('senders.empty')}</span>
        : (
          <ul className={clsx(css.list)}>
            {worker.coordinators.map(coordinator => (
              <li key={coordinator.id} className={clsx(css.row)}>
                <div className={clsx(css.copy)}>
                  <span>{coordinator.name}</span>
                  <span className={clsx(css.secondary)}>{t('senders.pairedAt', { date: dateFormat.format(coordinator.pairedAt) })}</span>
                </div>
                <Button variant="outline" className={clsx(css.button)} disabled={busy}
                  onClick={() => { void run(() => operations.revokeComputer(coordinator.id)) }}>{t('senders.unpair')}</Button>
              </li>
            ))}
          </ul>
        )}
    </div>
  )
}

/** A check of a paired computer: running, or its outcome. */
type CheckState = 'checking' | MachineCheck

const CHECK_TEXT: Readonly<Record<MachineCheck['kind'], RemoteWorkersKey>> = {
  reachable: 'targets.reachable', unreachable: 'targets.unreachable', refused: 'targets.refused',
}

/**
 * One computer this one sends tasks to, with its check and remove buttons.
 * @param props - the computer, its check, the handlers, and copy.
 * @returns the list row.
 */
function MachineRow({ machine, check, busy, onCheck, onRemove, t }: {
  machine: MachineView
  check: CheckState | undefined
  busy: boolean
  onCheck: () => void
  onRemove: () => void
  t: Translate
}) {
  const reason = check === undefined || check === 'checking' || check.kind === 'reachable' ? undefined : check.reason
  return (
    <li className={clsx(css.row)}>
      <div className={clsx(css.copy)}>
        <span>{machine.name}</span>
        <span className={clsx(css.secondary)}>{machine.address}</span>
        {check !== undefined && (
          <span className={clsx(check !== 'checking' && check.kind !== 'reachable' ? css.error : css.secondary)} role="status" title={reason}>
            {check === 'checking' ? t('targets.checking') : t(CHECK_TEXT[check.kind])}
          </span>
        )}
      </div>
      <div className={clsx(css.actions)}>
        <Button variant="outline" className={clsx(css.button)} disabled={busy || check === 'checking'} onClick={onCheck}>{t('targets.check')}</Button>
        <Button variant="outline" className={clsx(css.button)} disabled={busy} onClick={onRemove}>{t('targets.remove')}</Button>
      </div>
    </li>
  )
}

/**
 * The computers this one sends tasks to, and the form that pairs with another one.
 * @param props - the paired computers (null while unreadable), operations, and copy.
 * @returns the card.
 */
function TargetsCard({ machines, operations, t }: {
  machines: readonly MachineView[] | null
  operations: RemoteWorkersOperations
  t: Translate
}) {
  const codeId = useId()
  const addressId = useId()
  const addressHintId = useId()
  const [code, setCode] = useState('')
  const [address, setAddress] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<RemoteWorkersKey | undefined>(undefined)
  const [done, setDone] = useState<string | undefined>(undefined)
  const [checks, setChecks] = useState<ReadonlyMap<MachineId, CheckState>>(new Map())
  const setCheck = (id: MachineId, state: CheckState) => { setChecks(current => new Map(current).set(id, state)) }
  const pair = async (event: SyntheticEvent) => {
    event.preventDefault()
    setBusy(true)
    setError(undefined)
    setDone(undefined)
    const outcome = await operations.pair(code.trim(), address.trim())
    setBusy(false)
    if (!outcome.ok) {
      setError(outcome.error)
      return
    }
    setCode('')
    setAddress('')
    setDone(outcome.value.name)
  }
  const check = async (id: MachineId) => {
    setCheck(id, 'checking')
    const outcome = await operations.checkMachine(id)
    if (outcome.ok) setCheck(id, outcome.value)
    else {
      setChecks((current) => { const next = new Map(current); next.delete(id); return next })
      setError(outcome.error)
    }
  }
  const remove = async (id: MachineId) => {
    setBusy(true)
    setError(undefined)
    const outcome = await operations.removeMachine(id)
    setBusy(false)
    if (!outcome.ok) setError(outcome.error)
  }
  return (
    <div className={clsx(css.card)}>
      <div className={clsx(css.copy)}>
        <span className={clsx(css.title)}>{t('targets.title')}</span>
        <span className={clsx(css.secondary)}>{t('targets.hint')}</span>
      </div>
      {machines === null
        ? <p className={clsx(css.error)} role="alert">{t('error.storeUnreadable')}</p>
        : machines.length === 0
          ? <span className={clsx(css.secondary)}>{t('targets.empty')}</span>
          : (
            <ul className={clsx(css.list)}>
              {machines.map(machine => (
                <MachineRow
                  key={machine.id} machine={machine} check={checks.get(machine.id)} busy={busy} t={t}
                  onCheck={() => { void check(machine.id) }} onRemove={() => { void remove(machine.id) }}
                />
              ))}
            </ul>
          )}
      <div className={clsx(css.divider)} />
      <form className={clsx(css.form)} onSubmit={(event) => { void pair(event) }}>
        <span className={clsx(css.title)}>{t('pair.title')}</span>
        <div className={clsx(css.field)}>
          <label htmlFor={codeId}>{t('pair.code')}</label>
          <Input
            id={codeId} className={clsx(css.input)} autoComplete="off" spellCheck={false} placeholder={t('pair.codePlaceholder')}
            value={code} onChange={(event) => { setCode(event.target.value) }}
          />
        </div>
        <div className={clsx(css.field)}>
          <label htmlFor={addressId}>{t('pair.address')}</label>
          <Input
            id={addressId} className={clsx(css.input)} autoComplete="off" spellCheck={false} placeholder={t('pair.addressPlaceholder')}
            aria-describedby={addressHintId} value={address} onChange={(event) => { setAddress(event.target.value) }}
          />
          <span id={addressHintId} className={clsx(css.secondary)}>{t('pair.addressHint')}</span>
        </div>
        <div className={clsx(css.row)}>
          <span className={clsx(css.secondary)} role="status">{done === undefined ? '' : t('pair.done', { name: done })}</span>
          <Button type="submit" variant="primary" className={clsx(css.button)} disabled={busy || code.trim() === ''}>{t('pair.submit')}</Button>
        </div>
        {error !== undefined && <p className={clsx(css.error)} role="alert">{t(error)}</p>}
      </form>
    </div>
  )
}

/**
 * Pending approval prompts forwarded from paired worker computers, with one-click Allow / Reject actions.
 */
function ApprovalsCard({ approvals, operations, t }: {
  approvals: readonly RemoteApprovalView[]
  operations: RemoteWorkersOperations
  t: Translate
}) {
  const [decidingId, setDecidingId] = useState<string | null>(null)
  const [error, setError] = useState<RemoteWorkersKey | undefined>(undefined)

  if (approvals.length === 0) return null

  const decide = async (id: string, decision: RemoteApprovalDecision) => {
    setDecidingId(id)
    setError(undefined)
    const outcome = await operations.decideApproval(id, decision)
    setDecidingId(null)
    if (!outcome.ok) setError(outcome.error)
  }

  return (
    <div className={clsx(css.card, css.approvalCard)}>
      <div className={clsx(css.copy)}>
        <span className={clsx(css.title)}>{t('approvals.title')}</span>
        <span className={clsx(css.secondary)}>{t('approvals.hint')}</span>
      </div>
      <ul className={clsx(css.list)}>
        {approvals.map(item => (
          <li key={item.id} className={clsx(css.row)}>
            <div className={clsx(css.copy)}>
              <span>{`${item.machineName} · ${item.taskTitle}`}</span>
              <span className={clsx(css.secondary)}>{t('approvals.tool', { tool: item.toolName })}</span>
              {item.reason !== undefined && item.reason !== '' && (
                <span className={clsx(css.secondary)}>{item.reason}</span>
              )}
            </div>
            <div className={clsx(css.actions)}>
              <Button
                variant="outline"
                className={clsx(css.button)}
                disabled={decidingId === item.id}
                onClick={() => { void decide(item.id, 'reject') }}
              >
                {t('approvals.reject')}
              </Button>
              <Button
                variant="primary"
                className={clsx(css.button)}
                disabled={decidingId === item.id}
                onClick={() => { void decide(item.id, 'allow') }}
              >
                {t('approvals.allow')}
              </Button>
            </div>
          </li>
        ))}
      </ul>
      {error !== undefined && <p className={clsx(css.error)} role="alert">{t(error)}</p>}
    </div>
  )
}

/**
 * Show both sides of this computer.
 * @param props - the Host state, operations, the locale, and copy.
 * @returns the page.
 */
export function RemoteWorkersSection({ useRemoteWorkers, operations, locale, t }: RemoteWorkersSectionProps) {
  const view = useRemoteWorkers(value => value.view)
  if (view === undefined) return (
    <section className={clsx(css.loading)} aria-label={t('nav')} aria-busy="true">
      <IconLoadingOutlineRegular size={16} className={clsx(css.spinner)} />
      <span className={clsx(css.hidden)} role="status">{t('loading')}</span>
    </section>
  )
  return (
    <section className={clsx(css.section)} aria-label={t('nav')}>
      <ApprovalsCard approvals={view.pendingApprovals} operations={operations} t={t} />
      <WorkerCard worker={view.worker} operations={operations} locale={locale()} t={t} />
      <TargetsCard machines={view.machines} operations={operations} t={t} />
    </section>
  )
}
