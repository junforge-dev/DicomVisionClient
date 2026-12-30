import { onScopeDispose, shallowReactive, watch } from 'vue'
import type { FolderSeriesItem } from '../../../types/viewer'
import { useWorkspaceRequestScope } from '../useWorkspaceRequestScope'
import { matchesKeySliceIdentity, requestKeySliceIdentity } from './useKeySliceNavigation'
import { keySliceSourceKey, type keySliceSource, type useKeySliceStars } from './useKeySliceStars'

type Displayed = NonNullable<ReturnType<typeof keySliceSource>>
type Options = Pick<ReturnType<typeof useKeySliceStars>, 'isSliceStarred' | 'toggleSliceStar'> & {
  series: () => readonly FolderSeriesItem[]
  tabKey: () => string | null | undefined
  warn: () => void
  identify?: typeof requestKeySliceIdentity
}

/** A rendered instance may have an ambiguous SOP or a conflicting media header. */
export function useVerifiedSliceStar(options: Options) {
  const identify = options.identify ?? requestKeySliceIdentity
  const pending = shallowReactive(new Map<string, () => void>())
  const clear = () => pending.forEach(cancel => cancel())
  const capture = useWorkspaceRequestScope(clear)
  onScopeDispose(clear)

  async function toggle(source: Displayed | FolderSeriesItem, index: number, sop?: string): Promise<void> {
    const { seriesId, dataVersion, instanceCount } = source
    const sourceKey = keySliceSourceKey(source)
    if (!sourceKey || !dataVersion || !Number.isSafeInteger(index) || index < 0 || index >= instanceCount) return
    const row = () => options.series().find(item => item.seriesId === seriesId)
    const original = row()
    if (!original || keySliceSourceKey(original) !== sourceKey || original.instanceCount !== instanceCount) return

    // A second tap cancels this addition. Removing a saved mark always works offline.
    const key = sourceKey + ':' + index
    const previous = pending.get(key)
    if (previous) return previous()
    if (options.isSliceStarred(source, index)) {
      options.toggleSliceStar(source, index)
      return
    }

    // Leafing through the same stack does not move the mark to the new cursor.
    // A new registration or tab invalidates the request even after switching back.
    const owner = capture()
    const stop = watch([
      options.tabKey,
      () => keySliceSourceKey(row()),
      () => row()?.instanceCount,
      () => row()?.sourceRevision
    ], () => cancel(), { flush: 'sync' })
    function cancel() {
      stop()
      if (pending.get(key) === cancel) pending.delete(key)
    }
    pending.set(key, cancel)
    try {
      const identity = await identify(seriesId, index, dataVersion, owner.request)
      if (pending.get(key) !== cancel || !owner.active()) return
      if (!identity || !matchesKeySliceIdentity(identity, original, index) ||
          (sop !== undefined && identity.sopInstanceUid !== sop)) return options.warn()
      if (!options.isSliceStarred(original, index)) options.toggleSliceStar(original, index)
    } catch {
      if (pending.get(key) === cancel && owner.active()) options.warn()
    } finally {
      cancel()
    }
  }

  return {
    isCheckingStar(source: Displayed | null | undefined): boolean {
      return !!source && pending.has(keySliceSourceKey(source) + ':' + source.sliceIndex)
    },
    isCheckingMontageStar(source: FolderSeriesItem | null | undefined, index: number): boolean {
      return !!source && pending.has(keySliceSourceKey(source) + ':' + index)
    },
    toggleVerifiedStar(source: Displayed) {
      if (!source.sopInstanceUid?.trim()) return Promise.resolve()
      return toggle(source, source.sliceIndex, source.sopInstanceUid)
    },
    toggleVerifiedMontageStar(source: FolderSeriesItem, index: number) {
      return toggle(source, index)
    }
  }
}
