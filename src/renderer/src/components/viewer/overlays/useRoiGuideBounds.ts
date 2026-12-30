import { shallowRef, watch } from 'vue'
import type { OverlayRectBounds } from './overlayGeometry'

/** Positions are in the same CSS pixels as the ROI, never source-image pixels. */
export function useRoiGuideBounds(stage: () => HTMLElement | null, layout: () => string,
  obstacle?: () => HTMLElement | null | undefined) {
  const bounds = shallowRef<OverlayRectBounds[]>([])
  watch([stage, () => stage() ? layout() : '', () => stage() && obstacle?.()], ([root, , toggle], _, onCleanup) => {
    if (!root) {
      bounds.value = []
      return
    }
    const limits = toggle ? [toggle, ...root.querySelectorAll('.viewport-pseudocolor-bar ~ div')] : []
    const elements = [...limits, ...root.querySelectorAll(
      '.viewer-corner-block, .viewer-orientation-label, [data-png-scale], [data-png-scale-label], .viewport-pseudocolor-bar, [data-annotation-label], [data-annotation-arrow]'
    )]
    const measure = () => {
      const origin = root.getBoundingClientRect()
      const boxes: OverlayRectBounds[] = []
      for (const el of elements) {
        // Ignore the corner's transparent padding, including the optional
        // expanded tooltip. A narrow view may have just enough space between columns.
        const rects = el.classList.contains('viewer-corner-block')
          ? Array.from(el.querySelectorAll(toggle ? '.viewer-corner-line:not([aria-hidden="true"])' : '.viewer-corner-line'), line => line.getBoundingClientRect())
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
    // The restore button can be dragged without resizing it or the viewport.
    const moved = toggle ? new MutationObserver(measure) : null
    if (toggle) moved?.observe(toggle, { attributes: true, attributeFilter: ['style'] })
    onCleanup(() => { observer.disconnect(); moved?.disconnect() })
  }, { immediate: true, flush: 'post' })
  return bounds
}
