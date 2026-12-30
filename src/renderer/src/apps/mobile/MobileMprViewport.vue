<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { STACK_OPERATION_PREFIX, VIEW_OPERATION_TYPES, type ViewOperationType } from '@shared/viewerConstants'
import AppIcon from '../../components/AppIcon.vue'
import ViewportVoiOverlay from '../../components/viewer/overlays/ViewportVoiOverlay.vue'
import ViewerCanvasStage from '../../components/viewer/views/ViewerCanvasStage.vue'
import { resolveFourDSelection } from '../../composables/workspace/views/fourDPhaseState'
import { mprSegmentationSource } from '../../composables/measurements/mprSegmentationThreshold'
import { visibleMprDrawings } from '../../composables/workspace/overlays/drawingVisibility'
import { useViewerWorkspacePointer } from '../../composables/measurements/useViewerWorkspacePointer'
import type {
  AnnotationDraft,
  AnnotationOverlay,
  AnnotationSize,
  CornerInfo,
  MeasurementDraft,
  MeasurementDraftPoint,
  MeasurementToolType,
  MprCrosshairInteractionPayload,
  MprSegmentationConfig,
  MprSegmentationConfigActionType,
  MprViewportKey,
  OrientationInfo,
  ScaleBarInfo,
  ViewerMtfItem,
  ViewerTabItem,
  WindowLevelInfo,
  WorkspaceReadyPayload
} from '../../types/viewer'
import {
  classifyMobileTwoFingerGesture,
  createMobileViewportDragMoveQueue,
  getMobileGestureCenter,
  getMobileGestureDistance,
  getMobilePinchCanvas,
  mobilePinchDeltaY,
  trackMobileContact,
  type MobilePinchCanvas,
  type MobileTwoFingerGestureMode,
  type MobileViewportDrag,
  type MobileViewportDragMove
} from './mobileViewportGesture'
import { usePaintedStack, useReportStackPaint } from '../../composables/workspace/slices/usePaintedStack'
import { getSliceViewport } from '../../rendering/slice/runtime'
import { provideDrawingHandoff } from '../../composables/workspace/slices/drawingHandoff'

const MPR_VIEWPORTS: Array<{ key: MprViewportKey; label: string }> = [
  { key: 'mpr-ax', label: 'AX' },
  { key: 'mpr-cor', label: 'COR' },
  { key: 'mpr-sag', label: 'SAG' }
]

type PointerPoint = {
  viewportKey: MprViewportKey
  x: number
  y: number
}

type FloatingTogglePosition = {
  left: number
  top: number
}

type FloatingToggleDragState = {
  pointerId: number
  startX: number
  startY: number
  baseLeft: number
  baseTop: number
  moved: boolean
}

const REFERENCE_TOGGLE_DRAG_THRESHOLD = 4
const REFERENCE_TOGGLE_MARGIN = 6
const REFERENCE_TOGGLE_SIZE = 36

const props = withDefaults(defineProps<{
  activeMprViewportKey: MprViewportKey
  activeOperation: string
  activeTab: ViewerTabItem | null
  annotationPointerCancel?: (event?: PointerEvent) => boolean
  annotationPointerDown?: (event: PointerEvent, viewportKey: string) => boolean
  annotationPointerLeave?: (viewportKey: string) => void
  annotationPointerMove?: (event: PointerEvent) => boolean
  annotationPointerUp?: (event: PointerEvent) => boolean
  getAnnotations?: (viewportKey: string) => AnnotationOverlay[]
  getDraftAnnotation?: (viewportKey: string) => AnnotationDraft | null
  getMtfItems?: (viewportKey: string) => ViewerMtfItem[]
  isViewLoading: boolean
  mprSegmentationConfig?: MprSegmentationConfig | null
  mprSegmentationDefaultThresholdColor?: string
  mprSegmentationDefaultVoiColor?: string
  scrollThreshold?: number
  selectedMtfId?: string | null
  showReferenceThumbnails?: boolean
}>(), {
  getAnnotations: () => [],
  getDraftAnnotation: () => null,
  getMtfItems: () => [],
  mprSegmentationConfig: null,
  mprSegmentationDefaultThresholdColor: undefined,
  mprSegmentationDefaultVoiColor: undefined,
  scrollThreshold: 28,
  showReferenceThumbnails: true
})

const emit = defineEmits<{
  projectionFrame: [viewportKey: MprViewportKey, source?: string]
  activeViewportChange: [viewportKey: string]
  clearMtf: [payload?: { mtfId?: string | null }]
  copyAnnotation: [payload: { viewportKey: string; annotationId: string }]
  copySelectedMtf: [viewportKey: string]
  deleteAnnotation: [payload: { viewportKey: string; annotationId: string }]
  hoverViewportChange: [payload: { viewportKey: string; x: number | null; y: number | null; row?: number | null; col?: number | null }]
  measurementCreate: [payload: { viewportKey: string; toolType: MeasurementToolType; points: MeasurementDraftPoint[]; measurementId?: string; labelLines?: string[] }]
  measurementDelete: [payload: { viewportKey: string; measurementId: string }]
  mtfCommit: [payload: { viewportKey: string; points: MeasurementDraftPoint[]; mtfId?: string }]
  openMtfCurve: []
  selectMtf: [payload: { mtfId: string | null }]
  mprCrosshair: [payload: MprCrosshairInteractionPayload]
  mprSegmentationConfigChange: [config: MprSegmentationConfig, actionType?: MprSegmentationConfigActionType]
  mprSegmentationModeChange: [mode: 'segmentation:threshold' | 'segmentation:voi', viewportKey?: string | null]
  updateAnnotationColor: [payload: { viewportKey: string; annotationId: string; color: string }]
  updateAnnotationSize: [payload: { viewportKey: string; annotationId: string; size: AnnotationSize }]
  updateAnnotationText: [payload: { viewportKey: string; annotationId: string; text: string }]
  viewportDrag: [payload: MobileViewportDrag]
  viewportWheel: [payload: { viewportKey: string; deltaY: number; exact?: boolean }]
  workspaceReady: [payload: WorkspaceReadyPayload]
}>()

const viewportHostRef = ref<HTMLElement | null>(null)
const referenceToggle = ref<HTMLButtonElement | null>(null)
const activeTabRef = computed(() => props.activeTab)
const activeOperationRef = computed(() => props.activeOperation)
const activeScrollPointer = ref<{ pointerId: number; viewportKey: MprViewportKey; y: number; accumulator: number } | null>(null)
const activePointers = new Map<number, PointerPoint>()
const handoffDrawing = provideDrawingHandoff()
const workspacePointerIds = new Set<number>()
const emptyCornerInfo: CornerInfo = {
  topLeft: [],
  topRight: [],
  bottomLeft: [],
  bottomRight: []
}
const emptyOrientationInfo: OrientationInfo = {
  top: null,
  right: null,
  bottom: null,
  left: null,
  volumeQuaternion: null
}

let activeDragOperation: ViewOperationType | null = null
let activeDragViewportKey: MprViewportKey | null = null
let lastPrimaryPoint: PointerPoint | null = null
let totalDragDeltaX = 0
let totalDragDeltaY = 0
let pinchScrollAccumulator = 0
let totalPinchZoomDeltaY = 0
let lastPinchDistance = 0
let lastPinchCenter: PointerPoint | null = null
let initialPinchDistance = 0
let pinchCanvas: MobilePinchCanvas | null = null
let initialPinchCenter: PointerPoint | null = null
let pinchGestureMode: MobileTwoFingerGestureMode = 'pending'
const pinchPointerMoveCounts = new Map<number, number>()
let isPinching = false
const dragMoveQueue = createMobileViewportDragMoveQueue<MprViewportKey>((move: MobileViewportDragMove<MprViewportKey>) => {
  emit('viewportDrag', {
    deltaX: move.deltaX,
    deltaY: move.deltaY,
    opType: move.opType,
    phase: 'move',
    viewportKey: move.viewportKey,
    ...(move.opType === VIEW_OPERATION_TYPES.zoom && pinchCanvas)
  })
})

const isPetSegmentation = computed(() => mprSegmentationSource(props.activeTab) === 'PT')
const mprTab = computed(() => (props.activeTab?.viewType === 'MPR' || props.activeTab?.viewType === '4D' ? props.activeTab : null))
const phaseSelection = computed(() => mprTab.value?.viewType === '4D' ? resolveFourDSelection(mprTab.value) : null)
const activeViewport = computed(() =>
  MPR_VIEWPORTS.some((viewport) => viewport.key === props.activeMprViewportKey) ? props.activeMprViewportKey : 'mpr-ax'
)
const referenceViewportKeys = computed(() =>
  MPR_VIEWPORTS.map((viewport) => viewport.key).filter((viewportKey) => viewportKey !== activeViewport.value)
)
const referenceThumbnailsVisible = ref(props.showReferenceThumbnails)
const referenceTogglePosition = ref<FloatingTogglePosition | null>(null)
const referenceToggleDrag = ref<FloatingToggleDragState | null>(null)
const suppressReferenceToggleClick = ref(false)
let referenceToggleClickResetTimer: number | null = null
let hostResizeObserver: ResizeObserver | undefined
let workspaceReadyRaf: number | null = null
let isComponentMounted = false

const referenceToggleStyle = computed(() => {
  if (referenceThumbnailsVisible.value || !referenceTogglePosition.value) {
    return undefined
  }
  return {
    left: `${referenceTogglePosition.value.left}px`,
    top: `${referenceTogglePosition.value.top}px`,
    right: 'auto',
    bottom: 'auto'
  }
})

function toggleReferenceThumbnails(): void {
  referenceThumbnailsVisible.value = !referenceThumbnailsVisible.value
  if (referenceThumbnailsVisible.value) {
    referenceTogglePosition.value = null
  }
}

function getHostRect(): DOMRect | null {
  return viewportHostRef.value?.getBoundingClientRect() ?? null
}

function clampReferenceTogglePosition(left: number, top: number): FloatingTogglePosition {
  const rect = getHostRect()
  if (!rect) {
    return { left, top }
  }
  const maxLeft = Math.max(REFERENCE_TOGGLE_MARGIN, rect.width - REFERENCE_TOGGLE_SIZE - REFERENCE_TOGGLE_MARGIN)
  const maxTop = Math.max(REFERENCE_TOGGLE_MARGIN, rect.height - REFERENCE_TOGGLE_SIZE - REFERENCE_TOGGLE_MARGIN)
  return {
    left: Math.min(maxLeft, Math.max(REFERENCE_TOGGLE_MARGIN, left)),
    top: Math.min(maxTop, Math.max(REFERENCE_TOGGLE_MARGIN, top))
  }
}

function getReferenceTogglePositionFromElement(element: HTMLElement): FloatingTogglePosition | null {
  const hostRect = getHostRect()
  if (!hostRect) {
    return null
  }
  const buttonRect = element.getBoundingClientRect()
  return clampReferenceTogglePosition(buttonRect.left - hostRect.left, buttonRect.top - hostRect.top)
}

function scheduleReferenceToggleClickReset(): void {
  if (referenceToggleClickResetTimer !== null) {
    window.clearTimeout(referenceToggleClickResetTimer)
  }
  referenceToggleClickResetTimer = window.setTimeout(() => {
    suppressReferenceToggleClick.value = false
    referenceToggleClickResetTimer = null
  }, 0)
}

function handleReferenceTogglePointerDown(event: PointerEvent): void {
  if (referenceThumbnailsVisible.value || event.button !== 0) {
    return
  }
  const element = event.currentTarget instanceof HTMLElement ? event.currentTarget : null
  const position = element ? getReferenceTogglePositionFromElement(element) : null
  if (!position) {
    return
  }
  referenceToggleDrag.value = {
    pointerId: event.pointerId,
    startX: event.clientX,
    startY: event.clientY,
    baseLeft: position.left,
    baseTop: position.top,
    moved: false
  }
  element?.setPointerCapture?.(event.pointerId)
}

function handleReferenceTogglePointerMove(event: PointerEvent): void {
  const drag = referenceToggleDrag.value
  if (!drag || drag.pointerId !== event.pointerId) {
    return
  }
  const deltaX = event.clientX - drag.startX
  const deltaY = event.clientY - drag.startY
  if (!drag.moved && Math.hypot(deltaX, deltaY) < REFERENCE_TOGGLE_DRAG_THRESHOLD) {
    return
  }
  drag.moved = true
  referenceTogglePosition.value = clampReferenceTogglePosition(drag.baseLeft + deltaX, drag.baseTop + deltaY)
  event.preventDefault()
}

function finishReferenceToggleDrag(event: PointerEvent): void {
  const drag = referenceToggleDrag.value
  if (!drag || drag.pointerId !== event.pointerId) {
    return
  }
  const element = event.currentTarget instanceof HTMLElement ? event.currentTarget : null
  element?.releasePointerCapture?.(event.pointerId)
  referenceToggleDrag.value = null
  if (drag.moved) {
    suppressReferenceToggleClick.value = true
    scheduleReferenceToggleClickReset()
    event.preventDefault()
  }
}

function handleReferenceToggleClick(event: MouseEvent): void {
  if (suppressReferenceToggleClick.value) {
    suppressReferenceToggleClick.value = false
    if (referenceToggleClickResetTimer !== null) {
      window.clearTimeout(referenceToggleClickResetTimer)
      referenceToggleClickResetTimer = null
    }
    event.preventDefault()
    event.stopPropagation()
    return
  }
  toggleReferenceThumbnails()
}

function getViewportMeasurements(viewportKey: string) {
  const tab = mprTab.value
  return visibleMprDrawings(tab, viewportKey, tab?.viewportMeasurements?.[viewportKey] ?? [])
}

function createMeasurementId(): string {
  return typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `mobile-measure-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`
}

function emitMeasurementCreate(payload: {
  viewportKey: string
  toolType: MeasurementToolType
  points: MeasurementDraftPoint[]
  measurementId?: string
  labelLines?: string[]
}): void {
  emit('measurementCreate', {
    ...payload,
    measurementId: payload.measurementId?.trim() || createMeasurementId()
  })
}

const {
  cleanupPointerInteractions,
  copySelectedMeasurement,
  deleteSelectedMeasurement,
  draftMeasurements,
  getDraftMeasurementMode,
  getMtfDraft,
  getMtfDraftMode,
  handleViewportPointerCancel,
  handleViewportPointerDown,
  handleViewportPointerLeave,
  handleViewportPointerMove,
  handleViewportPointerUp,
  viewportCursorClasses
} = useViewerWorkspacePointer({
  activeOperation: activeOperationRef,
  activeTab: activeTabRef,
  emitActiveViewportChange: emitActiveViewportChange,
  emitOperationChange: () => {},
  emitMeasurementDraft: () => {},
  emitMeasurementCreate,
  emitMeasurementDelete: (payload) => emit('measurementDelete', payload),
  emitMtfCommit: (payload) => emit('mtfCommit', payload),
  emitMtfDelete: (payload) => emit('clearMtf', payload),
  emitMtfSelect: (payload) => emit('selectMtf', payload),
  emitMprCrosshair: (payload) => emit('mprCrosshair', payload),
  emitViewportDrag: (payload) => emit('viewportDrag', payload),
  getCommittedMeasurements: getViewportMeasurements,
  getMtfItems: (viewportKey) => props.getMtfItems?.(viewportKey) ?? []
})

function emitActiveViewportChange(viewportKey: string): void {
  emit('activeViewportChange', viewportKey)
}

function getViewportRole(viewportKey: MprViewportKey): 'primary' | 'reference' {
  return viewportKey === activeViewport.value ? 'primary' : 'reference'
}

function getViewportElement(viewportKey: MprViewportKey): HTMLElement | null {
  return (
    viewportHostRef.value?.querySelector<HTMLElement>(`[data-active-render-surface="true"][data-viewport-key="${viewportKey}"]`) ??
    viewportHostRef.value?.querySelector<HTMLElement>(`[data-viewport-key="${viewportKey}"]`) ??
    null
  )
}

function emitWorkspaceReady(): void {
  const element = viewportHostRef.value
  emit('workspaceReady', {
    element,
    viewportKey: props.activeMprViewportKey,
    viewportElements: {
      'mpr-ax': getViewportElement('mpr-ax'),
      'mpr-cor': getViewportElement('mpr-cor'),
      'mpr-sag': getViewportElement('mpr-sag')
    }
  })
}

function scheduleWorkspaceReadyAfterLayout(): void {
  if (!isComponentMounted) {
    return
  }
  if (workspaceReadyRaf !== null) {
    window.cancelAnimationFrame(workspaceReadyRaf)
    workspaceReadyRaf = null
  }
  void nextTick(() => {
    if (!isComponentMounted) {
      return
    }
    workspaceReadyRaf = window.requestAnimationFrame(() => {
      if (!isComponentMounted) {
        workspaceReadyRaf = null
        return
      }
      workspaceReadyRaf = null
      emitWorkspaceReady()
    })
  })
}

function getImage(viewportKey: MprViewportKey): string {
  return mprTab.value?.viewportImages?.[viewportKey] ?? ''
}

function getCornerInfo(viewportKey: MprViewportKey): CornerInfo {
  return mprTab.value?.viewportCornerInfos?.[viewportKey] ?? mprTab.value?.cornerInfo ?? emptyCornerInfo
}

// A decoded batch can be waiting for the next animation frame. Report each
// canvas separately so both the main range and the thumbnails follow paint.
const { paintedLabel } = usePaintedStack()
const reportPaint = {
  'mpr-ax': useReportStackPaint(), 'mpr-cor': useReportStackPaint(), 'mpr-sag': useReportStackPaint()
}
function presentPlane(key: MprViewportKey, source?: string): void {
  const id = mprTab.value?.viewportViewIds?.[key]
  const view = id && getSliceViewport(id)
  if (view && view.source === source && source === getImage(key)) reportPaint[key](view.frame.header)
  emit('projectionFrame', key, source)
}

function getReferenceSliceLabel(key: MprViewportKey): string {
  const tab = mprTab.value
  return paintedLabel(tab?.viewportViewIds?.[key], tab?.viewportSliceLabels?.[key] ?? '').trim() || '--'
}

function getDraftMeasurement(viewportKey: MprViewportKey): MeasurementDraft | null {
  return draftMeasurements.value[viewportKey] ?? null
}

function isViewportLoading(viewportKey: MprViewportKey): boolean {
  return Boolean(mprTab.value?.viewportViewIds?.[viewportKey]) && !getImage(viewportKey)
}

function handleViewportClick(viewportKey: string): void {
  emitActiveViewportChange(viewportKey)
}

function handleReferenceSwitch(event: Event, viewportKey: MprViewportKey): void {
  event.preventDefault()
  event.stopPropagation()
  emitActiveViewportChange(viewportKey)
}

function isReferenceViewport(viewportKey: MprViewportKey): boolean {
  return viewportKey !== activeViewport.value
}

function getViewportScaleBar(viewportKey: MprViewportKey): ScaleBarInfo | null {
  return isReferenceViewport(viewportKey) ? null : mprTab.value?.viewportScaleBars?.[viewportKey] ?? null
}

function getViewportPseudocolorPreset(viewportKey: MprViewportKey): string | null {
  if (isReferenceViewport(viewportKey)) {
    return null
  }
  const tab = mprTab.value
  return tab?.viewportPseudocolorPresets?.[viewportKey] ?? tab?.pseudocolorPreset ?? null
}

function getViewportPseudocolorWindowInfo(viewportKey: MprViewportKey): WindowLevelInfo | null {
  if (isReferenceViewport(viewportKey)) {
    return null
  }
  const tab = mprTab.value
  return (
    tab?.viewportCurrentWindowInfos?.[viewportKey] ??
    tab?.viewportInitialWindowInfos?.[viewportKey] ??
    tab?.currentWindowInfo ??
    tab?.initialWindowInfo ??
    null
  )
}

function getViewportOrientation(viewportKey: MprViewportKey): OrientationInfo {
  return mprTab.value?.viewportOrientations?.[viewportKey] ?? mprTab.value?.orientation ?? emptyOrientationInfo
}

function shouldShowViewportCornerInfo(viewportKey: MprViewportKey): boolean {
  return !isReferenceViewport(viewportKey) && mprTab.value?.showCornerInfo !== false
}

function shouldShowViewportScaleBar(viewportKey: MprViewportKey): boolean {
  return !isReferenceViewport(viewportKey) && mprTab.value?.showScaleBar !== false
}

function shouldShowViewportPseudocolorBar(viewportKey: MprViewportKey): boolean {
  return !isReferenceViewport(viewportKey) && mprTab.value?.showPseudocolorBar !== false
}

function getReferenceIndex(viewportKey: MprViewportKey): number {
  return referenceViewportKeys.value.indexOf(viewportKey)
}

function normalizeOperation(operation: string): string {
  return operation.startsWith(STACK_OPERATION_PREFIX) ? operation.slice(STACK_OPERATION_PREFIX.length) : operation
}

function isScrollOperation(): boolean {
  return normalizeOperation(props.activeOperation) === VIEW_OPERATION_TYPES.scroll
}

function isMprViewportKey(viewportKey: string): viewportKey is MprViewportKey {
  return viewportKey === 'mpr-ax' || viewportKey === 'mpr-cor' || viewportKey === 'mpr-sag'
}

function getPoint(event: PointerEvent, viewportKey: MprViewportKey): PointerPoint {
  return {
    viewportKey,
    x: event.clientX,
    y: event.clientY
  }
}

function getPinchDistance(): number {
  return getMobileGestureDistance(Array.from(activePointers.values()))
}

function getPinchCenter(): PointerPoint | null {
  const center = getMobileGestureCenter(Array.from(activePointers.values()))
  if (!center) {
    return null
  }
  return {
    viewportKey: activeViewport.value,
    x: center.x,
    y: center.y
  }
}

function resolveDragOperation(): ViewOperationType | null {
  const operation = normalizeOperation(props.activeOperation)
  if (operation === VIEW_OPERATION_TYPES.pan || operation === VIEW_OPERATION_TYPES.window || operation === VIEW_OPERATION_TYPES.zoom) {
    return operation
  }
  return null
}

function emitViewportDragStart(opType: ViewOperationType, viewportKey: MprViewportKey): void {
  emit('viewportDrag', {
    deltaX: 0,
    deltaY: 0,
    opType,
    phase: 'start',
    viewportKey,
    ...(opType === VIEW_OPERATION_TYPES.zoom && pinchCanvas)
  })
}

function emitViewportDragEnd(opType: ViewOperationType, viewportKey: MprViewportKey): void {
  emit('viewportDrag', {
    deltaX: isPinching ? 0 : totalDragDeltaX,
    deltaY: isPinching ? totalPinchZoomDeltaY : totalDragDeltaY,
    opType,
    phase: 'end',
    viewportKey,
    ...(opType === VIEW_OPERATION_TYPES.zoom && pinchCanvas)
  })
}

function emitViewportDragMove(deltaX: number, deltaY: number, opType: ViewOperationType, viewportKey: MprViewportKey): void {
  dragMoveQueue.push({ deltaX, deltaY, opType, viewportKey })
}

function flushPendingDragMoves(): void {
  dragMoveQueue.flush()
}

function cancelPendingDragMoves(): void {
  dragMoveQueue.cancel()
}

function beginMobileDrag(operation: ViewOperationType, point: PointerPoint): void {
  activeDragOperation = operation
  activeDragViewportKey = point.viewportKey
  lastPrimaryPoint = point
  totalDragDeltaX = 0
  totalDragDeltaY = 0
  emitViewportDragStart(operation, point.viewportKey)
}

function endMobileDrag(): void {
  flushPendingDragMoves()
  if (activeDragOperation && activeDragViewportKey) {
    emitViewportDragEnd(activeDragOperation, activeDragViewportKey)
  }
  clearDrag()
}

function clearDrag(): void {
  activeDragOperation = null
  activeDragViewportKey = null
  lastPrimaryPoint = null
  totalDragDeltaX = 0
  totalDragDeltaY = 0
}

function beginPinch(): void {
  props.annotationPointerCancel?.()
  activeScrollPointer.value = null
  cleanupPointerInteractions()
  workspacePointerIds.clear()
  handoffDrawing(activePointers)
  endMobileDrag()
  isPinching = true
  lastPinchDistance = getPinchDistance()
  lastPinchCenter = getPinchCenter()
  initialPinchDistance = lastPinchDistance
  initialPinchCenter = lastPinchCenter
  pinchCanvas = getMobilePinchCanvas(getViewportElement(activeViewport.value), initialPinchCenter)
  pinchGestureMode = 'pending'
  pinchPointerMoveCounts.clear()
  pinchScrollAccumulator = 0
  totalPinchZoomDeltaY = 0
}

function endPinch(): void {
  if (!isPinching) {
    return
  }
  flushPendingDragMoves()
  if (pinchGestureMode === 'zoom') {
    emitViewportDragEnd(VIEW_OPERATION_TYPES.zoom, activeViewport.value)
  }
  clearPinch()
}

function clearPinch(): void {
  isPinching = false
  lastPinchDistance = 0
  lastPinchCenter = null
  initialPinchDistance = 0
  initialPinchCenter = null
  pinchCanvas = null
  pinchGestureMode = 'pending'
  pinchPointerMoveCounts.clear()
  pinchScrollAccumulator = 0
  totalPinchZoomDeltaY = 0
}

function trackPendingTouch(event: PointerEvent, viewportKey: string): void {
  if (!isMprViewportKey(viewportKey) || viewportKey !== activeViewport.value) return
  trackMobileContact(activePointers, event, getPoint(event, viewportKey), beginPinch)
}

function handlePointerDown(event: PointerEvent, viewportKey: string): void {
  if (!isMprViewportKey(viewportKey)) {
    return
  }

  const point = getPoint(event, viewportKey)
  if (trackMobileContact(activePointers, event, point, beginPinch)) return
  emitActiveViewportChange(viewportKey)
  if (normalizeOperation(props.activeOperation) === 'probe') {
    event.preventDefault()
    if (event.currentTarget instanceof HTMLElement) event.currentTarget.setPointerCapture?.(event.pointerId)
    return
  }
  if (props.annotationPointerDown?.(event, viewportKey)) {
    return
  }
  if (isScrollOperation() && event.isPrimary && event.button === 0) {
    event.preventDefault()
    activeScrollPointer.value = {
      pointerId: event.pointerId,
      viewportKey,
      y: event.clientY,
      accumulator: 0
    }
    if (event.currentTarget instanceof HTMLElement) {
      event.currentTarget.setPointerCapture?.(event.pointerId)
    }
    return
  }

  const dragOperation = resolveDragOperation()
  if (dragOperation && event.isPrimary && event.button === 0) {
    event.preventDefault()
    beginMobileDrag(dragOperation, point)
    if (event.currentTarget instanceof HTMLElement) {
      event.currentTarget.setPointerCapture?.(event.pointerId)
    }
    return
  }

  workspacePointerIds.add(event.pointerId)
  handleViewportPointerDown(event, viewportKey)
}

function handlePointerMove(event: PointerEvent): void {
  const trackedPoint = activePointers.get(event.pointerId)
  if (trackedPoint) {
    activePointers.set(event.pointerId, getPoint(event, trackedPoint.viewportKey))
  }
  if (props.annotationPointerMove?.(event)) {
    return
  }

  if (activePointers.size >= 2) {
    if (!activePointers.has(event.pointerId)) return
    event.preventDefault()
    if (!isPinching) {
      beginPinch()
      return
    }
    const nextDistance = getPinchDistance()
    const nextCenter = getPinchCenter()
    if (!nextCenter || !initialPinchCenter) {
      return
    }
    if (pinchGestureMode === 'pending') {
      const pointerMoveCount = (pinchPointerMoveCounts.get(event.pointerId) ?? 0) + 1
      pinchPointerMoveCounts.set(event.pointerId, pointerMoveCount)
      if (pinchPointerMoveCounts.size < 2 && pointerMoveCount < 2) {
        return
      }
      pinchPointerMoveCounts.clear()
      pinchGestureMode = classifyMobileTwoFingerGesture({
        initialCenter: initialPinchCenter,
        initialDistance: initialPinchDistance,
        currentCenter: nextCenter,
        currentDistance: nextDistance
      })
      if (pinchGestureMode === 'zoom') {
        emitViewportDragStart(VIEW_OPERATION_TYPES.zoom, activeViewport.value)
      }
    }
    if (pinchGestureMode === 'zoom') {
      totalPinchZoomDeltaY = mobilePinchDeltaY(initialPinchDistance, nextDistance, pinchCanvas)
      emitViewportDragMove(0, totalPinchZoomDeltaY, VIEW_OPERATION_TYPES.zoom, activeViewport.value)
    } else if (pinchGestureMode === 'scroll' && lastPinchCenter) {
      const deltaY = nextCenter.y - lastPinchCenter.y
      pinchScrollAccumulator += deltaY
      const sliceDelta = Math.trunc(pinchScrollAccumulator / props.scrollThreshold)
      if (sliceDelta) {
        pinchScrollAccumulator -= sliceDelta * props.scrollThreshold
        emit('viewportWheel', {
          viewportKey: activeViewport.value,
          deltaY: sliceDelta,
          exact: true
        })
      }
    }
    lastPinchDistance = nextDistance
    lastPinchCenter = nextCenter
    return
  }

  const activeScroll = activeScrollPointer.value
  if (activeScroll?.pointerId === event.pointerId) {
    event.preventDefault()
    const deltaY = event.clientY - activeScroll.y
    activeScroll.y = event.clientY
    activeScroll.accumulator += deltaY
    const sliceDelta = Math.trunc(activeScroll.accumulator / props.scrollThreshold)
    if (sliceDelta) {
      activeScroll.accumulator -= sliceDelta * props.scrollThreshold
      emit('viewportWheel', {
        viewportKey: activeScroll.viewportKey,
        deltaY: sliceDelta,
        exact: true
      })
    }
    return
  }

  if (activeDragOperation && activeDragViewportKey && trackedPoint) {
    event.preventDefault()
    const lastPoint = lastPrimaryPoint ?? trackedPoint
    const nextPoint = getPoint(event, activeDragViewportKey)
    lastPrimaryPoint = nextPoint
    totalDragDeltaX += nextPoint.x - lastPoint.x
    totalDragDeltaY += nextPoint.y - lastPoint.y
    emitViewportDragMove(
      totalDragDeltaX,
      totalDragDeltaY,
      activeDragOperation,
      activeDragViewportKey
    )
    return
  }

  if (workspacePointerIds.has(event.pointerId)) {
    handleViewportPointerMove(event)
  }
}

function handlePointerUp(event: PointerEvent): void {
  if (props.annotationPointerUp?.(event)) {
    activePointers.delete(event.pointerId)
    return
  }
  if (!activePointers.has(event.pointerId) && !workspacePointerIds.has(event.pointerId)) return
  activePointers.delete(event.pointerId)
  if (activeScrollPointer.value?.pointerId === event.pointerId) {
    activeScrollPointer.value = null
    return
  }

  if (isPinching) {
    endPinch()
    if (activePointers.size === 1) {
      lastPrimaryPoint = Array.from(activePointers.values())[0] ?? null
    }
    return
  }

  if (activeDragOperation) {
    endMobileDrag()
    return
  }

  if (workspacePointerIds.delete(event.pointerId)) {
    handleViewportPointerUp(event)
  }
}

function handlePointerCancel(event: PointerEvent): void {
  if (props.annotationPointerCancel?.(event)) {
    activePointers.delete(event.pointerId)
    return
  }
  if (!activePointers.has(event.pointerId) && !workspacePointerIds.has(event.pointerId)) return
  activePointers.delete(event.pointerId)
  if (activeScrollPointer.value?.pointerId === event.pointerId) {
    activeScrollPointer.value = null
    return
  }

  if (isPinching) {
    endPinch()
    return
  }

  if (activeDragOperation) {
    endMobileDrag()
    return
  }

  if (workspacePointerIds.delete(event.pointerId)) {
    handleViewportPointerCancel(event)
  }
}

function handlePointerLeave(viewportKey: string): void {
  props.annotationPointerLeave?.(viewportKey)
  handleViewportPointerLeave(viewportKey)
}

onMounted(() => {
  isComponentMounted = true
  if (typeof ResizeObserver !== 'undefined' && viewportHostRef.value) {
    hostResizeObserver = new ResizeObserver(() => {
      const position = referenceTogglePosition.value
      if (!position) return
      const next = clampReferenceTogglePosition(position.left, position.top)
      if (position.left !== next.left || position.top !== next.top) {
        referenceTogglePosition.value = next
      }
    })
    hostResizeObserver.observe(viewportHostRef.value)
  }
  scheduleWorkspaceReadyAfterLayout()
})

function discardGestures(): void {
  if (activePointers.size) props.annotationPointerCancel?.()
  activePointers.clear()
  workspacePointerIds.clear()
  activeScrollPointer.value = null
  referenceToggleDrag.value = null
  cancelPendingDragMoves()
  clearPinch()
  clearDrag()
  cleanupPointerInteractions()
}

onBeforeUnmount(() => {
  hostResizeObserver?.disconnect()
  isComponentMounted = false
  if (referenceToggleClickResetTimer !== null) {
    window.clearTimeout(referenceToggleClickResetTimer)
  }
  if (workspaceReadyRaf !== null) {
    window.cancelAnimationFrame(workspaceReadyRaf)
    workspaceReadyRaf = null
  }
  discardGestures()
})

watch(
  [
    () => mprTab.value?.key,
    () => mprTab.value?.seriesId,
    () => mprTab.value?.viewId,
    () => mprTab.value?.fourDPhaseIndex,
    () => mprTab.value?.viewportViewIds?.['mpr-ax'],
    () => mprTab.value?.viewportViewIds?.['mpr-cor'],
    () => mprTab.value?.viewportViewIds?.['mpr-sag']
  ],
  discardGestures,
  { flush: 'sync' }
)

watch(
  () => [mprTab.value?.key, props.activeMprViewportKey] as const,
  () => {
    scheduleWorkspaceReadyAfterLayout()
  },
  { flush: 'post' }
)

watch(
  activeOperationRef,
  () => {
    if (Object.values(draftMeasurements.value).some(Boolean)) cleanupPointerInteractions()
  }
)

watch(
  () => props.showReferenceThumbnails,
  (visible) => {
    referenceThumbnailsVisible.value = visible
    if (visible) {
      referenceTogglePosition.value = null
    }
  }
)
</script>

<template>
  <section
    ref="viewportHostRef"
    class="mobile-mpr-viewport"
    :class="{ 'mobile-mpr-viewport--references-collapsed': !referenceThumbnailsVisible }"
    data-testid="mobile-mpr-viewport"
    :inert="phaseSelection?.locked"
  >
    <div
      v-for="viewport in MPR_VIEWPORTS"
      :key="viewport.key"
      class="mobile-mpr-viewport__pane"
      :class="{
        'mobile-mpr-viewport__pane--primary': getViewportRole(viewport.key) === 'primary',
        'mobile-mpr-viewport__pane--reference': getViewportRole(viewport.key) === 'reference',
        'mobile-mpr-viewport__pane--reference-0': getReferenceIndex(viewport.key) === 0,
        'mobile-mpr-viewport__pane--reference-1': getReferenceIndex(viewport.key) === 1,
        'mobile-mpr-viewport__pane--hidden': getViewportRole(viewport.key) === 'reference' && !referenceThumbnailsVisible
      }"
      :data-testid="getViewportRole(viewport.key) === 'reference' ? 'mobile-mpr-reference' : 'mobile-mpr-primary'"
      :data-viewport-role="getViewportRole(viewport.key)"
    >
      <ViewerCanvasStage
        :voi-overlay="ViewportVoiOverlay"
        :viewport-key="viewport.key"
        viewport-class="mobile-mpr-viewport__stage"
        :measurement-obstacle="isReferenceViewport(viewport.key) ? null : referenceToggle"
        image-class="mobile-mpr-viewport__image"
        :is-active="viewport.key === activeViewport"
        compact-loading
        :render-surface-active="true"
        :image-src="getImage(viewport.key)"
        :mpr-projection="isReferenceViewport(viewport.key) ? null : mprTab?.viewportProjections?.[viewport.key]"
        @frame-presented="presentPlane(viewport.key, $event.mprSource)"
        :export-view-id="phaseSelection?.locked || isReferenceViewport(viewport.key) ? null : mprTab?.viewportViewIds?.[viewport.key]"
        :organ-view-id="phaseSelection?.locked || isReferenceViewport(viewport.key) || mprTab?.fourDIsPlaying ? null : mprTab?.viewportViewIds?.[viewport.key]"
        :organ-series-id="phaseSelection?.seriesId ?? mprTab?.seriesId"
        :organ-mask-base="isReferenceViewport(viewport.key) ? null : mprTab?.viewportMaskBases?.[viewport.key]"
        :is-loading="Boolean(mprTab?.viewportViewIds?.[viewport.key]) && (isViewportLoading(viewport.key) || isViewLoading)"
        :loading-label="`Loading ${viewport.label}...`"
        :alt="viewport.label"
        :active-operation="activeOperation"
        :annotations="getAnnotations(viewport.key)"
        :corner-info="isReferenceViewport(viewport.key) ? emptyCornerInfo : getCornerInfo(viewport.key)"
        :cursor-class="viewportCursorClasses[viewport.key] ?? 'cursor-crosshair'"
        :draft-annotation="getDraftAnnotation(viewport.key)"
        :draft-measurement-mode="getDraftMeasurementMode(viewport.key)"
        :draft-measurement="getDraftMeasurement(viewport.key)"
        :measurements="getViewportMeasurements(viewport.key)"
        :mtf-draft-mode="getMtfDraftMode(viewport.key)"
        :mtf-draft="getMtfDraft(viewport.key)"
        :mtf-items="getMtfItems(viewport.key)"
        :selected-mtf-id="selectedMtfId ?? null"
        :mpr-crosshair="mprTab?.viewportCrosshairs?.[viewport.key] ?? null"
        :mpr-crosshair-preview="mprTab?.optimisticViewportCrosshairs?.[viewport.key] ?? null"
        :mpr-frame="mprTab?.mprFrame ?? null"
        :mpr-plane="mprTab?.viewportPlanes?.[viewport.key] ?? null"
        :mpr-segmentation-default-threshold-color="mprSegmentationDefaultThresholdColor"
        :mpr-segmentation-default-voi-color="mprSegmentationDefaultVoiColor"
        :mpr-segmentation-config="mprSegmentationConfig"
        :mpr-segmentation-pet="isPetSegmentation"
        :pet-corner-info="isPetSegmentation"
        :pseudocolor-value-decimal-places="isPetSegmentation ? 2 : null"
        :mpr-segmentation-overlay="mprTab?.viewportSegmentationOverlays?.[viewport.key] ?? null"
        :voi-editable="!isReferenceViewport(viewport.key)"
        :scale-bar="getViewportScaleBar(viewport.key)"
        :pseudocolor-preset="getViewportPseudocolorPreset(viewport.key)"
        :pseudocolor-window-info="getViewportPseudocolorWindowInfo(viewport.key)"
        :show-corner-info="shouldShowViewportCornerInfo(viewport.key)"
        :show-scale-bar="shouldShowViewportScaleBar(viewport.key)"
        :show-pseudocolor-bar="shouldShowViewportPseudocolorBar(viewport.key)"
        :orientation="getViewportOrientation(viewport.key)"
        :viewport-transform="mprTab?.viewportTransformStates?.[viewport.key] ?? mprTab?.transformState ?? null"
        :placeholder="`${viewport.label} preview`"
        @click-viewport="handleViewportClick"
        @copy-annotation="emit('copyAnnotation', $event)"
        @copy-selected-mtf="emit('copySelectedMtf', $event)"
        @copy-selected-measurement="copySelectedMeasurement"
        @delete-selected-measurement="deleteSelectedMeasurement"
        @clear-mtf="emit('clearMtf')"
        @delete-annotation="emit('deleteAnnotation', $event)"
        @hover-viewport-change="emit('hoverViewportChange', $event)"
        @mpr-segmentation-config-change="(config, actionType) => emit('mprSegmentationConfigChange', config, actionType)"
        @mpr-segmentation-mode-change="emit('mprSegmentationModeChange', $event, viewport.key)"
        @open-mtf-curve="emit('openMtfCurve')"
        @select-mtf="emit('selectMtf', $event)"
        @wheel-viewport="emit('viewportWheel', $event)"
        @pointer-down="handlePointerDown"
        @pending-touch="trackPendingTouch"
        @pointer-move="handlePointerMove"
        @pointer-up="handlePointerUp"
        @pointer-cancel="handlePointerCancel"
        @pointer-leave="handlePointerLeave"
        @update-annotation-color="emit('updateAnnotationColor', $event)"
        @update-annotation-size="emit('updateAnnotationSize', $event)"
        @update-annotation-text="emit('updateAnnotationText', $event)"
      />
      <button
        v-if="isReferenceViewport(viewport.key) && referenceThumbnailsVisible"
        type="button"
        class="mobile-mpr-viewport__reference-switch"
        :aria-label="`Switch to ${viewport.label}`"
        :data-viewport-key="viewport.key"
        data-testid="mobile-mpr-reference-switch"
        @click="handleReferenceSwitch($event, viewport.key)"
        @mousedown="handleReferenceSwitch($event, viewport.key)"
        @pointerdown="handleReferenceSwitch($event, viewport.key)"
        @touchstart="handleReferenceSwitch($event, viewport.key)"
      >
        <span class="mobile-mpr-viewport__reference-slice" aria-hidden="true">
          {{ getReferenceSliceLabel(viewport.key) }}
        </span>
        <span class="mobile-mpr-viewport__reference-label" aria-hidden="true">
          <strong class="mobile-mpr-viewport__reference-title">{{ viewport.label }}</strong>
        </span>
      </button>
    </div>
    <button
      type="button"
      ref="referenceToggle"
      class="mobile-mpr-viewport__reference-toggle"
      :class="{
        'mobile-mpr-viewport__reference-toggle--collapsed': !referenceThumbnailsVisible,
        'mobile-mpr-viewport__reference-toggle--dragging': referenceToggleDrag?.moved
      }"
      :style="referenceToggleStyle"
      :aria-label="referenceThumbnailsVisible ? 'Hide reference images' : 'Show reference images'"
      :aria-pressed="referenceThumbnailsVisible"
      data-testid="mobile-mpr-reference-toggle"
      @click="handleReferenceToggleClick"
      @pointerdown="handleReferenceTogglePointerDown"
      @pointermove="handleReferenceTogglePointerMove"
      @pointerup="finishReferenceToggleDrag"
      @pointercancel="finishReferenceToggleDrag"
    >
      <AppIcon :name="referenceThumbnailsVisible ? 'chevron-right' : 'layout'" :size="16" />
    </button>
  </section>
</template>

<style scoped>
.mobile-mpr-viewport {
  position: relative;
  width: 100%;
  height: 100%;
  min-height: 0;
  overflow: hidden;
  background: #02050a;
  touch-action: none;
  --mobile-mpr-reference-width: min(34vw, 154px);
  --mobile-mpr-reference-gap: 8px;
  --mobile-mpr-reference-offset: 10px;
  /* Both reference panes and their toggle must fit the reader after the toolbars take space. */
  --mobile-mpr-toggle-size: 36px;
  --mobile-mpr-height-limit: max(0px, calc((100% - 2 * var(--mobile-mpr-reference-offset) - 2 * var(--mobile-mpr-reference-gap) - var(--mobile-mpr-toggle-size)) / 2));
  --mobile-mpr-reference-height: min(22dvh, 132px, var(--mobile-mpr-height-limit));
}

.mobile-mpr-viewport__pane {
  position: absolute;
  overflow: hidden;
  background: #02050a;
  margin: 0;
  padding: 0;
  color: inherit;
  font: inherit;
  text-align: initial;
  appearance: none;
}

.mobile-mpr-viewport__pane--primary {
  inset: 0;
  z-index: 1;
  opacity: 1;
  pointer-events: auto;
  visibility: visible;
}

.mobile-mpr-viewport:not(.mobile-mpr-viewport--references-collapsed) .mobile-mpr-viewport__pane--primary {
  right: calc(var(--mobile-mpr-reference-width) + 2 * var(--mobile-mpr-reference-offset));
}

.mobile-mpr-viewport__pane--reference {
  box-sizing: border-box;
  right: var(--mobile-mpr-reference-offset);
  z-index: 3;
  width: var(--mobile-mpr-reference-width);
  height: var(--mobile-mpr-reference-height);
  border: 1px solid color-mix(in srgb, var(--theme-border-strong) 82%, transparent);
  border-radius: 8px;
  box-shadow: 0 12px 34px rgba(0, 0, 0, 0.44);
  opacity: 1;
  pointer-events: auto;
  visibility: visible;
  transition:
    opacity 140ms ease,
    transform 140ms ease,
    visibility 140ms ease;
}

.mobile-mpr-viewport__pane--reference-0 {
  top: var(--mobile-mpr-reference-offset);
}

.mobile-mpr-viewport__pane--reference-1 {
  top: calc(var(--mobile-mpr-reference-offset) + var(--mobile-mpr-reference-height) + var(--mobile-mpr-reference-gap));
}

.mobile-mpr-viewport__pane--hidden {
  opacity: 0;
  pointer-events: none;
  transform: translateX(18px);
  visibility: hidden;
}

.mobile-mpr-viewport__reference-toggle {
  position: absolute;
  top: calc(var(--mobile-mpr-reference-offset) + 2 * (var(--mobile-mpr-reference-height) + var(--mobile-mpr-reference-gap)));
  right: var(--mobile-mpr-reference-offset);
  bottom: auto;
  z-index: 9;
  display: inline-flex;
  width: var(--mobile-mpr-toggle-size);
  height: var(--mobile-mpr-toggle-size);
  align-items: center;
  justify-content: center;
  border: 1px solid color-mix(in srgb, var(--theme-border-strong) 70%, transparent);
  border-radius: 999px;
  background:
    linear-gradient(180deg, rgba(18, 27, 40, 0.96), rgba(8, 13, 22, 0.96));
  color: #f7fbff;
  box-shadow: 0 14px 34px rgba(0, 0, 0, 0.44);
  appearance: none;
  cursor: pointer;
  touch-action: none;
  transition:
    border-color 140ms ease,
    background 140ms ease,
    box-shadow 140ms ease,
    transform 140ms ease;
}

.mobile-mpr-viewport__reference-toggle--collapsed {
  top: 25%;
  border-color: color-mix(in srgb, var(--theme-accent) 76%, transparent);
  background:
    radial-gradient(circle at 28% 22%, rgba(255, 255, 255, 0.18), transparent 34%),
    color-mix(in srgb, var(--theme-accent) 24%, rgba(8, 13, 22, 0.96));
  box-shadow:
    0 0 0 1px rgba(255, 255, 255, 0.08),
    0 16px 34px rgba(0, 0, 0, 0.54);
  cursor: grab;
}

.mobile-mpr-viewport__reference-toggle--dragging {
  cursor: grabbing;
  transform: scale(1.04);
}

.mobile-mpr-viewport :deep(.mobile-mpr-viewport__stage) {
  border: 0 !important;
  border-radius: 0 !important;
  background: #02050a !important;
}

.mobile-mpr-viewport :deep(.viewer-viewport--active) {
  border-color: transparent !important;
  box-shadow: none !important;
  outline: 0 !important;
}

.mobile-mpr-viewport :deep(.mobile-mpr-viewport__image) {
  user-select: none;
  -webkit-user-drag: none;
}

.mobile-mpr-viewport__reference-switch {
  position: absolute;
  inset: 0;
  z-index: 6;
  display: block;
  width: 100%;
  height: 100%;
  margin: 0;
  padding: 0;
  border: 0;
  background: transparent;
  color: inherit;
  font: inherit;
  appearance: none;
  cursor: pointer;
}

.mobile-mpr-viewport__reference-label {
  position: absolute;
  left: 6px;
  right: 6px;
  bottom: 6px;
  display: block;
  pointer-events: none;
  color: #f7fbff;
  font-size: 10px;
  line-height: 1;
  text-shadow: 0 1px 8px rgba(0, 0, 0, 0.9);
}

.mobile-mpr-viewport__reference-title {
  display: block;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 11px;
  font-weight: 900;
}

.mobile-mpr-viewport__reference-slice {
  position: absolute;
  top: 6px;
  left: 6px;
  max-width: calc(100% - 12px);
  overflow: hidden;
  color: #f7fbff;
  font-size: 11px;
  font-weight: 800;
  line-height: 1;
  pointer-events: none;
  text-overflow: ellipsis;
  text-shadow: 0 1px 8px rgba(0, 0, 0, 0.9);
  white-space: nowrap;
}

.mobile-mpr-viewport__pane--reference :deep(.viewer-orientation-label) {
  font-size: 11px;
}

.mobile-mpr-viewport__pane--reference :deep(.viewer-orientation-label--top) {
  top: 3px;
}

.mobile-mpr-viewport__pane--reference :deep(.viewer-orientation-label--bottom) {
  bottom: 3px;
}

.mobile-mpr-viewport__reference-label {
  text-align: right;
}

@media (orientation: portrait) {
  .mobile-mpr-viewport {
    --mobile-mpr-reference-offset: 6px;
    --mobile-mpr-reference-gap: 6px;
    --mobile-mpr-reference-width: calc((100% - 4 * var(--mobile-mpr-reference-gap) - var(--mobile-mpr-toggle-size)) / 2);
    --mobile-mpr-reference-height: min(22%, 32vw, 180px);
  }

  .mobile-mpr-viewport:not(.mobile-mpr-viewport--references-collapsed) .mobile-mpr-viewport__pane--primary {
    right: 0;
    bottom: calc(var(--mobile-mpr-reference-height) + 2 * var(--mobile-mpr-reference-gap));
  }

  .mobile-mpr-viewport__pane--reference {
    top: auto;
    bottom: var(--mobile-mpr-reference-offset);
    right: auto;
  }

  .mobile-mpr-viewport__pane--reference-0 {
    left: var(--mobile-mpr-reference-gap);
  }

  .mobile-mpr-viewport__pane--reference-1 {
    left: calc(2 * var(--mobile-mpr-reference-gap) + var(--mobile-mpr-reference-width));
  }

  .mobile-mpr-viewport__reference-toggle:not(.mobile-mpr-viewport__reference-toggle--collapsed) {
    top: auto;
    bottom: calc(var(--mobile-mpr-reference-offset) + (var(--mobile-mpr-reference-height) - var(--mobile-mpr-toggle-size)) / 2);
  }
}

@media (orientation: landscape) and (max-height: 520px) {
  .mobile-mpr-viewport {
    --mobile-mpr-reference-width: min(20vw, 132px);
    --mobile-mpr-reference-height: min(38dvh, 112px, var(--mobile-mpr-height-limit));
    --mobile-mpr-reference-offset: 8px;
    --mobile-mpr-reference-gap: 5px;
  }
}
</style>
