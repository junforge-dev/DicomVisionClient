import type { MeasurementDraft, MeasurementDraftPoint, MeasurementOverlay, MeasurementToolType } from '../../types/viewer'
import {
  findRectRoiHandleIndexAtPoint,
  getRectRoiBounds,
  getRectRoiHandlePoints,
  isPointInsideRectRoi,
  roiBasisCoordinates,
  updateEditedRectRoiPoints
} from './rectRoiGeometry'
import { hasRequiredMeasurementPoints, isTwoPointLineMeasurement } from './measurementToolRules'
import { isSimplePath, simpleContour } from '../../rendering/slice/simpleContour'
import { invertDisplay, project2 } from '../../rendering/slice/geometry'

const DISTINCT_POINT_EPSILON = 0.001
export const MEASUREMENT_HIT_RADIUS_PX = 14
const SMOOTH_CURVE_HIT_SAMPLES_PER_SEGMENT = 12

export interface MeasurementHitResult {
  hit: boolean
  handleIndex: number | null
  score: number
}

export interface SmoothCurveSegment {
  start: MeasurementDraftPoint
  controlPoint1: MeasurementDraftPoint
  controlPoint2: MeasurementDraftPoint
  end: MeasurementDraftPoint
}

export type MeasurementPointerDownIntent =
  | { kind: 'edit_handle'; handleIndex: number }
  | { kind: 'select_committed'; measurement: MeasurementOverlay }
  | { kind: 'move_draft' }
  | { kind: 'clear_draft' }
  | { kind: 'create_new' }

export function createMeasurementDraft(
  toolType: MeasurementToolType,
  points: MeasurementDraftPoint[],
  measurementId?: string
): MeasurementDraft {
  return {
    measurementId,
    toolType,
    points
  }
}

export function getMeasurementHandlePoints(
  toolType: MeasurementToolType,
  points: MeasurementDraftPoint[]
): MeasurementDraftPoint[] {
  if ((toolType === 'rect' || toolType === 'ellipse') && points.length >= 2) {
    return getRectRoiHandlePoints(points)
  }
  return points
}

export function isValidMeasurement(toolType: MeasurementToolType, points: MeasurementDraftPoint[]): boolean {
  if ((toolType === 'rect' || toolType === 'ellipse') && points.length === 4) {
    return roiBasisCoordinates(points[0], points[1], points[3], points[2]) !== null
  }
  if (!hasRequiredMeasurementPoints(toolType, points.length)) {
    return false
  }
  if (toolType === 'curve') {
    return getPolylineLengthSquared(points) > DISTINCT_POINT_EPSILON ** 2 && openCurvePlan(points).samples.length > 1
  }
  if (toolType === 'freeform') {
    return Math.abs(getPolygonSignedArea(points)) > DISTINCT_POINT_EPSILON ** 2 &&
      simpleContour(points.map(({ x, y }) => [x, y])) != null
  }
  if (toolType === 'angle') {
    return isDistinctPoint(points[1], points[0]) && isDistinctPoint(points[1], points[2])
  }
  return isDistinctPoint(points[0], points[1])
}

export function getSmoothCurveSegments(points: MeasurementDraftPoint[], closePath = false): SmoothCurveSegment[] {
  return closePath ? cubicSegments(points, true, 1) : openCurvePlan(points).segments
}

function cubicSegments(points: MeasurementDraftPoint[], closePath: boolean, tension: number): SmoothCurveSegment[] {
  if (points.length < 2) {
    return []
  }

  const segmentCount = closePath && points.length > 2 ? points.length : points.length - 1
  return Array.from({ length: segmentCount }, (_, index) => {
    const start = points[index]
    const end = points[(index + 1) % points.length]
    const previous = closePath && points.length > 2
      ? points[(index - 1 + points.length) % points.length]
      : points[index - 1] ?? { x:2*start.x-end.x, y:2*start.y-end.y }
    const next = closePath && points.length > 2
      ? points[(index + 2) % points.length]
      : points[index+2] ?? { x:2*end.x-start.x, y:2*end.y-start.y }

    return {
      start,
      controlPoint1: {
        x: start.x + tension*(end.x - previous.x) / 6,
        y: start.y + tension*(end.y - previous.y) / 6
      },
      controlPoint2: {
        x: end.x - tension*(next.x - start.x) / 6,
        y: end.y - tension*(next.y - start.y) / 6
      },
      end
    }
  })
}

export function sampleSmoothCurvePoints(
  points: MeasurementDraftPoint[],
  closePath = false,
  samplesPerSegment = SMOOTH_CURVE_HIT_SAMPLES_PER_SEGMENT
): MeasurementDraftPoint[] {
  if (points.length < 2) {
    return [...points]
  }

  const sampleCount = Math.max(1, Math.trunc(samplesPerSegment))
  const segments = getSmoothCurveSegments(points, closePath)
  return sampleSegments(segments, sampleCount)
}

function sampleSegments(segments: SmoothCurveSegment[], sampleCount: number): MeasurementDraftPoint[] {
  if (!segments.length) return []
  const sampledPoints = [segments[0].start]

  for (const segment of segments) {
    for (let step = 1; step < sampleCount; step += 1) {
      sampledPoints.push(getCubicBezierPoint(segment, step / sampleCount))
    }
    sampledPoints.push(segment.end)
  }

  return sampledPoints
}

function openCurvePlan(points: MeasurementDraftPoint[]) {
  const simple = (p: MeasurementDraftPoint[]) => isSimplePath(p.map(v=>[v.x,v.y]),false)
  if (points.length > 4096 || !simple(points)) return {segments:[],samples:[]}
  if (points.length === 2) return {segments:cubicSegments(points,false,1),samples:points}
  // Stay within the DICOM graphic payload even for three-dimensional coordinates.
  const steps = Math.min(128,Math.floor(4096/(points.length-1)))
  for (const tension of [1,.5,.25,.125,.0625,.03125,.015625]) {
    const segments = cubicSegments(points,false,tension)
    const samples = sampleSegments(segments,steps)
    if (simple(samples)) return {segments,samples}
  }
  return {segments:cubicSegments(points,false,0),samples:points}
}

/** Source-pixel samples shared by quantitative measurements and DICOM graphics. */
export function openCurvePixelPath(points: readonly (readonly [number, number])[]): [number, number][] {
  return openCurvePlan(points.map(([x,y])=>({x,y}))).samples.map(p=>[p.x,p.y])
}

type PixelPoint = readonly [number, number]
export type FreeformMode = 'smooth' | 'polygon'

export function editedFreeformOutline(draft: Pick<MeasurementDraft, 'points' | 'freeformMode' | 'pixelToViewport'>) {
  if (draft.freeformMode === 'polygon') return draft.points
  const matrix = draft.pixelToViewport
  if (!matrix) return undefined
  if (!matrix.every(Number.isFinite)) return []
  let inverse: typeof matrix
  try { inverse = invertDisplay(matrix) } catch { return [] }
  const pixels = draft.points.map(({x,y}) => project2(inverse,[x,y]))
  return (freeformBoundary(pixels,'smooth') ?? []).map(p => {
    const [x,y] = project2(matrix,p)
    return {x,y}
  })
}

/** Sample in source pixels, independent of zoom and physical pixel aspect ratio. */
export function freeformBoundary(points: PixelPoint[], mode: FreeformMode = 'polygon'): PixelPoint[] | null {
  if (mode === 'smooth' && points.length > 4096) return null
  const polygon = simpleContour(points)
  if (!polygon || mode === 'polygon') return polygon
  const controls = polygon.map(([x,y]) => ({x,y}))
  if (Math.abs(getPolygonSignedArea(controls)) <= 1e-6) return null
  const midpoint = (a: MeasurementDraftPoint, b: MeasurementDraftPoint) => ({x:(a.x+b.x)/2, y:(a.y+b.y)/2})
  function chordError(p: MeasurementDraftPoint, a: MeasurementDraftPoint, d: MeasurementDraftPoint) {
    const dx = d.x-a.x, dy = d.y-a.y, length2 = dx*dx+dy*dy
    const t = length2 ? Math.max(0,Math.min(1,((p.x-a.x)*dx+(p.y-a.y)*dy)/length2)) : 0
    return (p.x-a.x-t*dx)**2 + (p.y-a.y-t*dy)**2
  }
  for (const tension of [1,.5,.25,.125,.0625,.03125,.015625]) {
    const sampled: PixelPoint[] = []
    function flatten(a: MeasurementDraftPoint, b: MeasurementDraftPoint, c: MeasurementDraftPoint, d: MeasurementDraftPoint, depth: number): boolean {
      if (Math.max(chordError(b,a,d),chordError(c,a,d)) <= 1e-6) {
        if (sampled.length >= 4096) return false
        sampled.push([a.x,a.y])
        return true
      }
      if (depth >= 16) return false
      const ab=midpoint(a,b), bc=midpoint(b,c), cd=midpoint(c,d)
      const abc=midpoint(ab,bc), bcd=midpoint(bc,cd), mid=midpoint(abc,bcd)
      return flatten(a,ab,abc,mid,depth+1) && flatten(mid,bcd,cd,d,depth+1)
    }
    for (const s of cubicSegments(controls,true,tension)) {
      if (!flatten(s.start,s.controlPoint1,s.controlPoint2,s.end,0)) return null
    }
    if (isSimplePath(sampled,true)) return sampled
  }
  return polygon
}

function getCubicBezierPoint(segment: SmoothCurveSegment, t: number): MeasurementDraftPoint {
  const mt = 1 - t
  const mt2 = mt * mt
  const t2 = t * t
  return {
    x:
      mt2 * mt * segment.start.x +
      3 * mt2 * t * segment.controlPoint1.x +
      3 * mt * t2 * segment.controlPoint2.x +
      t2 * t * segment.end.x,
    y:
      mt2 * mt * segment.start.y +
      3 * mt2 * t * segment.controlPoint1.y +
      3 * mt * t2 * segment.controlPoint2.y +
      t2 * t * segment.end.y
  }
}

function getPolylineLengthSquared(points: MeasurementDraftPoint[]): number {
  let length = 0
  for (let index = 1; index < points.length; index += 1) {
    const previous = points[index - 1]
    const current = points[index]
    length += Math.hypot(current.x - previous.x, current.y - previous.y)
  }
  return length * length
}

function getPolygonSignedArea(points: MeasurementDraftPoint[]): number {
  let area = 0
  for (let index = 0; index < points.length; index += 1) {
    const current = points[index]
    const next = points[(index + 1) % points.length]
    area += current.x * next.y - next.x * current.y
  }
  return area / 2
}

function isDistinctPoint(a: MeasurementDraftPoint, b: MeasurementDraftPoint): boolean {
  return Math.abs(a.x - b.x) > DISTINCT_POINT_EPSILON || Math.abs(a.y - b.y) > DISTINCT_POINT_EPSILON
}

export function findHandleIndexAtPoint(
  toolType: MeasurementToolType,
  points: MeasurementDraftPoint[],
  point: MeasurementDraftPoint,
  rect: DOMRect
): number | null {
  if ((toolType === 'rect' || toolType === 'ellipse') && points.length >= 2) {
    return findRectRoiHandleIndexAtPoint(points, point, rect, MEASUREMENT_HIT_RADIUS_PX)
  }

  const handles = getMeasurementHandlePoints(toolType, points)
  let bestIndex: number | null = null
  let bestDistance = Number.POSITIVE_INFINITY
  for (let index = 0; index < handles.length; index += 1) {
    const dx = (handles[index].x - point.x) * rect.width
    const dy = (handles[index].y - point.y) * rect.height
    const distance = dx * dx + dy * dy
    if (distance <= MEASUREMENT_HIT_RADIUS_PX * MEASUREMENT_HIT_RADIUS_PX && distance < bestDistance) {
      bestDistance = distance
      bestIndex = index
    }
  }
  return bestIndex
}

function isFreeformPointInsidePolygon(points: MeasurementDraftPoint[], point: MeasurementDraftPoint): boolean {
  let inside = false
  for (let index = 0, previousIndex = points.length - 1; index < points.length; previousIndex = index, index += 1) {
    const current = points[index]
    const previous = points[previousIndex]
    const intersects =
      current.y > point.y !== previous.y > point.y &&
      point.x < ((previous.x - current.x) * (point.y - current.y)) / ((previous.y - current.y) || 1e-9) + current.x
    if (intersects) {
      inside = !inside
    }
  }
  return inside
}

function getPolylineHitResult(
  points: MeasurementDraftPoint[],
  point: MeasurementDraftPoint,
  rect: DOMRect,
  closePath = false
): MeasurementHitResult {
  let bestDistance = Number.POSITIVE_INFINITY
  const segmentCount = closePath ? points.length : points.length - 1
  for (let index = 0; index < segmentCount; index += 1) {
    const start = points[index]
    const end = points[(index + 1) % points.length]
    bestDistance = Math.min(bestDistance, pointToSegmentDistanceSquared(point, start, end, rect))
  }

  const hitRadius = MEASUREMENT_HIT_RADIUS_PX * 1.25
  return {
    hit: bestDistance <= hitRadius ** 2,
    handleIndex: null,
    score: bestDistance
  }
}

function getSmoothCurveHitResult(
  points: MeasurementDraftPoint[],
  point: MeasurementDraftPoint,
  rect: DOMRect,
  closePath = false
): MeasurementHitResult {
  return getPolylineHitResult(sampleSmoothCurvePoints(points, closePath), point, rect)
}

function pointToSegmentDistanceSquared(
  point: MeasurementDraftPoint,
  start: MeasurementDraftPoint,
  end: MeasurementDraftPoint,
  rect: DOMRect
): number {
  const px = point.x * rect.width
  const py = point.y * rect.height
  const x1 = start.x * rect.width
  const y1 = start.y * rect.height
  const x2 = end.x * rect.width
  const y2 = end.y * rect.height
  const dx = x2 - x1
  const dy = y2 - y1
  if (Math.abs(dx) < 1e-6 && Math.abs(dy) < 1e-6) {
    const ox = px - x1
    const oy = py - y1
    return ox * ox + oy * oy
  }
  const t = Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / (dx * dx + dy * dy)))
  const cx = x1 + dx * t
  const cy = y1 + dy * t
  const ox = px - cx
  const oy = py - cy
  return ox * ox + oy * oy
}

export function isMeasurementHit(
  measurement: MeasurementOverlay,
  point: MeasurementDraftPoint,
  rect: DOMRect
): MeasurementHitResult {
  if (measurement.toolType === 'polyline') return { hit: false, handleIndex: null, score: Infinity }
  const handleIndex = findHandleIndexAtPoint(measurement.toolType, measurement.points, point, rect)
  if (handleIndex != null) {
    return { hit: true, handleIndex, score: 0 }
  }

  if (isTwoPointLineMeasurement(measurement.toolType) && measurement.points.length >= 2) {
    const distance = pointToSegmentDistanceSquared(point, measurement.points[0], measurement.points[1], rect)
    const hitRadius = MEASUREMENT_HIT_RADIUS_PX * 1.35
    return {
      hit: distance <= hitRadius ** 2,
      handleIndex: null,
      score: distance
    }
  }

  if (measurement.toolType === 'curve' && measurement.points.length >= 2) {
    return getSmoothCurveHitResult(measurement.points, point, rect)
  }

  if (measurement.toolType === 'freeform' && measurement.points.length >= 3) {
    const sampledFreeformPoints = measurement.outlinePoints ?? editedFreeformOutline(measurement) ??
      sampleSmoothCurvePoints(measurement.points, true)
    const edgeHit = getPolylineHitResult(sampledFreeformPoints, point, rect, true)
    if (edgeHit.hit) {
      return edgeHit
    }
    const inside = isFreeformPointInsidePolygon(sampledFreeformPoints, point)
    return {
      hit: inside,
      handleIndex: null,
      score: inside ? MEASUREMENT_HIT_RADIUS_PX ** 2 : Number.POSITIVE_INFINITY
    }
  }

  if ((measurement.toolType === 'rect' || measurement.toolType === 'ellipse') && measurement.points.length >= 2) {
    if (measurement.points.length === 4) {
      const [a,b,,d] = measurement.points
      const uv = roiBasisCoordinates(a,b,d,point)
      if (!uv) return { hit:false, handleIndex:null, score:Infinity }
      const [u,v] = uv
      const ellipse = measurement.toolType === 'ellipse'
      const radius = (2*u-1)**2 + (2*v-1)**2
      const hit = ellipse ? radius <= 1 + 1e-12 : Math.min(u,v,1-u,1-v) >= -1e-12
      const area = Math.abs((b.x-a.x)*(d.y-a.y)-(b.y-a.y)*(d.x-a.x)) * rect.width * rect.height
      const edgeScore = ellipse ? Math.abs(radius-1)*100 : Math.min(u,1-u,v,1-v)*Math.sqrt(area)
      return { hit, handleIndex:null, score:hit ? edgeScore + area * .0001 : Infinity }
    }
    const bounds = getRectRoiBounds(measurement.points)
    if (!bounds) {
      return { hit: false, handleIndex: null, score: Number.POSITIVE_INFINITY }
    }

    if (measurement.toolType === 'rect') {
      const inside = isPointInsideRectRoi(measurement.points, point)
      const pxLeft = Math.abs((point.x - bounds.left) * rect.width)
      const pxRight = Math.abs((bounds.right - point.x) * rect.width)
      const pxTop = Math.abs((point.y - bounds.top) * rect.height)
      const pxBottom = Math.abs((bounds.bottom - point.y) * rect.height)
      const edgeDistance = Math.min(pxLeft, pxRight, pxTop, pxBottom)
      const areaPenalty = (bounds.right - bounds.left) * rect.width * (bounds.bottom - bounds.top) * rect.height * 0.0001
      return {
        hit: inside,
        handleIndex: null,
        score: edgeDistance + areaPenalty
      }
    }
    const cx = (bounds.left + bounds.right) / 2
    const cy = (bounds.top + bounds.bottom) / 2
    const rx = Math.max((bounds.right - bounds.left) / 2, 1e-6)
    const ry = Math.max((bounds.bottom - bounds.top) / 2, 1e-6)
    const nx = (point.x - cx) / rx
    const ny = (point.y - cy) / ry
    const ellipseValue = nx * nx + ny * ny
    const radiusDelta = Math.abs(ellipseValue - 1.0)
    const areaPenalty = (bounds.right - bounds.left) * rect.width * (bounds.bottom - bounds.top) * rect.height * 0.0001
    return {
      hit: ellipseValue <= 1.0,
      handleIndex: null,
      score: radiusDelta * 100 + (ellipseValue < 0.72 ? 40 : 0) + areaPenalty
    }
  }

  if (measurement.toolType === 'angle' && measurement.points.length >= 3) {
    const firstDistance = pointToSegmentDistanceSquared(point, measurement.points[0], measurement.points[1], rect)
    const secondDistance = pointToSegmentDistanceSquared(point, measurement.points[1], measurement.points[2], rect)
    const distance = Math.min(firstDistance, secondDistance)
    const hitRadius = MEASUREMENT_HIT_RADIUS_PX * 1.2
    return {
      hit: distance <= hitRadius ** 2,
      handleIndex: null,
      score: distance
    }
  }

  return { hit: false, handleIndex: null, score: Number.POSITIVE_INFINITY }
}

export function findMeasurementAtPoint(
  measurements: MeasurementOverlay[],
  point: MeasurementDraftPoint,
  rect: DOMRect,
  excludeMeasurementId?: string
): { measurement: MeasurementOverlay; handleIndex: number | null } | null {
  let bestMatch: { measurement: MeasurementOverlay; handleIndex: number | null; score: number } | null = null
  for (const measurement of measurements) {
    if (measurement.measurementId === excludeMeasurementId) {
      continue
    }
    const result = isMeasurementHit(measurement, point, rect)
    if (!result.hit) {
      continue
    }
    if (!bestMatch || result.score <= bestMatch.score) {
      bestMatch = {
        measurement,
        handleIndex: result.handleIndex,
        score: result.score
      }
    }
  }
  return bestMatch ? { measurement: bestMatch.measurement, handleIndex: bestMatch.handleIndex } : null
}

export function resolveMeasurementPointerDownIntent(params: {
  committedMeasurements: MeasurementOverlay[]
  existingDraft: MeasurementDraft | null
  point: MeasurementDraftPoint
  rect: DOMRect
}): MeasurementPointerDownIntent {
  const { committedMeasurements, existingDraft, point, rect } = params

  if (existingDraft?.measurementId) {
    const handleIndex = findHandleIndexAtPoint(existingDraft.toolType, existingDraft.points, point, rect)
    if (handleIndex != null) {
      return { kind: 'edit_handle', handleIndex }
    }

    const currentDraftHit = isMeasurementHit(
      {
        measurementId: existingDraft.measurementId,
        toolType: existingDraft.toolType,
        points: existingDraft.points,
        freeformMode: existingDraft.freeformMode,
        pixelToViewport: existingDraft.pixelToViewport,
        labelLines: existingDraft.labelLines ?? []
      },
      point,
      rect
    )
    if (currentDraftHit.hit) {
      return { kind: 'move_draft' }
    }
  }

  const committedMeasurementHit = findMeasurementAtPoint(
    committedMeasurements,
    point,
    rect,
    existingDraft?.measurementId
  )
  if (committedMeasurementHit) {
    return {
      kind: 'select_committed',
      measurement: committedMeasurementHit.measurement
    }
  }

  if (existingDraft?.measurementId) {
    return { kind: 'clear_draft' }
  }

  return { kind: 'create_new' }
}

export function updateEditedMeasurementPoints(
  toolType: MeasurementToolType,
  points: MeasurementDraftPoint[],
  selectedHandleIndex: number,
  nextPoint: MeasurementDraftPoint
): MeasurementDraftPoint[] {
  if (isTwoPointLineMeasurement(toolType) || toolType === 'angle' || toolType === 'curve' || toolType === 'freeform') {
    return points.map((point, index) => (index === selectedHandleIndex ? nextPoint : point))
  }
  if ((toolType === 'rect' || toolType === 'ellipse') && points.length >= 2) {
    return updateEditedRectRoiPoints(points, selectedHandleIndex, nextPoint)
  }
  return points
}

export function translateMeasurementPoints(
  points: MeasurementDraftPoint[],
  deltaX: number,
  deltaY: number
): MeasurementDraftPoint[] {
  if (!points.length) {
    return points
  }

  function allowedDelta(axis: 'x' | 'y', requested: number): number {
    let min = Infinity, max = -Infinity
    for (const point of points) {
      min = Math.min(min, point[axis])
      max = Math.max(max, point[axis])
    }
    // Zoom or pan can already put handles outside. Include zero so starting
    // an edit never moves the ROI; oversized shapes can slide between edges.
    return Math.max(Math.min(0, -min, 1-max), Math.min(requested, Math.max(0, -min, 1-max)))
  }
  const clampedDeltaX = allowedDelta('x', deltaX), clampedDeltaY = allowedDelta('y', deltaY)

  return points.map((currentPoint) => ({
    x: currentPoint.x + clampedDeltaX,
    y: currentPoint.y + clampedDeltaY
  }))
}
