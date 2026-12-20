/** Window-owned workspace directory and native file dialogs for the local Desktop renderer. */

import { dialog, ipcMain, type BrowserWindow, type OpenDialogOptions } from 'electron'
import { DESKTOP_IPC, assertDesktopSender } from './ipc.ts'

const MAX_FILTERS = 16
const MAX_TITLE_LENGTH = 120
const MAX_FILTER_NAME_LENGTH = 80
const EXTENSION_PATTERN = /^(?:\*|[a-zA-Z0-9]{1,16})$/

interface PendingDialog {
  readonly key: string
  readonly promise: Promise<unknown>
  readonly settled: Promise<void>
}

function dialogOptionsKey(options: OpenDialogOptions): string {
  return JSON.stringify(options)
}

/**
 * Install an application-lifetime `dialog.showOpenDialog` IPC handler bound to the primary owned window.
 * Concurrent requests with identical options share one dialog; requests with different options are
 * queued and open their own dialog instead of receiving another request's result.
 * @param getWindow - Current local application window; shell pages and subframes cannot open dialogs.
 * @param channel - IPC channel name.
 * @param label - Operation name used in security rejection errors.
 * @param resolveOptions - Build `OpenDialogOptions` from sanitized caller arguments.
 * @param mapResult - Transform selected paths into the IPC return value.
 */
export function installOwnedOpenDialog(
  getWindow: () => BrowserWindow | undefined,
  channel: string,
  label: string,
  resolveOptions: (rawOptions: unknown) => OpenDialogOptions,
  mapResult: (filePaths: string[]) => unknown,
): void {
  const pending = new WeakMap<BrowserWindow, PendingDialog>()
  ipcMain.handle(channel, async (event, rawOptions?: unknown) => {
    const window = getWindow()
    if (window === undefined || window.isDestroyed() || event.sender !== window.webContents
      || event.senderFrame !== window.webContents.mainFrame) {
      throw new Error(`dsh desktop: rejected ${label} from an unowned renderer`)
    }
    assertDesktopSender(event, ['app'])
    const dialogOptions = resolveOptions(rawOptions)
    const key = dialogOptionsKey(dialogOptions)
    const existing = pending.get(window)
    if (existing !== undefined && existing.key === key) return existing.promise
    const open = (): Promise<unknown> => {
      if (window.isDestroyed()) return Promise.resolve(null)
      if (window.isMinimized()) window.restore()
      window.show()
      window.focus()
      return dialog.showOpenDialog(window, dialogOptions).then(
        ({ canceled, filePaths }) => (window.isDestroyed() || canceled ? null : mapResult(filePaths)),
      )
    }
    const previous = existing?.settled
    let release!: () => void
    const settled = new Promise<void>((resolve) => { release = resolve })
    const result = (previous === undefined ? open() : previous.then(open)).finally(() => {
      release()
      if (pending.get(window)?.promise === result) pending.delete(window)
    })
    pending.set(window, { key, promise: result, settled })
    return result
  })
}

/**
 * Install the application-lifetime directory picker IPC handler.
 * @param getWindow - Current local application window; shell pages and subframes cannot open dialogs.
 */
export function installDesktopDirectoryPicker(getWindow: () => BrowserWindow | undefined): void {
  installOwnedOpenDialog(
    getWindow,
    DESKTOP_IPC.directoryPick,
    'directory picker',
    () => ({ properties: ['openDirectory', 'createDirectory'] }),
    filePaths => filePaths[0] ?? null,
  )
}

/**
 * Sanitize untrusted renderer file-picker options into safe Electron `OpenDialogOptions`.
 */
export function sanitizeFilePickOptions(raw: unknown): OpenDialogOptions {
  const record = typeof raw === 'object' && raw !== null ? raw as Record<string, unknown> : {}
  const multiple = record.multiple === true
  const options: OpenDialogOptions = {
    properties: multiple ? ['openFile', 'multiSelections'] : ['openFile'],
  }
  if (typeof record.title === 'string') {
    const title = record.title.trim().slice(0, MAX_TITLE_LENGTH)
    if (title.length > 0) options.title = title
  }
  if (Array.isArray(record.filters)) {
    const filters: { name: string; extensions: string[] }[] = []
    for (const candidate of record.filters.slice(0, MAX_FILTERS)) {
      if (typeof candidate !== 'object' || candidate === null) continue
      const filterObj = candidate as { name?: unknown; extensions?: unknown }
      if (typeof filterObj.name !== 'string' || !Array.isArray(filterObj.extensions)) continue
      const name = filterObj.name.trim().slice(0, MAX_FILTER_NAME_LENGTH)
      if (name.length === 0) continue
      const extensions = filterObj.extensions
        .filter((ext): ext is string => typeof ext === 'string')
        .map(ext => ext.trim().replace(/^\./, ''))
        .filter(ext => EXTENSION_PATTERN.test(ext))
      if (extensions.length > 0) filters.push({ name, extensions })
    }
    if (filters.length > 0) options.filters = filters
  }
  return options
}

/**
 * Install the generic native file picker IPC handler (`__DSH_FILE_PICKER__`).
 * @param getWindow - Current local application window; shell pages and subframes cannot open dialogs.
 */
export function installDesktopFilePicker(getWindow: () => BrowserWindow | undefined): void {
  installOwnedOpenDialog(
    getWindow,
    DESKTOP_IPC.filePick,
    'file picker',
    sanitizeFilePickOptions,
    filePaths => (filePaths.length > 0 ? filePaths : null),
  )
}
