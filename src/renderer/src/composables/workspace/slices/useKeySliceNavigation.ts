import { nextTick, onScopeDispose, watch, type Ref } from 'vue'
import type { SliceIdentityResponse } from '@shared/generated/backendApi'
import type { pinWorkspaceRequest } from '../../../services/workspaceIdentity'
import type { FolderSeriesItem as Series, ViewerTabItem } from '../../../types/viewer'
import { keySliceSource, keySliceSourceKey } from './useKeySliceStars'

type Tab = Pick<ViewerTabItem, 'key' | 'seriesId' | 'viewType' | 'viewId'>

export async function requestKeySliceIdentity(
  seriesId: string, index: number, expectedDataVersion: string, request: ReturnType<typeof pinWorkspaceRequest>
) {
  const { postApi } = await import('../../../services/typedApi')
  return postApi('GetSliceIdentityApiV1DicomSliceIdentityPost', { seriesId, index, expectedDataVersion }, request)
}

export function matchesKeySliceIdentity(identity: SliceIdentityResponse, source: Series, index: number) {
  return identity.seriesId === source.seriesId && identity.dataVersion === source.dataVersion &&
    identity.index === index && identity.total === source.instanceCount &&
    typeof identity.sopInstanceUid === 'string' && !!identity.sopInstanceUid.trim()
}

interface Options {
  series: Readonly<Ref<Series[]>>
  active: Readonly<Ref<Tab | null>>
  owner: () => string
  identify: (seriesId: string, index: number, version: string, signal: AbortSignal) => Promise<SliceIdentityResponse>
  open: (series: Series) => Promise<void>
  requested: (viewId: string) => number | undefined
  jump: (delta: number) => void
  warn: () => void
}

function waitForPaint(source: Series, viewId: string, signal: AbortSignal, index?: number) {
  const read = () => {
    const shown = keySliceSource(source, viewId)
    return index == null || shown?.sliceIndex === index ? shown : null
  }
  return new Promise<ReturnType<typeof read>>(resolve => {
    const ready = read()
    if (ready || signal.aborted) return resolve(ready)
    const cancel = () => finish(null)
    const stop = watch(read, frame => { if (frame) finish(frame) }, { flush: 'post' })
    const timeout = window.setTimeout(cancel, 10_000)
    signal.addEventListener('abort', cancel, { once: true })
    function finish(frame: ReturnType<typeof read>) {
      stop()
      window.clearTimeout(timeout)
      signal.removeEventListener('abort', cancel)
      resolve(frame)
    }
  })
}

// A series ID can survive a re-registration in another tab. A jump must match both
// the current registration and the pixels the viewer is operating on.
export function useKeySliceNavigation(options: Options) {
  let pending: AbortController | undefined
  const cancelKeySlice = () => pending?.abort()
  onScopeDispose(cancelKeySlice)

  async function openKeySlice(
    seriesId: string, index: number, expectedDataVersion: string,
    open?: () => Promise<boolean>
  ): Promise<void> {
    cancelKeySlice()
    const lookup = () => options.series.value.find(item => item.seriesId === seriesId)
    const source = lookup()
    if (!source || !keySliceSourceKey(source) || source.dataVersion !== expectedDataVersion ||
        !Number.isSafeInteger(index) || index < 0 || index >= source.instanceCount) {
      return options.warn()
    }

    const request = new AbortController()
    pending = request
    const { signal } = request
    const cancel = () => request.abort()
    const matches = (tab: Tab | null) => tab?.seriesId === seriesId && (tab.viewType === 'Stack' || tab.viewType === 'PET')
    const stopSource = watch([
      options.owner,
      () => keySliceSourceKey(lookup()),
      () => lookup()?.instanceCount,
      () => lookup()?.sourceRevision
    ], cancel, { flush: 'sync' })

    // Allow the open operation to activate the target once. A switch away and back
    // by the time a delayed frame arrives does not restore the old intent.
    let opening = false
    const stopTab = watch(() => options.active.value?.key, () => {
      if (!opening || !matches(options.active.value)) cancel()
      opening = false
    }, { flush: 'sync' })
    const events = ['pointerdown', 'touchstart', 'wheel', 'keydown', 'input']
    let stopView: (() => void) | undefined
    for (const event of events) window.addEventListener(event, cancel, true)
    try {
      const identity = await options.identify(seriesId, index, expectedDataVersion, signal)
      if (signal.aborted) return
      if (!matchesKeySliceIdentity(identity, source, index)) return options.warn()
      opening = true
      if (open) {
        if (!(await open())) return
      } else await options.open(source)
      opening = false
      await nextTick()
      const target = options.active.value
      if (signal.aborted || !target?.viewId || !matches(target)) return

      const viewId = target.viewId
      stopView = watch(() => options.active.value?.viewId, cancel, { flush: 'sync' })
      const frame = await waitForPaint(source, viewId, signal)
      if (signal.aborted) return
      if (!frame || frame.dataVersion !== expectedDataVersion) return options.warn()

      // A numeric transfer may still be in progress. Use its target as the relative
      // scroll origin only, never as evidence of what was actually displayed.
      const base = options.requested(viewId) ?? frame.sliceIndex
      if (!Number.isSafeInteger(base) || base < 0 || base >= identity.total) return options.warn()
      if (base !== index) options.jump(index - base)
      const destination = await waitForPaint(source, viewId, signal, index)
      if (!signal.aborted && destination?.sopInstanceUid !== identity.sopInstanceUid) options.warn()
    } catch {
      if (!signal.aborted) options.warn()
    } finally {
      stopTab()
      stopView?.()
      stopSource()
      for (const event of events) window.removeEventListener(event, cancel, true)
      if (pending === request) pending = undefined
    }
  }
  return { openKeySlice, cancelKeySlice }
}
