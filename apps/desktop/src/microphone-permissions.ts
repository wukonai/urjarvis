/** Microphone access belongs to owned primary/floating application frames and the operating system. */
import { systemPreferences, type Session, type WebContents } from 'electron'

function applicationFrame(url: string): boolean {
  try {
    const parsed = new URL(url)
    return parsed.protocol === 'dsh-app:' && parsed.hostname === 'app'
  } catch (_error) { return false /* Invalid frame URLs cannot request microphone access. */ }
}

/**
 * Handle permission requests from owned application windows (main window or floating Friday window).
 * Only audio microphone access from the owned main application frame is considered; every other
 * permission is explicitly denied.
 * @param session - application's browser session.
 * @param primary - current primary window contents, absent while no window is open.
 * @param secondary - optional secondary owned window contents (e.g. Friday floating HUD).
 */
export function installMicrophonePermissions(
  session: Pick<Session, 'setPermissionCheckHandler' | 'setPermissionRequestHandler'>,
  primary: () => WebContents | undefined,
  secondary?: () => WebContents | undefined,
): void {
  const ownsContents = (contents: WebContents | null): boolean =>
    contents != null && (contents === primary() || contents === secondary?.())

  session.setPermissionCheckHandler((contents, permission, origin, details) => {
    if (permission !== 'media') return false
    return ownsContents(contents) && details.isMainFrame
      && applicationFrame(origin) && details.mediaType === 'audio'
      && (process.platform !== 'darwin' || systemPreferences.getMediaAccessStatus('microphone') === 'granted')
  })
  session.setPermissionRequestHandler((contents, permission, callback, details) => {
    if (permission !== 'media') { callback(false); return }
    const allowed = ownsContents(contents) && details.isMainFrame && applicationFrame(details.requestingUrl)
      && 'mediaTypes' in details && details.mediaTypes.length === 1 && details.mediaTypes[0] === 'audio'
    if (!allowed) { callback(false); return }
    if (process.platform !== 'darwin') { callback(true); return }
    void systemPreferences.askForMediaAccess('microphone').then(callback, () => { callback(false) })
  })
}
