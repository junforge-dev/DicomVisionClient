import { getCurrentInstance, inject, provide, watch, type InjectionKey, type Ref } from 'vue'
import { getSliceViewport, subscribeSlices, subscribeStackNavigation } from '../../../rendering/slice/runtime'
import type { ViewerTabItem } from '../../../types/viewer'
import { resolveComparePaneKey, resolveViewIdForTabViewport } from '../views/viewerViewportTargets'

type Interaction = { kind: 'idle' } | { viewportKey: string }

// A multi-point drawing can be between presses when its pane changes size.
// Keep handlers scoped to this workspace, including nested mobile viewers.
type CancelDrawing = (viewportKey: string, sameRemoteFrame?: boolean) => void
type Tool = 'measurement' | 'annotation' | 'mtf'
const resizeHandlers: Record<Tool, InjectionKey<CancelDrawing>> = {
  measurement: Symbol('resize-measurement'),
  annotation: Symbol('resize-annotation'),
  mtf: Symbol('resize-mtf')
}

export function useCancelResizedDrawings(): CancelDrawing {
  const handlers = Object.values(resizeHandlers).map(key => inject(key, null))
  return (viewportKey, sameRemoteFrame) => { for (const handler of handlers) handler?.(viewportKey, sameRemoteFrame) }
}

function plane(tab: ViewerTabItem | null | undefined, key: string) {
  if (!tab) return null
  const view = resolveViewIdForTabViewport(tab, key)
  const numeric = view ? getSliceViewport(view) : null
  let source: string | null | undefined
  let position: string | null | undefined
  if (tab.viewType === 'Stack' || tab.viewType === 'PET') {
    source = tab.imageSrc
    position = tab.sliceLabel
  } else if (tab.viewType === 'CompareStack') {
    const pane = resolveComparePaneKey(key)
    source = tab.compareImages?.[pane]
    position = tab.compareSliceLabels?.[pane]
  } else if (tab.viewType === 'Layout') {
    const slot = tab.layoutSlots?.find(item => item.id === key)
    if (!slot || (!numeric && slot.viewType !== 'Stack' && slot.viewType !== 'PET')) return null
    source = slot.imageSrc
    position = slot.sliceLabel
  } else if (!numeric) return null
  // Legacy image URLs can change on a window adjustment. Numeric URLs
  // identify the source frame, independently of the local display settings.
  return { tab: tab.key, view, position, version: numeric?.frame.header.dataVersion,
    frame: source?.startsWith('slice:') ? source : numeric?.source }
}

/** Only observe the plane that owns the interaction, until the last point or cancellation. */
export function watchStackDrawing(
  tab: () => ViewerTabItem | null | undefined,
  state: Ref<Interaction>,
  cancel: CancelDrawing,
  tool?: Tool
): void {
  if (tool && getCurrentInstance()) {
    provide(resizeHandlers[tool], (key, sameRemoteFrame) => {
      if (!('viewportKey' in state.value) || state.value.viewportKey !== key) return
      if (tool === 'measurement' && sameRemoteFrame) cancel(key, true)
      else cancel(key)
    })
  }
  watch(() => 'viewportKey' in state.value ? state.value.viewportKey : undefined, (key, _, onCleanup) => {
    if (!key) return
    const start = plane(tab(), key)
    if (!start) return
    const stop = watch(() => plane(tab(), key), next => {
      if (!next || next.tab !== start.tab || next.view !== start.view ||
          next.position !== start.position || next.frame !== start.frame || next.version !== start.version) cancel(key)
    }, { flush: 'sync' })
    onCleanup(stop)
    if (!start.frame) return
    // A grouped MPR update can replace a plane and return to it before
    // Vue updates the pane. Invalidate multi-tap tools at the first change.
    onCleanup(subscribeSlices(view => {
      if (view.frame.header.viewId === start.view &&
          (view.source !== start.frame || view.frame.header.dataVersion !== start.version)) cancel(key)
    }, 'display'))
    // Navigation can be pending for many pointer events before props update.
    onCleanup(subscribeStackNavigation(id => {
      if (id !== start.view) return
      const view = getSliceViewport(id)
      if (!view || view.source !== start.frame || view.requestedIndex !== view.frame.header.metadata.slice_info?.current)
        cancel(key)
    }))
  }, { flush: 'sync' })
}
