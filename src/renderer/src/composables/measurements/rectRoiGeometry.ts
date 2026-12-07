import type { MeasurementDraftPoint } from '../../types/viewer'

export const RECT_ROI_HANDLE_HIT_RADIUS_PX = 14

export function getRectRoiBounds(points: MeasurementDraftPoint[]): {
  left: number
  right: number
  top: number
  bottom: number
} | null {
  if (points.length < 2) {
    return null
  }

  return {
    left: Math.min(points[0].x, points[1].x),
    right: Math.max(points[0].x, points[1].x),
    top: Math.min(points[0].y, points[1].y),
    bottom: Math.max(points[0].y, points[1].y)
  }
}

export function getRectRoiHandlePoints(points: MeasurementDraftPoint[]): MeasurementDraftPoint[] {
  if (points.length === 4) return points
  const bounds = getRectRoiBounds(points)
  if (!bounds) {
    return points
  }

  return [
    { x: bounds.left, y: bounds.top },
    { x: bounds.right, y: bounds.top },
    { x: bounds.right, y: bounds.bottom },
    { x: bounds.left, y: bounds.bottom }
  ]
}

function getDistanceSquared(a: MeasurementDraftPoint, b: MeasurementDraftPoint, rect: DOMRect): number {
  const dx = (a.x - b.x) * rect.width
  const dy = (a.y - b.y) * rect.height
  return dx * dx + dy * dy
}

export function findRectRoiHandleIndexAtPoint(
  points: MeasurementDraftPoint[],
  point: MeasurementDraftPoint,
  rect: DOMRect,
  hitRadiusPx = RECT_ROI_HANDLE_HIT_RADIUS_PX
): number | null {
  const handles = getRectRoiHandlePoints(points)
  let bestIndex: number | null = null
  let bestDistance = Number.POSITIVE_INFINITY

  for (let index = 0; index < handles.length; index += 1) {
    const distance = getDistanceSquared(handles[index], point, rect)
    if (distance <= hitRadiusPx * hitRadiusPx && distance < bestDistance) {
      bestDistance = distance
      bestIndex = index
    }
  }

  return bestIndex
}

export function isPointInsideRectRoi(points: MeasurementDraftPoint[], point: MeasurementDraftPoint): boolean {
  const bounds = getRectRoiBounds(points)
  if (!bounds) {
    return false
  }

  return point.x >= bounds.left && point.x <= bounds.right && point.y >= bounds.top && point.y <= bounds.bottom
}

/** Express the pointer in the two stored edge directions, also on mirrored views. */
export function roiBasisCoordinates(origin: MeasurementDraftPoint, uEnd: MeasurementDraftPoint,
  vEnd: MeasurementDraftPoint, point: MeasurementDraftPoint): [number, number] | null {
  const ux = uEnd.x - origin.x, uy = uEnd.y - origin.y
  const vx = vEnd.x - origin.x, vy = vEnd.y - origin.y
  const determinant = ux * vy - uy * vx
  if (Math.abs(determinant) < 1e-14) return null
  const dx = point.x - origin.x, dy = point.y - origin.y
  return [(dx * vy - dy * vx) / determinant, (ux * dy - uy * dx) / determinant]
}

export function updateEditedRectRoiPoints(
  points: MeasurementDraftPoint[],
  selectedHandleIndex: number,
  nextPoint: MeasurementDraftPoint
): MeasurementDraftPoint[] {
  if (points.length < 2) {
    return points
  }

  const handles = getRectRoiHandlePoints(points)
  const oppositeIndex = (selectedHandleIndex + 2) % 4
  const opposite = handles[oppositeIndex]
  if (points.length === 4) {
    const next = (oppositeIndex + 1) % 4, previous = (oppositeIndex + 3) % 4
    const u = points[next], v = points[previous]
    const basis = roiBasisCoordinates(opposite, u, v, nextPoint)
    if (!basis) return points
    const stretch = (p: MeasurementDraftPoint, scale: number) => ({
      x: opposite.x + (p.x - opposite.x) * scale, y: opposite.y + (p.y - opposite.y) * scale
    })
    const result = [...points]
    result[next] = stretch(u, basis[0])
    result[previous] = stretch(v, basis[1])
    result[selectedHandleIndex] = nextPoint
    return result
  }
  return [
    { x: Math.min(nextPoint.x, opposite.x), y: Math.min(nextPoint.y, opposite.y) },
    { x: Math.max(nextPoint.x, opposite.x), y: Math.max(nextPoint.y, opposite.y) }
  ]
}
