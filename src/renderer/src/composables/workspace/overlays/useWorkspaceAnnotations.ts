import { watchStackDrawing } from '../slices/watchStackDrawing'
import { onScopeDispose, ref, watch, type ComputedRef, type Ref } from 'vue'
import type {
  AnnotationDraft,
  AnnotationOverlay,
  AnnotationSize,
  MeasurementDraftPoint,
  ViewerTabItem
} from '../../../types/viewer'
import {
  findArrowAnnotationAtScreenPoint,
  isValidArrowAnnotation,
  translateAnnotationPoints,
  updateEditedArrowPoints,
  type AnnotationScreenPoint
} from '../../annotations/annotationGeometry'
import { paneSource } from '../views/paneSource'
import { guardAnnotationEditor } from '../../annotations/annotationEditor'
import { getAnnotationPointerProjection, resolvePointerContainer } from '../../annotations/annotationProjection'
import { visibleMprDrawings } from './drawingVisibility'
import { isMprLikeViewType } from '../views/viewerViewportTargets'

const DEFAULT_ANNOTATION_TEXT = ''
const DEFAULT_ANNOTATION_COLOR = '#ffd166'
const DEFAULT_ANNOTATION_SIZE: AnnotationSize = 'md'
const ANNOTATION_DRAG_START_THRESHOLD = 3
const ANNOTATION_POINT_CLOSE_EPSILON = 0.0005

type AnnotationInteractionState =
  | { kind: 'idle' }
  | { kind: 'creating'; viewportKey: string }
  | {
      kind: 'move_pending'
      viewportKey: string
      annotationId: string
      startPoint: MeasurementDraftPoint
      startScreenPoint: AnnotationScreenPoint
      originalPoints: MeasurementDraftPoint[]
    }
  | {
      kind: 'moving'
      viewportKey: string
      annotationId: string
      startPoint: MeasurementDraftPoint
      startScreenPoint: AnnotationScreenPoint
      originalPoints: MeasurementDraftPoint[]
    }
  | { kind: 'editing_handle'; viewportKey: string; annotationId: string; handleIndex: number }

function isCompareStackViewType(viewType: ViewerTabItem['viewType'] | null | undefined): boolean {
  return viewType === 'CompareStack'
}

function isLayoutViewType(viewType: ViewerTabItem['viewType'] | null | undefined): boolean {
  return viewType === 'Layout'
}

function createAnnotationId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID()
  }
  return `annotation-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`
}

function offsetAnnotationPoints(points: MeasurementDraftPoint[], delta: number): MeasurementDraftPoint[] {
  const translatePoints = (offset: number): MeasurementDraftPoint[] => {
    const minX = Math.min(...points.map((point) => point.x))
    const maxX = Math.max(...points.map((point) => point.x))
    const minY = Math.min(...points.map((point) => point.y))
    const maxY = Math.max(...points.map((point) => point.y))
    const deltaX = Math.max(-minX, Math.min(offset, 1 - maxX))
    const deltaY = Math.max(-minY, Math.min(offset, 1 - maxY))
    return points.map((point) => ({ x: point.x + deltaX, y: point.y + deltaY }))
  }
  const shiftedPoints = translatePoints(delta)

  const changed = shiftedPoints.some((point, index) => point.x !== points[index]?.x || point.y !== points[index]?.y)
  if (changed) {
    return shiftedPoints
  }

  return translatePoints(-delta)
}

function areAnnotationPointSetsClose(a: MeasurementDraftPoint[], b: MeasurementDraftPoint[]): boolean {
  if (a.length !== b.length) {
    return false
  }

  return a.every((point, index) => {
    const other = b[index]
    return (
      other != null &&
      Math.abs(point.x - other.x) < ANNOTATION_POINT_CLOSE_EPSILON &&
      Math.abs(point.y - other.y) < ANNOTATION_POINT_CLOSE_EPSILON
    )
  })
}

export interface WorkspaceAnnotationsOptions {
  activeOperation: ComputedRef<string> | Ref<string>
  activeTab: ComputedRef<ViewerTabItem | null> | Ref<ViewerTabItem | null>
  activeViewportKey: ComputedRef<string> | Ref<string>
  emitAnnotationOperation?: (payload: {
    viewportKey: string
    annotationId?: string
    actionType: 'end' | 'delete'
    toolType?: AnnotationDraft['toolType']
    points?: MeasurementDraftPoint[]
    text?: string
    color?: string
    size?: AnnotationSize
  }) => void
  setActiveViewport: (viewportKey: string) => void
}

export function useWorkspaceAnnotations(options: WorkspaceAnnotationsOptions) {
  const draftAnnotations = ref<Partial<Record<string, AnnotationDraft | null>>>({})

  const annotationInteraction = ref<AnnotationInteractionState>({ kind: 'idle' })
  const annotationActivePointerId = ref<number | null>(null)
  guardAnnotationEditor(() => options.activeTab.value, draftAnnotations, () => {
    releaseAnnotationPointerCapture()
    annotationInteraction.value = { kind: 'idle' }
  })

  function isAnnotationOperationPath(value: string): boolean {
    const normalized = value.startsWith('stack:') ? value.slice('stack:'.length) : value
    return normalized === 'annotate' || normalized.startsWith('annotate:')
  }

  function isAnnotationOperationEnabled(): boolean {
    const viewType = options.activeTab.value?.viewType
    return (
      (viewType === 'Stack' || viewType === 'PET' || viewType === 'PETCTFusion' ||
        isCompareStackViewType(viewType) ||
        isLayoutViewType(viewType) ||
        isMprLikeViewType(viewType)) &&
      isAnnotationOperationPath(options.activeOperation.value)
    )
  }

  function getDraftAnnotation(viewportKey: string): AnnotationDraft | null {
    return draftAnnotations.value[viewportKey] ?? null
  }

  function getAnnotations(viewportKey: string): AnnotationOverlay[] {
    const activeTab = options.activeTab.value
    if (!activeTab) {
      return []
    }

    const committedAnnotations =
      activeTab.viewType === 'Stack' || activeTab.viewType === 'PET'
        ? (activeTab.annotations ?? [])
        : (activeTab.viewportAnnotations?.[viewportKey] ?? [])

    return isMprLikeViewType(activeTab.viewType)
      ? visibleMprDrawings(activeTab, viewportKey, committedAnnotations)
      : committedAnnotations
  }

  function clearDraftAnnotations(): void {
    draftAnnotations.value = {}
  }

  function resetAnnotationInteraction(): void {
    annotationInteraction.value = { kind: 'idle' }
  }

  function clearAllAnnotationsForActiveTab(): void {
    clearDraftAnnotations()
    resetAnnotationInteraction()
  }

  function commitAnnotation(viewportKey: string, annotation: AnnotationOverlay | AnnotationDraft): void {
    if (!annotation.annotationId || !isValidArrowAnnotation(annotation.points)) {
      return
    }
    options.emitAnnotationOperation?.({
      viewportKey,
      annotationId: annotation.annotationId,
      actionType: 'end',
      toolType: annotation.toolType,
      points: annotation.points,
      text: annotation.text,
      color: annotation.color,
      size: annotation.size
    })
  }

  function emitAnnotationDelete(viewportKey: string, annotationId: string): void {
    options.emitAnnotationOperation?.({
      viewportKey,
      annotationId,
      actionType: 'delete'
    })
  }

  function setDraftAnnotation(viewportKey: string, annotation: AnnotationDraft | null): void {
    draftAnnotations.value = {
      ...draftAnnotations.value,
      [viewportKey]: annotation
    }
  }

  function findAnnotation(viewportKey: string, annotationId: string): AnnotationOverlay | null {
    return getAnnotations(viewportKey).find((item) => item.annotationId === annotationId) ?? null
  }

  function selectAnnotation(viewportKey: string, annotation: AnnotationOverlay): void {
    setDraftAnnotation(viewportKey, {
      annotationId: annotation.annotationId,
      toolType: annotation.toolType,
      points: annotation.points,
      text: annotation.text,
      color: annotation.color,
      size: annotation.size
    })
  }

  function clearSelectedAnnotation(viewportKey?: string): void {
    if (!viewportKey) {
      clearDraftAnnotations()
      resetAnnotationInteraction()
      return
    }

    setDraftAnnotation(viewportKey, null)
    resetAnnotationInteraction()
  }

  function setAnnotationPointerCapture(pointerTarget: HTMLElement, pointerId: number): void {
    pointerTarget.setPointerCapture(pointerId)
    annotationActivePointerId.value = pointerId
  }

  function releaseAnnotationPointerCapture(pointerTarget?: EventTarget | null): void {
    if (!(pointerTarget instanceof HTMLElement) || annotationActivePointerId.value == null) {
      annotationActivePointerId.value = null
      return
    }

    if (pointerTarget.hasPointerCapture(annotationActivePointerId.value)) {
      pointerTarget.releasePointerCapture(annotationActivePointerId.value)
    }
    annotationActivePointerId.value = null
  }

  function stopAnnotationInteraction(pointerTarget?: EventTarget | null): void {
    releaseAnnotationPointerCapture(pointerTarget)
    resetAnnotationInteraction()
  }

  function updateSelectedAnnotation(
    viewportKey: string,
    annotationId: string,
    updater: (current: AnnotationOverlay) => AnnotationOverlay,
    updateOptions: { commit?: boolean } = {}
  ): void {
    const draft = getDraftAnnotation(viewportKey)
    const current = draft?.annotationId === annotationId
      ? ({ ...draft, annotationId } as AnnotationOverlay)
      : null
    if (!current) {
      return
    }

    const nextAnnotation = updater(current)
    selectAnnotation(viewportKey, nextAnnotation)
    if (updateOptions.commit ?? true) {
      commitAnnotation(viewportKey, nextAnnotation)
    }
  }

  // Sending every character redraws the remote pane and interrupts typing as
  // soon as the next bitmap starts decoding. Keep the draft live for the IME,
  // then submit it through the normal frame check before focus or tools change.
  let textEdit: { key: string; draft: AnnotationDraft; listeners: AbortController } | null = null

  function cancelTextEdit(): void {
    textEdit?.listeners.abort()
    textEdit = null
  }

  onScopeDispose(cancelTextEdit)
  watch(draftAnnotations, () => {
    if (textEdit && getDraftAnnotation(textEdit.key) !== textEdit.draft) cancelTextEdit()
  }, { flush: 'sync' })

  function handleAnnotationTextUpdate(payload: { viewportKey: string; annotationId: string; text: string }): void {
    const { viewportKey, annotationId, text } = payload
    const tab = options.activeTab.value
    if (!tab || getDraftAnnotation(viewportKey)?.annotationId !== annotationId) return
    const field = document.activeElement
    const editing = field instanceof HTMLInputElement && field.closest('[data-annotation-ui-root]') &&
      !paneSource(tab, viewportKey).startsWith('slice:')
    updateSelectedAnnotation(viewportKey, annotationId, current => ({ ...current, text }), { commit: !editing })
    const draft = getDraftAnnotation(viewportKey)
    if (!editing || !draft) return

    const listeners = new AbortController()
    textEdit = { key: viewportKey, draft, listeners }
    const opts = { signal: listeners.signal, capture: true }
    const finish = () => {
      if (textEdit?.draft !== draft) return
      cancelTextEdit()
      if (getDraftAnnotation(viewportKey) === draft) commitAnnotation(viewportKey, draft)
    }
    field.addEventListener('change', finish, opts)
    field.addEventListener('blur', finish, opts)
    field.addEventListener('keydown', event => {
      if (event.isComposing || event.keyCode === 229) return
      if (event.key === 'Enter' || ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's')) finish()
    }, opts)
    // These actions can unmount the field before the browser dispatches blur.
    document.addEventListener('pointerdown', event => {
      if (event.target !== field) finish()
    }, opts)
    document.addEventListener('wheel', finish, { ...opts, passive: true })
  }

  function handleAnnotationColorUpdate(payload: { viewportKey: string; annotationId: string; color: string }): void {
    updateSelectedAnnotation(payload.viewportKey, payload.annotationId, (current) => ({
      ...current,
      color: payload.color
    }))
  }

  function handleAnnotationSizeUpdate(payload: { viewportKey: string; annotationId: string; size: AnnotationSize }): void {
    updateSelectedAnnotation(payload.viewportKey, payload.annotationId, (current) => ({
      ...current,
      size: payload.size
    }))
  }

  function copySelectedAnnotation(viewportKey?: string): boolean {
    const resolvedViewportKey = viewportKey ?? options.activeViewportKey.value
    const draft = getDraftAnnotation(resolvedViewportKey)
    if (!draft?.annotationId) {
      return false
    }

    const source = findAnnotation(resolvedViewportKey, draft.annotationId)
    if (!source) {
      return false
    }

    const occupiedPointSets = getAnnotations(resolvedViewportKey).map((annotation) => annotation.points)
    let copiedPoints = source.points
    for (let attempt = 1; attempt <= 12; attempt += 1) {
      const candidate = offsetAnnotationPoints(source.points, 0.01 * attempt)
      if (!occupiedPointSets.some((points) => areAnnotationPointSetsClose(points, candidate))) {
        copiedPoints = candidate
        break
      }
      copiedPoints = candidate
    }

    const copiedAnnotation: AnnotationOverlay = {
      ...source,
      annotationId: createAnnotationId(),
      points: copiedPoints
    }

    selectAnnotation(resolvedViewportKey, copiedAnnotation)
    commitAnnotation(resolvedViewportKey, copiedAnnotation)
    resetAnnotationInteraction()
    return true
  }

  function deleteSelectedAnnotation(viewportKey?: string): boolean {
    const resolvedViewportKey = viewportKey ?? options.activeViewportKey.value
    const draft = getDraftAnnotation(resolvedViewportKey)
    if (!draft?.annotationId) {
      return false
    }

    emitAnnotationDelete(resolvedViewportKey, draft.annotationId)
    setDraftAnnotation(resolvedViewportKey, null)
    resetAnnotationInteraction()
    return true
  }

  function handleAnnotationDelete(payload: { viewportKey: string; annotationId: string }): void {
    emitAnnotationDelete(payload.viewportKey, payload.annotationId)
    const draft = getDraftAnnotation(payload.viewportKey)
    if (draft?.annotationId === payload.annotationId) {
      setDraftAnnotation(payload.viewportKey, null)
    }
    resetAnnotationInteraction()
  }

  function handleAnnotationCopy(payload: { viewportKey: string; annotationId: string }): void {
    const annotation = findAnnotation(payload.viewportKey, payload.annotationId)
    if (!annotation) {
      return
    }

    selectAnnotation(payload.viewportKey, annotation)
    void copySelectedAnnotation(payload.viewportKey)
  }

  function handleAnnotationPointerDown(event: PointerEvent, viewportKey: string): boolean {
    if (!event.isPrimary || event.button !== 0) {
      return false
    }

    if (!isAnnotationOperationEnabled()) {
      return false
    }

    const pointerTarget = resolvePointerContainer(event)
    const projection = getAnnotationPointerProjection(event)
    if (!(pointerTarget instanceof HTMLElement) || !projection) {
      return false
    }

    event.preventDefault()
    options.setActiveViewport(viewportKey)
    const point = projection.sourcePoint
    const annotations = getAnnotations(viewportKey)
    const hit = findArrowAnnotationAtScreenPoint(annotations, projection.screenPoint, projection.frame)

    if (hit?.handleIndex != null) {
      selectAnnotation(viewportKey, hit.annotation)
      setAnnotationPointerCapture(pointerTarget, event.pointerId)
      annotationInteraction.value = {
        kind: 'editing_handle',
        viewportKey,
        annotationId: hit.annotation.annotationId,
        handleIndex: hit.handleIndex
      }
      return true
    }

    if (hit) {
      selectAnnotation(viewportKey, hit.annotation)
      setAnnotationPointerCapture(pointerTarget, event.pointerId)
      annotationInteraction.value = {
        kind: 'move_pending',
        viewportKey,
        annotationId: hit.annotation.annotationId,
        startPoint: point,
        startScreenPoint: projection.screenPoint,
        originalPoints: hit.annotation.points
      }
      return true
    }

    const nextDraft: AnnotationDraft = {
      toolType: 'arrow',
      points: [point, point],
      text: DEFAULT_ANNOTATION_TEXT,
      color: DEFAULT_ANNOTATION_COLOR,
      size: DEFAULT_ANNOTATION_SIZE
    }
    setDraftAnnotation(viewportKey, nextDraft)
    setAnnotationPointerCapture(pointerTarget, event.pointerId)
    annotationInteraction.value = {
      kind: 'creating',
      viewportKey
    }
    return true
  }

  function handleAnnotationPointerMove(event: PointerEvent): boolean {
    if (annotationActivePointerId.value !== event.pointerId) {
      return false
    }

    const interaction = annotationInteraction.value
    if (interaction.kind === 'idle') {
      return false
    }
    const projection = getAnnotationPointerProjection(event)
    if (!projection) {
      return true
    }
    const point = projection.sourcePoint

    if (interaction.kind === 'creating') {
      const draft = getDraftAnnotation(interaction.viewportKey)
      if (!draft) {
        return true
      }

      setDraftAnnotation(interaction.viewportKey, {
        ...draft,
        points: [draft.points[0], point]
      })
      return true
    }

    if (interaction.kind === 'move_pending') {
      const deltaX = projection.screenPoint.x - interaction.startScreenPoint.x
      const deltaY = projection.screenPoint.y - interaction.startScreenPoint.y
      if (Math.max(Math.abs(deltaX), Math.abs(deltaY)) < ANNOTATION_DRAG_START_THRESHOLD) {
        return true
      }

      annotationInteraction.value = {
        ...interaction,
        kind: 'moving'
      }
    }

    const movingInteraction = annotationInteraction.value
    if (movingInteraction.kind === 'moving') {
      updateSelectedAnnotation(
        movingInteraction.viewportKey,
        movingInteraction.annotationId,
        (current) => ({
          ...current,
          points: translateAnnotationPoints(
            movingInteraction.originalPoints,
            point.x - movingInteraction.startPoint.x,
          point.y - movingInteraction.startPoint.y
        )
      }),
      { commit: false }
    )
      return true
    }

    if (interaction.kind === 'editing_handle') {
    updateSelectedAnnotation(interaction.viewportKey, interaction.annotationId, (current) => ({
      ...current,
      points: updateEditedArrowPoints(current.points, interaction.handleIndex, point)
    }), { commit: false })
      return true
    }

    return false
  }

  function handleAnnotationPointerUp(event: PointerEvent): boolean {
    if (annotationActivePointerId.value !== event.pointerId) {
      return false
    }

    const interaction = annotationInteraction.value
    if (interaction.kind === 'creating') {
      const draft = getDraftAnnotation(interaction.viewportKey)
      if (draft && isValidArrowAnnotation(draft.points)) {
        const annotation: AnnotationOverlay = {
          annotationId: createAnnotationId(),
          toolType: 'arrow',
          points: draft.points,
          text: draft.text,
          color: draft.color,
          size: draft.size
        }
        selectAnnotation(interaction.viewportKey, annotation)
        commitAnnotation(interaction.viewportKey, annotation)
      } else {
        setDraftAnnotation(interaction.viewportKey, null)
      }

      stopAnnotationInteraction(event.currentTarget)
      return true
    }

    if (interaction.kind === 'move_pending' || interaction.kind === 'moving' || interaction.kind === 'editing_handle') {
      const draft = getDraftAnnotation(interaction.viewportKey)
      if (draft?.annotationId) {
        commitAnnotation(interaction.viewportKey, draft)
      }
      stopAnnotationInteraction(event.currentTarget)
      return true
    }

    return false
  }

  // A pinch takes over both contacts without a native pointercancel. In
  // that case keep capture on the pane but relinquish the arrow gesture.
  function handleAnnotationPointerCancel(event?: PointerEvent): boolean {
    const id = annotationActivePointerId.value
    if (id == null || (event && id !== event.pointerId)) return false

    const interaction = annotationInteraction.value
    if (interaction.kind !== 'idle') {
      // Also drop transient handle edits and moves. Retaining a changed
      // draft here could commit the abandoned endpoint on a later edit.
      setDraftAnnotation(interaction.viewportKey, null)
    }

    stopAnnotationInteraction(event?.currentTarget)
    return true
  }

  function handleAnnotationPointerLeave(_viewportKey: string): void {
    // Pointer capture owns in-progress annotation gestures, so leave does not need cleanup.
  }

  watchStackDrawing(() => options.activeTab.value, annotationInteraction, () => {
    releaseAnnotationPointerCapture()
    clearDraftAnnotations()
    resetAnnotationInteraction()
  }, 'annotation')

  watch(
    () => options.activeOperation.value,
    (value) => {
      if (!isAnnotationOperationPath(value)) {
        clearDraftAnnotations()
        resetAnnotationInteraction()
      }
    }
  )

  watch(
    () => options.activeTab.value?.key,
    () => {
      clearDraftAnnotations()
      resetAnnotationInteraction()
    }
  )

  return {
    annotationInteraction,
    clearAllAnnotationsForActiveTab,
    clearDraftAnnotations,
    clearSelectedAnnotation,
    copySelectedAnnotation,
    deleteSelectedAnnotation,
    getAnnotations,
    getDraftAnnotation,
    handleAnnotationColorUpdate,
    handleAnnotationCopy,
    handleAnnotationDelete,
    handleAnnotationPointerCancel,
    handleAnnotationPointerDown,
    handleAnnotationPointerLeave,
    handleAnnotationPointerMove,
    handleAnnotationPointerUp,
    handleAnnotationSizeUpdate,
    handleAnnotationTextUpdate,
    isAnnotationOperationEnabled,
    resetAnnotationInteraction
  }
}
