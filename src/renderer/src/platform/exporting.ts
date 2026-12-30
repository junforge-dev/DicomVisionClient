import { viewerRuntime } from './runtime'
import { throwIfAborted } from '../utils/abort'
import { asFileBlob } from './filePayload'
import type { ExportPreference } from '../composables/ui/useUiPreferences'

const WEB_EXPORT_DB_NAME = 'dicomvision-export-storage'
const WEB_EXPORT_STORE = 'handles'
const WEB_EXPORT_DIRECTORY_KEY = 'export-directory'

type WebDirectoryPickerWindow = Window &
  typeof globalThis & {
    showDirectoryPicker?: (options?: { mode?: 'read' | 'readwrite' }) => Promise<FileSystemDirectoryHandle>
  }

type PermissionedFileSystemDirectoryHandle = FileSystemDirectoryHandle & {
  queryPermission: (descriptor?: { mode?: 'read' | 'readwrite' }) => Promise<PermissionState>
  requestPermission: (descriptor?: { mode?: 'read' | 'readwrite' }) => Promise<PermissionState>
}

export interface ExportedFileResult {
  revealFailed?: boolean
  directoryPath?: string | null
  filePath?: string | null
  locationDescription: string | null
  mode: 'filesystem' | 'download'
}

export interface SaveFilePreference {
  locationMode: 'default' | 'custom'
  desktopDirectory?: string | null
  webDirectoryName?: string | null
}

function supportsWebDirectoryPicker(): boolean {
  return typeof window !== 'undefined' && typeof (window as WebDirectoryPickerWindow).showDirectoryPicker === 'function'
}

function openExportDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = window.indexedDB.open(WEB_EXPORT_DB_NAME, 1)
    request.onupgradeneeded = () => {
      const database = request.result
      if (!database.objectStoreNames.contains(WEB_EXPORT_STORE)) {
        database.createObjectStore(WEB_EXPORT_STORE)
      }
    }
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error ?? new Error('Failed to open export storage.'))
  })
}

async function readStoredWebExportDirectory(): Promise<FileSystemDirectoryHandle | null> {
  if (typeof window === 'undefined' || !window.indexedDB || !supportsWebDirectoryPicker()) {
    return null
  }

  const database = await openExportDatabase()
  return await new Promise((resolve, reject) => {
    const transaction = database.transaction(WEB_EXPORT_STORE, 'readonly')
    const store = transaction.objectStore(WEB_EXPORT_STORE)
    const request = store.get(WEB_EXPORT_DIRECTORY_KEY)
    request.onsuccess = () => {
      resolve((request.result as FileSystemDirectoryHandle | undefined) ?? null)
      database.close()
    }
    request.onerror = () => {
      reject(request.error ?? new Error('Failed to read export directory handle.'))
      database.close()
    }
  })
}

async function writeStoredWebExportDirectory(handle: FileSystemDirectoryHandle): Promise<void> {
  const database = await openExportDatabase()
  await new Promise<void>((resolve, reject) => {
    const transaction = database.transaction(WEB_EXPORT_STORE, 'readwrite')
    transaction.objectStore(WEB_EXPORT_STORE).put(handle, WEB_EXPORT_DIRECTORY_KEY)
    transaction.oncomplete = () => {
      database.close()
      resolve()
    }
    transaction.onerror = () => {
      database.close()
      reject(transaction.error ?? new Error('Failed to store export directory handle.'))
    }
  })
}

export async function captureExportDirectory(preference: SaveFilePreference): Promise<FileSystemDirectoryHandle | null> {
  return preference.locationMode === 'custom' && viewerRuntime.platform !== 'desktop'
    ? readStoredWebExportDirectory()
    : null
}

export async function clearStoredWebExportDirectory(): Promise<void> {
  if (typeof window === 'undefined' || !window.indexedDB) {
    return
  }

  const database = await openExportDatabase()
  await new Promise<void>((resolve, reject) => {
    const transaction = database.transaction(WEB_EXPORT_STORE, 'readwrite')
    transaction.objectStore(WEB_EXPORT_STORE).delete(WEB_EXPORT_DIRECTORY_KEY)
    transaction.oncomplete = () => {
      database.close()
      resolve()
    }
    transaction.onerror = () => {
      database.close()
      reject(transaction.error ?? new Error('Failed to clear export directory handle.'))
    }
  })
}

export function canChooseCustomExportDirectory(): boolean {
  return Boolean(window.viewerApi?.chooseExportDirectory || window.viewerApi?.chooseFolder) || viewerRuntime.platform === 'desktop' || supportsWebDirectoryPicker()
}

export async function getDefaultExportLocationLabel(): Promise<string> {
  if (window.viewerApi?.getDefaultExportDirectory) {
    return await window.viewerApi.getDefaultExportDirectory()
  }

  return 'Browser default downloads'
}

export async function chooseCustomExportDirectory(): Promise<{ desktopDirectory?: string | null; webDirectoryName?: string | null } | null> {
  if (window.viewerApi?.chooseExportDirectory || window.viewerApi?.chooseFolder) {
    const selectedDirectory = window.viewerApi.chooseExportDirectory
      ? await window.viewerApi.chooseExportDirectory()
      : await window.viewerApi.chooseFolder?.()
    const directory = Array.isArray(selectedDirectory) ? selectedDirectory[0] : selectedDirectory
    return directory ? { desktopDirectory: directory } : null
  }

  if (!supportsWebDirectoryPicker()) {
    return null
  }

  const handle = await (window as WebDirectoryPickerWindow).showDirectoryPicker?.({ mode: 'readwrite' })
  if (!handle) {
    return null
  }
  await writeStoredWebExportDirectory(handle)
  return { webDirectoryName: handle.name }
}

function triggerBrowserDownload(fileName: string, data: Blob | Uint8Array, mimeType: string): void {
  const blob = asFileBlob(data, mimeType)
  const objectUrl = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = objectUrl
  anchor.download = fileName
  anchor.click()
  window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1000)
}

async function ensureWebExportDirectoryPermission(handle: FileSystemDirectoryHandle, signal?: AbortSignal): Promise<boolean> {
  const permissionedHandle = handle as PermissionedFileSystemDirectoryHandle
  const currentPermission = await permissionedHandle.queryPermission({ mode: 'readwrite' })
  throwIfAborted(signal)
  if (currentPermission === 'granted') {
    return true
  }

  const requestedPermission = await permissionedHandle.requestPermission({ mode: 'readwrite' })
  return requestedPermission === 'granted'
}

async function createUniqueWebFile(directoryHandle: FileSystemDirectoryHandle, fileName: string, signal?: AbortSignal): Promise<FileSystemFileHandle> {
  const dotIndex = fileName.lastIndexOf('.')
  const stem = dotIndex > 0 ? fileName.slice(0, dotIndex) : fileName
  const extension = dotIndex > 0 ? fileName.slice(dotIndex) : ''
  let candidateName = fileName
  let suffix = 1

  while (true) {
    throwIfAborted(signal)
    try {
      await directoryHandle.getFileHandle(candidateName, { create: false })
    } catch (error) {
      if (!(error instanceof DOMException)) throw error
      if (error.name === 'NotFoundError') {
        throwIfAborted(signal)
        return directoryHandle.getFileHandle(candidateName, { create: true })
      }
      if (error.name !== 'TypeMismatchError') throw error
    }
    candidateName = `${stem}-${suffix++}${extension}`
  }
}

let localReservation: Promise<unknown> = Promise.resolve()

async function reserveWebExportFile(directory: FileSystemDirectoryHandle, fileName: string, signal?: AbortSignal): Promise<FileSystemFileHandle> {
  const reserve = () => createUniqueWebFile(directory, fileName, signal)
  // Suffixes can collide even for different requested names. Lock only until the file exists.
  if (navigator.locks) return await navigator.locks.request('dicomvision-export-filename', { signal }, reserve)
  const result = localReservation.then(reserve)
  localReservation = result.then(() => undefined, () => undefined)
  return result
}

interface SaveFileParams<T extends Uint8Array | Blob> {
  data: T
  fileName: string
  mimeType: string
  preference: SaveFilePreference
  directory?: FileSystemDirectoryHandle | null
  signal?: AbortSignal
}

export function saveBinaryFile(params: SaveFileParams<Uint8Array>): Promise<ExportedFileResult> {
  return saveFilePayload(params)
}

export async function saveFilePayload(params: SaveFileParams<Blob | Uint8Array>): Promise<ExportedFileResult> {
  throwIfAborted(params.signal)
  if (viewerRuntime.platform === 'desktop') {
    const data = params.data instanceof Blob ? new Uint8Array(await params.data.arrayBuffer()) : params.data
    throwIfAborted(params.signal)
    const directoryPath = params.preference.locationMode === 'custom' ? params.preference.desktopDirectory?.trim() : null
    const savedPath =
      (await window.viewerApi?.saveExportFile?.({
        fileName: params.fileName,
        directoryPath: directoryPath || null,
        data
      })) ?? null
    if (!savedPath?.filePath) {
      throw new Error('Desktop export did not return a saved file path.')
    }
    return {
      directoryPath: savedPath?.directoryPath ?? null,
      filePath: savedPath?.filePath ?? null,
      locationDescription: savedPath?.filePath ?? null,
      mode: 'filesystem'
    }
  }

  if (params.preference.locationMode === 'custom') {
    const directoryHandle = params.directory === undefined ? await captureExportDirectory(params.preference) : params.directory
    throwIfAborted(params.signal)
    if (directoryHandle && (await ensureWebExportDirectoryPermission(directoryHandle, params.signal))) {
      const fileHandle = await reserveWebExportFile(directoryHandle, params.fileName, params.signal)
      throwIfAborted(params.signal)
      const writable = await fileHandle.createWritable()
      try {
        throwIfAborted(params.signal)
        await writable.write(asFileBlob(params.data, params.mimeType))
        // close() commits the staged bytes. A cancellation after that point cannot undo the save.
        throwIfAborted(params.signal)
        await writable.close()
      } catch (error) {
        // Abort our stream, not the directory entry: the chosen name may have been reused.
        await writable.abort().catch(() => undefined)
        throw error
      }
      const filePath = `${directoryHandle.name}/${fileHandle.name}`
      return {
        directoryPath: directoryHandle.name,
        filePath,
        locationDescription: filePath,
        mode: 'filesystem'
      }
    }
  }

  throwIfAborted(params.signal)
  triggerBrowserDownload(params.fileName, params.data, params.mimeType)
  return {
    locationDescription: null,
    mode: 'download'
  }
}

export async function saveExportedFile(params: {
  data: Uint8Array
  exportPreference: ExportPreference
  directory?: FileSystemDirectoryHandle | null
  fileName: string
  mimeType: string
  signal?: AbortSignal
}): Promise<ExportedFileResult> {
  return saveBinaryFile({
    data: params.data,
    fileName: params.fileName,
    mimeType: params.mimeType,
    preference: params.exportPreference,
    directory: params.directory,
    signal: params.signal
  })
}

export async function openExportLocation(result: Pick<ExportedFileResult, 'directoryPath' | 'filePath'>): Promise<boolean> {
  if (viewerRuntime.platform !== 'desktop') {
    return false
  }

  return (
    (await window.viewerApi?.openExportLocation?.({
      directoryPath: result.directoryPath ?? null,
      filePath: result.filePath ?? null
    })) ?? false
  )
}
