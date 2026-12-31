import type { AxiosRequestConfig } from 'axios'
import type { LoadFolderResponse, SeriesSummary } from '@shared/generated/backendApi'
import { tryRandomUuid } from '../utils/randomUuid'
import { getApiBaseURL, onApiBaseURLChange } from './apiBase'
import { getWorkspaceId, onWorkspaceIdRotation, WORKSPACE_HEADER } from './workspaceIdentity'

const owner = (baseURL = getApiBaseURL()) => JSON.stringify([baseURL, getWorkspaceId()])
const viewer = tryRandomUuid() ?? `viewer-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`
let sequence = 0
let applied: { owner: string; revision: string; uploads: Set<string> } | undefined
const receipts = new WeakMap<object, { owner: string; sequence: number; upload: boolean; release: () => void }>()
type RegistrationListener = () => (() => void) | void
const registrationListeners = new Set<RegistrationListener>()

/** Notify only on dispatch, after any file selection and confirmation. A listener
 * can request a source check if the server response never reaches this viewer. */
export function onDicomRegistrationStart(listener: RegistrationListener): () => void {
  registrationListeners.add(listener)
  return () => registrationListeners.delete(listener)
}
const seriesUUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/
const MAX_RETAINED_SERIES = 1024

// Switching away and back must not revalidate an older response.
function invalidateRegistrations(): void {
  sequence++
  applied = undefined
}
onApiBaseURLChange(invalidateRegistrations)
onWorkspaceIdRotation(invalidateRegistrations)

export interface UploadRetention {
  revision: string
  seriesIds: string[]
}

export interface UploadViewGroup {
  seriesIds: string[]
  viewIds: string[]
  hasLocalEdits: boolean
}

// These are registration IDs, never DICOM UIDs, paths or drawing contents.
export const isUploadViewId = (id: string): boolean => seriesUUID.test(id)
const uploadSeriesId = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}(?:::phase::[0-9]{1,10})?$/

export function encodeUploadViewGroups(groups: readonly UploadViewGroup[]): string {
  const invalid = () => { throw new Error('Upload view protection unavailable') }
  if (groups.length > 128) invalid()
  let count = 0
  const json = JSON.stringify(groups.map(({ seriesIds, viewIds, hasLocalEdits }) => {
    count += seriesIds.length + viewIds.length
    if (count > 2048 || !seriesIds.length || (!viewIds.length && !hasLocalEdits) || typeof hasLocalEdits !== 'boolean' ||
        !seriesIds.every(id => uploadSeriesId.test(id)) || !viewIds.every(isUploadViewId)) invalid()
    return { seriesIds, viewIds, hasLocalEdits }
  }))
  if (new TextEncoder().encode(json).byteLength > 128 * 1024) invalid()
  return json
}

/** Only server-issued references from a reviewed upload in this workspace may be reused. */
export function uploadRetention(visible: readonly SeriesSummary[], baseURL: string): UploadRetention | undefined {
  if (!applied?.uploads.size || applied.owner !== owner(baseURL) || applied.owner !== owner()) return
  const ids = new Set<string>()
  for (const series of visible) {
    if (series.isImageSeries && series.instanceCount > 1 && applied.uploads.has(series.seriesId)) {
      ids.add(series.seriesId)
      if (ids.size > MAX_RETAINED_SERIES) return
    }
  }
  if (ids.size) return { revision: applied.revision, seriesIds: [...ids] }
}

export function validateUploadRetention(selection: UploadRetention, baseURL = getApiBaseURL()): void {
  if (!applied || applied.owner !== owner(baseURL) || applied.owner !== owner() ||
      applied.revision !== selection.revision || !selection.seriesIds.length ||
      selection.seriesIds.length > MAX_RETAINED_SERIES || selection.seriesIds.some(id => !applied?.uploads.has(id))) {
    throw new Error('Upload selection changed')
  }
}

/** Path, sample and upload registrations share one ordering in this viewer. */
export function beginDicomRegistration(config?: AxiosRequestConfig, source?: 'upload') {
  const ticket = { owner: owner(config?.baseURL), sequence: ++sequence, upload: source === 'upload', release }
  const callbacks = new Map<RegistrationListener, () => void>()
  const signal = config?.signal
  if (ticket.owner === owner() && !signal?.aborted) {
    for (const listener of registrationListeners) {
      const callback = listener()
      if (callback) callbacks.set(listener, callback)
    }
    if (callbacks.size) signal?.addEventListener?.('abort', interrupted, { once: true })
  }
  function release(): void {
    signal?.removeEventListener?.('abort', interrupted)
    callbacks.clear()
  }
  function interrupted(): void {
    const pending = [...callbacks]
    release()
    if (!pending.length || ticket.sequence !== sequence || ticket.owner !== owner()) return
    for (const [listener, callback] of pending) {
      if (registrationListeners.has(listener)) callback()
    }
  }
  const revision = applied?.owner === ticket.owner ? applied.revision : '0'
  return {
    interrupted,
    config: {
      ...config,
      baseURL: config?.baseURL ?? getApiBaseURL(),
      headers: {
        [WORKSPACE_HEADER]: getWorkspaceId(),
        ...config?.headers,
        'X-DicomVision-Registration': `${viewer}:${ticket.sequence}:${revision}`
      }
    },
    receive(data: unknown) {
      if (data && typeof data === 'object') receipts.set(data, ticket)
    }
  }
}

export function currentRegistration(data: LoadFolderResponse): boolean {
  const ticket = receipts.get(data)
  return !ticket || (ticket.owner === owner() && ticket.sequence === sequence)
}

/** A transport success can still be discarded by the caller's cancellation guard. */
export function acknowledgeRegistration(data: LoadFolderResponse): void {
  const ticket = receipts.get(data)
  ticket?.release()
  if (!ticket || !currentRegistration(data)) return
  if (!data.registrationRevision || data.registrationRevision === '0') {
    applied = undefined
    return
  }
  const uploads = applied?.owner === ticket.owner ? applied.uploads : new Set<string>()
  if (data.registrationRecovery) {
    const active = new Set(data.registrationRecovery.activeSeriesIds)
    for (const id of uploads) if (!active.has(id)) uploads.delete(id)
  }
  for (const id of data.changedSeriesIds ?? []) uploads.delete(id)
  if (ticket.upload) {
    for (const series of data.seriesList ?? []) {
      if (series.isImageSeries && series.instanceCount > 1 && seriesUUID.test(series.seriesId)) uploads.add(series.seriesId)
    }
  }
  for (const id of data.removedSeriesIds ?? []) uploads.delete(id)
  applied = { owner: ticket.owner, revision: data.registrationRevision, uploads }
}
