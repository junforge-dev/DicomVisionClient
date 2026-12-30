<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { STACK_OPERATION_PREFIX, VIEW_OPERATION_TYPES, type ViewOperationType } from '@shared/viewerConstants'
import { checkedClipToken, clipOrigin, type ClipOrigin, type ClipStroke } from '../../composables/workspace/volume/volumeClipFrame'
import VolumeView from '../../components/viewer/views/VolumeView.vue'
import type { MeasurementDraft, MeasurementDraftPoint, ViewerTabItem, VolumeClipMode, WorkspaceReadyPayload } from '../../types/viewer'
import type { VolumeOrientationFace } from '../../composables/workspace/volume/volumeOrientation'
import {
  classifyMobileTwoFingerGesture,
  createMobileViewportDragMoveQueue,
  getMobileGestureCenter,
  getMobileGestureDistance,
  getMobilePinchCanvas,
  mobilePinchDeltaY,
  type MobilePinchCanvas,
  type MobileViewportDrag,
  type MobileViewportDragMove
} from './mobileViewportGesture'

type PointerPoint = {
  x: number
  y: number
}

type ViewportCanvasPoint = {
  x: number
  y: number
  canvasX: number
  canvasY: number
  canvasWidth: number
  canvasHeight: number
}

const props = defineProps<{
  activeOperation: string
  activeTab: ViewerTabItem | null
  canStartGesture: () => boolean
}>()

const emit = defineEmits<{
  activeViewportChange: [viewportKey: string]
  viewportDrag: [payload: MobileViewportDrag]
  volumeOrientationSelect: [face: VolumeOrientationFace]
  volumeClip: [payload: ClipStroke]
  workspaceReady: [payload: WorkspaceReadyPayload]
}>()

const viewportHostRef = ref<HTMLElement | null>(null)
const volumeTab = computed(() => (props.activeTab?.viewType === '3D' ? props.activeTab : null))
const clipDraft = ref<MeasurementDraft | null>(null)
const activePointers = new Map<number, PointerPoint>()

let lastPrimaryPoint: PointerPoint | null = null
let pendingDragOperation: ViewOperationType | null = null
let activeDragOperation: ViewOperationType | null = null
let initialPinchDistance = 0
let pinchCanvas: MobilePinchCanvas | null = null
let initialPinchCenter: PointerPoint | null = null
const pinchPointerMoveCounts = new Map<number, number>()
let isPinching = false
let totalDragDeltaX = 0
let totalDragDeltaY = 0
let activeRotate3dInteractionId: string | null = null
let lastRotationMove: MobileViewportDragMove<'volume'> | null = null
let activeClipMode: VolumeClipMode | null = null
let clipStart: ClipOrigin | null = null

const VOLUME_CLIP_MIN_POLYGON_AREA = 0.0008
const VOLUME_CLIP_MAX_POINTS = 240
const VOLUME_CLIP_SIMPLIFY_EPSILON = 0.0025

function getPolygonArea(points: MeasurementDraftPoint[]): number {
  if (points.length < 3) {
    return 0
  }
  let area = 0
  for (let index = 0; index < points.length; index += 1) {
    const point = points[index]!
    const nextPoint = points[(index + 1) % points.length]!
    area += point.x * nextPoint.y - nextPoint.x * point.y
  }
  return Math.abs(area) / 2
}

function areClipPointsClose(first: MeasurementDraftPoint, second: MeasurementDraftPoint): boolean {
  return Math.hypot(first.x - second.x, first.y - second.y) < 0.006
}

function getPointSegmentDistance(point: MeasurementDraftPoint, start: MeasurementDraftPoint, end: MeasurementDraftPoint): number {
  const dx = end.x - start.x
  const dy = end.y - start.y
  const lengthSquared = dx * dx + dy * dy
  if (lengthSquared <= 1e-12) {
    return Math.hypot(point.x - start.x, point.y - start.y)
  }
  const t = Math.max(0, Math.min(1, ((point.x - start.x) * dx + (point.y - start.y) * dy) / lengthSquared))
  return Math.hypot(point.x - (start.x + t * dx), point.y - (start.y + t * dy))
}

function simplifyClipPolyline(points: MeasurementDraftPoint[], epsilon: number): MeasurementDraftPoint[] {
  if (points.length <= 2) {
    return points
  }

  let farthestIndex = -1
  let farthestDistance = 0
  const start = points[0]!
  const end = points[points.length - 1]!
  for (let index = 1; index < points.length - 1; index += 1) {
    const distance = getPointSegmentDistance(points[index]!, start, end)
    if (distance > farthestDistance) {
      farthestDistance = distance
      farthestIndex = index
    }
  }

  if (farthestDistance <= epsilon || farthestIndex < 0) {
    return [start, end]
  }

  const left = simplifyClipPolyline(points.slice(0, farthestIndex + 1), epsilon)
  const right = simplifyClipPolyline(points.slice(farthestIndex), epsilon)
  return [...left.slice(0, -1), ...right]
}

function capClipPoints(points: MeasurementDraftPoint[], maxPoints: number): MeasurementDraftPoint[] {
  if (points.length <= maxPoints) {
    return points
  }
  const capped: MeasurementDraftPoint[] = []
  const lastIndex = points.length - 1
  for (let index = 0; index < maxPoints; index += 1) {
    capped.push(points[Math.round((index * lastIndex) / (maxPoints - 1))]!)
  }
  return capped
}

function simplifyClipPoints(points: MeasurementDraftPoint[]): MeasurementDraftPoint[] {
  if (points.length <= 3) {
    return points
  }
  const firstPoint = points[0]!
  const lastPoint = points[points.length - 1]!
  const openPoints = areClipPointsClose(firstPoint, lastPoint) ? points.slice(0, -1) : points
  const simplifiedPoints = simplifyClipPolyline(openPoints, VOLUME_CLIP_SIMPLIFY_EPSILON)
  const safePoints = simplifiedPoints.length >= 3 ? simplifiedPoints : openPoints.slice(0, 3)
  return capClipPoints(safePoints, VOLUME_CLIP_MAX_POINTS)
}

function finalizeClipPoints(points: MeasurementDraftPoint[]): MeasurementDraftPoint[] {
  if (points.length < 3) {
    return []
  }
  const finalizedPoints = simplifyClipPoints(points.map((point) => ({
    x: Math.max(0, Math.min(1, point.x)),
    y: Math.max(0, Math.min(1, point.y))
  })))
  if (finalizedPoints.length < 3) {
    return []
  }
  const firstPoint = finalizedPoints[0]!
  const lastPoint = finalizedPoints[finalizedPoints.length - 1]!
  if (firstPoint.x !== lastPoint.x || firstPoint.y !== lastPoint.y) {
    finalizedPoints.push({ ...firstPoint })
  }
  if (getPolygonArea(finalizedPoints) < VOLUME_CLIP_MIN_POLYGON_AREA) {
    return []
  }
  return finalizedPoints
}

const dragMoveQueue = createMobileViewportDragMoveQueue<'volume'>((move: MobileViewportDragMove<'volume'>) => {
  // A pointerup can repeat a position that the previous animation frame
  // already sent. Suppress that preview only after coalescing, never the end.
  if (move.opType === VIEW_OPERATION_TYPES.rotate3d && move.interactionId && move.canvasX != null) {
    if (
      lastRotationMove?.interactionId === move.interactionId &&
      lastRotationMove.canvasX === move.canvasX && lastRotationMove.canvasY === move.canvasY &&
      lastRotationMove.canvasWidth === move.canvasWidth && lastRotationMove.canvasHeight === move.canvasHeight
    ) return
    lastRotationMove = move
  }
  const payload: MobileViewportDrag<'volume'> = {
    deltaX: move.deltaX,
    deltaY: move.deltaY,
    opType: move.opType,
    phase: 'move',
    viewportKey: move.viewportKey,
    ...(move.opType === VIEW_OPERATION_TYPES.zoom && pinchCanvas)
  }
  if (
    move.canvasX != null &&
    move.canvasY != null &&
    move.canvasWidth != null &&
    move.canvasHeight != null
  ) {
    payload.canvasX = move.canvasX
    payload.canvasY = move.canvasY
    payload.canvasWidth = move.canvasWidth
    payload.canvasHeight = move.canvasHeight
  }
  if (move.interactionId) {
    payload.interactionId = move.interactionId
  }
  emit('viewportDrag', payload)
})

function emitWorkspaceReady(): void {
  const element = viewportHostRef.value
  const volumeElement = element?.querySelector<HTMLElement>('[data-viewport-key="volume"]') ?? element
  emit('workspaceReady', {
    element,
    viewportKey: 'volume',
    viewportElements: {
      volume: volumeElement
    }
  })
}

function normalizeOperation(operation: string): string {
  return operation.startsWith(STACK_OPERATION_PREFIX) ? operation.slice(STACK_OPERATION_PREFIX.length) : operation
}

function resolveDragOperation(): ViewOperationType {
  const operation = normalizeOperation(props.activeOperation)
  if (
    operation === VIEW_OPERATION_TYPES.pan ||
    operation === VIEW_OPERATION_TYPES.zoom ||
    operation === VIEW_OPERATION_TYPES.window ||
    operation === VIEW_OPERATION_TYPES.rotate3d
  ) {
    return operation
  }
  return VIEW_OPERATION_TYPES.rotate3d
}

function getVolumeClipMode(): VolumeClipMode | null {
  const operation = normalizeOperation(props.activeOperation)
  if (operation === 'volumeClip:inside') {
    return 'inside'
  }
  if (operation === 'volumeClip:outside') {
    return 'outside'
  }
  return null
}

function getPoint(event: PointerEvent): PointerPoint {
  return {
    x: event.clientX,
    y: event.clientY
  }
}

function getVolumeViewportElement(): HTMLElement | null {
  const host = viewportHostRef.value
  return host?.querySelector<HTMLElement>('[data-viewport-key="volume"]') ?? host
}

function getCanvasPoint(point: PointerPoint): ViewportCanvasPoint | null {
  const element = getVolumeViewportElement()
  const rect = element?.getBoundingClientRect()
  if (!rect?.width || !rect.height) {
    return null
  }

  const canvasX = point.x - rect.left
  const canvasY = point.y - rect.top
  return {
    x: Math.max(0, Math.min(1, canvasX / rect.width)),
    y: Math.max(0, Math.min(1, canvasY / rect.height)),
    canvasX,
    canvasY,
    canvasWidth: rect.width,
    canvasHeight: rect.height
  }
}

function getNormalizedClipPoint(point: PointerPoint): MeasurementDraftPoint | null {
  const canvasPoint = getCanvasPoint(point)
  if (!canvasPoint) {
    return null
  }
  return {
    x: canvasPoint.x,
    y: canvasPoint.y
  }
}

function clearClipDraft(): void {
  clipDraft.value = null
  activeClipMode = null
  clipStart = null
}

function appendClipPoint(point: PointerPoint): MeasurementDraftPoint[] {
  const normalizedPoint = getNormalizedClipPoint(point)
  if (!normalizedPoint) {
    return clipDraft.value?.points ?? []
  }
  const currentPoints = clipDraft.value?.points ?? []
  const lastPoint = currentPoints[currentPoints.length - 1]
  if (lastPoint && Math.hypot(normalizedPoint.x - lastPoint.x, normalizedPoint.y - lastPoint.y) < 0.003) {
    return currentPoints
  }
  const points = [...currentPoints, normalizedPoint]
  clipDraft.value = {
    toolType: 'freeform',
    points
  }
  return points
}

function beginClip(point: PointerPoint): boolean {
  const mode = getVolumeClipMode()
  if (!mode) {
    return false
  }
  activeClipMode = mode
  clipStart = clipOrigin(volumeTab.value, 'volume')
  const normalizedPoint = getNormalizedClipPoint(point)
  clipDraft.value = normalizedPoint
    ? {
        toolType: 'freeform',
        points: [normalizedPoint]
      }
    : null
  return true
}

function finishClip(point: PointerPoint): boolean {
  if (!activeClipMode) {
    return false
  }
  const mode = activeClipMode
  const points = appendClipPoint(point)
  const finalizedPoints = finalizeClipPoints(points)
  if (finalizedPoints.length >= 3) {
    emit('volumeClip', {
      origin: clipStart,
      viewportKey: 'volume',
      mode,
      points: finalizedPoints
    })
  }
  clearClipDraft()
  return true
}

function createRotate3dInteractionId(): string {
  return globalThis.crypto?.randomUUID?.() ?? `rotate3d-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`
}

function getPinchDistance(): number {
  return getMobileGestureDistance(Array.from(activePointers.values()))
}

function getPinchCenter(): PointerPoint | null {
  return getMobileGestureCenter(Array.from(activePointers.values()))
}

function emitViewportDragStart(opType: ViewOperationType, point?: PointerPoint | null): void {
  const canvasPoint = opType === VIEW_OPERATION_TYPES.rotate3d && point ? getCanvasPoint(point) : null
  const payload: MobileViewportDrag<'volume'> = {
    deltaX: canvasPoint?.x ?? 0,
    deltaY: canvasPoint?.y ?? 0,
    opType,
    phase: 'start',
    viewportKey: 'volume',
    ...(opType === VIEW_OPERATION_TYPES.zoom && pinchCanvas)
  }
  if (canvasPoint) {
    payload.canvasX = canvasPoint.canvasX
    payload.canvasY = canvasPoint.canvasY
    payload.canvasWidth = canvasPoint.canvasWidth
    payload.canvasHeight = canvasPoint.canvasHeight
  }
  if (opType === VIEW_OPERATION_TYPES.rotate3d && activeRotate3dInteractionId) {
    payload.interactionId = activeRotate3dInteractionId
  }
  emit('viewportDrag', payload)
}

function emitViewportDragEnd(opType: ViewOperationType, point?: PointerPoint | null): void {
  const canvasPoint = opType === VIEW_OPERATION_TYPES.rotate3d && point ? getCanvasPoint(point) : null
  const payload: MobileViewportDrag<'volume'> = {
    deltaX: canvasPoint?.x ?? totalDragDeltaX,
    deltaY: canvasPoint?.y ?? totalDragDeltaY,
    opType,
    phase: 'end',
    viewportKey: 'volume',
    ...(opType === VIEW_OPERATION_TYPES.zoom && pinchCanvas)
  }
  if (canvasPoint) {
    payload.canvasX = canvasPoint.canvasX
    payload.canvasY = canvasPoint.canvasY
    payload.canvasWidth = canvasPoint.canvasWidth
    payload.canvasHeight = canvasPoint.canvasHeight
  }
  if (opType === VIEW_OPERATION_TYPES.rotate3d && activeRotate3dInteractionId) {
    payload.interactionId = activeRotate3dInteractionId
  }
  emit('viewportDrag', payload)
}

function emitViewportDragMove(deltaX: number, deltaY: number, opType: ViewOperationType, point?: PointerPoint | null): void {
  if (opType === VIEW_OPERATION_TYPES.rotate3d && point) {
    const canvasPoint = getCanvasPoint(point)
    if (canvasPoint) {
      dragMoveQueue.push({
        deltaX: canvasPoint.x,
        deltaY: canvasPoint.y,
        opType,
        viewportKey: 'volume',
        canvasX: canvasPoint.canvasX,
        canvasY: canvasPoint.canvasY,
        canvasWidth: canvasPoint.canvasWidth,
        canvasHeight: canvasPoint.canvasHeight,
        interactionId: activeRotate3dInteractionId ?? undefined,
        force: true
      })
      return
    }
  }

  dragMoveQueue.push({ deltaX, deltaY, opType, viewportKey: 'volume' })
}

function flushPendingDragMoves(): void {
  dragMoveQueue.flush()
}

function cancelPendingDragMoves(): void {
  dragMoveQueue.cancel()
}

function beginDrag(operation: ViewOperationType, point: PointerPoint): void {
  pendingDragOperation = null
  activeDragOperation = operation
  activeRotate3dInteractionId = operation === VIEW_OPERATION_TYPES.rotate3d ? createRotate3dInteractionId() : null
  lastPrimaryPoint = point
  totalDragDeltaX = 0
  totalDragDeltaY = 0
  emitViewportDragStart(operation, point)
}

function endDrag(): void {
  pendingDragOperation = null
  flushPendingDragMoves()
  if (activeDragOperation) {
    emitViewportDragEnd(activeDragOperation, lastPrimaryPoint)
  }
  activeDragOperation = null
  activeRotate3dInteractionId = null
  lastRotationMove = null
  lastPrimaryPoint = null
  totalDragDeltaX = 0
  totalDragDeltaY = 0
}

function beginPinch(): void {
  endDrag()
  isPinching = true
  initialPinchDistance = getPinchDistance()
  initialPinchCenter = getPinchCenter()
  pinchCanvas = getMobilePinchCanvas(getVolumeViewportElement(), initialPinchCenter, 'volume')
  pinchPointerMoveCounts.clear()
}

function updatePinch(pointerId: number, releasing = false): void {
  const center = getPinchCenter()
  if (!center || !initialPinchCenter) return
  const distance = getPinchDistance()
  const dx = center.x - initialPinchCenter.x
  const dy = center.y - initialPinchCenter.y
  if (!activeDragOperation) {
    // Touch events for both fingers arrive separately. Wait for a pair or a moving finger.
    const count = (pinchPointerMoveCounts.get(pointerId) ?? 0) + 1
    pinchPointerMoveCounts.set(pointerId, count)
    if (!releasing && pinchPointerMoveCounts.size < 2 && count < 2) return
    // A below-threshold step still consumes both pointer events. Comparing
    // only one half of the next pan step would look like a pinch.
    pinchPointerMoveCounts.clear()
    const mode = classifyMobileTwoFingerGesture({
      initialCenter: initialPinchCenter,
      initialDistance: initialPinchDistance,
      currentCenter: center,
      currentDistance: distance
    })
    if (mode === 'pending' && Math.hypot(dx, dy) < 8) return
    // A 3D view accepts only one interaction at a time, including the final displacement.
    activeDragOperation = mode === 'zoom' ? VIEW_OPERATION_TYPES.zoom : VIEW_OPERATION_TYPES.pan
    emitViewportDragStart(activeDragOperation)
  }
  const zoom = activeDragOperation === VIEW_OPERATION_TYPES.zoom
  totalDragDeltaX = zoom ? 0 : dx
  totalDragDeltaY = zoom ? mobilePinchDeltaY(initialPinchDistance, distance, pinchCanvas) : dy
  if (!releasing) emitViewportDragMove(totalDragDeltaX, totalDragDeltaY, activeDragOperation)
}

function clearPinch(): void {
  isPinching = false
  initialPinchDistance = 0
  initialPinchCenter = null
  pinchCanvas = null
  pinchPointerMoveCounts.clear()
}

function handleViewportClick(viewportKey: string): void {
  emit('activeViewportChange', viewportKey)
}

function handlePointerDown(event: PointerEvent): void {
  event.preventDefault()
  if (!props.canStartGesture() || activePointers.size >= 2) return
  emit('activeViewportChange', 'volume')
  const point = getPoint(event)
  activePointers.set(event.pointerId, point)
  if (activeClipMode) {
    clearClipDraft()
    activePointers.clear()
    return
  }
  if (activePointers.size === 1 && beginClip(point)) {
    return
  }
  if (activePointers.size === 2) {
    beginPinch()
    return
  }
  // A stationary contact may just be the first half of a pinch. Even an
  // empty start/end pair asks the server to render a full-resolution image.
  pendingDragOperation = resolveDragOperation()
}

function handlePointerMove(event: PointerEvent): void {
  const previousPoint = activePointers.get(event.pointerId)
  if (!previousPoint) {
    return
  }
  event.preventDefault()
  const nextPoint = getPoint(event)
  activePointers.set(event.pointerId, nextPoint)

  if (activeClipMode) {
    if (clipStart?.token && !checkedClipToken(clipStart, clipOrigin(volumeTab.value, 'volume'))) {
      clipStart = null
    }
    appendClipPoint(nextPoint)
    return
  }

  if (isPinching) {
    updatePinch(event.pointerId)
    return
  }

  if (nextPoint.x === previousPoint.x && nextPoint.y === previousPoint.y) return
  if (!activeDragOperation) beginDrag(pendingDragOperation ?? resolveDragOperation(), previousPoint)
  const lastPoint = lastPrimaryPoint ?? previousPoint
  const deltaX = nextPoint.x - lastPoint.x
  const deltaY = nextPoint.y - lastPoint.y
  lastPrimaryPoint = nextPoint
  if (activeDragOperation && (deltaX || deltaY)) {
    totalDragDeltaX += deltaX
    totalDragDeltaY += deltaY
    emitViewportDragMove(totalDragDeltaX, totalDragDeltaY, activeDragOperation, nextPoint)
  }
}

function handlePointerUp(event: PointerEvent): void {
  const previousPoint = activePointers.get(event.pointerId)
  if (!previousPoint) return
  event.preventDefault()
  const releasePoint = getPoint(event)
  if (isPinching) {
    activePointers.set(event.pointerId, releasePoint)
    updatePinch(event.pointerId, true)
  }
  activePointers.delete(event.pointerId)
  if (activeClipMode) {
    if (activePointers.size === 0) {
      finishClip(releasePoint)
    }
    return
  }
  if (isPinching) {
    endDrag()
    clearPinch()
    return
  }
  // A release can carry the only displacement of a short single-finger drag.
  if (pendingDragOperation && (releasePoint.x !== previousPoint.x || releasePoint.y !== previousPoint.y)) {
    beginDrag(pendingDragOperation, previousPoint)
  }
  if (activeDragOperation) {
    if (lastPrimaryPoint) {
      totalDragDeltaX += releasePoint.x - lastPrimaryPoint.x
      totalDragDeltaY += releasePoint.y - lastPrimaryPoint.y
    }
    lastPrimaryPoint = releasePoint
    if (activeDragOperation === VIEW_OPERATION_TYPES.rotate3d) {
      emitViewportDragMove(0, 0, activeDragOperation, releasePoint)
    }
  }
  endDrag()
}

function handlePointerCancel(event: PointerEvent): void {
  if (!activePointers.has(event.pointerId)) return
  activePointers.clear()
  if (activeClipMode) {
    clearClipDraft()
    return
  }
  endDrag()
  clearPinch()
}

function discardGestures(): void {
  activePointers.clear()
  pendingDragOperation = null
  activeDragOperation = null
  activeRotate3dInteractionId = null
  lastRotationMove = null
  lastPrimaryPoint = null
  totalDragDeltaX = 0
  totalDragDeltaY = 0
  cancelPendingDragMoves()
  clearClipDraft()
  clearPinch()
}

// The workspace interrupts drags it already owns. Also drop contacts that
// have not sent a start yet, even if a reconnect finishes in this tick.
watch(() => props.canStartGesture(), discardGestures, { flush: 'sync' })
const portrait = window.matchMedia?.('(orientation: portrait)')
function discardHiddenGestures(): void {
  if (document.hidden) discardGestures()
}
onMounted(() => {
  document.addEventListener('visibilitychange', discardHiddenGestures)
  window.addEventListener('pagehide', discardGestures)
  portrait?.addEventListener?.('change', discardGestures)
  void nextTick(emitWorkspaceReady)
})
onBeforeUnmount(() => {
  document.removeEventListener('visibilitychange', discardHiddenGestures)
  window.removeEventListener('pagehide', discardGestures)
  portrait?.removeEventListener?.('change', discardGestures)
  discardGestures()
})

watch(
  [() => volumeTab.value?.key, () => volumeTab.value?.viewId, () => volumeTab.value?.seriesId],
  () => {
    discardGestures()
    void nextTick(emitWorkspaceReady)
  },
  { flush: 'sync' }
)
</script>

<template>
  <section ref="viewportHostRef" class="mobile-volume-viewport" data-testid="mobile-volume-viewport">
    <VolumeView
      v-if="volumeTab"
      :active-tab="volumeTab"
      :active-operation="activeOperation"
      :draft-measurement="clipDraft"
      :draft-measurement-mode="clipDraft ? 'draft' : null"
      @pointer-cancel="handlePointerCancel"
      @pointer-down="handlePointerDown"
      @pointer-move="handlePointerMove"
      @pointer-up="handlePointerUp"
      @viewport-click="handleViewportClick"
      @volume-orientation-select="emit('volumeOrientationSelect', $event)"
    />
  </section>
</template>

<style scoped>
.mobile-volume-viewport {
  width: 100%;
  height: 100%;
  min-height: 0;
  overflow: hidden;
  background: #02050a;
  touch-action: none;
}

.mobile-volume-viewport :deep(.viewer-viewport--active) {
  border-color: transparent !important;
  box-shadow: none !important;
  outline: 0 !important;
}

.mobile-volume-viewport :deep(img) {
  user-select: none;
  -webkit-user-drag: none;
}
</style>
