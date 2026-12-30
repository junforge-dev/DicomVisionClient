import { cancelStackStep, getSliceViewport, type SliceViewport } from '../../../rendering/slice/runtime'
import type { ViewerLayoutSlot, ViewerTabItem } from '../../../types/viewer'
import { isCompareStackPaneKey } from '../views/viewerWorkspaceTabs'

function numericId(viewId?: string | null, imageSrc?: string | null): string | undefined {
  return viewId && imageSrc?.startsWith(`slice:${viewId}:`) ? viewId : undefined
}

export function numericLayoutStackId(slot?: ViewerLayoutSlot): string | undefined {
  if (!slot || slot.viewType === '3D' || slot.sourceViewType === '3D') return undefined
  const type = slot.viewType ?? slot.sourceViewType
  return type === 'Stack' || type === 'PET' || type === 'CompareStack'
    ? numericId(slot.viewId, slot.imageSrc) : undefined
}

/** Resolve the actual pane. Never fall back to another slot while a view is being replaced. */
export function numericStackId(tab: ViewerTabItem | null | undefined, viewportKey?: string): string | undefined {
  if (!tab) return undefined
  if (tab.viewType === 'Stack' || tab.viewType === 'PET') return numericId(tab.viewId, tab.imageSrc)
  if (!viewportKey) return undefined
  if (tab.viewType === 'CompareStack' && isCompareStackPaneKey(viewportKey)) {
    return numericId(tab.compareViewIds?.[viewportKey], tab.compareImages?.[viewportKey])
  }
  if (tab.viewType === 'Layout') {
    return numericLayoutStackId(tab.layoutSlots?.find(item => item.id === viewportKey))
  }
  return undefined
}

export interface SlicePlaybackTarget {
  current: number
  total: number
  viewportKey: string
  step?: { view: SliceViewport; generation: number; index: number }[]
}

export function cancelPlaybackStep(target: SlicePlaybackTarget | null): void {
  if (!target?.step) return
  for (const { view, generation } of target.step) cancelStackStep(view, generation)
  target.step = undefined
}

/** Keep playing while an owned request is in flight. Yield to a manual jump,
 * and stop on failure instead of repeatedly requesting the missing frame. */
export function tickNumericPlayback(
  id: string | undefined,
  target: SlicePlaybackTarget,
  end: 'loop' | 'stop',
  scroll: (delta: number) => void,
  linkedIds: string[] = []
): boolean {
  if (!id) return false
  const ids = [id, ...linkedIds]
  if (target.step && target.step.length !== ids.length) return false
  // Linked layout slots advance by the same delta from their own positions.
  // Wait for every owned step, including a slow peer after a local cache hit.
  const positions = []
  let pending = false
  for (const [i, viewId] of ids.entries()) {
    const view = getSliceViewport(viewId)
    const info = view?.frame.header.metadata.slice_info
    if (!view || !info) return false
    const step = target.step?.[i]
    if (step && (step.view.frame.header.viewId !== viewId || view.navigationGeneration !== step.generation)) return false
    if (view.requestedIndex !== info.current) {
      if (step?.view !== view) return false
      pending = true
    } else if (step && info.current !== step.index) return false
    positions.push({ viewId, info, generation: (view.navigationGeneration ?? 0) + 1 })
  }
  if (pending) return true
  const { current, total } = positions[0].info
  if (total <= 1 || (current + 1 >= total && end === 'stop')) return false
  const next = (current + 1) % total
  const delta = next - current
  scroll(delta)
  target.step = positions.flatMap(({ viewId, info, generation }) => {
    const view = getSliceViewport(viewId)
    const index = Math.max(0, Math.min(info.total - 1, info.current + delta))
    return view?.navigationGeneration === generation && view.requestedIndex === index ? [{ view, generation, index }] : []
  })
  target.current = next + 1
  target.total = total
  return target.step.length === ids.length
}
