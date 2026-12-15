/**
 * The Issues page: the open GitHub issues of a Workspace's repository or the open Linear issues of the stored API key,
 * each with a Start action into the picked Workspace and a link to the issue.
 */

import { useEffect, useMemo, useState, type ReactNode } from 'react'
import type { WorkspaceSnapshot } from '@deepseek-ai/dsh-api-workspace-controller/client'
import {
  Button, IconChevronDownOutlineRegular, IconFolderOpenOutlineRegular, IconRefreshOutlineRegular, IconRightUpOutlineRegular,
  IconWarningOutlineRegular, Menu, StateDot, Tag, Tooltip,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { HostObservable, InjectFace, PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { RemoteResult } from '@deepseek-ai/dsh-typert-protocol'
import type { WorkspaceId } from '@deepseek-ai/dsh-workspace/types'
import type { IssueFilter, IssueList, LinearIssueList, LinearOrganization } from '../types.ts'
import { listFailure, needsLinearKey, type FailureCopy, type StartTarget } from './actions.ts'
import { LinearConnect } from './LinearConnect.tsx'
import type { NS } from './locales.ts'
import css from './IssuesPage.module.css'

/** What the page's registration gives it. */
export interface IssuesPageInjected {
  /** The Workspaces the user may pick from. */
  readonly hooks: { readonly workspaces: HostObservable<WorkspaceSnapshot> }
  /** Read a Workspace's GitHub issues. */
  readonly listIssues: (workspaceId: WorkspaceId, filter: IssueFilter, signal: AbortSignal) => Promise<RemoteResult<IssueList>>
  /** Read the Linear issues of the stored API key. */
  readonly listLinear: (filter: IssueFilter, signal: AbortSignal) => Promise<RemoteResult<LinearIssueList>>
  /** Check and store a Linear API key. */
  readonly connectLinear: (apiKey: string, signal: AbortSignal) => Promise<RemoteResult<LinearOrganization>>
  /** Remove the stored Linear API key; settles once the outcome is reported. */
  readonly disconnectLinear: () => Promise<void>
  /** Start a Session on an issue; settles once the outcome is reported. */
  readonly start: (workspaceId: WorkspaceId, target: StartTarget) => Promise<void>
  /** Open a URL outside the app. */
  readonly openLink: (url: string) => void
}

/** Full props of the page. */
export type IssuesPageProps = InjectFace<IssuesPageInjected> & PropsLocale<typeof NS>

/** Where the page reads issues from. */
type Source = 'github' | 'linear'

/** One row of either source. */
interface Row {
  /** Stable key, the `ref` of the task. */
  readonly ref: string
  readonly title: string
  readonly url: string
  readonly labels: readonly string[]
  /** Secondary facts after the labels. */
  readonly details: readonly string[]
  readonly target: StartTarget
}

/** A list as the page shows it. */
interface Shown {
  /** Where the issues live: the repository or the Linear organization. */
  readonly home: { readonly label: string; readonly url: string }
  readonly rows: readonly Row[]
  readonly more: boolean
}

/** A list as the Host returned it. */
type Loaded =
  | { readonly source: 'github'; readonly list: IssueList }
  | { readonly source: 'linear'; readonly list: LinearIssueList }

/** The list as the page last read it, for the source, Workspace, and filter `key` names. */
type ListState =
  | { readonly key: string; readonly status: 'loading'; readonly loaded: Loaded | null }
  | { readonly key: string; readonly status: 'ready'; readonly loaded: Loaded }
  | { readonly key: string; readonly status: 'error'; readonly loaded: Loaded | null; readonly failure: FailureCopy; readonly connect: boolean }

const FILTERS: readonly IssueFilter[] = ['open', 'assigned']
const SOURCES: readonly Source[] = ['github', 'linear']

/**
 * Render the page: the source, the Workspace picker, and the filter above the newest open issues. A list that fails to
 * load keeps the issues it showed with a notice and Retry; a Linear list without a usable API key offers to connect.
 * @param props - the Workspaces, the Remote reads and actions, and copy.
 * @returns the page.
 */
export function IssuesPage(
  { useWorkspaces, listIssues, listLinear, connectLinear, disconnectLinear, start, openLink, t }: IssuesPageProps,
): ReactNode {
  const snapshot = useWorkspaces(current => current)
  const workspaces = useMemo(
    () => [...snapshot.items].sort((left, right) => Date.parse(right.updatedAt) - Date.parse(left.updatedAt)),
    [snapshot.items],
  )
  const [chosen, setChosen] = useState<WorkspaceId | null>(null)
  const workspace = workspaces.find(item => item.workspaceId === chosen) ?? workspaces[0]
  const workspaceId = workspace?.workspaceId
  const [source, setSource] = useState<Source>('github')
  const [filter, setFilter] = useState<IssueFilter>('open')
  const [generation, setGeneration] = useState(0)
  const [list, setList] = useState<ListState>({ key: '', status: 'loading', loaded: null })
  const [starting, setStarting] = useState<string | null>(null)
  const [pickerOpen, setPickerOpen] = useState(false)
  const [disconnecting, setDisconnecting] = useState(false)

  useEffect(() => {
    if (workspaceId === undefined) return undefined
    const controller = new AbortController()
    // A refresh keeps the rows it replaces; another source, Workspace, or filter starts from an empty list.
    const key = source === 'github' ? `github\n${workspaceId}\n${filter}` : `linear\n${filter}`
    setList(previous => ({ key, status: 'loading', loaded: previous.key === key ? previous.loaded : null }))
    const read: Promise<RemoteResult<Loaded>> = source === 'github'
      ? listIssues(workspaceId, filter, controller.signal)
        .then(result => result.ok ? { ok: true, value: { source, list: result.value } } : result)
      : listLinear(filter, controller.signal)
        .then(result => result.ok ? { ok: true, value: { source, list: result.value } } : result)
    void read.then((result) => {
      if (controller.signal.aborted) return
      setList(previous => result.ok
        ? { key, status: 'ready', loaded: result.value }
        : { key, status: 'error', loaded: previous.loaded, failure: listFailure(result.error), connect: source === 'linear' && needsLinearKey(result.error) })
    })
    return () => { controller.abort() }
  }, [source, workspaceId, filter, generation, listIssues, listLinear])

  const retry = (): void => { setGeneration(value => value + 1) }
  const connect = list.status === 'error' && list.connect
  const shown = connect || list.loaded === null ? null : shownOf(list.loaded, t)
  const rows = shown?.rows ?? []

  const startRow = (target: WorkspaceId, row: Row): void => {
    setStarting(row.ref)
    void start(target, row.target).finally(() => { setStarting(null) })
  }

  const disconnect = (): void => {
    setDisconnecting(true)
    void disconnectLinear().finally(() => {
      setDisconnecting(false)
      retry()
    })
  }

  const empty = filter === 'assigned'
    ? source === 'github' ? 'list.emptyAssigned' : 'linear.list.emptyAssigned'
    : source === 'github' ? 'list.empty' : 'linear.list.empty'

  return (
    <div className={css.page}>
      <div className={css.pageScroll}>
        <div className={css.pageContent}>
          <div className={css.pageHeading}>
            <h1>{t('title')}</h1>
            {workspace !== undefined && <div className={css.headingActions}>
              <div className={css.filterTabs} role="group" aria-label={t('source.label')}>
                {SOURCES.map(value => (
                  <button
                    key={value}
                    type="button"
                    className={source === value ? `${css.filterTab} ${css.filterTabActive}` : css.filterTab}
                    aria-pressed={source === value}
                    onClick={() => { setSource(value) }}
                  >
                    {t(`source.${value}`)}
                  </button>
                ))}
              </div>
              <Tooltip label={t('refresh')} side="bottom" portal>
                <Button size="sm" className={css.iconAction} aria-label={t('refresh')} disabled={list.status === 'loading'} onClick={retry}>
                  <IconRefreshOutlineRegular size={14} />
                </Button>
              </Tooltip>
            </div>}
          </div>
          {snapshot.phase === 'ready' && workspace === undefined && <div className={css.empty} role="status">
            <IconFolderOpenOutlineRegular size={24} className={css.emptyGlyph} />
            <p className={css.emptyTitle}>{t('list.noWorkspace')}</p>
          </div>}
          {workspace !== undefined && <>
            <div className={css.filters}>
              <Menu
                open={pickerOpen}
                onClose={() => { setPickerOpen(false) }}
                portal
                autoFocus
                listClassName={css.workspaceMenu}
                selectedId={workspace.workspaceId}
                items={workspaces.map(item => ({
                  id: item.workspaceId,
                  label: <span className={css.workspaceItem}>
                    <span>{item.title}</span>
                    <span className={css.workspacePath}>{item.path}</span>
                  </span>,
                }))}
                onSelect={(id) => {
                  setPickerOpen(false)
                  setChosen(id as WorkspaceId)
                }}
                anchor={<button
                  type="button"
                  className={css.picker}
                  aria-haspopup="menu"
                  aria-expanded={pickerOpen}
                  aria-label={`${t('workspace.label')}: ${workspace.title}`}
                  onClick={() => { setPickerOpen(open => !open) }}
                >
                  <IconFolderOpenOutlineRegular size={14} />
                  <span className={css.pickerTitle}>{workspace.title}</span>
                  <IconChevronDownOutlineRegular size={12} />
                </button>}
              />
              {!connect && <div className={css.filterTabs} role="group" aria-label={t('filter.label')}>
                {FILTERS.map(value => (
                  <button
                    key={value}
                    type="button"
                    className={filter === value ? `${css.filterTab} ${css.filterTabActive}` : css.filterTab}
                    aria-pressed={filter === value}
                    onClick={() => { setFilter(value) }}
                  >
                    {t(`filter.${value}`)}
                  </button>
                ))}
              </div>}
              {shown !== null && <span className={css.home}>
                <a className={css.repository} href={shown.home.url} target="_blank" rel="noopener noreferrer"
                  onClick={(event) => { event.preventDefault(); openLink(shown.home.url) }}>
                  {shown.home.label}
                </a>
                {source === 'linear' && <Button size="sm" disabled={disconnecting} onClick={disconnect}>{t('linear.disconnect')}</Button>}
              </span>}
            </div>
            <div className={css.list}>
              {connect && <LinearConnect
                connect={connectLinear}
                openLink={openLink}
                notice={list.failure.key === 'error.linearUnauthorized' ? list.failure : null}
                onConnected={retry}
                t={t}
              />}
              {list.status === 'error' && !connect && (shown !== null
                ? <div className={css.notice}>
                  <p role="alert">{t(list.failure.key, list.failure.params)}</p>
                  <Button variant="outline" size="sm" onClick={retry}>{t('retry')}</Button>
                </div>
                : <div className={css.empty}>
                  <IconWarningOutlineRegular size={24} className={css.emptyGlyph} />
                  <p role="alert" className={css.emptyTitle}>{t(list.failure.key, list.failure.params)}</p>
                  <Button variant="outline" onClick={retry}>{t('retry')}</Button>
                </div>)}
              {list.status === 'loading' && shown === null && <div className={css.empty} role="status" aria-label={t('list.loading')}>
                <StateDot state="ongoing" />
              </div>}
              {list.status === 'ready' && rows.length === 0 && <div className={css.empty} role="status">
                <p className={css.emptyTitle}>{t(empty)}</p>
              </div>}
              {rows.length > 0 && <ul
                className={css.rows}
                aria-label={t(source === 'github' ? 'list.label' : 'linear.list.label')}
                aria-busy={list.status === 'loading'}
              >
                {rows.map(row => (
                  <li key={row.ref} className={css.row}>
                    <span className={source === 'github' ? css.number : `${css.number} ${css.identifier}`}>{row.ref}</span>
                    <span className={css.rowContent}>
                      <span className={css.rowTitle} title={row.title}>{row.title}</span>
                      <span className={css.rowSummary}>
                        {row.labels.map(label => <Tag key={label} className={css.label}>{label}</Tag>)}
                        {row.details.map(detail => <span key={detail} className={css.metadata}>{detail}</span>)}
                      </span>
                    </span>
                    <span className={css.rowActions}>
                      <Tooltip label={t('row.open')} side="bottom" portal>
                        <Button size="sm" className={css.iconAction} aria-label={t('row.open')} onClick={() => { openLink(row.url) }}>
                          <IconRightUpOutlineRegular size={14} />
                        </Button>
                      </Tooltip>
                      <Button variant="outline" size="sm" className={css.start} disabled={starting !== null}
                        aria-busy={starting === row.ref} onClick={() => { startRow(workspace.workspaceId, row) }}>
                        {starting === row.ref ? <StateDot state="ongoing" /> : t('row.start')}
                      </Button>
                    </span>
                  </li>
                ))}
              </ul>}
              {shown?.more === true && <p className={css.more}>
                {t(source === 'github' ? 'list.more' : 'linear.list.more', { count: String(rows.length) })}
              </p>}
            </div>
          </>}
        </div>
      </div>
    </div>
  )
}

/** The page's copy function. */
type Translate = IssuesPageProps['t']

function shownOf(loaded: Loaded, t: Translate): Shown {
  return loaded.source === 'github' ? githubShown(loaded.list, t) : linearShown(loaded.list, t)
}

function githubShown(list: IssueList, t: Translate): Shown {
  return {
    home: { label: `${list.repository.owner}/${list.repository.name}`, url: list.repository.url },
    rows: list.issues.map(issue => ({
      ref: `#${issue.number}`,
      title: issue.title,
      url: issue.url,
      labels: issue.labels,
      details: issue.author === null ? [] : [t('row.author', { author: issue.author })],
      target: { kind: 'github', number: issue.number },
    })),
    more: list.more,
  }
}

function linearShown(list: LinearIssueList, t: Translate): Shown {
  return {
    home: { label: list.organization.name, url: list.organization.url },
    rows: list.issues.map(issue => ({
      ref: issue.identifier,
      title: issue.title,
      url: issue.url,
      labels: issue.labels,
      details: [...issue.state === '' ? [] : [issue.state], ...issue.assignee === null ? [] : [t('linear.row.assignee', { assignee: issue.assignee })]],
      target: { kind: 'linear', id: issue.id, identifier: issue.identifier },
    })),
    more: list.more,
  }
}
