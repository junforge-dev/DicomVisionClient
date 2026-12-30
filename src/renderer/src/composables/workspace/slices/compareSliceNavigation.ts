import { getSliceViewport } from '../../../rendering/slice/runtime'
import type { ViewerTabItem } from '../../../types/viewer'
import type { ViewportOperationTarget } from '../views/viewerViewportTargets'
import { numericStackId } from './numericStackPlayback'

function position(tab: ViewerTabItem, target: ViewportOperationTarget) {
  const id = numericStackId(tab, target.viewportKey)
  const view = id && id === target.viewId ? getSliceViewport(id) : undefined
  const info = view?.frame.header.metadata.slice_info
  if (!view || !info || view.requestedIndex == null) return null
  return {
    id: target.viewId, version: view.frame.header.dataVersion, series: view.frame.header.metadata.seriesId,
    total: info.total, layer: view.requestedIndex + 1, generation: view.navigationGeneration
  }
}

type Position = NonNullable<ReturnType<typeof position>>

/** Remember both linked destinations. One failed HTTP request restores its
 * local cursor while its peer may have already reached the new layer. */
export function createCompareSliceNavigation() {
  const linked = new Map<string, Position[]>()
  function forget(tabKey: string) { linked.delete(tabKey) }

  function move(
    tab: ViewerTabItem, targets: ViewportOperationTarget[], delta: number, compareSlice: number | undefined,
    send: (viewId: string, delta: number) => void
  ) {
    const panes = targets.map(target => position(tab, target))
    const [origin, peer] = panes
    if (!origin || !peer) {
      forget(tab.key)
      const shift = origin && compareSlice != null ? compareSlice - origin.layer : delta
      if (shift) targets.forEach(target => send(target.viewId, shift))
      return
    }

    // The active side may change between commands. Preserve the relative offset
    // after each pane has clipped to its own bounds. A different dataset, a
    // manual operation, or failure on both sides starts a fresh comparison.
    const previous = linked.get(tab.key)
    const match = (pane: Position) => previous?.find(item => item.id === pane.id &&
      item.version === pane.version && item.series === pane.series &&
      item.generation === pane.generation && item.total === pane.total)
    const a = match(origin), b = match(peer)
    const resume = a && b && (a.layer === origin.layer || b.layer === peer.layer)
    const start = resume ? a.layer : origin.layer
    const other = resume ? b.layer : peer.layer
    // A relative wheel step on a failed pane starts from its confirmed layer.
    const shift = (compareSlice ?? origin.layer + delta) - start
    const intended = [start + shift, other + shift]
    const next: Position[] = []
    for (const [i, pane] of [origin, peer].entries()) {
      const layer = Math.max(1, Math.min(pane.total, intended[i]))
      if (layer !== pane.layer) send(pane.id, layer - pane.layer)
      const updated = position(tab, targets[i])
      if (updated?.layer === layer) next.push(updated)
    }
    if (next.length === 2) linked.set(tab.key, next)
    else forget(tab.key)
  }
  return { move, forget }
}
