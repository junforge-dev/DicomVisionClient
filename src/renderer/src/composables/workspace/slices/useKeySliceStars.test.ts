import { beforeEach, describe, expect, it, vi } from 'vitest'
import { computed, effectScope } from 'vue'
import { registerPresentedExportPane, type PresentedFrameIdentity } from '../../../rendering/presentedExportFrame'
import { keySliceSource, keySliceSourceKey, parseSliceLabel, useKeySliceStars } from './useKeySliceStars'

const source = { seriesId: 'series-a', dataVersion: 'volume::' + 'a'.repeat(64), instanceCount: 16 }
const updated = { ...source, dataVersion: 'volume::' + 'b'.repeat(64) }
const other = { ...source, seriesId: 'series-b' }
const STORAGE_KEY = 'dicomvision-key-slice-stars-test'

function installLocalStorageMock(): void {
  const store = new Map<string, string>()
  Object.defineProperty(window, 'localStorage', {
    configurable: true,
    value: {
      clear: () => store.clear(),
      getItem: (key: string) => store.get(key) ?? null,
      key: (index: number) => [...store.keys()][index] ?? null,
      get length() {
        return store.size
      },
      removeItem: (key: string) => store.delete(key),
      setItem: (key: string, value: string) => store.set(key, String(value))
    }
  })
}

describe('useKeySliceStars', () => {
  beforeEach(() => {
    installLocalStorageMock()
    window.localStorage.clear()
  })

  it('parses one-based slice labels into zero-based indexes', () => {
    expect(parseSliceLabel('1 / 40')).toEqual({ current: 1, total: 40, index: 0 })
    expect(parseSliceLabel('12/40')).toEqual({ current: 12, total: 40, index: 11 })
    expect(parseSliceLabel('99 / 40')).toEqual({ current: 40, total: 40, index: 39 })
    expect(parseSliceLabel('Slice --')).toBeNull()
  })

  it('keeps edits only on the matching ordered source across replacement, insertion and exact restoration', () => {
    const stars = useKeySliceStars(STORAGE_KEY)
    expect(stars.toggleSliceStar(source, 8)).toBe(true)
    expect(stars.toggleSliceStar(source, 2)).toBe(true)
    expect(stars.getStarredSliceIndexes(source)).toEqual([2, 8])
    expect(stars.updateSliceStarLabel(source, 8, '  Follow up  ')).toBe(true)
    for (const changed of [updated, { ...updated, instanceCount: 17 }, other]) {
      expect(stars.getStarredSliceIndexes(changed)).toEqual([])
      expect(stars.updateSliceStarLabel(changed, 8, 'Stray')).toBe(false)
      expect(stars.clearSeriesStars(changed)).toBe(false)
    }
    stars.toggleSliceStar(updated, 8)
    expect(stars.getStarredSlices(updated)).toEqual([{ sliceIndex: 8 }])
    expect(stars.clearSeriesStars(updated)).toBe(true)
    const reopened = useKeySliceStars(STORAGE_KEY)
    expect(reopened.getStarredSlices({ ...source })).toEqual([{ sliceIndex: 2 }, { sliceIndex: 8, label: 'Follow up' }])
    expect(reopened.updateSliceStarLabel(source, 8, '  ')).toBe(true)
    expect(stars.getStarredSlices(source)[1]).toEqual({ sliceIndex: 8 })
    expect(reopened.toggleSliceStar(source, 8)).toBe(false)
    expect(stars.isSliceStarred(source, 8)).toBe(false)
    expect(stars.getStarredSliceCount(source)).toBe(1)
  })

  it('does not claim unversioned arrays, expose their labels or rewrite the original key', () => {
    const raw = JSON.stringify({ 'series-a': [1, { index: 4, label: 'Unverified' }], 'series-b': [null, -1] })
    localStorage.setItem(STORAGE_KEY, raw)
    const stars = useKeySliceStars(STORAGE_KEY)
    expect(stars.hasUnverifiedStars('series-a')).toBe(true)
    expect(stars.hasUnverifiedStars('series-b')).toBe(false)
    expect(stars.getStarredSlices(source)).toEqual([])
    stars.toggleSliceStar(source, 4)
    expect(stars.getStarredSlices(source)).toEqual([{ sliceIndex: 4 }])
    stars.clearSeriesStars(source)
    expect(localStorage.getItem(STORAGE_KEY)).toBe(raw)
  })

  it('rejects missing or malformed identity, partial ordinals and stale stored indexes', () => {
    const stars = useKeySliceStars(STORAGE_KEY)
    for (const row of [null, undefined, { ...source, isImageSeries: false }, { ...source, instanceCount: 0 },
      { ...source, dataVersion: null }, { ...source, dataVersion: 'frame::tmp' }, { ...source, seriesId: ' ' }]) {
      expect(keySliceSourceKey(row)).toBeNull()
      expect(stars.toggleSliceStar(row, 1)).toBe(false)
    }
    for (const index of [null, undefined, -1, 1.5, 16, Number.NaN]) expect(stars.toggleSliceStar(source, index)).toBe(false)
    expect(localStorage.length).toBe(0)
    stars.toggleSliceStar(source, 1)
    const path = localStorage.key(0)!
    localStorage.setItem(path, JSON.stringify([{ sliceIndex: 2 }, { sliceIndex: 2, label: ' A ' },
      { index: 3 }, { sliceIndex: -1 }, { sliceIndex: 2.5 }, { sliceIndex: 16 }, null, '4']))
    expect(stars.getStarredSlices(source)).toEqual([{ sliceIndex: 2, label: 'A' }])
  })

  it.each(['read', 'write', 'remove'] as const)('warns on a failed %s and cannot overwrite another tab from a draft', kind => {
    const storageKey = STORAGE_KEY + '-' + kind
    const path = storageKey + ':v2:' + keySliceSourceKey(source)
    const initial = '[{"sliceIndex":2,"label":"old"}]'
    localStorage.setItem(path, initial)
    const warn = vi.fn()
    const stars = useKeySliceStars(storageKey, warn)
    const method = kind === 'read' ? 'getItem' : kind === 'write' ? 'setItem' : 'removeItem'
    const storage = vi.spyOn(window.localStorage, method).mockImplementation(() => { throw new Error('private') })
    try {
      if (kind === 'remove') expect(stars.clearSeriesStars(source)).toBe(true)
      else expect(stars.toggleSliceStar(source, 5)).toBe(true)
    } finally { storage.mockRestore() }
    expect(warn).toHaveBeenCalledOnce()
    expect(warn).toHaveBeenCalledWith()
    expect(localStorage.getItem(path)).toBe(initial)
    expect(stars.getStarredSliceIndexes(source)).toEqual(kind === 'remove' ? [] : kind === 'read' ? [5] : [2, 5])
    const otherTab = '[{"sliceIndex":10}]'
    localStorage.setItem(path, otherTab)
    stars.toggleSliceStar(source, 6)
    expect(warn).toHaveBeenCalledTimes(2)
    expect(localStorage.getItem(path)).toBe(otherTab)
    expect(stars.isSliceStarred(source, 6)).toBe(true)
  })

  it('can persist the draft once local storage recovers with the original marks intact', () => {
    const storageKey = STORAGE_KEY + '-retry'
    const path = storageKey + ':v2:' + keySliceSourceKey(source)
    const warn = vi.fn()
    const stars = useKeySliceStars(storageKey, warn)
    stars.toggleSliceStar(source, 5)
    const failure = vi.spyOn(localStorage, 'setItem').mockImplementationOnce(() => { throw new Error('quota') })
    try {
      expect(stars.updateSliceStarLabel(source, 5, 'after')).toBe(true)
    } finally { failure.mockRestore() }
    expect(warn).toHaveBeenCalledOnce()
    expect(JSON.parse(localStorage.getItem(path)!)).toEqual([{ sliceIndex: 5 }])
    stars.toggleSliceStar(source, 6)
    expect(warn).toHaveBeenCalledOnce()
    expect(JSON.parse(localStorage.getItem(path)!)).toEqual([{ sliceIndex: 5, label: 'after' }, { sliceIndex: 6 }])
  })

  it('uses separate buckets across tabs and notices changes without writing back an old snapshot', () => {
    const scope = effectScope()
    const stars = scope.run(() => useKeySliceStars(STORAGE_KEY))!
    const count = computed(() => stars.getStarredSliceCount(source))
    try {
      stars.toggleSliceStar(source, 5)
      expect(count.value).toBe(1)
      const path = localStorage.key(0)!
      localStorage.setItem(path, JSON.stringify([{ sliceIndex: 6 }, { sliceIndex: 8 }]))
      window.dispatchEvent(new StorageEvent('storage', { key: path }))
      expect(count.value).toBe(2)
      stars.toggleSliceStar(other, 4)
      stars.toggleSliceStar(source, 9)
      expect(stars.getStarredSliceIndexes(source)).toEqual([6, 8, 9])
      expect(stars.clearSeriesStars(other)).toBe(true)
      expect(count.value).toBe(3)
      localStorage.clear()
      window.dispatchEvent(new StorageEvent('storage', { key: null }))
      expect(count.value).toBe(0)
    } finally { scope.stop() }
  })

  it('requires a unique, actually presented original with a matching total and SOP', () => {
    let frame: PresentedFrameIdentity | null = null
    const bind = () => registerPresentedExportPane({
      matches: (id, key) => id === 'v-a' && key === 'compare-a',
      readIdentity: () => frame, readNumericCorners: () => null, read: () => null
    })
    const resolve = () => keySliceSource(source, 'v-a', 'compare-a')
    const selected = computed(resolve)
    expect(selected.value).toBeNull()
    const dispose = bind()
    try {
      const base = { mode: 'remote' as const, frameId: 'painted', dataVersion: source.dataVersion }
      const original = { index: 5, total: 16, sopInstanceUid: '1.2.3' }
      for (frame of [null, base, { ...base, dataVersion: updated.dataVersion, stackSource: original },
        { ...base, stackSource: { ...original, total: 17 } }, { ...base, stackSource: { ...original, index: 16 } },
        { ...base, stackSource: { ...original, sopInstanceUid: '' } }]) expect(resolve()).toBeNull()
      frame = { ...base, stackSource: original }
      expect(selected.value).toEqual({ ...source, sliceIndex: 5, sopInstanceUid: original.sopInstanceUid })
      expect(keySliceSource(source, 'v-a', 'compare-b')).toBeNull()
      const duplicate = bind()
      try { expect(selected.value).toBeNull() } finally { duplicate() }
      expect(selected.value?.sliceIndex).toBe(5)
    } finally { dispose() }
    expect(selected.value).toBeNull()
  })
})
