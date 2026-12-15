/**
 * The review loop's browser registrations: the mounted `urjarvisReviewLoop` namespace, the change request card button
 * that quotes its messages in the Session's input, the changes view button that writes drafts into the Session's empty
 * input, the review notes of the changes view's comment form, lines, and toolbar, and their notices.
 */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-api-remotes/client'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type {} from '@deepseek-ai/dsh-client-ui-layout/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-experimental-client-ui-forge/client'
import type { HostObservable } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { TypertRemoteContribution, TypertRemoteNamespaceMap } from '@deepseek-ai/dsh-typert-protocol'
import type { ReviewNote } from '../types.ts'
import { createNotices, reviewLoopActions } from './actions.ts'
import { CardActions, type CardActionsInjected } from './CardActions.tsx'
import { draftRunner, type DraftInput } from './draft-actions.ts'
import { DraftTools } from './DraftTools.tsx'
import { de, en, es, fr, ja, NS, pt, ru, zh, type ReviewLoopKey } from './locales.ts'
import { noteActions, notesSource, NOTES_SOURCE } from './note-actions.ts'
import { NoteButton } from './NoteButton.tsx'
import { NoteCard } from './NoteCard.tsx'
import { NotesTools } from './NotesTools.tsx'
import { ReviewLoopToast } from './ReviewLoopToast.tsx'

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap {
    /** The review loop's change request card button, changes view draft and notes tools, review notes, and their notices. */
    'urjarvis.review-loop': ReviewLoopKey
  }
}

/** The generated namespace, as this plugin reads it after mounting. */
type MountedReviewLoopRemote = TypertRemoteNamespaceMap['urjarvisReviewLoop']

/** Required services: slots, copy, the Remote carrier and the Sessions' conversations. */
export const inject = ['slots', 'locale', 'remote', 'sessions']

/**
 * Mount the `urjarvisReviewLoop` namespace and register the card button, the draft button, the review notes, and their
 * toast. The notes' annotation source registers once the forge panel provides the changes view's face.
 * @param ctx - client root context.
 * @param contribution - the package's generated Remote contribution.
 * @returns the namespace disposer.
 */
export async function mountReviewLoop(ctx: Context, contribution: TypertRemoteContribution): Promise<() => Promise<void>> {
  const unmount = await ctx.remote.$mount(contribution)
  ctx.effect(() => ctx.locale.register(NS, { zh, en, ja, es, fr, de, ru, pt }), 'urjarvis-review-loop: copy')
  const remote = ctx.get('remote.urjarvisReviewLoop') as MountedReviewLoopRemote | undefined
  if (remote === undefined) throw new Error('urjarvis-review-loop: the mounted urjarvisReviewLoop namespace is not registered')
  const notices = createNotices()
  const run = reviewLoopActions({
    remote: {
      checksMessage: (sessionId, url) => remote.checksMessage(sessionId, url),
      threadsMessage: (sessionId, url) => remote.threadsMessage(sessionId, url),
    },
    quote: (sessionId, text, summary) => {
      const scope = ctx.sessions.scope(sessionId)
      const conversation = scope?.get('conversation')
      if (scope === undefined || conversation === undefined) return false
      const input = conversation.input.for(scope)
      if (!input.insertQuote(text, summary)) return false
      input.focus()
      return true
    },
    notices,
    t: ctx.locale.bind(NS),
  })
  const drafts = draftRunner({
    remote: {
      commitDraft: sessionId => remote.commitDraft(sessionId),
      changeRequestDraft: sessionId => remote.changeRequestDraft(sessionId),
    },
    input: (sessionId): DraftInput | undefined => {
      const scope = ctx.sessions.scope(sessionId)
      const conversation = scope?.get('conversation')
      if (scope === undefined || conversation === undefined) return undefined
      const input = conversation.input.for(scope)
      return {
        ready: () => input.canInsertReferences() && input.state.getSnapshot().draft.trim() === '',
        fill: (text) => {
          input.setDraft(text)
          input.focus()
        },
      }
    },
    copy: async (text) => {
      try {
        await navigator.clipboard.writeText(text)
        return true
      } catch {
        return false // A clipboard the page may not write leaves the draft to the notice that says so.
      }
    },
    notices,
    t: ctx.locale.bind(NS),
  })
  ctx.slots.inject('forge.changes.toolbar', () => ctx.slots.register({
    name: 'forge.changes.toolbar', id: 'urjarvis-review-loop-drafts', order: 100, locale: NS,
    inject: () => ({ run: drafts.run, hooks: drafts.hooks }),
  }, DraftTools))
  const notes = noteActions({
    remote: {
      saveNote: (sessionId, draft) => remote.saveNote(sessionId, draft),
      sendNotes: (sessionId, ids) => remote.sendNotes(sessionId, ids),
      changeNotes: (sessionId, change, ids) => remote.changeNotes(sessionId, change, ids),
    },
    notices,
    t: ctx.locale.bind(NS),
  })
  const source = notesSource(sessionId => ctx.sessions.binding(sessionId)?.session.projections
    .faceOf('urjarvisReviewNotes') as HostObservable<readonly ReviewNote[] | undefined> | undefined)
  ctx.inject(['forgeChanges'], (scope) => {
    scope.effect(() => scope.forgeChanges.registerAnnotations(source), 'urjarvis-review-loop: note annotations')
  })
  ctx.slots.inject('forge.changes.toolbar', () => ctx.slots.register({
    name: 'forge.changes.toolbar', id: 'urjarvis-review-loop-notes', order: 101, locale: NS,
    inject: () => ({ sendOpen: notes.sendOpen, clear: notes.clear }),
  }, NotesTools))
  ctx.slots.inject('forge.diff.comment.actions', () => ctx.slots.register({
    name: 'forge.diff.comment.actions', id: 'urjarvis-review-loop', order: 100, locale: NS, inject: () => ({ save: notes.save }),
  }, NoteButton))
  ctx.slots.inject('forge.diff.line.annotation', () => ctx.slots.register({
    name: 'forge.diff.line.annotation', key: NOTES_SOURCE, locale: NS, inject: () => ({ act: notes.act }),
  }, NoteCard))
  ctx.slots.inject('forge.change-request.card.actions', () => ctx.slots.register({
    name: 'forge.change-request.card.actions', id: 'urjarvis-review-loop', order: 100, locale: NS,
    inject: (): CardActionsInjected => ({ run }),
  }, CardActions))
  ctx.slots.inject('shell.overlay', () => ctx.slots.register({
    name: 'shell.overlay', id: 'urjarvis-review-loop', locale: NS, inject: () => ({ hooks: notices.hooks, dismiss: notices.dismiss }),
  }, ReviewLoopToast))
  return unmount
}
