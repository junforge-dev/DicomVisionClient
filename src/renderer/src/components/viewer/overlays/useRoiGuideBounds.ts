import { shallowRef, watch } from 'vue'
import type { OverlayRectBounds } from './overlayGeometry'

/** Positions are in the same CSS pixels as the ROI, never source-image pixels. */
export function useRoiGuideBounds(stage: () => HTMLElement | null, layout: () => string) {
  const bounds = shallowRef<OverlayRectBounds[]>([])
  watch([stage, () => stage() ? layout() : ''], ([root], _, onCleanup) => {
    if (!root) {
      bounds.value = []
      return
    }
    const elements = root.querySelectorAll(
      '.viewer-corner-block, .viewer-orientation-label, [data-png-scale], [data-png-scale-label], .viewport-pseudocolor-bar, [data-annotation-label], [data-annotation-arrow]'
    )
    const measure = () => {
      const origin = root.getBoundingClientRect()
      const boxes: OverlayRectBounds[] = []
      for (const el of elements) {
        // Ignore the corner's transparent padding, including the optional
        // expanded tooltip. A narrow view may have just enough space between columns.
        const rects = el.classList.contains('viewer-corner-block')
          ? Array.from(el.querySelectorAll('.viewer-corner-line'), line => line.getBoundingClientRect())
          : [el.getBoundingClientRect()]
        const visible = rects.filter(r => r.width > 0 && r.height > 0)
        if (!visible.length) continue
        const left = Math.min(...visible.map(r => r.left))
        const top = Math.min(...visible.map(r => r.top))
        boxes.push({ left: left - origin.left, top: top - origin.top,
          width: Math.max(...visible.map(r => r.right)) - left,
          height: Math.max(...visible.map(r => r.bottom)) - top })
      }
      bounds.value = boxes
    }
    // One observer per pane with ROIs. Coordinates may change on
    // every pointer move, but their text only matters if the box changes size.
    if (typeof ResizeObserver === 'undefined') return measure()
    const observer = new ResizeObserver(measure)
    observer.observe(root)
    elements.forEach(el => observer.observe(el))
    onCleanup(() => observer.disconnect())
  }, { immediate: true, flush: 'post' })
  return bounds
}
