/** The Issues page's Linear connect form: a password field for a personal API key, checked and stored by the Host. */

import { useEffect, useRef, useState, type ReactNode, type SyntheticEvent } from 'react'
import { Button, Input } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { RemoteResult } from '@deepseek-ai/dsh-typert-protocol'
import type { LinearOrganization } from '../types.ts'
import { listFailure, type FailureCopy } from './actions.ts'
import type { NS } from './locales.ts'
import css from './IssuesPage.module.css'

/** Linear's page where a user creates a personal API key. */
const API_KEY_PAGE = 'https://linear.app/settings/account/security'

/** Props of the form. */
export interface LinearConnectProps extends PropsLocale<typeof NS> {
  /** Check and store a key. */
  readonly connect: (apiKey: string, signal: AbortSignal) => Promise<RemoteResult<LinearOrganization>>
  /** Open a URL outside the app. */
  readonly openLink: (url: string) => void
  /** Why the stored key no longer works, or null when none is stored. */
  readonly notice: FailureCopy | null
  /** Called once a key is stored. */
  readonly onConnected: () => void
}

/**
 * Render the form. The key stays in the field until Linear accepts it; a refusal shows the reason under the field.
 * @param props - the connect action, the link opener, the stored key's failure, and copy.
 * @returns the form.
 */
export function LinearConnect({ connect, openLink, notice, onConnected, t }: LinearConnectProps): ReactNode {
  const [apiKey, setApiKey] = useState('')
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<FailureCopy | null>(null)
  const controller = useRef<AbortController | null>(null)
  useEffect(() => () => { controller.current?.abort() }, [])
  const shownFailure = failure ?? notice

  const submit = (event: SyntheticEvent): void => {
    event.preventDefault()
    const current = controller.current = new AbortController()
    setBusy(true)
    setFailure(null)
    void connect(apiKey, current.signal).then((result) => {
      if (current.signal.aborted) return
      setBusy(false)
      if (result.ok) onConnected()
      else setFailure(listFailure(result.error))
    })
  }

  return (
    <form className={css.connect} onSubmit={submit}>
      <h2 className={css.connectTitle}>{t('linear.connect.title')}</h2>
      <p className={css.connectBody}>{t('linear.connect.body')}</p>
      <div className={css.connectRow}>
        <Input
          className={css.connectField as string}
          type="password"
          autoComplete="off"
          spellCheck={false}
          aria-label={t('linear.connect.field')}
          placeholder={t('linear.connect.field')}
          value={apiKey}
          disabled={busy}
          onChange={(event) => { setApiKey(event.target.value) }}
        />
        <Button type="submit" variant="primary" className={css.connectSubmit} disabled={busy || apiKey.trim() === ''} aria-busy={busy}>
          {t('linear.connect.submit')}
        </Button>
      </div>
      {shownFailure !== null && <p role="alert" className={css.connectError}>{t(shownFailure.key, shownFailure.params)}</p>}
      <a className={css.connectLink} href={API_KEY_PAGE} target="_blank" rel="noopener noreferrer"
        onClick={(event) => { event.preventDefault(); openLink(API_KEY_PAGE) }}>
        {t('linear.connect.create')}
      </a>
    </form>
  )
}
