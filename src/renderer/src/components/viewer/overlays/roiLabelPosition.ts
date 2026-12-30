import type { OverlayImageFrame, OverlayRectBounds } from './overlayGeometry'

/** All inputs are CSS pixels in the overlay, including for transformed ROIs. */
function preferredPosition(
  frame: OverlayImageFrame, roi: OverlayRectBounds, size: { width: number; height: number }
) {
  const { width, height } = size
  const { left, top } = frame
  const lastX = Math.max(left, left + frame.width - width)
  const lastY = Math.max(top, top + frame.height - height)
  const right = roi.left + roi.width
  const bottom = roi.top + roi.height
  const gaps = [lastX - right, roi.left - width - left, lastY - bottom, roi.top - height - top]
  function align(value: number, start: number, end: number) {
    const inset = Math.min(8, (end - start) / 2)
    return Math.max(start + inset, Math.min(end - inset, value))
  }
  const x = align(roi.left + (roi.width - width) / 2, left, lastX)
  const y = align(roi.top - 24, top, lastY)

  // Prefer the usual right-hand position. Share a tight gap between the shape
  // and the viewport edge only when none of the four sides has a full gutter.
  const clearance = Math.max(0, Math.min(20, Math.max(...gaps)))
  const gap = clearance * 0.6
  if (gaps[0] >= clearance) return { x: Math.max(left, right + gap), y }
  if (gaps[1] >= clearance) return { x: Math.min(lastX, roi.left - width - gap), y }
  if (gaps[2] >= clearance) return { x, y: Math.max(top, bottom + gap) }
  if (gaps[3] >= clearance) return { x, y: Math.min(lastY, roi.top - height - gap) }

  // If the ROI fills the view, a corner minimises intersection on both axes.
  return { x: gaps[0] >= gaps[1] ? lastX : left, y: gaps[2] >= gaps[3] ? lastY : top }
}

// Retain the existing position wherever possible, including when all four
// sides are crowded. A saved anchor never goes through automatic placement.
export function roiLabelPosition(
  frame: OverlayImageFrame, roi: OverlayRectBounds, size: { width: number; height: number },
  guides: readonly OverlayRectBounds[] = []
) {
  const preferred = preferredPosition(frame, roi, size)
  if (!guides.length) return preferred
  const { width, height } = size
  function overlap(x: number, y: number, rect: OverlayRectBounds, margin = 0) {
    return Math.max(0, Math.min(x + width, rect.left + rect.width + margin) - Math.max(x, rect.left - margin))
      * Math.max(0, Math.min(y + height, rect.top + rect.height + margin) - Math.max(y, rect.top - margin))
  }
  const covered = (x: number, y: number) => guides.reduce((v, box) => v + overlap(x, y, box, 3), 0)
  let area = covered(preferred.x, preferred.y)
  if (!area) return preferred

  // Bound the grid even with many imported annotations. All visible boxes
  // count towards the score, but only the first 16 add new candidate edges.
  const right = frame.left + frame.width - width
  const bottom = frame.top + frame.height - height
  if (right < frame.left || bottom < frame.top) return preferred
  const xs = new Set([preferred.x, frame.left, right])
  const ys = new Set([preferred.y, frame.top, bottom])
  for (const r of [roi, ...guides.slice(0, 16)]) {
    for (const x of [r.left - width - 3, r.left + r.width + 3]) if (x >= frame.left && x <= right) xs.add(x)
    for (const y of [r.top - height - 3, r.top + r.height + 3]) if (y >= frame.top && y <= bottom) ys.add(y)
  }
  const limit = overlap(preferred.x, preferred.y, roi)
  let best = preferred, distance = 0
  for (const x of xs) for (const y of ys) {
    if (overlap(x, y, roi) > limit) continue
    const score = covered(x, y)
    const delta = (x - preferred.x) ** 2 + (y - preferred.y) ** 2
    if (score < area || (score === area && delta < distance)) {
      best = { x, y }
      area = score
      distance = delta
    }
  }
  return best
}
