import type { DrawingScope, MprViewportKey, ViewerTabItem } from '../../../types/viewer'
import { parseSliceLabel } from '../slices/useKeySliceStars'

export function isScopedDrawingVisible(
  scope: DrawingScope | null | undefined,
  itemSliceIndex: number | null | undefined,
  currentSliceIndex: number | null
): boolean {
  if ((scope ?? 'image') === 'series') {
    return true
  }
  if (itemSliceIndex == null || currentSliceIndex == null) {
    return true
  }
  return itemSliceIndex === currentSliceIndex
}

// A preview can reuse the previous overlay list while a new image is
// already visible. Hit testing and drawing must use the same filtered set.
export function visibleMprDrawings<T extends { scope?: DrawingScope; sliceIndex?: number | null }>(
  tab: ViewerTabItem | null,
  viewportKey: string,
  drawings: T[]
): T[] {
  const index = parseSliceLabel(tab?.viewportSliceLabels?.[viewportKey as MprViewportKey])?.index ?? null
  return drawings.filter(item => isScopedDrawingVisible(item.scope, item.sliceIndex, index))
}
