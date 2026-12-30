import { ZOOM_DRAG_LOG_SENSITIVITY, type ViewOperationType } from '@shared/viewerConstants'
import { drawingRect, remoteBuffer, visibleRaster } from '../../rendering/bitmapCoordinates'

export interface MobileGesturePoint {
  x: number
  y: number
}

export type MobileTwoFingerGestureMode = 'pending' | 'scroll' | 'zoom'

export interface MobilePinchCanvas {
  canvasWidth: number
  canvasHeight: number
  anchorX: number
  anchorY: number
}

// Track the first contact even when a drawing tool owns it. A second
// contact takes over before a pane switch or a second tool action.
export function trackMobileContact<Point extends MobileGesturePoint>(
  contacts: Map<number, Point>,
  event: PointerEvent,
  point: Point,
  beginPinch: () => void
): boolean {
  contacts.set(event.pointerId, point)
  if (contacts.size < 2) return false
  event.preventDefault()
  if (event.currentTarget instanceof HTMLElement) {
    event.currentTarget.setPointerCapture?.(event.pointerId)
  }
  if (contacts.size === 2) beginPinch()
  return true
}

export function getMobilePinchCanvas(
  element: HTMLElement | null,
  center: MobileGesturePoint | null,
  kind: 'slice' | 'volume' = 'slice'
): MobilePinchCanvas | null {
  if (!element || !center) return null
  const rect = element.getBoundingClientRect()
  if (!(rect.width > 0 && rect.height > 0)) return null
  // Server image coordinates start at the first sample center. Keep the
  // gesture sensitivity tied to the host size, even for a letterboxed frame.
  const surface = kind === 'slice' ? visibleRaster(element) : null
  const area = remoteBuffer(surface) ? drawingRect(surface) : rect
  if (!(area.width > 0 && area.height > 0)) return null
  const anchorX = (center.x - area.left) * (rect.width / area.width)
  const anchorY = (center.y - area.top) * (rect.height / area.height)
  if (![rect.width, rect.height, anchorX, anchorY].every(Number.isFinite)) return null
  return { canvasWidth: rect.width, canvasHeight: rect.height, anchorX, anchorY }
}

// Local slices and the image server both apply exp(-sensitivity * dy / height)
// to the zoom captured at drag start. Invert that mapping once per sample, so
// pinching by the same ratio works in tall, short and split viewports alike.
export function mobilePinchDeltaY(
  initial: number,
  distance: number,
  canvas: MobilePinchCanvas | null
): number {
  if (!Number.isFinite(initial) || !Number.isFinite(distance) || initial < 1 || distance < 0) return 0
  if (!canvas) return initial - distance
  return -Math.log(Math.max(1, distance) / initial) * canvas.canvasHeight / ZOOM_DRAG_LOG_SENSITIVITY
}

export interface MobileTwoFingerGestureSample {
  initialCenter: MobileGesturePoint
  initialDistance: number
  currentCenter: MobileGesturePoint
  currentDistance: number
}

const MOBILE_PINCH_DISTANCE_THRESHOLD_PX = 6
const MOBILE_PINCH_DISTANCE_RATIO_THRESHOLD = 0.035
const MOBILE_TWO_FINGER_SCROLL_THRESHOLD_PX = 8

export function classifyMobileTwoFingerGesture(sample: MobileTwoFingerGestureSample): MobileTwoFingerGestureMode {
  const distanceDelta = Math.abs(sample.currentDistance - sample.initialDistance)
  const relativeDistanceDelta = distanceDelta / Math.max(sample.initialDistance, 1)
  if (
    distanceDelta >= MOBILE_PINCH_DISTANCE_THRESHOLD_PX ||
    relativeDistanceDelta >= MOBILE_PINCH_DISTANCE_RATIO_THRESHOLD
  ) {
    return 'zoom'
  }
  const centerDeltaX = sample.currentCenter.x - sample.initialCenter.x
  const centerDeltaY = sample.currentCenter.y - sample.initialCenter.y
  if (
    Math.abs(centerDeltaY) >= MOBILE_TWO_FINGER_SCROLL_THRESHOLD_PX &&
    Math.abs(centerDeltaY) >= Math.abs(centerDeltaX)
  ) {
    return 'scroll'
  }
  return 'pending'
}

export interface MobileViewportDrag<ViewportKey extends string = string> extends Partial<MobilePinchCanvas> {
  deltaX: number
  deltaY: number
  opType: ViewOperationType
  phase: 'start' | 'move' | 'end'
  viewportKey: ViewportKey
  canvasX?: number
  canvasY?: number
  interactionId?: string
}

export type MobileViewportDragMove<ViewportKey extends string = string> =
  Omit<MobileViewportDrag<ViewportKey>, 'phase'> & { force?: boolean }

export const MOBILE_VIEWPORT_DRAG_MOVE_THRESHOLD = 1.25

export function getMobileGestureDistance(points: readonly MobileGesturePoint[]): number {
  if (points.length < 2) {
    return 0
  }
  const [a, b] = points
  return Math.hypot(a.x - b.x, a.y - b.y)
}

export function getMobileGestureCenter(points: readonly MobileGesturePoint[]): MobileGesturePoint | null {
  if (points.length < 2) {
    return null
  }
  const [a, b] = points
  return {
    x: (a.x + b.x) / 2,
    y: (a.y + b.y) / 2
  }
}

export function exceedsMobileDragThreshold(
  deltaX: number,
  deltaY: number,
  threshold = MOBILE_VIEWPORT_DRAG_MOVE_THRESHOLD
): boolean {
  return Math.abs(deltaX) >= threshold || Math.abs(deltaY) >= threshold
}

export function createMobileViewportDragMoveQueue<ViewportKey extends string>(
  emitMove: (move: MobileViewportDragMove<ViewportKey>) => void
) {
  let pendingFrame: number | null = null
  let pendingMoves: Array<MobileViewportDragMove<ViewportKey>> = []

  function flush(): void {
    if (pendingFrame != null) {
      window.cancelAnimationFrame(pendingFrame)
      pendingFrame = null
    }

    const moves = pendingMoves
    pendingMoves = []
    const latest = new Map<string, MobileViewportDragMove<ViewportKey>>()
    for (const move of moves) {
      const key = `${move.viewportKey}:${move.opType}`
      latest.set(key, move)
    }

    latest.forEach(emitMove)
  }

  function cancel(): void {
    if (pendingFrame != null) {
      window.cancelAnimationFrame(pendingFrame)
      pendingFrame = null
    }
    pendingMoves = []
  }

  function push(move: MobileViewportDragMove<ViewportKey>): void {
    if (!move.force && !exceedsMobileDragThreshold(move.deltaX, move.deltaY)) {
      return
    }
    pendingMoves.push(move)
    if (pendingFrame != null) {
      return
    }
    pendingFrame = window.requestAnimationFrame(() => {
      pendingFrame = null
      flush()
    })
  }

  return {
    cancel,
    flush,
    push
  }
}
