<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch, type ComponentPublicInstance } from 'vue'
import { STACK_OPERATION_PREFIX, VIEW_OPERATION_TYPES, type ViewOperationType } from '@shared/viewerConstants'
import AppIcon from '../../components/AppIcon.vue'
import ViewerCanvasStage from '../../components/viewer/views/ViewerCanvasStage.vue'
import { useViewerWorkspacePointer } from '../../composables/measurements/useViewerWorkspacePointer'
import { useUiLocale } from '../../composables/ui/useUiLocale'
import {
  FUSION_CT_AXIAL_PANE_KEY,
  FUSION_OVERLAY_AXIAL_PANE_KEY,
  FUSION_PANE_KEYS,
  FUSION_PET_AXIAL_PANE_KEY,
  FUSION_PET_CORONAL_MIP_PANE_KEY
} from '../../composables/workspace/views/viewerWorkspaceTabs'
import type {
  AnnotationDraft,
  AnnotationOverlay,
  AnnotationSize,
  CornerInfo,
  DraftMeasurementMode,
  FusionPaneKey,
  MeasurementDraft,
  MeasurementDraftPoint,
  MeasurementOverlay,
  MeasurementToolType,
  OrientationInfo,
  ViewerTabItem,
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
import { provideDrawingHandoff } from '../../composables/workspace/slices/drawingHandoff'

type RegistrationMode = 'none' | 'translate' | 'rotate'

type PointerPoint = {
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

interface FusionPaneView {
  key: FusionPaneKey
  title: string
}

interface CanvasPoint {
  canvasX: number
  canvasY: number
  clientX: number
  clientY: number
}

interface RegistrationDragState {
  pointerId: number
  subOpType: 'translate' | 'rotate'
  startCanvasX: number
  startCanvasY: number
  pivotCanvasX: number
  pivotCanvasY: number
  pivotClientX: number
  pivotClientY: number
  lastAngleRad: number | null
  rotationDeltaDegrees: number
  deltaX: number
  deltaY: number
}

const props = withDefaults(defineProps<{
  activeOperation: string
  activeTab: ViewerTabItem | null
  activeViewportKey: string
  annotationPointerCancel?: (event?: PointerEvent) => boolean
  annotationPointerDown?: (event: PointerEvent, viewportKey: string) => boolean
  annotationPointerLeave?: (viewportKey: string) => void
  annotationPointerMove?: (event: PointerEvent) => boolean
  annotationPointerUp?: (event: PointerEvent) => boolean
  getAnnotations?: (viewportKey: string) => AnnotationOverlay[]
  getDraftAnnotation?: (viewportKey: string) => AnnotationDraft | null
  getDraftMeasurement?: (viewportKey: string) => MeasurementDraft | null
  getDraftMeasurementMode?: (viewportKey: string) => DraftMeasurementMode | null
  getMeasurements?: (viewportKey: string) => MeasurementOverlay[]
  isViewLoading: boolean
  registrationMode?: RegistrationMode
  scrollThreshold?: number
}>(), {
  getAnnotations: () => [],
  getDraftAnnotation: () => null,
  getDraftMeasurement: () => null,
  getDraftMeasurementMode: () => null,
  getMeasurements: () => [],
  registrationMode: 'none',
  scrollThreshold: 28
})

const emit = defineEmits<{
  activeViewportChange: [viewportKey: string]
  copyAnnotation: [payload: { viewportKey: string; annotationId: string }]
  deleteAnnotation: [payload: { viewportKey: string; annotationId: string }]
  fusionRegistrationDrag: [payload: {
    viewportKey: string
    phase: 'start' | 'move' | 'end'
    interrupted?: boolean
    subOpType: 'translate' | 'rotate'
    deltaX: number
    deltaY: number
    anchorX?: number
    anchorY?: number
    currentX?: number
    currentY?: number
    pivotX?: number
    pivotY?: number
    rotationDeltaDegrees?: number
  }]
  hoverViewportChange: [payload: { viewportKey: string; x: number | null; y: number | null; row?: number | null; col?: number | null }]
  measurementCreate: [payload: { viewportKey: string; toolType: MeasurementToolType; points: MeasurementDraftPoint[]; measurementId?: string; labelLines?: string[] }]
  updateAnnotationColor: [payload: { viewportKey: string; annotationId: string; color: string }]
  updateAnnotationSize: [payload: { viewportKey: string; annotationId: string; size: AnnotationSize }]
  updateAnnotationText: [payload: { viewportKey: string; annotationId: string; text: string }]
  viewportDrag: [payload: MobileViewportDrag]
  viewportWheel: [payload: { viewportKey: string; deltaY: number; exact?: boolean }]
  workspaceReady: [payload: WorkspaceReadyPayload]
}>()

const { locale } = useUiLocale()
const isZh = computed(() => locale.value === 'zh-CN')
const viewportHostRef = ref<HTMLElement | null>(null)
const paneElements = new Map<FusionPaneKey, HTMLElement>()
const activePointers = new Map<number, PointerPoint>()
const handoffDrawing = provideDrawingHandoff()
const workspacePointerIds = new Set<number>()
const registrationDrag = ref<RegistrationDragState | null>(null)

let activeDragOperation: ViewOperationType | null = null
let activeDragViewportKey: FusionPaneKey | null = null
let lastPrimaryPoint: PointerPoint | null = null
let isPinching = false
let lastPinchDistance = 0
let lastPinchCenter: PointerPoint | null = null
let initialPinchDistance = 0
let pinchCanvas: MobilePinchCanvas | null = null
let initialPinchCenter: PointerPoint | null = null
let pinchGestureMode: MobileTwoFingerGestureMode = 'pending'
const pinchPointerMoveCounts = new Map<number, number>()
let scrollAccumulator = 0
let totalDragDeltaX = 0
let totalDragDeltaY = 0
let totalPinchZoomDeltaY = 0

const emptyCornerInfo: CornerInfo = {
  topLeft: [],
  topRight: [],
  bottomLeft: [],
  bottomRight: []
}

const hiddenOrientation: OrientationInfo = {
  top: null,
  right: null,
  bottom: null,
  left: null,
  volumeQuaternion: null
}

const activeTabRef = computed(() => props.activeTab)
const activeOperationRef = computed(() => props.activeOperation)

function createMeasurementId(): string {
  return typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `mobile-measure-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`
}

function emitActiveViewportChange(viewportKey: string): void {
  if (FUSION_PANE_KEYS.includes(viewportKey as FusionPaneKey)) {
    emit('activeViewportChange', viewportKey as FusionPaneKey)
  }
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
  draftMeasurements,
  getDraftMeasurementMode: getPointerDraftMeasurementMode,
  handleViewportPointerCancel,
  handleViewportPointerDown,
  handleViewportPointerLeave,
  handleViewportPointerMove,
  handleViewportPointerUp,
  viewportCursorClasses
} = useViewerWorkspacePointer({
  activeOperation: activeOperationRef,
  activeTab: activeTabRef,
  emitActiveViewportChange,
  emitOperationChange: () => {},
  emitMeasurementDraft: () => {},
  emitMeasurementCreate,
  emitMeasurementDelete: () => {},
  emitMtfCommit: () => {},
  emitMtfDelete: () => {},
  emitMtfSelect: () => {},
  emitMprCrosshair: () => {},
  emitViewportDrag: (payload) => emit('viewportDrag', payload),
  getCommittedMeasurements: (viewportKey) => props.getMeasurements(viewportKey),
  getMtfItems: () => []
})

const panes = computed<FusionPaneView[]>(() => [
  { key: FUSION_CT_AXIAL_PANE_KEY, title: isZh.value ? 'CT 轴位' : 'CT Axial' },
  { key: FUSION_PET_AXIAL_PANE_KEY, title: isZh.value ? 'PET 轴位' : 'PET Axial' },
  { key: FUSION_OVERLAY_AXIAL_PANE_KEY, title: isZh.value ? '融合轴位' : 'Fusion Axial' },
  { key: FUSION_PET_CORONAL_MIP_PANE_KEY, title: isZh.value ? 'PET 冠状 MIP' : 'PET Coronal MIP' }
])

const fusionTab = computed(() => (props.activeTab?.viewType === 'PETCTFusion' ? props.activeTab : null))
const manualRegistrationEnabled = computed(() => fusionTab.value?.fusionManualRegistration === true)
const activePaneKey = computed<FusionPaneKey>(() => (
  FUSION_PANE_KEYS.includes(props.activeViewportKey as FusionPaneKey)
    ? props.activeViewportKey as FusionPaneKey
    : FUSION_OVERLAY_AXIAL_PANE_KEY
))
const referenceThumbnailsVisible = ref(true)
const referenceTogglePosition = ref<FloatingTogglePosition | null>(null)
const referenceToggleDrag = ref<FloatingToggleDragState | null>(null)
const suppressReferenceToggleClick = ref(false)
let referenceToggleClickResetTimer: number | null = null
let hostResizeObserver: ResizeObserver | undefined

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

// Leave dragging continuous, then avoid covering a direction or a reading
// when the button is released or the device rotates.
function settleReferenceToggle(): void {
  const host = viewportHostRef.value
  const position = referenceTogglePosition.value
  if (!host || !position || referenceToggleDrag.value) return
  const { left, top } = clampReferenceTogglePosition(position.left, position.top)
  const bounds = host.getBoundingClientRect()
  const size = REFERENCE_TOGGLE_SIZE
  const pane = host.querySelector('.mobile-petct-fusion-viewport__pane--primary')
  const occupied = Array.from(pane?.querySelectorAll('.viewer-orientation-label, .viewer-corner-line, .viewport-pseudocolor-bar, [data-png-scale]') ?? [])
    .map(el => el.getBoundingClientRect())
    .filter(r => r.height && r.width && r.right > bounds.left + left - 4 && r.left < bounds.left + left + size + 4)
    .map(r => ({ min: r.top - bounds.top - size - 4, max: r.bottom - bounds.top + 4 }))
  const available = [top, ...occupied.flatMap(r => [r.min, r.max])]
    .filter(y => y >= REFERENCE_TOGGLE_MARGIN && y + size <= bounds.height - REFERENCE_TOGGLE_MARGIN)
    .filter(y => occupied.every(r => y <= r.min || y >= r.max))
    .sort((a, b) => Math.abs(a - top) - Math.abs(b - top))
  const next = available[0]
  if (next !== position.top || left !== position.left) {
    referenceTogglePosition.value = next === undefined ? null : { left, top: next }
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
    settleReferenceToggle()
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

const dragMoveQueue = createMobileViewportDragMoveQueue<FusionPaneKey>((move: MobileViewportDragMove<FusionPaneKey>) => {
  emit('viewportDrag', {
    deltaX: move.deltaX,
    deltaY: move.deltaY,
    opType: move.opType,
    phase: 'move',
    viewportKey: move.viewportKey,
    ...(move.opType === VIEW_OPERATION_TYPES.zoom && pinchCanvas)
  })
})

function normalizeOperation(operation: string): string {
  return operation.startsWith(STACK_OPERATION_PREFIX) ? operation.slice(STACK_OPERATION_PREFIX.length) : operation
}

function resolveDragOperation(): ViewOperationType | null {
  const operation = normalizeOperation(props.activeOperation)
  if (operation === VIEW_OPERATION_TYPES.pan || operation === VIEW_OPERATION_TYPES.window || operation === VIEW_OPERATION_TYPES.zoom) {
    return operation
  }
  return null
}

function isScrollOperation(): boolean {
  return normalizeOperation(props.activeOperation) === VIEW_OPERATION_TYPES.scroll
}

function isMeasureOperation(): boolean {
  return normalizeOperation(props.activeOperation).startsWith('measure:')
}

function getDraftMeasurement(viewportKey: string): MeasurementDraft | null {
  return draftMeasurements.value[viewportKey] ?? props.getDraftMeasurement(viewportKey)
}

function getDraftMeasurementMode(viewportKey: string): DraftMeasurementMode | null {
  return getPointerDraftMeasurementMode(viewportKey) ?? props.getDraftMeasurementMode(viewportKey)
}

function getPoint(event: PointerEvent): PointerPoint {
  return {
    x: event.clientX,
    y: event.clientY
  }
}

function getPinchDistance(): number {
  return getMobileGestureDistance(Array.from(activePointers.values()))
}

function getPinchCenter(): PointerPoint | null {
  return getMobileGestureCenter(Array.from(activePointers.values()))
}

function getPaneElement(paneKey: FusionPaneKey): HTMLElement | null {
  return paneElements.get(paneKey) ?? null
}

function setPaneRef(paneKey: FusionPaneKey, element: Element | ComponentPublicInstance | null): void {
  if (element instanceof HTMLElement) {
    paneElements.set(paneKey, element)
    return
  }
  paneElements.delete(paneKey)
}

function getPaneImageElement(paneKey: FusionPaneKey): HTMLImageElement | null {
  return getPaneElement(paneKey)?.querySelector<HTMLImageElement>('.viewer-image') ?? null
}

function getPaneImageRect(paneKey: FusionPaneKey): DOMRect | null {
  const image = getPaneImageElement(paneKey)
  if (image) {
    const rect = image.getBoundingClientRect()
    if (rect.width > 0 && rect.height > 0) {
      return rect
    }
  }
  const paneRect = getPaneElement(paneKey)?.getBoundingClientRect()
  return paneRect && paneRect.width > 0 && paneRect.height > 0 ? paneRect : null
}

function getPaneNaturalSize(paneKey: FusionPaneKey): { width: number; height: number } {
  const image = getPaneImageElement(paneKey)
  const rect = getPaneImageRect(paneKey)
  return {
    width: image?.naturalWidth || rect?.width || 1,
    height: image?.naturalHeight || rect?.height || 1
  }
}

function eventToCanvasPoint(event: PointerEvent, paneKey: FusionPaneKey): CanvasPoint | null {
  const rect = getPaneImageRect(paneKey)
  if (!rect) {
    return null
  }
  const naturalSize = getPaneNaturalSize(paneKey)
  return {
    canvasX: (event.clientX - rect.left) / rect.width * naturalSize.width,
    canvasY: (event.clientY - rect.top) / rect.height * naturalSize.height,
    clientX: event.clientX,
    clientY: event.clientY
  }
}

function getCanvasPivot(paneKey: FusionPaneKey): CanvasPoint | null {
  const rect = getPaneImageRect(paneKey)
  if (!rect) {
    return null
  }
  const naturalSize = getPaneNaturalSize(paneKey)
  return {
    canvasX: naturalSize.width / 2,
    canvasY: naturalSize.height / 2,
    clientX: rect.left + rect.width / 2,
    clientY: rect.top + rect.height / 2
  }
}

function getFusionPaneImageSrc(paneKey: FusionPaneKey): string {
  return fusionTab.value?.fusionImages?.[paneKey] ?? ''
}

function hasFusionPaneContent(paneKey: FusionPaneKey): boolean {
  return Boolean(getFusionPaneImageSrc(paneKey))
}

function isPetStandalonePane(paneKey: FusionPaneKey): boolean {
  return paneKey === FUSION_PET_AXIAL_PANE_KEY || paneKey === FUSION_PET_CORONAL_MIP_PANE_KEY
}

function isPrimaryPane(paneKey: FusionPaneKey): boolean {
  return activePaneKey.value === paneKey
}

function getPanePseudocolorPreset(paneKey: FusionPaneKey): string | null {
  return fusionTab.value?.fusionPseudocolorPresets?.[paneKey] ?? fusionTab.value?.pseudocolorPreset ?? null
}

function getPaneCursorClass(paneKey: FusionPaneKey): string {
  if (manualRegistrationEnabled.value && paneKey === FUSION_OVERLAY_AXIAL_PANE_KEY) {
    return 'cursor-move'
  }
  return viewportCursorClasses.value[paneKey] ?? ''
}

function shouldShowActiveStyle(paneKey: FusionPaneKey): boolean {
  return !isPrimaryPane(paneKey) && activePaneKey.value === paneKey
}

function getReferenceIndex(paneKey: FusionPaneKey): number {
  return panes.value.filter((pane) => pane.key !== activePaneKey.value).findIndex((pane) => pane.key === paneKey)
}

function getPaneSliceLabel(paneKey: FusionPaneKey): string {
  return fusionTab.value?.fusionSliceLabels?.[paneKey] ?? ''
}

function getReferenceSliceLabel(paneKey: FusionPaneKey): string {
  if (paneKey === FUSION_PET_AXIAL_PANE_KEY) {
    // Bitmap and numeric frames use different slice counters. Abbreviate
    // the displayed PET reference only, never feed it back into scrolling.
    const index = fusionTab.value?.fusionCornerInfos?.[paneKey]?.tags?.imageIndex?.[0]
    const reference = index?.match(/^Im: PET (~\d+\/\d+)$/)
    if (reference) return reference[1]
  }
  const label = getPaneSliceLabel(paneKey).trim()
  return label || '--'
}

function getPaneLoadingLabel(pane: FusionPaneView): string {
  if (!isPrimaryPane(pane.key)) {
    return isZh.value ? '加载中...' : 'Loading...'
  }
  return isZh.value ? `正在加载 ${pane.title}...` : `Loading ${pane.title}...`
}

function getReferenceSwitchLabel(pane: FusionPaneView): string {
  return isZh.value ? `切换到 ${pane.title}` : `Switch to ${pane.title}`
}

function isCompactReferenceTitle(title: string): boolean {
  return title.length > 10 || title.endsWith('MIP')
}

function getCornerInfo(paneKey: FusionPaneKey): CornerInfo {
  return fusionTab.value?.fusionCornerInfos?.[paneKey] ?? fusionTab.value?.cornerInfo ?? emptyCornerInfo
}

function getOrientation(paneKey: FusionPaneKey): OrientationInfo {
  return hasFusionPaneContent(paneKey)
    ? fusionTab.value?.fusionOrientations?.[paneKey] ?? fusionTab.value?.orientation ?? hiddenOrientation
    : hiddenOrientation
}

function isPaneLoading(paneKey: FusionPaneKey): boolean {
  return Boolean(fusionTab.value?.fusionViewIds?.[paneKey]) && (!hasFusionPaneContent(paneKey) || props.isViewLoading)
}

function emitWorkspaceReady(): void {
  const element = viewportHostRef.value
  emit('workspaceReady', {
    element,
    viewportKey: props.activeViewportKey,
    viewportElements: FUSION_PANE_KEYS.reduce<Record<string, HTMLElement | null>>((record, paneKey) => {
      record[paneKey] = getPaneElement(paneKey)
      return record
    }, {})
  })
}

function emitViewportDragMove(deltaX: number, deltaY: number, opType: ViewOperationType, viewportKey: FusionPaneKey): void {
  dragMoveQueue.push({ deltaX, deltaY, opType, viewportKey })
}

function flushPendingDragMoves(): void {
  dragMoveQueue.flush()
}

function cancelPendingDragMoves(): void {
  dragMoveQueue.cancel()
}

function beginDrag(operation: ViewOperationType | null, point: PointerPoint, viewportKey: FusionPaneKey): void {
  activeDragOperation = operation
  activeDragViewportKey = viewportKey
  lastPrimaryPoint = point
  scrollAccumulator = 0
  totalDragDeltaX = 0
  totalDragDeltaY = 0
  if (operation) {
    emit('viewportDrag', {
      deltaX: 0,
      deltaY: 0,
      opType: operation,
      phase: 'start',
      viewportKey
    })
  }
}

function endDrag(): void {
  flushPendingDragMoves()
  if (activeDragOperation && activeDragViewportKey) {
    emit('viewportDrag', {
      deltaX: totalDragDeltaX,
      deltaY: totalDragDeltaY,
      opType: activeDragOperation,
      phase: 'end',
      viewportKey: activeDragViewportKey
    })
  }
  clearDrag()
}

function clearDrag(): void {
  activeDragOperation = null
  activeDragViewportKey = null
  lastPrimaryPoint = null
  scrollAccumulator = 0
  totalDragDeltaX = 0
  totalDragDeltaY = 0
}

function beginPinch(): void {
  props.annotationPointerCancel?.()
  cleanupPointerInteractions()
  workspacePointerIds.clear()
  handoffDrawing(activePointers)
  finishRegistrationDrag(true)
  endDrag()
  isPinching = true
  lastPinchDistance = getPinchDistance()
  lastPinchCenter = getPinchCenter()
  initialPinchDistance = lastPinchDistance
  initialPinchCenter = lastPinchCenter
  pinchCanvas = getMobilePinchCanvas(getPaneElement(activePaneKey.value), initialPinchCenter)
  pinchGestureMode = 'pending'
  pinchPointerMoveCounts.clear()
  totalPinchZoomDeltaY = 0
}

function endPinch(): void {
  if (!isPinching) {
    return
  }
  flushPendingDragMoves()
  if (pinchGestureMode === 'zoom') {
    emit('viewportDrag', {
      deltaX: 0,
      deltaY: totalPinchZoomDeltaY,
      ...pinchCanvas,
      opType: VIEW_OPERATION_TYPES.zoom,
      phase: 'end',
      viewportKey: activePaneKey.value
    })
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
  totalPinchZoomDeltaY = 0
}

function normalizeAngleDelta(delta: number): number {
  let next = delta
  while (next > Math.PI) {
    next -= Math.PI * 2
  }
  while (next < -Math.PI) {
    next += Math.PI * 2
  }
  return next
}

function getAngleFromPivot(event: PointerEvent, state: RegistrationDragState): number | null {
  const dx = event.clientX - state.pivotClientX
  const dy = event.clientY - state.pivotClientY
  if (Math.hypot(dx, dy) < 18) {
    return null
  }
  return Math.atan2(dy, dx)
}

function emitRegistrationDrag(phase: 'start' | 'move' | 'end', state: RegistrationDragState, interrupted = false): void {
  emit('fusionRegistrationDrag', {
    viewportKey: FUSION_OVERLAY_AXIAL_PANE_KEY,
    phase,
    ...(interrupted ? { interrupted: true } : {}),
    subOpType: state.subOpType,
    deltaX: state.deltaX,
    deltaY: state.deltaY,
    anchorX: state.startCanvasX,
    anchorY: state.startCanvasY,
    currentX: state.startCanvasX + state.deltaX,
    currentY: state.startCanvasY + state.deltaY,
    pivotX: state.pivotCanvasX,
    pivotY: state.pivotCanvasY,
    rotationDeltaDegrees: state.rotationDeltaDegrees
  })
}

function beginRegistrationDrag(event: PointerEvent): boolean {
  if (!manualRegistrationEnabled.value || props.registrationMode === 'none') {
    return false
  }
  const current = eventToCanvasPoint(event, FUSION_OVERLAY_AXIAL_PANE_KEY)
  const pivot = getCanvasPivot(FUSION_OVERLAY_AXIAL_PANE_KEY)
  if (!current || !pivot) {
    return false
  }
  const state: RegistrationDragState = {
    pointerId: event.pointerId,
    subOpType: props.registrationMode === 'rotate' ? 'rotate' : 'translate',
    startCanvasX: current.canvasX,
    startCanvasY: current.canvasY,
    pivotCanvasX: pivot.canvasX,
    pivotCanvasY: pivot.canvasY,
    pivotClientX: pivot.clientX,
    pivotClientY: pivot.clientY,
    lastAngleRad: null,
    rotationDeltaDegrees: 0,
    deltaX: 0,
    deltaY: 0
  }
  if (state.subOpType === 'rotate') {
    state.lastAngleRad = getAngleFromPivot(event, state)
  }
  registrationDrag.value = state
  if (state.subOpType !== 'rotate' || state.lastAngleRad != null) emitRegistrationDrag('start', state)
  return true
}

// A pointer can outlive the tool or the fusion view it started on. Never
// reinterpret the old anchor as a drag on a newly enabled pane.
watch(
  [
    () => fusionTab.value?.key,
    () => fusionTab.value?.fusionViewIds?.[FUSION_OVERLAY_AXIAL_PANE_KEY],
    manualRegistrationEnabled,
    () => props.registrationMode,
    () => activePaneKey.value === FUSION_OVERLAY_AXIAL_PANE_KEY
  ],
  ([key, view, enabled, mode, overlay], [oldKey, oldView, , oldMode]) => {
    const drag = registrationDrag.value
    if (!drag) return
    activePointers.delete(drag.pointerId)
    if (key === oldKey && view === oldView && enabled && overlay && mode !== oldMode) finishRegistrationDrag(true)
    else registrationDrag.value = null
  }
)

// The workspace can finish a gesture before pointer-up, for example on
// orientation change, hiding a tab or an explicit reset.
watch(() => fusionTab.value?.fusionRegistrationDragActive, (active) => {
  const drag = registrationDrag.value
  if (active || !drag) return
  activePointers.delete(drag.pointerId)
  registrationDrag.value = null
})

function updateRegistrationDrag(event: PointerEvent): boolean {
  const state = registrationDrag.value
  if (!state || state.pointerId !== event.pointerId) {
    return false
  }
  const current = eventToCanvasPoint(event, FUSION_OVERLAY_AXIAL_PANE_KEY)
  if (!current) {
    return true
  }
  if (state.subOpType === 'rotate') {
    const angle = getAngleFromPivot(event, state)
    // The bitmap path uses the accumulated angle, while local rendering
    // converts the current point to a patient vector. Both must ignore the
    // same near-pivot samples, including an initial touch at the center.
    if (angle == null) return true
    if (state.lastAngleRad == null) {
      state.startCanvasX = current.canvasX
      state.startCanvasY = current.canvasY
      state.lastAngleRad = angle
      emitRegistrationDrag('start', state)
      return true
    }
    state.rotationDeltaDegrees += normalizeAngleDelta(angle - state.lastAngleRad) * 180 / Math.PI
    state.lastAngleRad = angle
  }
  state.deltaX = current.canvasX - state.startCanvasX
  state.deltaY = current.canvasY - state.startCanvasY
  emitRegistrationDrag('move', state)
  return true
}

// Pointer cancellation can report (0,0), and the last finger-up can arrive
// after a resize. Finalize the same sample in bitmap and patient coordinates.
function finishRegistrationDrag(interrupted: boolean): void {
  const state = registrationDrag.value
  if (!state) return
  registrationDrag.value = null
  if (state.subOpType === 'rotate' && state.lastAngleRad == null) return
  emitRegistrationDrag('end', state, interrupted)
}

function handleScrollDrag(deltaY: number, viewportKey: FusionPaneKey): void {
  scrollAccumulator += deltaY
  const sliceDelta = Math.trunc(scrollAccumulator / props.scrollThreshold)
  if (!sliceDelta) {
    return
  }
  scrollAccumulator -= sliceDelta * props.scrollThreshold
  emit('viewportWheel', {
    viewportKey,
    deltaY: sliceDelta,
    exact: true
  })
}

function handlePointerDown(event: PointerEvent, viewportKey: string): void {
  if (!FUSION_PANE_KEYS.includes(viewportKey as FusionPaneKey)) {
    return
  }
  const paneKey = viewportKey as FusionPaneKey
  event.preventDefault()
  const point = getPoint(event)
  if (trackMobileContact(activePointers, event, point, beginPinch)) return
  emitActiveViewportChange(paneKey)
  if (props.annotationPointerDown?.(event, paneKey)) {
    return
  }
  if (event.currentTarget instanceof HTMLElement) {
    event.currentTarget.setPointerCapture?.(event.pointerId)
  }
  if (isMeasureOperation() && event.isPrimary && event.button === 0) {
    workspacePointerIds.add(event.pointerId)
    handleViewportPointerDown(event, paneKey)
    return
  }
  if (paneKey === FUSION_OVERLAY_AXIAL_PANE_KEY && beginRegistrationDrag(event)) {
    return
  }
  beginDrag(resolveDragOperation(), point, paneKey)
}

function handlePointerMove(event: PointerEvent): void {
  const previousPoint = activePointers.get(event.pointerId)
  if (previousPoint) {
    activePointers.set(event.pointerId, getPoint(event))
  }
  if (props.annotationPointerMove?.(event)) {
    return
  }
  if (workspacePointerIds.has(event.pointerId)) {
    handleViewportPointerMove(event)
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
        emit('viewportDrag', {
          deltaX: 0,
          deltaY: 0,
          ...pinchCanvas,
          opType: VIEW_OPERATION_TYPES.zoom,
          phase: 'start',
          viewportKey: activePaneKey.value
        })
      }
    }
    if (pinchGestureMode === 'zoom') {
      totalPinchZoomDeltaY = mobilePinchDeltaY(initialPinchDistance, nextDistance, pinchCanvas)
      emitViewportDragMove(0, totalPinchZoomDeltaY, VIEW_OPERATION_TYPES.zoom, activePaneKey.value)
    } else if (pinchGestureMode === 'scroll' && lastPinchCenter) {
      handleScrollDrag(nextCenter.y - lastPinchCenter.y, activePaneKey.value)
    }
    lastPinchDistance = nextDistance
    lastPinchCenter = nextCenter
    return
  }
  if (updateRegistrationDrag(event)) {
    event.preventDefault()
    return
  }
  if (!previousPoint || !activeDragViewportKey) {
    return
  }
  event.preventDefault()
  const nextPoint = getPoint(event)
  const lastPoint = lastPrimaryPoint ?? previousPoint
  const deltaX = nextPoint.x - lastPoint.x
  const deltaY = nextPoint.y - lastPoint.y
  lastPrimaryPoint = nextPoint
  if (isScrollOperation()) {
    handleScrollDrag(deltaY, activeDragViewportKey)
    return
  }
  if (activeDragOperation && (deltaX || deltaY)) {
    totalDragDeltaX += deltaX
    totalDragDeltaY += deltaY
    emitViewportDragMove(totalDragDeltaX, totalDragDeltaY, activeDragOperation, activeDragViewportKey)
  }
}

function handlePointerUp(event: PointerEvent): void {
  event.preventDefault()
  if (props.annotationPointerUp?.(event)) {
    activePointers.delete(event.pointerId)
    return
  }
  if (workspacePointerIds.delete(event.pointerId)) {
    activePointers.delete(event.pointerId)
    handleViewportPointerUp(event)
    return
  }
  if (!activePointers.has(event.pointerId) && !workspacePointerIds.has(event.pointerId)) return
  activePointers.delete(event.pointerId)
  if (activePointers.size >= 2) {
    lastPinchDistance = getPinchDistance()
    lastPinchCenter = getPinchCenter()
    return
  }
  if (isPinching) {
    endPinch()
  }
  if (registrationDrag.value?.pointerId === event.pointerId) {
    finishRegistrationDrag(false)
    return
  }
  if (activePointers.size === 1) {
    lastPrimaryPoint = Array.from(activePointers.values())[0] ?? null
    activeDragOperation = null
    activeDragViewportKey = null
    return
  }
  endDrag()
}

function handlePointerCancel(event: PointerEvent): void {
  event.preventDefault()
  if (registrationDrag.value?.pointerId === event.pointerId) {
    activePointers.delete(event.pointerId)
    finishRegistrationDrag(true)
    return
  }
  if (props.annotationPointerCancel?.(event)) {
    activePointers.delete(event.pointerId)
    return
  }
  if (!activePointers.has(event.pointerId) && !workspacePointerIds.has(event.pointerId)) return
  activePointers.delete(event.pointerId)
  if (workspacePointerIds.delete(event.pointerId)) {
    handleViewportPointerCancel(event)
    return
  }
  if (activePointers.size >= 2) {
    lastPinchDistance = getPinchDistance()
    lastPinchCenter = getPinchCenter()
    return
  }
  if (isPinching) {
    endPinch()
  }
  if (activePointers.size === 0) {
    endDrag()
  }
}

function handlePointerLeave(viewportKey: string): void {
  props.annotationPointerLeave?.(viewportKey)
  handleViewportPointerLeave(viewportKey)
}

onMounted(() => {
  if (typeof ResizeObserver !== 'undefined' && viewportHostRef.value) {
    hostResizeObserver = new ResizeObserver(settleReferenceToggle)
    hostResizeObserver.observe(viewportHostRef.value)
  }
  void nextTick(emitWorkspaceReady)
})

function discardGestures(): void {
  if (activePointers.size) props.annotationPointerCancel?.()
  activePointers.clear()
  workspacePointerIds.clear()
  registrationDrag.value = null
  referenceToggleDrag.value = null
  cancelPendingDragMoves()
  clearPinch()
  clearDrag()
  cleanupPointerInteractions()
}

onBeforeUnmount(() => {
  hostResizeObserver?.disconnect()
  paneElements.clear()
  if (referenceToggleClickResetTimer !== null) {
    window.clearTimeout(referenceToggleClickResetTimer)
  }
  discardGestures()
})

watch(
  [
    () => fusionTab.value?.key,
    () => fusionTab.value?.seriesId,
    () => fusionTab.value?.viewId,
    () => fusionTab.value?.fusionViewIds?.['fusion-ct-ax'],
    () => fusionTab.value?.fusionViewIds?.['fusion-pet-ax'],
    () => fusionTab.value?.fusionViewIds?.['fusion-overlay-ax'],
    () => fusionTab.value?.fusionViewIds?.['fusion-pet-cor-mip']
  ],
  discardGestures,
  { flush: 'sync' }
)

watch(
  () => [fusionTab.value?.key, props.activeViewportKey] as const,
  () => {
    void nextTick(emitWorkspaceReady)
  }
)
</script>

<template>
  <section
    ref="viewportHostRef"
    class="mobile-petct-fusion-viewport"
    :class="{ 'mobile-petct-fusion-viewport--references-collapsed': !referenceThumbnailsVisible }"
    data-testid="mobile-petct-fusion-viewport"
  >
    <div
      v-for="pane in panes"
      :key="pane.key"
      :ref="(element) => setPaneRef(pane.key, element)"
      class="mobile-petct-fusion-viewport__pane"
      :class="{
        'mobile-petct-fusion-viewport__pane--primary': isPrimaryPane(pane.key),
        'mobile-petct-fusion-viewport__pane--reference': !isPrimaryPane(pane.key),
        [`mobile-petct-fusion-viewport__pane--reference-${getReferenceIndex(pane.key)}`]: !isPrimaryPane(pane.key),
        'mobile-petct-fusion-viewport__pane--active': shouldShowActiveStyle(pane.key),
        'mobile-petct-fusion-viewport__pane--pet': isPetStandalonePane(pane.key),
        'mobile-petct-fusion-viewport__pane--hidden': !isPrimaryPane(pane.key) && !referenceThumbnailsVisible,
        'mobile-petct-fusion-viewport__pane--registration': manualRegistrationEnabled && pane.key === FUSION_OVERLAY_AXIAL_PANE_KEY
      }"
      :data-fusion-pane-key="pane.key"
      :data-testid="isPrimaryPane(pane.key) ? 'mobile-petct-fusion-primary' : 'mobile-petct-fusion-reference'"
      :data-viewport-role="isPrimaryPane(pane.key) ? 'primary' : 'reference'"
    >
      <ViewerCanvasStage
        class="mobile-petct-fusion-viewport__stage"
        :viewport-key="pane.key"
        viewport-class="mobile-petct-fusion-viewport__canvas"
        image-class="mobile-petct-fusion-viewport__image"
        :active-operation="activeOperation"
        :alt="pane.title"
        :annotations="getAnnotations(pane.key)"
        :corner-info="isPrimaryPane(pane.key) ? getCornerInfo(pane.key) : emptyCornerInfo"
        :cursor-class="getPaneCursorClass(pane.key)"
        :draft-annotation="getDraftAnnotation(pane.key)"
        :draft-measurement="getDraftMeasurement(pane.key)"
        :draft-measurement-mode="getDraftMeasurementMode(pane.key)"
        :image-src="getFusionPaneImageSrc(pane.key)"
        :export-view-id="fusionTab?.fusionViewIds?.[pane.key]"
        :is-active="shouldShowActiveStyle(pane.key)"
        compact-loading
        :is-loading="isPaneLoading(pane.key)"
        :loading-label="getPaneLoadingLabel(pane)"
        :measurements="getMeasurements(pane.key)"
        :orientation="getOrientation(pane.key)"
        :placeholder="pane.title"
        :pseudocolor-preset="getPanePseudocolorPreset(pane.key)"
        :render-surface-active="true"
        :scale-bar="isPrimaryPane(pane.key) ? fusionTab?.fusionScaleBars?.[pane.key] ?? null : null"
        :show-corner-info="isPrimaryPane(pane.key) && fusionTab?.showCornerInfo !== false && hasFusionPaneContent(pane.key)"
        :show-scale-bar="isPrimaryPane(pane.key) && fusionTab?.showScaleBar !== false && hasFusionPaneContent(pane.key)"
        :viewport-transform="fusionTab?.fusionTransformStates?.[pane.key] ?? fusionTab?.transformState ?? null"
        @click-viewport="emit('activeViewportChange', $event)"
        @copy-annotation="emit('copyAnnotation', $event)"
        @delete-annotation="emit('deleteAnnotation', $event)"
        @hover-viewport-change="emit('hoverViewportChange', $event)"
        @measurement-create="emit('measurementCreate', $event)"
        @pointer-down="handlePointerDown"
        @pointer-move="handlePointerMove"
        @pointer-up="handlePointerUp"
        @pointer-cancel="handlePointerCancel"
        @pointer-leave="handlePointerLeave"
        @update-annotation-color="emit('updateAnnotationColor', $event)"
        @update-annotation-size="emit('updateAnnotationSize', $event)"
        @update-annotation-text="emit('updateAnnotationText', $event)"
        @wheel-viewport="emit('viewportWheel', $event)"
        @contextmenu.prevent
      />
      <!-- Switching on pointerdown can move a different reference under the
           same finger before the browser dispatches the click. -->
      <button
        v-if="!isPrimaryPane(pane.key) && referenceThumbnailsVisible"
        type="button"
        class="mobile-petct-fusion-viewport__reference-switch"
        :aria-label="getReferenceSwitchLabel(pane)"
        :data-viewport-key="pane.key"
        data-testid="mobile-petct-fusion-reference-switch"
        @click.stop="emit('activeViewportChange', pane.key)"
      >
        <span class="mobile-petct-fusion-viewport__reference-slice" aria-hidden="true">
          {{ getReferenceSliceLabel(pane.key) }}
        </span>
        <span class="mobile-petct-fusion-viewport__reference-label" aria-hidden="true">
          <strong
            class="mobile-petct-fusion-viewport__reference-title"
            :class="{ 'mobile-petct-fusion-viewport__reference-title--compact': isCompactReferenceTitle(pane.title) }"
          >
            {{ pane.title }}
          </strong>
        </span>
      </button>
    </div>
    <button
      type="button"
      class="mobile-petct-fusion-viewport__reference-toggle"
      :class="{
        'mobile-petct-fusion-viewport__reference-toggle--collapsed': !referenceThumbnailsVisible,
        'mobile-petct-fusion-viewport__reference-toggle--dragging': referenceToggleDrag?.moved
      }"
      :style="referenceToggleStyle"
      :aria-label="referenceThumbnailsVisible
        ? (isZh ? '收起参考图' : 'Hide reference images')
        : (isZh ? '展开参考图' : 'Show reference images')"
      :aria-pressed="referenceThumbnailsVisible"
      data-testid="mobile-petct-reference-toggle"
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
.mobile-petct-fusion-viewport {
  position: relative;
  width: 100%;
  height: 100%;
  min-height: 0;
  overflow: hidden;
  background: #03060b;
  touch-action: none;
  box-sizing: border-box;
  contain: layout paint;
  container: mobile-fusion / size;
  isolation: isolate;
  --mobile-fusion-toggle-size: 36px;
  --mobile-fusion-reference-offset: 8px;
  --mobile-fusion-reference-gap: 6px;
  --mobile-fusion-reference-width: min(22vw, 138px);
  --mobile-fusion-reference-height: min(26%, 112px, calc((100% - 2 * var(--mobile-fusion-reference-offset) - 3 * var(--mobile-fusion-reference-gap) - var(--mobile-fusion-toggle-size)) / 3));
}

.mobile-petct-fusion-viewport__pane {
  position: absolute;
  overflow: hidden;
  background: #000;
  color: inherit;
  font: inherit;
  text-align: initial;
  box-sizing: border-box;
}

.mobile-petct-fusion-viewport__pane--pet {
  background: #000;
}

.mobile-petct-fusion-viewport__pane--primary {
  inset: 0;
  z-index: 1;
  opacity: 1;
  pointer-events: auto;
  visibility: visible;
}

.mobile-petct-fusion-viewport__pane--reference {
  top: calc(var(--mobile-fusion-reference-offset) + var(--reference-index) * (var(--mobile-fusion-reference-height) + var(--mobile-fusion-reference-gap)));
  right: var(--mobile-fusion-reference-offset);
  z-index: 4;
  width: var(--mobile-fusion-reference-width);
  height: var(--mobile-fusion-reference-height);
  max-width: calc(100% - var(--mobile-fusion-reference-offset) - var(--mobile-fusion-reference-offset));
  max-height: calc(100% - var(--mobile-fusion-reference-offset) - var(--mobile-fusion-reference-offset));
  border: 1px solid rgba(126, 142, 154, 0.34);
  border-radius: 8px;
  box-shadow:
    0 0 0 1px rgba(2, 6, 12, 0.86),
    0 2px 5px rgba(0, 0, 0, 0.58);
  opacity: 1;
  pointer-events: auto;
  transform: translateZ(0);
  transition:
    opacity 140ms ease,
    transform 140ms ease,
    visibility 140ms ease;
  visibility: visible;
}

.mobile-petct-fusion-viewport__pane--hidden {
  opacity: 0;
  pointer-events: none;
  transform: translateX(18px);
  visibility: hidden;
}

.mobile-petct-fusion-viewport__pane--reference::after {
  position: absolute;
  inset: 0;
  z-index: 5;
  background:
    linear-gradient(180deg, rgba(0, 0, 0, 0.14), transparent 36%, rgba(0, 0, 0, 0.78)),
    linear-gradient(90deg, rgba(0, 0, 0, 0.32), transparent 24%, rgba(0, 0, 0, 0.18));
  content: "";
  pointer-events: none;
}

.mobile-petct-fusion-viewport__pane--reference-0 { --reference-index: 0; }
.mobile-petct-fusion-viewport__pane--reference-1 { --reference-index: 1; }
.mobile-petct-fusion-viewport__pane--reference-2 { --reference-index: 2; }

.mobile-petct-fusion-viewport__pane--active {
  border-color: color-mix(in srgb, var(--theme-accent) 82%, #ffffff);
  box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--theme-accent) 68%, transparent);
}

.mobile-petct-fusion-viewport__pane--registration {
  border-color: color-mix(in srgb, var(--theme-accent-warm) 72%, #ffffff);
}

.mobile-petct-fusion-viewport :deep(.mobile-petct-fusion-viewport__canvas) {
  border: 0 !important;
  border-radius: 0 !important;
}

.mobile-petct-fusion-viewport :deep(.viewer-viewport--active) {
  border-color: transparent !important;
  box-shadow: none !important;
  outline: 0 !important;
}

.mobile-petct-fusion-viewport :deep(.viewer-orientation-label) {
  color: #ff8f96;
  font-size: clamp(10px, 2vw, 13px);
  text-shadow: 0 0 4px rgba(0, 0, 0, 0.72);
}

.mobile-petct-fusion-viewport__pane--reference :deep(.viewer-orientation-label) {
  font-size: 10px;
  text-shadow:
    0 1px 1px rgba(255, 255, 255, 0.52),
    0 0 5px rgba(0, 0, 0, 0.64);
}
.mobile-petct-fusion-viewport__pane--reference :deep(.viewer-orientation-label--bottom) {
  bottom: 20px;
}

.mobile-petct-fusion-viewport__pane--pet :deep(.viewer-orientation-label) {
  color: #b91c1c;
  text-shadow:
    0 1px 1px rgba(255, 255, 255, 0.82),
    0 0 3px rgba(15, 23, 42, 0.28);
}

.mobile-petct-fusion-viewport__pane--reference.mobile-petct-fusion-viewport__pane--pet :deep(.viewer-orientation-label) {
  color: #ff8f96;
  text-shadow:
    0 1px 2px rgba(0, 0, 0, 0.95),
    0 0 5px rgba(0, 0, 0, 0.68);
}

.mobile-petct-fusion-viewport :deep(.mobile-petct-fusion-viewport__image) {
  user-select: none;
  -webkit-user-drag: none;
}

.mobile-petct-fusion-viewport__reference-switch {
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

.mobile-petct-fusion-viewport__reference-toggle {
  position: absolute;
  top: calc(var(--mobile-fusion-reference-offset) + 3 * (var(--mobile-fusion-reference-height) + var(--mobile-fusion-reference-gap)));
  right: var(--mobile-fusion-reference-offset);
  bottom: auto;
  z-index: 9;
  display: inline-flex;
  width: var(--mobile-fusion-toggle-size);
  height: var(--mobile-fusion-toggle-size);
  align-items: center;
  justify-content: center;
  border: 1px solid rgba(255, 255, 255, 0.24);
  border-radius: 999px;
  background:
    linear-gradient(180deg, rgba(18, 27, 40, 0.96), rgba(8, 13, 22, 0.96));
  color: #f7fbff;
  box-shadow: 0 2px 5px rgba(0, 0, 0, 0.46);
  appearance: none;
  cursor: pointer;
  touch-action: none;
  transition:
    border-color 140ms ease,
    background 140ms ease,
    box-shadow 140ms ease,
    transform 140ms ease;
}

.mobile-petct-fusion-viewport__reference-toggle--collapsed {
  top: max(6px, min(25%, calc(50% - var(--mobile-fusion-toggle-size) - 16px)));
  border-color: color-mix(in srgb, var(--theme-accent) 76%, rgba(255, 255, 255, 0.2));
  background:
    radial-gradient(circle at 28% 22%, rgba(255, 255, 255, 0.18), transparent 34%),
    color-mix(in srgb, var(--theme-accent) 24%, rgba(8, 13, 22, 0.96));
  box-shadow:
    0 0 0 1px rgba(255, 255, 255, 0.08),
    0 16px 34px rgba(0, 0, 0, 0.56);
  cursor: grab;
}

.mobile-petct-fusion-viewport__reference-toggle--dragging {
  cursor: grabbing;
  transform: scale(1.04);
}

.mobile-petct-fusion-viewport__reference-label {
  position: absolute;
  left: 6px;
  right: 6px;
  bottom: 6px;
  display: block;
  align-items: center;
  justify-content: space-between;
  pointer-events: none;
  color: #f7fbff;
  font-size: 10px;
  line-height: 1;
  text-shadow: 0 1px 6px rgba(0, 0, 0, 0.96);
}

.mobile-petct-fusion-viewport__reference-title {
  display: block;
  font-size: 11px;
  font-weight: 900;
  line-height: 1.05;
  overflow-wrap: anywhere;
  text-wrap: balance;
}

.mobile-petct-fusion-viewport__reference-title--compact {
  font-size: 9px;
}

.mobile-petct-fusion-viewport__reference-slice {
  position: absolute;
  top: 6px;
  left: 6px;
  z-index: 7;
  max-width: calc(100% - 12px);
  overflow: hidden;
  color: rgba(247, 251, 255, 0.84);
  font-size: 9px;
  font-weight: 850;
  line-height: 1;
  pointer-events: none;
  text-overflow: ellipsis;
  text-shadow: 0 1px 6px rgba(0, 0, 0, 0.96);
  white-space: nowrap;
}

/* Reserve a strip for the secondary images. A floating rail can hide
   anatomy, laterality or patient details on the primary image. */
.mobile-petct-fusion-viewport:not(.mobile-petct-fusion-viewport--references-collapsed) .mobile-petct-fusion-viewport__pane--primary {
  right: calc(var(--mobile-fusion-reference-width) + 2 * var(--mobile-fusion-reference-offset));
}

/* In landscape the tool palette can leave a portrait-shaped viewport. */
@container mobile-fusion ((orientation: portrait) or (max-width: 390px)) and (min-height: 235px) {
  .mobile-petct-fusion-viewport__pane,
  .mobile-petct-fusion-viewport__reference-toggle {
    --mobile-fusion-reference-offset: 6px;
    --mobile-fusion-reference-gap: 6px;
    --mobile-fusion-reference-width: calc((100% - 5 * var(--mobile-fusion-reference-gap) - var(--mobile-fusion-toggle-size)) / 3);
    --mobile-fusion-reference-height: min(22%, 25cqw, 160px);
  }

  .mobile-petct-fusion-viewport:not(.mobile-petct-fusion-viewport--references-collapsed) .mobile-petct-fusion-viewport__pane--primary {
    right: 0;
    bottom: calc(var(--mobile-fusion-reference-height) + 2 * var(--mobile-fusion-reference-gap));
  }

  .mobile-petct-fusion-viewport__pane--reference {
    top: auto;
    right: auto;
    bottom: var(--mobile-fusion-reference-offset);
    left: calc(var(--mobile-fusion-reference-gap) + var(--reference-index) * (var(--mobile-fusion-reference-width) + var(--mobile-fusion-reference-gap)));
  }

  .mobile-petct-fusion-viewport__reference-toggle:not(.mobile-petct-fusion-viewport__reference-toggle--collapsed) :deep(svg) {
    transform: rotate(90deg);
  }

  .mobile-petct-fusion-viewport__reference-toggle:not(.mobile-petct-fusion-viewport__reference-toggle--collapsed) {
    top: auto;
    bottom: max(6px, calc(var(--mobile-fusion-reference-offset) + (var(--mobile-fusion-reference-height) - var(--mobile-fusion-toggle-size)) / 2));
  }
}

/* Browser chrome can leave too little height for three useful targets
   in a column. Pair the last image with its collapse control. */
@container mobile-fusion (height < 235px) {
  .mobile-petct-fusion-viewport__pane,
  .mobile-petct-fusion-viewport__reference-toggle {
    --mobile-fusion-reference-offset: 6px;
    --mobile-fusion-reference-width: clamp(76px, 19cqw, 112px);
    --mobile-fusion-reference-height: calc((100% - 3 * var(--mobile-fusion-reference-offset)) / 2);
  }

  .mobile-petct-fusion-viewport:not(.mobile-petct-fusion-viewport--references-collapsed) .mobile-petct-fusion-viewport__pane--primary {
    right: calc(2 * var(--mobile-fusion-reference-width) + 3 * var(--mobile-fusion-reference-offset));
  }

  .mobile-petct-fusion-viewport__pane--reference-0,
  .mobile-petct-fusion-viewport__pane--reference-2 {
    right: calc(var(--mobile-fusion-reference-width) + 2 * var(--mobile-fusion-reference-offset));
  }

  .mobile-petct-fusion-viewport__pane--reference-1 { --reference-index: 0; }
  .mobile-petct-fusion-viewport__pane--reference-2 { --reference-index: 1; }

  .mobile-petct-fusion-viewport__reference-toggle:not(.mobile-petct-fusion-viewport__reference-toggle--collapsed) {
    right: calc(var(--mobile-fusion-reference-offset) + (var(--mobile-fusion-reference-width) - var(--mobile-fusion-toggle-size)) / 2);
    top: calc(50% + (var(--mobile-fusion-reference-height) - var(--mobile-fusion-toggle-size) + var(--mobile-fusion-reference-gap)) / 2);
  }
}

@container mobile-fusion (max-width: 430px) or (height < 235px) {
  .mobile-petct-fusion-viewport__pane--reference :deep(.viewer-orientation-label--top) {
    top: 13px;
  }

  .mobile-petct-fusion-viewport__pane--reference :deep(.viewer-orientation-label--bottom) {
    bottom: 17px;
  }

  .mobile-petct-fusion-viewport__reference-label {
    left: 5px;
    right: 5px;
    bottom: 3px;
    font-size: 9px;
  }

  .mobile-petct-fusion-viewport__reference-title {
    font-size: 10px;
  }

  .mobile-petct-fusion-viewport__reference-title--compact {
    font-size: 8px;
  }

  .mobile-petct-fusion-viewport__reference-slice {
    top: 5px;
    left: 5px;
    max-width: calc(100% - 10px);
    font-size: 8px;
  }
}
</style>
