import { computed, getCurrentScope, onScopeDispose, shallowRef } from 'vue'
import { getPresentedStackIdentity, isVolumeDataVersion } from '../../../rendering/presentedExportFrame'
import { dispatchWorkspaceStatusToast } from '../tasks/workspaceStatus'
import type { FolderSeriesItem } from '../../../types/viewer'

const DEFAULT_STORAGE_KEY = 'dicomvision-key-slice-stars'
const MAX_KEY_SLICE_LABEL_LENGTH = 40

export interface KeySliceStarItem {
  sliceIndex: number
  label?: string
}

type Source = Pick<FolderSeriesItem, 'seriesId' | 'instanceCount' | 'isImageSeries'> & {
  dataVersion?: string | null
}
type Selection = Source | null | undefined

/** A registration ID may survive a re-scan. Only an exact ordered source can own an index. */
export function keySliceSourceKey(series: Selection): string | null {
  if (!series || series.isImageSeries === false || typeof series.seriesId !== 'string' || !series.seriesId.trim() ||
      !isVolumeDataVersion(series.dataVersion) || !Number.isSafeInteger(series.instanceCount) || series.instanceCount <= 0) return null
  return JSON.stringify([series.seriesId, series.dataVersion])
}

function validIndex(series: Selection, index: unknown): index is number {
  return !!series && typeof index === 'number' && Number.isSafeInteger(index) && index >= 0 && index < series.instanceCount
}

/** Only trust a presented original. A slider or a requested layer can lead the pixels. */
export function keySliceSource(series: Selection, viewId?: string | null, viewportKey = 'single') {
  if (!series || !viewId || !keySliceSourceKey(series)) return null
  const frame = getPresentedStackIdentity(viewId, viewportKey, series.seriesId)
  const source = frame?.stackSource
  if (!frame?.frameId?.trim() || !frame.dataVersion || frame.dataVersion !== series.dataVersion || !source || !source.sopInstanceUid?.trim() ||
      source.total !== series.instanceCount || !validIndex(series, source.index)) return null
  return {
    seriesId: series.seriesId, dataVersion: frame.dataVersion,
    instanceCount: source.total, sliceIndex: source.index, sopInstanceUid: source.sopInstanceUid
  }
}

export interface ParsedSliceLabel {
  current: number
  total: number
  index: number
}

function getStorage(): Storage | null {
  try {
    return typeof window === 'undefined' ? null : window.localStorage
  } catch {
    return null
  }
}

function labelOf(value: unknown): string | undefined {
  return typeof value === 'string' ? value.trim().slice(0, MAX_KEY_SLICE_LABEL_LENGTH) || undefined : undefined
}

function decode(serialized: string | null): unknown {
  try {
    return serialized ? JSON.parse(serialized) : null
  } catch {
    return null
  }
}

// Legacy records have no evidence of the underlying files. Leave the old key byte-for-byte
// intact. Only retain a boolean indicator, never its labels or indexes, for the sidebar.
function legacyIds(value: unknown): Set<string> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return new Set()
  return new Set(Object.entries(value).filter(([, items]) =>
    Array.isArray(items) && items.some(item => {
      const index = item && typeof item === 'object' ? item.sliceIndex ?? item.index : item
      return (typeof index === 'number' || typeof index === 'string' && /^\d+$/.test(index)) &&
        Number.isSafeInteger(Number(index)) && Number(index) >= 0
    })
  ).map(([id]) => id))
}

function itemsFor(series: Source, raw: unknown): KeySliceStarItem[] {
  const byIndex = new Map<number, KeySliceStarItem>()
  if (!Array.isArray(raw)) return []
  for (const item of raw) {
    const sliceIndex = item?.sliceIndex
    if (!validIndex(series, sliceIndex)) continue
    const label = labelOf(item.label)
    byIndex.set(sliceIndex, label ? { sliceIndex, label } : { sliceIndex })
  }
  return [...byIndex.values()].sort((a, b) => a.sliceIndex - b.sliceIndex)
}

const revision = shallowRef(0)
// A temporary draft must not overwrite edits made by another tab while
// storage was unavailable. Retain the exact value from before the failure.
type Snapshot = { encoded: string | null; original: string | null | undefined }
const inMemory = new Map<string, Snapshot>()

function read(key: string): Snapshot {
  const draft = inMemory.get(key)
  if (draft) return draft
  let original: string | null | undefined
  try {
    original = getStorage()?.getItem(key)
  } catch {
    original = undefined
  }
  return { encoded: original ?? null, original }
}

function write(key: string, items: KeySliceStarItem[], { original }: Snapshot, onFailure?: () => void) {
  const encoded = items.length ? JSON.stringify(items) : null
  const storage = getStorage()
  try {
    if (!storage || original === undefined || storage.getItem(key) !== original) throw new Error('Storage unavailable')
    if (encoded === null) storage.removeItem(key)
    else storage.setItem(key, encoded)
    inMemory.delete(key)
  } catch {
    inMemory.set(key, { encoded, original })
    onFailure?.()
  }
  revision.value++
}

export function useViewerKeySliceStars(locale: { readonly value: string }) {
  return useKeySliceStars(DEFAULT_STORAGE_KEY, () => {
    dispatchWorkspaceStatusToast(locale.value === 'zh-CN'
      ? '关键切片更改仅在当前页面有效，刷新后会丢失。请检查浏览器存储或其他页面的更改。'
      : 'Bookmark changes are temporary and will be lost on reload. Check storage or edits in other tabs.',
    'warning', { durationMs: 6500 })
  })
}

export function parseSliceLabel(sliceLabel: string | null | undefined): ParsedSliceLabel | null {
  const match = sliceLabel?.trim().match(/^(\d+)\s*\/\s*(\d+)$/)
  if (!match) {
    return null
  }

  const current = Number(match[1])
  const total = Number(match[2])
  if (!Number.isFinite(current) || !Number.isFinite(total) || current <= 0 || total <= 0) {
    return null
  }

  const clampedCurrent = Math.min(Math.trunc(current), Math.trunc(total))
  return {
    current: clampedCurrent,
    total: Math.trunc(total),
    index: clampedCurrent - 1
  }
}

export function useKeySliceStars(storageKey = DEFAULT_STORAGE_KEY, onFailure?: () => void) {
  const prefix = storageKey + ':v2:'
  if (typeof window !== 'undefined' && getCurrentScope()) {
    const onStorage = (event: StorageEvent) => {
      if (event.key === null || event.key === storageKey || event.key.startsWith(prefix)) revision.value++
    }
    window.addEventListener('storage', onStorage)
    onScopeDispose(() => window.removeEventListener('storage', onStorage))
  }

  const unverified = computed(() => {
    void revision.value
    return legacyIds(decode(read(storageKey).encoded))
  })
  function hasUnverifiedStars(seriesId: string | undefined | null): boolean {
    return !!seriesId && unverified.value.has(seriesId)
  }

  // One bucket per source, not one snapshot of the entire browser. Re-read it before
  // each mutation so that another tab cannot silently replace unrelated annotations.
  function bucket(source: Selection) {
    const key = keySliceSourceKey(source)
    return key && prefix + key
  }

  function getStarredSlices(source: Selection): KeySliceStarItem[] {
    void revision.value
    const key = bucket(source)
    return source && key ? itemsFor(source, decode(read(key).encoded)) : []
  }

  function getStarredSliceIndexes(source: Selection): number[] {
    return getStarredSlices(source).map(item => item.sliceIndex)
  }

  function isSliceStarred(source: Selection, sliceIndex: number | null | undefined): boolean {
    return validIndex(source, sliceIndex) && getStarredSliceIndexes(source).includes(sliceIndex)
  }

  function toggleSliceStar(source: Selection, sliceIndex: number | null | undefined): boolean {
    const key = bucket(source)
    if (!key || !source || !validIndex(source, sliceIndex)) return false
    const snapshot = read(key)
    const existing = itemsFor(source, decode(snapshot.encoded))
    const starred = existing.some(item => item.sliceIndex === sliceIndex)
    write(key, starred ? existing.filter(item => item.sliceIndex !== sliceIndex) : [...existing, { sliceIndex }], snapshot, onFailure)
    return !starred
  }

  function updateSliceStarLabel(source: Selection, sliceIndex: number | null | undefined, text: string | null | undefined): boolean {
    const key = bucket(source)
    if (!key || !source || !validIndex(source, sliceIndex)) return false
    const snapshot = read(key)
    const items = itemsFor(source, decode(snapshot.encoded))
    const item = items.find(it => it.sliceIndex === sliceIndex)
    if (!item) return false
    item.label = labelOf(text)
    write(key, items, snapshot, onFailure)
    return true
  }

  function clearSeriesStars(source: Selection): boolean {
    const key = bucket(source)
    if (!key || !source) return false
    const snapshot = read(key)
    if (!itemsFor(source, decode(snapshot.encoded)).length) return false
    write(key, [], snapshot, onFailure)
    return true
  }

  function getStarredSliceCount(source: Selection): number {
    return getStarredSlices(source).length
  }

  return {
    hasUnverifiedStars,
    getStarredSlices,
    getStarredSliceIndexes,
    getStarredSliceCount,
    clearSeriesStars,
    isSliceStarred,
    toggleSliceStar,
    updateSliceStarLabel
  }
}
