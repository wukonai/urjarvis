/**
 * Unified Agent Console main sidebar panel:
 * 1. Detected local agents grouped by category (coding / office / custom), plus custom CLI registration & removal.
 * 2. Pending worker questions & tiered permission escalation cards with quick Allow/Deny or custom reply.
 * 3. Running & recent local workers with stop controls.
 * 4. Shared Task DAG board with dependency & write-scope badges and completion actions.
 * 5. Paired remote computers overview.
 */

import clsx from 'clsx'
import { useState } from 'react'
import type { ReactNode, SyntheticEvent } from 'react'
import type { InjectFace, PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { ObservableSnapshot } from '@deepseek-ai/dsh-client-store'
import type { ConsoleAgentCategory, ConsoleAgentView } from '../types.ts'
import type { AgentConsoleKey, NS } from './locales.ts'
import { protocolLabelKey } from './protocol-label.ts'
import type { AgentConsoleOperations, AgentConsoleSnapshot } from './store.ts'
import css from './AgentConsolePage.module.css'

export interface AgentConsolePageInjected {
  readonly hooks: { readonly agentConsole: ObservableSnapshot<AgentConsoleSnapshot> }
  readonly operations: AgentConsoleOperations
}

export type AgentConsolePageProps = PropsLocale<typeof NS> & InjectFace<AgentConsolePageInjected>

const CATEGORIES: readonly ConsoleAgentCategory[] = ['coding', 'office', 'custom']

function categoryTitleKey(category: ConsoleAgentCategory): AgentConsoleKey {
  switch (category) {
    case 'coding': return 'category.coding'
    case 'office': return 'category.office'
    case 'custom': return 'category.custom'
  }
}

function authBadgeKey(authState: ConsoleAgentView['authState']): AgentConsoleKey {
  switch (authState) {
    case 'logged_in': return 'status.loggedIn'
    case 'logged_out': return 'status.loggedOut'
    default: return 'status.unknown'
  }
}

export function AgentConsolePage({ useAgentConsole, operations, t }: AgentConsolePageProps): ReactNode {
  const view = useAgentConsole(snapshot => snapshot.view)
  const [refreshing, setRefreshing] = useState(false)
  const [errorKey, setErrorKey] = useState<AgentConsoleKey | null>(null)

  // Custom CLI form state
  const [customId, setCustomId] = useState('')
  const [customName, setCustomName] = useState('')
  const [customCommand, setCustomCommand] = useState('')
  const [customCategory, setCustomCategory] = useState<ConsoleAgentCategory>('custom')
  const [customProtocol, setCustomProtocol] = useState<'acp' | 'stream-json' | 'pty'>('pty')

  // Per-question reply draft text
  const [replyDrafts, setReplyDrafts] = useState<Record<string, string>>({})

  const handleRefresh = async (): Promise<void> => {
    setRefreshing(true)
    setErrorKey(null)
    const outcome = await operations.refreshAgents()
    setRefreshing(false)
    if (!outcome.ok) setErrorKey(outcome.error)
  }

  const handleAddCustom = async (event: SyntheticEvent): Promise<void> => {
    event.preventDefault()
    const id = customId.trim()
    const name = customName.trim()
    const command = customCommand.trim()
    if (!id || !name || !command) return
    setErrorKey(null)
    const outcome = await operations.upsertCustomAgent({
      id,
      name,
      command,
      category: customCategory,
      protocol: customProtocol,
    })
    if (!outcome.ok) {
      setErrorKey(outcome.error)
      return
    }
    setCustomId('')
    setCustomName('')
    setCustomCommand('')
  }

  const handleRemoveCustom = async (id: string): Promise<void> => {
    setErrorKey(null)
    const outcome = await operations.removeCustomAgent(id)
    if (!outcome.ok) setErrorKey(outcome.error)
  }

  const handleAnswer = async (workerId: string, questionId: string, answer: string): Promise<void> => {
    const trimmed = answer.trim()
    if (!trimmed) return
    setErrorKey(null)
    const outcome = await operations.answerQuestion(workerId, trimmed, questionId)
    if (!outcome.ok) {
      setErrorKey(outcome.error)
      return
    }
    setReplyDrafts(prev => Object.fromEntries(
      Object.entries(prev).filter(([key]) => key !== questionId),
    ))
  }

  const handleCancelWorker = async (workerId: string): Promise<void> => {
    setErrorKey(null)
    const outcome = await operations.cancelWorker(workerId)
    if (!outcome.ok) setErrorKey(outcome.error)
  }

  const handleCompleteTask = async (taskId: string): Promise<void> => {
    setErrorKey(null)
    const outcome = await operations.updateTaskStatus(taskId, 'completed')
    if (!outcome.ok) setErrorKey(outcome.error)
  }

  if (view === undefined) {
    return (
      <div className={clsx(css.page)}>
        <div className={clsx(css.loading)}>{t('loading')}</div>
      </div>
    )
  }

  const customIds = new Set(view.customAgents.map(c => c.id))

  return (
    <div className={clsx(css.page)}>
      <div className={clsx(css.scroll)}>
        <div className={clsx(css.content)}>
          <header className={clsx(css.header)}>
            <div>
              <h1>{t('panel')}</h1>
              <p className={clsx(css.subtitle)}>{t('panel.subtitle')}</p>
            </div>
            <button
              type="button"
              className={clsx(css.button)}
              disabled={refreshing}
              onClick={() => { void handleRefresh() }}
            >
              {refreshing ? t('refreshing') : t('refresh')}
            </button>
          </header>

          {errorKey !== null && (
            <div className={clsx(css.errorBanner)} role="alert">
              {t(errorKey)}
            </div>
          )}

          {/* 1. Pending Questions & Permission Escalations */}
          <section className={clsx(css.card)} aria-label={t('section.questions')}>
            <h2>{t('section.questions')}</h2>
            {view.questions.length === 0 ? (
              <p className={clsx(css.empty)}>{t('section.questions.empty')}</p>
            ) : (
              <div className={clsx(css.list)}>
                {view.questions.map(q => (
                  <div key={q.id} className={clsx(css.questionCard)}>
                    <div className={clsx(css.rowHeader)}>
                      <span className={clsx(css.badge, q.kind === 'permission' ? css.badgeWarn : css.badgeInfo)}>
                        {q.kind === 'permission' ? t('question.permission') : t('question.question')}
                      </span>
                      <strong>{q.workerTitle}</strong>
                    </div>
                    <p className={clsx(css.questionText)}>{q.question}</p>
                    <div className={clsx(css.actions)}>
                      {q.kind === 'permission' && (
                        <>
                          <button
                            type="button"
                            className={clsx(css.buttonPrimary)}
                            onClick={() => { void handleAnswer(q.workerId, q.id, 'allow') }}
                          >
                            {t('question.allow')}
                          </button>
                          <button
                            type="button"
                            className={clsx(css.buttonDanger)}
                            onClick={() => { void handleAnswer(q.workerId, q.id, 'deny') }}
                          >
                            {t('question.deny')}
                          </button>
                        </>
                      )}
                      {q.options?.map(opt => (
                        <button
                          key={opt}
                          type="button"
                          className={clsx(css.button)}
                          onClick={() => { void handleAnswer(q.workerId, q.id, opt) }}
                        >
                          {opt}
                        </button>
                      ))}
                    </div>
                    <div className={clsx(css.replyRow)}>
                      <input
                        type="text"
                        className={clsx(css.input)}
                        aria-label={t('question.replyAria', { title: q.workerTitle })}
                        value={replyDrafts[q.id] ?? ''}
                        placeholder={t('question.replyPlaceholder')}
                        onChange={(e) => {
                          const val = e.target.value
                          setReplyDrafts(prev => ({ ...prev, [q.id]: val }))
                        }}
                        onKeyDown={(e) => {
                          if (e.key !== 'Enter' || e.nativeEvent.isComposing) return
                          e.preventDefault()
                          void handleAnswer(q.workerId, q.id, replyDrafts[q.id] ?? '')
                        }}
                      />
                      <button
                        type="button"
                        className={clsx(css.button)}
                        onClick={() => { void handleAnswer(q.workerId, q.id, replyDrafts[q.id] ?? '') }}
                      >
                        {t('question.send')}
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>

          {/* 2. Detected Local External Agents by Category + Custom CLI Registration */}
          <section className={clsx(css.card)} aria-label={t('section.agents')}>
            <h2>{t('section.agents')}</h2>
            <p className={clsx(css.hint)}>{t('section.agents.hint')}</p>
            {view.agents.length === 0 ? (
              <p className={clsx(css.empty)}>{t('section.agents.empty')}</p>
            ) : (
              CATEGORIES.map((category) => {
                const group = view.agents.filter(a => a.category === category)
                if (group.length === 0) return null
                return (
                  <div key={category} className={clsx(css.categoryGroup)}>
                    <h3>{t(categoryTitleKey(category))}</h3>
                    <div className={clsx(css.list)}>
                      {group.map(agent => (
                        <div key={agent.id} className={clsx(css.itemRow)}>
                          <div className={clsx(css.itemMain)}>
                            <strong>{agent.name}</strong>
                            <span className={clsx(css.meta)}>
                              {t('meta.protocol', { id: agent.id, protocol: t(protocolLabelKey(agent.protocol)) })}
                              {agent.version ? t('meta.version', { version: agent.version }) : ''}
                            </span>
                          </div>
                          <div className={clsx(css.itemRight)}>
                            <span className={clsx(css.badge, agent.available ? css.badgeOk : css.badgeMuted)}>
                              {agent.available ? t('status.ready') : t('status.unavailable')}
                            </span>
                            <span className={clsx(css.badge, css.badgeMuted)}>
                              {t(authBadgeKey(agent.authState))}
                            </span>
                            {customIds.has(agent.id) && (
                              <button
                                type="button"
                                className={clsx(css.buttonDanger)}
                                onClick={() => { void handleRemoveCustom(agent.id) }}
                              >
                                {t('custom.remove')}
                              </button>
                            )}
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )
              })
            )}

            <form className={clsx(css.form)} onSubmit={(e) => { void handleAddCustom(e) }}>
              <h3>{t('custom.title')}</h3>
              <div className={clsx(css.formGrid)}>
                <label className={clsx(css.field)}>
                  <span>{t('custom.id')}</span>
                  <input
                    type="text"
                    className={clsx(css.input)}
                    value={customId}
                    placeholder={t('custom.idPlaceholder')}
                    onChange={(e) => { setCustomId(e.target.value) }}
                    required
                  />
                </label>
                <label className={clsx(css.field)}>
                  <span>{t('custom.name')}</span>
                  <input
                    type="text"
                    className={clsx(css.input)}
                    value={customName}
                    placeholder={t('custom.namePlaceholder')}
                    onChange={(e) => { setCustomName(e.target.value) }}
                    required
                  />
                </label>
                <label className={clsx(css.field)}>
                  <span>{t('custom.command')}</span>
                  <input
                    type="text"
                    className={clsx(css.input)}
                    value={customCommand}
                    placeholder={t('custom.commandPlaceholder')}
                    onChange={(e) => { setCustomCommand(e.target.value) }}
                    required
                  />
                </label>
                <label className={clsx(css.field)}>
                  <span>{t('custom.category')}</span>
                  <select
                    className={clsx(css.select)}
                    value={customCategory}
                    onChange={(e) => { setCustomCategory(e.target.value as ConsoleAgentCategory) }}
                  >
                    <option value="custom">{t('category.custom')}</option>
                    <option value="coding">{t('category.coding')}</option>
                    <option value="office">{t('category.office')}</option>
                  </select>
                </label>
                <label className={clsx(css.field)}>
                  <span>{t('custom.protocol')}</span>
                  <select
                    className={clsx(css.select)}
                    value={customProtocol}
                    onChange={(e) => { setCustomProtocol(e.target.value as 'acp' | 'stream-json' | 'pty') }}
                  >
                    <option value="acp">{t('protocol.acp')}</option>
                    <option value="stream-json">{t('protocol.stream-json')}</option>
                    <option value="pty">{t('protocol.pty')}</option>
                  </select>
                </label>
              </div>
              <button type="submit" className={clsx(css.buttonPrimary)}>
                {t('custom.add')}
              </button>
            </form>
          </section>

          {/* 3. Local Workers */}
          <section className={clsx(css.card)} aria-label={t('section.workers')}>
            <h2>{t('section.workers')}</h2>
            {view.workers.length === 0 ? (
              <p className={clsx(css.empty)}>{t('section.workers.empty')}</p>
            ) : (
              <div className={clsx(css.list)}>
                {view.workers.map(worker => (
                  <div key={worker.id} className={clsx(css.itemRow)}>
                    <div className={clsx(css.itemMain)}>
                      <strong>{worker.title}</strong>
                      <span className={clsx(css.meta)}>
                        {worker.agentId} · {t('worker.turns', { count: worker.turnCount })}
                        {worker.branch ? ` · ${worker.branch}` : ''}
                      </span>
                      <span className={clsx(css.path)}>{worker.cwd}</span>
                    </div>
                    <div className={clsx(css.itemRight)}>
                      <span className={clsx(css.badge, worker.status === 'running' ? css.badgeInfo : css.badgeMuted)}>
                        {worker.status}
                      </span>
                      {(worker.status === 'running' || worker.status === 'waiting_input') && (
                        <button
                          type="button"
                          className={clsx(css.buttonDanger)}
                          onClick={() => { void handleCancelWorker(worker.id) }}
                        >
                          {t('worker.cancel')}
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>

          {/* 4. Shared Task DAG Board */}
          <section className={clsx(css.card)} aria-label={t('section.tasks')}>
            <h2>{t('section.tasks')}</h2>
            {view.tasks.length === 0 ? (
              <p className={clsx(css.empty)}>{t('section.tasks.empty')}</p>
            ) : (
              <div className={clsx(css.list)}>
                {view.tasks.map(task => (
                  <div key={task.id} className={clsx(css.itemRow)}>
                    <div className={clsx(css.itemMain)}>
                      <strong>{task.title}</strong>
                      {task.blockedBy.length > 0 && (
                        <span className={clsx(css.meta)}>
                          {t('task.blockedBy', { deps: task.blockedBy.join(', ') })}
                        </span>
                      )}
                      {task.writeScopes.length > 0 && (
                        <span className={clsx(css.meta)}>
                          {t('task.scopes', { scopes: task.writeScopes.join(', ') })}
                        </span>
                      )}
                    </div>
                    <div className={clsx(css.itemRight)}>
                      {task.ready && task.status === 'pending' && (
                        <span className={clsx(css.badge, css.badgeOk)}>{t('task.ready')}</span>
                      )}
                      <span className={clsx(css.badge, css.badgeMuted)}>{task.status}</span>
                      {task.status !== 'completed' && task.status !== 'cancelled' && (
                        <button
                          type="button"
                          className={clsx(css.button)}
                          onClick={() => { void handleCompleteTask(task.id) }}
                        >
                          {t('task.complete')}
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>

          {/* 5. Paired Remote Computers */}
          <section className={clsx(css.card)} aria-label={t('section.remote')}>
            <h2>{t('section.remote')}</h2>
            {view.remoteMachines.length === 0 ? (
              <p className={clsx(css.empty)}>{t('section.remote.empty')}</p>
            ) : (
              <div className={clsx(css.list)}>
                {view.remoteMachines.map(machine => (
                  <div key={machine.id} className={clsx(css.itemRow)}>
                    <div className={clsx(css.itemMain)}>
                      <strong>{machine.name}</strong>
                      <span className={clsx(css.meta)}>{machine.address}</span>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>
      </div>
    </div>
  )
}
