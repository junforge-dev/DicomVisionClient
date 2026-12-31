import { isAxiosError } from 'axios'
import { ZOOM_DRAG_LOG_SENSITIVITY } from '@shared/viewerConstants'
import { formatWindowNumber } from '../../utils/windowValue'
import { PET_MINIMUM_SPAN, petAutoRange, validPetInterval } from '../../composables/workspace/operations/petIntensityRange'
import { automaticPetLowerBound } from '../../composables/workspace/operations/petDisplayReset'
import { randomUuid } from '../../utils/randomUuid'
import { throwIfAborted } from '../../utils/abort'
import { watch } from 'vue'
import { useUiPreferences } from '../../composables/ui/useUiPreferences'
import type { ViewOperationPayload } from '../../services/socket'
import type { StackWorkspaceDisplay } from '../workspace/workspaceDocument'
import { PSEUDOCOLOR_PRESET_OPTIONS } from '../../constants/pseudocolor'
import type { CornerInfo, MeasurementDraftPoint, ViewHoverResponse, ViewImageResponse } from '../../types/viewer'
import { mergeMprSegmentationPreviewConfig, normalizeMprSegmentationConfig } from '../../types/viewer'
import { decodeHttpSlice, decodeSlice, type Point3, type SliceFrame, type SliceHeader, type SliceGeometry, type SliceRequest } from './protocol'
import { api } from '../../services/api'
import { mtfEdgeMatrix } from '../../composables/workspace/core/mtfAnalysisState'
import { SliceCache } from './cache'
import { StackNavigation } from './stackNavigation'
import { localCrosshair, localFusionProjection, localOrientation, localScaleBar } from './overlays'
import { dragScalarWindow, hasPetSample, initialDisplay, isPetLayer, resetScalarWindow, scalarWindowFunction, sourceWindowFunction, type LayerDisplay, type SliceDisplay } from './display'
import { clearSliceRendererCache, slicePixelRatio } from './renderer'
import { clearNumericAnnotations, editNumericAnnotation, hasNumericAnnotations, numericAnnotationOverlays } from './annotations'
import { applyNumericMeasurement, cancelNumericMeasurementDraft, clearNumericMeasurements, editNumericStackMeasurement, hasStackWorkspaceMeasurements, hasVolatileMeasurements,
  numericMeasurementOverlays, onMeasurementStorageError, republishNumericMeasurementDraft, type StackMeasurementEdit } from './measurements'
import { imagingModeController } from '../modes/imagingMode'
import { defaultTransform, displayMatrix, rasterTransform, retainPhysicalScale, roundTiesToEven, screenToPatient, type Affine2 } from './geometry'

// Remains opt-in until every legacy measurement/export entry point is migrated.
export const clientSlicesEnabled = import.meta.env.VITE_CLIENT_SLICE_RENDERING === '1'
export function isClientSlicesEnabled(): boolean {
  return imagingModeController.isClientSliceModeActive()
}
export interface SliceViewport {
  frame: SliceFrame
  display: SliceDisplay
  width: number
  height: number
  source: string
  drag?: { operation: string; display: SliceDisplay; interactionId?: string; windowEdited?: boolean }
  windowEdited?: boolean
  explicitWidth?: number
  requestedIndex?: number
  navigationGeneration?: number
  renderRevision?: number
}
const viewports = new Map<string, SliceViewport>()
const measurementDrafts = new Set<string>()
type SliceListener = (view: SliceViewport) => void
const listeners = new Map<SliceListener, 'all' | 'display'>()
const navigationListeners = new Set<(viewId: string) => void>()
interface SliceError { viewId: string; message: string; reason?: 'download-timeout' | 'load-failure' | 'source-changed' }
const sliceErrors = new Set<(error: SliceError) => void>()
onMeasurementStorageError((viewId, message) => sliceErrors.forEach(listener => listener({ viewId, message })))
const sliceCache = new SliceCache((typeof navigator !== 'undefined' && /Android|iPhone|iPad|Mobile/i.test(navigator.userAgent) ? 64 : 128) * 1024 * 1024)
const sliceQueues = new Map<string, StackNavigation>()
const registrationDrags = new Map<string, { geometry: SliceGeometry; matrix: Affine2; revision: number; interactionId: string }>()
const mprRotationDrags = new Map<string, { geometry: SliceGeometry; matrix: Affine2; width: number; height: number;
  revision?: number; samplingRevision: number; interactionId: string; anchor: Point3; point: Point3; dataVersion: string }>()
const pendingBatches = new Map<string, { id: string; revision: number; keys: string[]; frames: Map<string, SliceFrame>; expires: number }>()
export function subscribeSliceErrors(listener: (error: SliceError) => void): () => void {
  sliceErrors.add(listener)
  return () => sliceErrors.delete(listener)
}
export const getSliceViewport = (viewId: string): SliceViewport | undefined => viewports.get(viewId)
export function acceptNumericMetrics(payload: Partial<ViewImageResponse>): boolean {
  const view = payload.viewId ? viewports.get(payload.viewId) : undefined
  if (!view) return false
  const metadata = view.frame.header.metadata
  if (payload.mprRevision !== metadata.mprRevision || !payload.mprSegmentationConfig || !metadata.mprSegmentationConfig) return true
  // A metrics-only event must never replace pixels, planes or display transforms.
  const config = mergeMprSegmentationPreviewConfig(normalizeMprSegmentationConfig(metadata.mprSegmentationConfig),
    normalizeMprSegmentationConfig(payload.mprSegmentationConfig))
  view.frame = { ...view.frame, header: { ...view.frame.header, metadata: { ...metadata, mprSegmentationConfig: config } } }
  publish(view)
  return true
}
function rejectSliceOperation(viewId: string, message: string): null {
  sliceErrors.forEach(listener => listener({ viewId, message }))
  return null
}
function isStack(view: SliceViewport): boolean { return ['Stack', 'PET'].includes(String(view.frame.header.metadata.viewType)) }
function hasPendingSlice(view: SliceViewport): boolean {
  return isStack(view) && view.requestedIndex != null && view.requestedIndex !== view.frame.header.metadata.slice_info?.current
}
function canMoveStackLabel(view: SliceViewport): boolean {
  const { header, layers } = view.frame, info = header.metadata.slice_info
  return viewports.get(header.viewId) === view && isStack(view) && !view.drag && !hasPendingSlice(view) &&
    !measurementDrafts.has(header.viewId) && !header.metadata.fusionInfo && layers.length === 1 &&
    layers[0].descriptor.key === 'image' && view.source === `slice:${header.viewId}:${header.frameId}` &&
    (header.metadata.viewId == null || header.viewId === header.metadata.viewId) &&
    !!info && Number.isSafeInteger(info.current) && Number.isSafeInteger(info.total) && info.current >= 0 && info.current < info.total &&
    [view.width,view.height].every(n => Number.isFinite(n) && n > 0)
}
const {linkMeasurementLabelToShape:labelLink, measurementDecimalPlaces} = useUiPreferences()
let precisionRefresh:SliceViewport | undefined
watch(() => measurementDecimalPlaces?.value ?? 'auto', () => {
  const previous=precisionRefresh
  try {
    for (const view of [...viewports.values()]) {
      if (viewports.get(view.frame.header.viewId)!==view) continue
      precisionRefresh=view
      publish(view, 'measurements')
      if (viewports.get(view.frame.header.viewId)===view && !hasPendingSlice(view)) republishNumericMeasurementDraft(view)
    }
  } finally { precisionRefresh=previous }
}, {flush:'sync'})
let linkRevision = 0
watch(() => labelLink?.value === true, () => {
  linkRevision++
  for (const view of viewports.values()) if (isStack(view)) publish(view, 'measurements')
}, {flush:'sync'})

function commitStackMeasurementEdit(viewId: string, measurementId: string, frameToken: string, edit: StackMeasurementEdit) {
  const view = viewports.get(viewId)
  if (!view || !canMoveStackLabel(view) || !frameToken) return false
  try { return editNumericStackMeasurement(view, measurementId, frameToken, edit, labelLink?.value === true, linkRevision, measurementRefresh(view)) }
  catch (error) {
    rejectSliceOperation(viewId, `Unable to save measurement: ${error instanceof Error ? error.message : String(error)}`)
    return false
  }
}
export function moveStackMeasurementLabel(viewId: string, measurementId: string, frameToken: string,
  target: MeasurementDraftPoint, start?: MeasurementDraftPoint): boolean {
  return commitStackMeasurementEdit(viewId,measurementId,frameToken,{kind:'label',end:target,start})
}
export function editStackMeasurementGeometry(viewId: string, measurementId: string, frameToken: string,
  points: MeasurementDraftPoint[], displayedStart: MeasurementDraftPoint): boolean {
  return commitStackMeasurementEdit(viewId,measurementId,frameToken,{kind:'geometry',points,start:displayedStart})
}
function prepareMprRotation(view: SliceViewport, payload: ViewOperationPayload): ViewOperationPayload | null {
  if (payload.coordinateSpace === 'patient-lps') return payload
  const { header } = view.frame
  let drag = mprRotationDrags.get(payload.viewId)
  if (payload.actionType === 'start') {
    const samplingRevision = header.metadata.mprSamplingRevision
    if (samplingRevision == null || !header.geometry.pixelToPatient) {
      return rejectSliceOperation(payload.viewId, 'Patient geometry is required for numeric MPR rotation.')
    }
    // Keep both endpoints in the source-patient frame of the start image,
    // including its model rotation, even as rotated preview frames arrive.
    const geometry = structuredClone(header.geometry)
    const matrix = displayMatrix(geometry, view.display.transform, view.width, view.height)
    const anchor = screenToPatient([payload.canvasX ?? (payload.x ?? NaN) * view.width,
      payload.canvasY ?? (payload.y ?? NaN) * view.height], geometry, matrix)
    if (!anchor?.every(Number.isFinite)) return rejectSliceOperation(payload.viewId, 'A finite rotation pointer is required.')
    drag = { geometry, matrix, width: view.width, height: view.height, anchor, point: anchor,
      revision: header.metadata.mprRevision ?? undefined, samplingRevision,
      interactionId: payload.interactionId ?? randomUuid(), dataVersion: header.dataVersion }
    mprRotationDrags.set(payload.viewId, drag)
  }
  if (!drag || (payload.interactionId != null && payload.interactionId !== drag.interactionId)) {
    return rejectSliceOperation(payload.viewId, 'Start rotation again on the current frame.')
  }
  try {
    if (header.dataVersion !== drag.dataVersion) return rejectSliceOperation(payload.viewId, 'Rotation uses an outdated series.')
    const hasPoint = (payload.canvasX != null && payload.canvasY != null) || (payload.x != null && payload.y != null)
    const point = hasPoint ? screenToPatient([payload.canvasX ?? payload.x! * drag.width,
      payload.canvasY ?? payload.y! * drag.height], drag.geometry, drag.matrix) : payload.actionType === 'end' ? drag.point : null
    if (!point?.every(Number.isFinite)) return rejectSliceOperation(payload.viewId, 'A finite rotation pointer is required.')
    drag.point = point
    return { ...payload, coordinateSpace: 'patient-lps', patientAnchor: [...drag.anchor], patientPoint: [...point],
      expectedMprRevision: drag.revision, expectedMprSamplingRevision: drag.samplingRevision, interactionId: drag.interactionId }
  } finally {
    if (payload.actionType === 'end') mprRotationDrags.delete(payload.viewId)
  }
}
export function prepareSliceOperation(payload: ViewOperationPayload): ViewOperationPayload | null {
  const view = viewports.get(payload.viewId)
  if (view && payload.opType === 'rotate3d' && ['MPR', 'AX', 'COR', 'SAG'].includes(String(view.frame.header.metadata.viewType)) &&
      ['start', 'move', 'end'].includes(payload.actionType ?? '') && !payload.subOpType) {
    return prepareMprRotation(view, payload)
  }
  if (payload.expectedPetUnit !== undefined) return payload
  if (view && isStack(view)) {
    if (hasPendingSlice(view)) return rejectSliceOperation(payload.viewId, 'Wait for the requested slice before editing.')
    const header = view.frame.header, index = header.metadata.slice_info?.current
    if (index != null) payload = { ...payload, numericSliceContext: {
      frameId: header.frameId, dataVersion: header.dataVersion, sliceIndex: index, navigationGeneration: view.navigationGeneration ?? 0
    } }
  }
  if (view && payload.opType === 'fusionRegistration') {
    if (['reset', 'save', 'load'].includes(payload.subOpType ?? '')) {
      registrationDrags.delete(payload.viewId)
      return payload
    }
    if (payload.coordinateSpace === 'patient-lps') return payload
    if (payload.actionType === 'start') {
      const revision = view.frame.header.metadata.fusionInfo?.revision
      if (revision == null || !view.frame.header.geometry.pixelToPatient) {
        return rejectSliceOperation(payload.viewId, 'Patient geometry is required for numeric fusion registration.')
      }
      registrationDrags.set(payload.viewId, { geometry: structuredClone(view.frame.header.geometry),
        matrix: displayMatrix(view.frame.header.geometry, view.display.transform, view.width, view.height),
        revision, interactionId: payload.interactionId ?? randomUuid() })
    }
    const drag = registrationDrags.get(payload.viewId)
    if (!drag) return rejectSliceOperation(payload.viewId, 'Start registration again on the current frame.')
    const anchor = screenToPatient([payload.anchorX ?? 0, payload.anchorY ?? 0], drag.geometry, drag.matrix)!
    const point = payload.subOpType === 'rotate' && payload.rotationDeltaDegrees === 0 ? anchor : screenToPatient([payload.currentX ?? (payload.anchorX ?? 0) + (payload.x ?? 0),
      payload.currentY ?? (payload.anchorY ?? 0) + (payload.y ?? 0)], drag.geometry, drag.matrix)!
    const pivot = screenToPatient([payload.pivotX ?? view.width / 2, payload.pivotY ?? view.height / 2], drag.geometry, drag.matrix)!
    if (payload.actionType === 'end') registrationDrags.delete(payload.viewId)
    return { ...payload, coordinateSpace: 'patient-lps', patientAnchor: [...anchor], patientPoint: [...point],
      patientPivot: [...pivot], expectedFusionRevision: drag.revision, interactionId: drag.interactionId }
  }
  if (view && payload.opType === 'mprSegmentation') {
    const metadata = view.frame.header.metadata
    return { ...payload, coordinateSpace: 'patient-lps',
      expectedMprRevision: metadata.mprRevision ?? undefined,
      expectedMprSamplingRevision: metadata.mprSamplingRevision ?? undefined }
  }
  if (view && payload.opType === 'crosshair') {
    if (payload.subOpType === 'locatePatient') return payload
    const point = screenToPatient([payload.canvasX ?? (payload.x ?? 0) * view.width, payload.canvasY ?? (payload.y ?? 0) * view.height],
      view.frame.header.geometry, displayMatrix(view.frame.header.geometry, view.display.transform, view.width, view.height))
    if (point) return { ...payload, coordinateSpace: 'patient-lps', patientPoint: [...point], expectedMprRevision: view.frame.header.metadata.mprRevision ?? undefined }
  }
  return payload
}
export function subscribeSlices(listener: SliceListener, updates: 'all' | 'display' = 'all'): () => void {
  listeners.set(listener, updates)
  return () => listeners.delete(listener)
}
// An outstanding request changes the destination only. Publishing a frame
// here would redraw the old pixels and invalidate their measurement context.
export function subscribeStackNavigation(listener: (viewId: string) => void): () => void {
  navigationListeners.add(listener)
  return () => navigationListeners.delete(listener)
}
function notifyNavigation(viewId: string): void {
  navigationListeners.forEach(listener => listener(viewId))
}

// Remote operations keep the server's index on failure. No replacement image
// follows to reconcile local slider drafts with the still-visible layer.
export function rollbackRemoteStackNavigation(viewId: string): void {
  if (!viewports.has(viewId)) notifyNavigation(viewId)
}
function restoreStackPosition(view: SliceViewport): void {
  view.requestedIndex = view.frame.header.metadata.slice_info?.current
  notifyNavigation(view.frame.header.viewId)
}
function publish(viewport: SliceViewport, change: 'display' | 'measurements' = 'display'): void {
  const id=viewport.frame.header.viewId
  for (const [listener, updates] of listeners) {
    // A previous listener can synchronously navigate or release the viewport.
    if (viewports.get(id)!==viewport) break
    if (updates === 'all' || change === 'display') listener(viewport)
  }
}
function measurementRefresh(view:SliceViewport) {
  const {layers,header:{viewId}}=view.frame
  return () => {
    const current=viewports.get(viewId)
    if (current?.frame.layers===layers) publish(current, 'measurements')
  }
}
export function clearStackWorkspaceMeasurementDraft(viewId: string): void {
  measurementDrafts.delete(viewId)
  cancelNumericMeasurementDraft(viewId)
}
export function hasLocalSliceEdits(viewId: string, active = true): boolean {
  const view = viewports.get(viewId)
  return hasNumericAnnotations(viewId) || Boolean(view && hasVolatileMeasurements(view, active))
}
export function releaseSliceViewport(viewId: string): void {
  clearNumericAnnotations(viewId)
  clearStackWorkspaceMeasurementDraft(viewId)
  clearNumericMeasurements(viewId)
  const previous = viewports.get(viewId)
  // A first MPR batch can hold the only reference to a not-yet-published view.
  for (const [group, batch] of pendingBatches) {
    if (group === previous?.frame.header.metadata.viewGroupId ||
        [...batch.frames.values()].some(frame => frame.header.viewId === viewId)) pendingBatches.delete(group)
  }
  viewports.delete(viewId); sliceQueues.get(viewId)?.cancel(); sliceQueues.delete(viewId)
  registrationDrags.delete(viewId)
  mprRotationDrags.delete(viewId)
  if (previous) releaseUnusedPlanes(previous)
  notifyNavigation(viewId)
}
// A partial MPR update belongs to one connection. Reconnecting keeps the
// displayed planes but must not complete a batch begun by the previous sender.
export function discardPendingMprBatches(): void {
  pendingBatches.clear()
}

export function clearSliceViewports(): void {
  clearNumericAnnotations()
  measurementDrafts.clear()
  clearNumericMeasurements()
  viewports.clear()
  sliceQueues.forEach((queue, id) => { queue.cancel(); notifyNavigation(id) })
  sliceQueues.clear()
  sliceCache.clear()
  discardPendingMprBatches()
  registrationDrags.clear()
  mprRotationDrags.clear()
  clearSliceRendererCache()
}

function stackSource(frame: SliceFrame): string {
  const { dataVersion, metadata } = frame.header
  return JSON.stringify([dataVersion, metadata.seriesId, metadata.viewType, metadata.slice_info?.total])
}

function stackKey(frame: SliceFrame, index: number): string {
  return stackSource(frame) + ':' + index
}

function releaseUnusedPlanes(previous: SliceViewport): void {
  if (!viewports.size) {
    sliceCache.clear()
    clearSliceRendererCache()
    return
  }
  const retained = [...viewports.values()].map(view => view.frame)
  if (isStack(previous)) {
    const source = stackSource(previous.frame)
    if (!retained.some(frame => stackSource(frame) === source)) {
      sliceCache.removeWhere(frame => stackSource(frame) === source)
    }
  }
  clearSliceRendererCache(retained)
}

export function invalidateCachedSeries(seriesId: string): void {
  sliceCache.removeWhere(frame => frame.header.metadata.seriesId === seriesId)
  for (const [viewId, view] of viewports) {
    if (view.frame.header.metadata.seriesId !== seriesId || !isStack(view)) continue
    sliceQueues.get(viewId)?.cancel()
    restoreStackPosition(view)
  }
}

/** Pause only the automatic step that still owns this viewport. */
export function cancelStackStep(view: SliceViewport, generation: number): void {
  const id = view.frame.header.viewId
  if (viewports.get(id) !== view || view.navigationGeneration !== generation || !hasPendingSlice(view)) return
  sliceQueues.get(id)?.cancel()
  restoreStackPosition(view)
}

// Two linked 512² float planes already need more than 15 s on a shared
// 1 Mbit/s link. Bound inactivity separately from total transfer time.
const SLICE_IDLE_MS = 15_000
const SLICE_TIMEOUT_MS = 60_000

class SliceDownloadTimeout extends Error {}
class SliceSourceChanged extends Error {}

export const missingStackInstance = 'DICOM instance does not contain SOPInstanceUID'

function sliceFailureReason(error: unknown): 'missing' | 'changed' | null {
  if (!isAxiosError(error) || !error.response) return null
  const { status, data } = error.response
  // Browser and embedded contexts can have distinct ArrayBuffer prototypes.
  if ((status !== 400 && status !== 409) || !Number.isSafeInteger(data?.byteLength) || data.byteLength > 4096) return null
  try {
    const detail = JSON.parse(new TextDecoder().decode(data))?.detail
    if (status === 409 && detail?.code === 'source-changed') return 'changed'
    return status === 400 && detail === missingStackInstance ? 'missing' : null
  } catch {
    return null
  }
}

async function fetchStackSlice(request: SliceRequest, signal: AbortSignal): Promise<SliceFrame> {
  throwIfAborted(signal)
  const transfer = new AbortController()
  let received = 0
  let idle: ReturnType<typeof setTimeout> | undefined
  const stop = () => {
    clearTimeout(idle)
    idle = undefined
  }
  const cancel = () => {
    stop()
    transfer.abort()
  }
  signal.addEventListener('abort', cancel, { once: true })
  idle = setTimeout(cancel, SLICE_IDLE_MS)
  try {
    const { data } = await api.post<ArrayBuffer>('/view/slice', request, {
      responseType: 'arraybuffer', signal: transfer.signal, timeout: SLICE_TIMEOUT_MS,
      transitional: { clarifyTimeoutError: true },
      onDownloadProgress({ loaded }) {
        if (idle === undefined || transfer.signal.aborted || loaded <= received) return
        received = loaded
        clearTimeout(idle)
        idle = setTimeout(cancel, SLICE_IDLE_MS)
      }
    })
    throwIfAborted(transfer.signal)
    return decodeHttpSlice(data)
  } catch (error) {
    // Superseded requests are silent. An idle current request must roll the
    // requested position back to the image that remains on the canvas.
    if (!signal.aborted && (transfer.signal.aborted || (error as { code?: string } | null)?.code === 'ETIMEDOUT'))
      throw new SliceDownloadTimeout('Slice download timed out.')
    throw error
  } finally {
    stop()
    signal.removeEventListener('abort', cancel)
  }
}

/** Limit requests only while the user is dragging a single slow Stack slider. */
export function beginStackRangeDrag(viewId: string) {
  if (viewports.get(viewId)?.frame.header.metadata.viewType !== 'Stack') return
  const queue = sliceQueues.get(viewId)
  const drag = queue?.beginRangeDrag()
  if (!drag) return
  return {
    move: drag.move,
    motion: drag.motion,
    finish(commit: boolean) {
      if (!drag.finish(commit) || sliceQueues.get(viewId) !== queue) return
      const current = viewports.get(viewId)
      if (current) restoreStackPosition(current)
    }
  }
}

function requestStackIndex(view: SliceViewport, index: number): void {
  const viewId = view.frame.header.viewId
  let queue = sliceQueues.get(viewId)
  if (!queue) {
    queue = new StackNavigation(sliceCache, async (sliceIndex, generation, signal) => {
      const source = viewports.get(viewId)?.frame.header
      if (!source) throw new Error('Stack view is no longer open.')
      const requestId = randomUuid()
      const frame = await fetchStackSlice({
        protocol: 'slice-v1', viewId, requestId, generation, sliceIndex
      }, signal)
      throwIfAborted(signal)
      const h = frame.header, m = h.metadata
      const current = viewports.get(viewId)?.frame.header
      if (h.requestId !== requestId || h.generation !== generation || h.viewId !== viewId ||
          (m.viewId != null && m.viewId !== viewId) || m.slice_info?.current !== sliceIndex ||
          m.viewType !== source.metadata.viewType ||
          current?.dataVersion !== source.dataVersion || current.metadata.seriesId !== source.metadata.seriesId) {
        throw new Error('The slice response does not match the requested Stack frame.')
      }
      if (m.seriesId !== source.metadata.seriesId || h.dataVersion !== source.dataVersion ||
          m.slice_info.total !== source.metadata.slice_info?.total) throw new SliceSourceChanged()
      return frame
    }, frame => {
      const previous = viewports.get(viewId)
      if (!previous) return
      // A cached plane may be older than the last socket render or belong
      // to a peer. Keep the receiving viewport's revision for wire ordering,
      // but do not present a local navigation as another socket render.
      const metadata = { ...frame.header.metadata, viewId, viewGroupId: previous.frame.header.metadata.viewGroupId,
        viewType: previous.frame.header.metadata.viewType }
      delete metadata.renderRevision
      if ('render_revision' in metadata) delete metadata.render_revision
      const rebound = { ...frame, header: { ...frame.header, viewId, metadata } }
      const next = { ...previous, frame: rebound, ...displayForFrame(rebound, previous), source: `slice:${viewId}:${frame.header.frameId}`, requestedIndex: frame.header.metadata.slice_info?.current }
      cancelNumericMeasurementDraft(viewId)
      viewports.set(viewId, next); publish(next)
    }, error => {
      const current = viewports.get(viewId)
      if (current) restoreStackPosition(current)
      // Keep network and decoder details out of the UI. A missing instance
      // retains its existing explanation and source recovery action.
      const reason = sliceFailureReason(error)
      const failure: SliceError = error instanceof SliceSourceChanged || reason === 'changed'
        ? { viewId, message: 'Slice source changed.', reason: 'source-changed' }
        : error instanceof SliceDownloadTimeout
          ? { viewId, message: 'Slice download timed out.', reason: 'download-timeout' }
          : reason === 'missing'
            ? { viewId, message: missingStackInstance }
            : { viewId, message: 'Slice loading failed.', reason: 'load-failure' }
      sliceErrors.forEach(listener => listener(failure))
    })
    sliceQueues.set(viewId, queue)
  }
  if (index !== view.frame.header.metadata.slice_info?.current) cancelNumericMeasurementDraft(viewId)
  view.requestedIndex = index
  view.navigationGeneration = (view.navigationGeneration ?? 0) + 1
  queue.request(stackKey(view.frame, index), index, view.navigationGeneration)
  notifyNavigation(viewId)
}

function displayForFrame(frame: SliceFrame, previous?: SliceViewport): Pick<SliceViewport, 'display' | 'windowEdited' | 'explicitWidth' | 'drag'> {
  if (!previous) return { display: initialDisplay(frame) }
  const { display, windowEdited, explicitWidth, drag } = previous
  const meta = frame.header.metadata
  if (meta.petInfo?.petUnit && meta.petInfo.petUnit !== display.petUnit && isMprPlane(frame)) {
    // The conversion and the associated measurements come from one server response.
    const mapped = initialDisplay(frame)
    const layers = { ...display.layers }
    for (const { descriptor } of frame.layers) {
      if (descriptor.unit !== 'source') continue
      const { width, center, scale, offset } = mapped.layers[descriptor.key]
      layers[descriptor.key] = { ...layers[descriptor.key], width, center, scale, offset }
    }
    return {
      display: { ...display, layers, petUnit: mapped.petUnit, petControlWindowMax: mapped.petControlWindowMax },
      windowEdited: false
    }
  }
  if ((meta.viewType !== 'Stack' && !isMprPlane(frame)) || !display.layers.image ||
      frame.layers[0].descriptor.unit === 'source') return { display, windowEdited, explicitWidth, drag }
  // Different calibrations can share a display label (notably a.u.). On
  // older servers both domain keys are absent, so compare the visible units.
  const domainChanged = previous.frame.layers[0].descriptor.unit !== frame.layers[0].descriptor.unit ||
    previous.frame.header.metadata.windowDomain !== frame.header.metadata.windowDomain
  const image = { ...display.layers.image }
  if (previous.frame.layers[0].descriptor.monochrome1 !== frame.layers[0].descriptor.monochrome1)
    image.invert = !image.invert
  const next = sourceWindowFunction(frame)
  if (domainChanged || (!windowEdited && (next === 'LUT' || image.windowFunction === 'LUT'))) {
    Object.assign(image, resetScalarWindow(frame))
  } else if ((!windowEdited || image.windowFunction !== undefined) && (meta.sourceWindow || next || image.windowFunction)) {
    // A restored legacy workspace with an omitted function explicitly uses
    // LINEAR_EXACT. Otherwise determine the curve on the receiving instance.
    image.windowFunction = scalarWindowFunction(frame, image.width, image.center)
  }
  return {
    display: { ...display, layers: { ...display.layers, image } },
    explicitWidth: domainChanged ? undefined : explicitWidth,
    windowEdited: domainChanged ? false : windowEdited,
    drag: domainChanged && drag?.operation === 'window' ? undefined : drag
  }
}

function isStale(header: SliceHeader): boolean {
  const previous = viewports.get(header.viewId)
  const revision = header.metadata.renderRevision
  const last = previous?.renderRevision ?? previous?.frame.header.metadata.renderRevision
  if (previous && isStack(previous) && (previous.navigationGeneration ?? 0) > 0 && (
    header.metadata.numericNavigationGeneration !== previous.navigationGeneration ||
    header.metadata.slice_info?.current !== previous.requestedIndex
  )) return true
  return (typeof revision === 'number' && typeof last === 'number' && revision < last) ||
    Boolean(previous && header.requestId && header.generation < previous.frame.header.generation)
}

function scalarMpr(frame: SliceFrame): boolean {
  const layer = frame.layers[0].descriptor
  return isMprPlane(frame) && layer.key === 'image' && layer.channels === 1 && layer.unit !== 'source' &&
    !frame.header.metadata.fusionInfo
}

function sameScalarGroup(frame: SliceFrame, peer: SliceFrame): boolean {
  const { viewGroupId, seriesId } = frame.header.metadata
  return Boolean(viewGroupId && peer.header.metadata.viewGroupId === viewGroupId &&
    peer.header.metadata.seriesId === seriesId && frame.header.dataVersion === peer.header.dataVersion &&
    frame.layers[0].descriptor.unit === peer.layers[0].descriptor.unit && scalarMpr(peer))
}

// An edit can precede the first frame of another MPR plane. A numeric
// window change is local, so the server cannot echo it on that late frame.
function inheritGroupWindow(view: SliceViewport) {
  if (!scalarMpr(view.frame) || !view.frame.header.metadata.viewGroupId) return
  for (const peer of viewports.values()) {
    if (!peer.windowEdited || !sameScalarGroup(view.frame, peer.frame)) continue
    const { width, center } = peer.display.layers.image
    const image = view.display.layers.image
    image.width = width
    image.center = center
    image.windowFunction = scalarWindowFunction(view.frame, width, center)
    view.explicitWidth = peer.explicitWidth
    view.windowEdited = true
    return
  }
}

function commitSlice(frame: SliceFrame): SliceViewport {
  const header = frame.header, previous = viewports.get(header.viewId)
  if (previous) {
    cancelNumericMeasurementDraft(header.viewId)
    // An accepted socket frame supersedes any HTTP work for this viewport.
    sliceQueues.get(header.viewId)?.cancel()
  }
  const viewport: SliceViewport = {
    frame, ...displayForFrame(frame, previous),
    width: previous?.width ?? 1, height: previous?.height ?? 1,
    source: `slice:${header.viewId}:${header.frameId}`,
    requestedIndex: header.metadata.slice_info?.current,
    navigationGeneration: previous?.navigationGeneration ?? header.metadata.numericNavigationGeneration ?? 0,
    renderRevision: header.metadata.renderRevision ?? previous?.renderRevision
  }
  if (!previous || previous.frame.header.dataVersion !== header.dataVersion) inheritGroupWindow(viewport)
  if (previous && header.metadata.fusionInfo && previous.frame.header.metadata.fusionInfo) {
    // Registration expands the sampled CT-centered canvas, not the physical camera.
    const rebase = (display: SliceDisplay): SliceDisplay => ({ ...display, transform: retainPhysicalScale(
      previous.frame.header.geometry, header.geometry, display.transform, viewport.width, viewport.height
    ) })
    viewport.display = rebase(viewport.display)
    if (viewport.drag) viewport.drag = { ...viewport.drag, display: rebase(viewport.drag.display) }
  }
  if (['Stack', 'PET'].includes(String(header.metadata.viewType))) sliceCache.put(stackKey(frame, header.metadata.slice_info?.current ?? 0), frame)
  viewports.set(header.viewId, viewport)
  if (previous && isStack(previous) && stackSource(previous.frame) !== stackSource(frame)) releaseUnusedPlanes(previous)
  return viewport
}

export function acceptSlice(header: SliceHeader, binary: ArrayBuffer | Uint8Array): SliceViewport | null {
  if (isStale(header)) return null
  const frame = decodeSlice(header, binary), meta = header.metadata
  if (meta.mprBatchId && meta.viewGroupId && meta.mprBatchViewportKeys?.length) {
    for (const [key, pending] of pendingBatches) if (pending.expires < Date.now()) pendingBatches.delete(key)
    const group = meta.viewGroupId, revision = meta.mprRevision ?? 0
    let batch = pendingBatches.get(group)
    if (batch && revision < batch.revision) return null
    if (!batch || batch.id !== meta.mprBatchId) {
      batch = { id: meta.mprBatchId, revision, keys: [...meta.mprBatchViewportKeys], frames: new Map(), expires: Date.now() + 10_000 }
      pendingBatches.set(group, batch)
    }
    const viewport = meta.mprPlane?.viewport
    if (!viewport || !batch.keys.includes(viewport)) return null
    batch.frames.set(viewport, frame)
    if (batch.keys.some(key => !batch.frames.has(key))) return null
    pendingBatches.delete(group)
    const frames = batch.keys.map(key => batch!.frames.get(key)!)
    if (frames.some(item => isStale(item.header))) return null
    // Install every plane before notifying any renderer or overlay consumer.
    const committed = frames.map(commitSlice)
    committed.forEach(view => publish(view))
    return committed.find(item => item.frame.header.viewId === header.viewId) ?? null
  }
  const committed = commitSlice(frame)
  publish(committed)
  return committed
}

export function resizeSliceViewport(
  viewId: string, width: number, height: number, source: 'layout' | 'canvas' = 'layout'
): void {
  const view = viewports.get(viewId)
  if (!view || width <= 0 || height <= 0 || (view.width === width && view.height === height)) return
  // The workspace floors CSS sizes for the server. Replaying that hint after
  // the canvas has painted a fractional width would shift the mapping and
  // disable frame-bound actions until another paint. ResizeObserver still
  // applies every actual change, including a resize to an exact integer.
  if (source === 'layout' && Math.floor(view.width) === width && Math.floor(view.height) === height) return
  view.width = width; view.height = height; publish(view)
}

export function workspaceImageLayer(frame: SliceFrame): boolean {
  if (frame.layers.length !== 1 || frame.header.metadata.fusionInfo) return false
  const { descriptor, values } = frame.layers[0], { geometry, metadata } = frame.header
  if (descriptor.key !== 'image' || descriptor.byteOffset !== 0 || descriptor.byteLength !== values.byteLength ||
      values.length !== geometry.width * geometry.height * descriptor.channels) return false
  const pet = metadata.viewType === 'PET' || ['PT', 'PET'].includes(metadata.modality?.trim().toUpperCase() ?? '') ||
    !!metadata.petInfo || descriptor.unit === 'source'
  if (descriptor.dtype === 'float32' && descriptor.channels === 1 && values instanceof Float32Array)
    return !pet || (!!metadata.petInfo && descriptor.unit === 'source')
  // Native RGB is already display color; no PET calibration or scalar LUT applies.
  return !pet && descriptor.dtype === 'uint8' && descriptor.channels === 3 &&
    values instanceof Uint8Array && !descriptor.monochrome1
}

type StackWorkspaceMode = 'strict' | 'editable'

function confirmedStackIndex(view: SliceViewport, mode: StackWorkspaceMode): number | null {
  const { header } = view.frame, meta = header.metadata, info = meta.slice_info
  if (!isStack(view) || view.drag || hasPendingSlice(view) || !info ||
      !Number.isSafeInteger(info.current) || !Number.isSafeInteger(info.total) || info.current < 0 || info.current >= info.total ||
      view.source !== `slice:${header.viewId}:${header.frameId}` || (meta.viewId != null && meta.viewId !== header.viewId) ||
      !workspaceImageLayer(view.frame) || view.display.fusion || hasNumericAnnotations(header.viewId) ||
      meta.annotations?.length || meta.measurements?.length || meta.presentationPolylines?.length || meta.presentationAnnotations?.length ||
      measurementDrafts.has(header.viewId) || (mode !== 'editable' && hasStackWorkspaceMeasurements(view))) return null
  const layer = view.display.layers.image
  if (!layer || Object.keys(layer).some(key => !['width', 'center', 'scale', 'offset', 'preset', 'invert', 'windowFunction'].includes(key))) return null
  return info.current
}

function stackUnitMapping(view: SliceViewport, unit: string) {
  const pet = view.frame.header.metadata.petInfo
  if (view.frame.layers[0].descriptor.unit !== 'source') {
    return !pet && unit === 'source' ? { scale: 1, offset: 0, controlMax: undefined } : null
  }
  const option = pet?.unitOptions?.find(item => item.unit === unit && item.available)
  if (!option || option.scale == null || !Number.isFinite(option.scale) || option.scale <= 0 ||
      !Number.isFinite(option.offset ?? 0)) return null
  const controlMax = (unit === pet?.petUnit ? pet.controlWindowMax : undefined) ?? option.controlWindowMax ?? undefined
  if (controlMax != null && (!Number.isFinite(controlMax) || controlMax <= 0)) return null
  return { scale: option.scale, offset: option.offset ?? 0, controlMax }
}

function validStackDisplay(d: StackWorkspaceDisplay): boolean {
  return [d.width, d.center, d.zoom, d.panX, d.panY, d.rotation].every(Number.isFinite) &&
    d.width > 0 && d.zoom >= .01 && d.zoom <= 1000 && [d.flipX, d.flipY, d.invert].every(v => typeof v === 'boolean') &&
    (d.interpolation === 'nearest' || d.interpolation === 'linear') && PSEUDOCOLOR_PRESET_OPTIONS.some(o => o.key === d.preset)
}

export function captureStackWorkspace(viewId: string, mode: StackWorkspaceMode = 'strict'): { index: number; display: StackWorkspaceDisplay } | null {
  const view = viewports.get(viewId)
  if (!view) return null
  const index = confirmedStackIndex(view, mode)
  if (index === null) return null
  const { transform, interpolation, petUnit } = view.display
  const { width, center, invert, preset, scale, offset, windowFunction } = view.display.layers.image
  const mapping = stackUnitMapping(view, petUnit)
  if (!mapping || mapping.scale !== scale || mapping.offset !== offset ||
      (view.display.petControlWindowMax != null && view.display.petControlWindowMax !== mapping.controlMax)) return null
  const { zoom, rotation, flipX, flipY, pan: [panX, panY] } = transform
  const display = { width, center, zoom, panX, panY, rotation, flipX, flipY, invert, preset, interpolation, petUnit,
    ...(windowFunction && windowFunction !== 'LINEAR_EXACT' ? { windowFunction } : {}) }
  return validStackDisplay(display) ? { index, display } : null
}

export function applyStackWorkspace(viewId: string, index: number, display: StackWorkspaceDisplay, mode: StackWorkspaceMode = 'strict'): boolean {
  const view = viewports.get(viewId)
  if (!view || !Number.isSafeInteger(index) || confirmedStackIndex(view, mode) !== index || !validStackDisplay(display)) return false
  const { width, center, zoom, panX, panY, rotation, flipX, flipY, invert, preset, interpolation, petUnit } = display
  const mapping = stackUnitMapping(view, petUnit)
  if (!mapping || (display.windowFunction === 'LUT' && !view.frame.header.metadata.voiLut)) return false
  view.windowEdited = display.windowFunction !== 'LUT'
  view.explicitWidth = view.windowEdited ? width : undefined
  view.display = { ...view.display, transform: { zoom, pan: [panX, panY], rotation, flipX, flipY },
    layers: { image: { width, center, invert, preset, scale: mapping.scale, offset: mapping.offset,
      ...(display.windowFunction ? { windowFunction: display.windowFunction } : {}) } },
    interpolation, petUnit, petControlWindowMax: mapping.controlMax }
  publish(view)
  return true
}

export function copySliceDisplays(
  sources: Partial<Record<string, string>>,
  targets: Partial<Record<string, string>>
): void {
  const changed: SliceViewport[] = []
  for (const [key, targetId] of Object.entries(targets)) {
    const source = viewports.get(sources[key] ?? ''), target = viewports.get(targetId ?? '')
    if (!source || !target || source === target) continue
    if (scalarMpr(source.frame) && scalarMpr(target.frame)) {
      // The bitmap backend links the camera, not the VOI, across phases.
      // Keep the receiving phase's source/edited window, curve and drag limits.
      const from = source.display.layers.image, to = target.display.layers.image
      const samePolarity = source.frame.layers[0].descriptor.monochrome1 === target.frame.layers[0].descriptor.monochrome1
      target.display = {
        ...target.display,
        transform: structuredClone(source.display.transform),
        interpolation: source.display.interpolation,
        layers: { ...target.display.layers, image: {
          ...to, preset: from.preset, invert: samePolarity ? from.invert : !from.invert
        } }
      }
    } else {
      const { display, windowEdited, explicitWidth } = displayForFrame(target.frame, source)
      target.explicitWidth = explicitWidth
      target.windowEdited = windowEdited
      target.display = structuredClone(display)
    }
    target.drag = undefined
    changed.push(target)
  }
  changed.forEach(view => publish(view))
}

// Compare both ends after the same centre/width round trip as the service.
// A fixed absolute epsilon would label a manual low-activity window as automatic.
function matchesPetSuggestion(info: NonNullable<ViewImageResponse['petInfo']>, standardized: boolean) {
  const { petWindowMin: low, petWindowMax: high } = info
  let { autoWindowMin: min, autoWindowMax: max } = info
  if (low == null || high == null || min == null || max == null) return false
  if (standardized && max - min < PET_MINIMUM_SPAN) {
    const center = (min + max) / 2
    min = center - PET_MINIMUM_SPAN / 2
    max = center + PET_MINIMUM_SPAN / 2
  }
  const tolerance = 8 * Number.EPSILON * Math.max(Math.abs(min), Math.abs(max), PET_MINIMUM_SPAN)
  return Math.abs(low - min) <= tolerance && Math.abs(high - max) <= tolerance
}

export function slicePresentation(view: SliceViewport): Partial<ViewImageResponse> {
  const { frame, display } = view, meta = frame.header.metadata
  const layer = frame.layers[0], state = display.layers[layer.descriptor.key], transform = display.transform
  // Fusion palette controls describe the PET overlay, not the first (CT) texture.
  const colorPreset = display.fusion?.paneRole === 'fusion-overlay-ax'
    ? display.fusion.petPseudocolorPreset ?? state.preset
    : state.preset
  const matrix = displayMatrix(frame.header.geometry, transform, view.width, view.height)
  // MPR overlays express image points from the outer pixel edge; numeric
  // textures and patient matrices place (0, 0) at the first pixel center.
  const plane = meta.mprPlane ? { ...meta.mprPlane, imageToCanvasMatrix: [
    [matrix[0], matrix[2], matrix[4] - (matrix[0] + matrix[2]) / 2],
    [matrix[1], matrix[3], matrix[5] - (matrix[1] + matrix[3]) / 2], [0, 0, 1]
  ] as [[number, number, number], [number, number, number], [number, number, number]] } : meta.mprPlane
  const pet = meta.petInfo ? { ...meta.petInfo, petUnit: display.petUnit } : undefined
  if (pet) {
    const option = pet.unitOptions?.find(item => item.unit === display.petUnit)
    const petLayer = frame.layers.find(item => item.descriptor.unit === 'source')
    const petDisplay = petLayer ? display.layers[petLayer.descriptor.key] : undefined
    pet.petUnitLabel = option?.label ?? pet.petUnitLabel
    pet.autoWindowMin = option?.autoWindowMin ?? pet.autoWindowMin
    pet.autoWindowMax = option?.autoWindowMax ?? pet.autoWindowMax
    // A CT-only fusion pane still carries PET controls, but has no PET texture.
    pet.petWindowMin = petDisplay ? petDisplay.center - petDisplay.width / 2 : display.fusion?.petWindowMin ?? pet.petWindowMin
    pet.petWindowMax = petDisplay ? petDisplay.center + petDisplay.width / 2 : display.fusion?.petWindowMax ?? pet.petWindowMax
    pet.pseudocolorPreset = petDisplay?.preset ?? display.fusion?.petPseudocolorPreset ?? pet.pseudocolorPreset
    pet.controlWindowMax = display.petControlWindowMax ?? pet.controlWindowMax
    pet.rangeIsAutoSuggestion = matchesPetSuggestion(pet, !!display.fusion || isMprPlane(frame))
  }
  const cornerInfo = meta.cornerInfo ? structuredClone(meta.cornerInfo) as CornerInfo : undefined
  if (cornerInfo?.tags) {
    cornerInfo.tags.zoom = [`Zoom: ${transform.zoom.toFixed(2)}x`]
    cornerInfo.tags.windowLevel = [state.windowFunction === 'LUT' ? 'VOI LUT' : `W: ${formatWindowNumber(state.width)} L: ${formatWindowNumber(state.center)}`]
    cornerInfo.bottomLeft = cornerInfo.bottomLeft.map(line => /^W:/.test(line) ? cornerInfo.tags!.windowLevel[0] : line)
    cornerInfo.bottomRight = cornerInfo.bottomRight.map(line => /^Zoom:/.test(line) ? cornerInfo.tags!.zoom[0] : line)
  }
  const {width:w, height:h} = frame.header.geometry
  const mtfPlane: ViewImageResponse['mtfPlane'] = isStack(view) && meta.sourceSopInstanceUid && meta.slice_info
    ? { sopInstanceUid:meta.sourceSopInstanceUid, sliceIndex:meta.slice_info.current, width:w, height:h,
        spacingXyMm:frame.header.geometry.spacing ? [...frame.header.geometry.spacing] : undefined,
        matrix:mtfEdgeMatrix(matrix,w,h,view.width,view.height) } : null
  return { ...meta, viewId: frame.header.viewId, cornerInfo, mprPlane: plane, mtfPlane,
    ...(meta.fusionInfo?.paneRole ? { fusionProjection: localFusionProjection(
      meta.fusionInfo.paneRole, frame.header.geometry, matrix, view.width, view.height
    ) } : {}),
    ...(meta.viewType === 'Stack' ? { dataVersion: frame.header.dataVersion, windowLayerUnit: layer.descriptor.unit } : {}),
    annotations: [...(meta.annotations ?? []), ...numericAnnotationOverlays(view)],
    measurements: numericMeasurementOverlays(view,
    measurementRefresh(view), canMoveStackLabel(view), linkRevision, precisionRefresh === view),
    mpr_crosshair: localCrosshair(meta.crosshairPatient, frame.header.geometry, matrix, view.width, view.height),
    orientation: localOrientation(frame.header.geometry, matrix), scaleBar: localScaleBar(frame.header.geometry, matrix, view.width),
    petInfo: pet, fusionInfo: meta.fusionInfo && display.fusion ? { ...meta.fusionInfo, ...display.fusion,
      paneRole: meta.fusionInfo.paneRole, revision: meta.fusionInfo.revision, registration: meta.fusionInfo.registration } : meta.fusionInfo,
    window_info: { ww: state.width, wl: state.center }, color: { pseudocolorPreset: colorPreset },
    transform: { rotationDegrees: transform.rotation, horFlip: transform.flipX, verFlip: transform.flipY,
      zoom: transform.zoom, fitZoom: 1, offsetX: transform.pan[0], offsetY: transform.pan[1] } }
}

const LOCAL_OPERATIONS = new Set(['window', 'pan', 'zoom', 'transform2d', 'pseudocolor', 'petConfig', 'setSize'])
function isMprPlane(frame: SliceFrame): boolean {
  return ['MPR', 'AX', 'COR', 'SAG'].includes(String(frame.header.metadata.viewType))
}
function standalonePet(view: SliceViewport): boolean {
  const { frame, display } = view
  return !display.fusion && frame.header.metadata.petInfo?.supportsPetWindowCheck === true &&
    (frame.header.metadata.viewType === 'PET' || isMprPlane(frame)) &&
    frame.layers[0]?.descriptor.unit === 'source'
}

function checkedPetCommand(view: SliceViewport, op: ViewOperationPayload) {
  const { display, frame } = view
  if (!standalonePet(view) || hasPendingSlice(view) ||
      !op.expectedPetUnit || op.expectedPetUnit !== display.petUnit ||
      !op.expectedDataVersion || op.expectedDataVersion !== frame.header.dataVersion ||
      op.expectedWindowDomain != null) return false
  if (op.opType === 'window') return true
  if (op.opType !== 'petConfig') return false
  const { petWindowMin: low, petWindowMax: high, petControlWindowMax: control } = op
  const cap = control ?? display.petControlWindowMax
  if (control != null && (!Number.isFinite(control) || control <= 0)) return false
  const info = frame.header.metadata.petInfo!
  if (op.petUnit && op.petUnit !== display.petUnit) {
    return low == null && high == null && control == null &&
      !!info.unitOptions?.some(o => o.available && o.unit === op.petUnit && o.scale != null)
  }
  if (low == null && high == null) {
    const layer = display.layers[frame.layers[0].descriptor.key]
    return control == null || control - (layer.center - layer.width / 2) >= PET_MINIMUM_SPAN
  }
  if (low == null || high == null || (cap != null && high > cap)) return false
  const automatic = petAutoRange({ ...info, petUnit: display.petUnit })
  return validPetInterval(low, high) ||
    (automatic?.petWindowMin === low && automatic.petWindowMax === high)
}

function adjustStandalonePet(view: SliceViewport, layer: LayerDisplay, low: number, high: number) {
  // A released automatic MPR window has the server's minimum display width.
  // Raw single-frame PET can carry a still narrower calibrated interval.
  layer.width = Math.max(high - low, isMprPlane(view.frame) ? PET_MINIMUM_SPAN : 0)
  layer.center = (low + high) / 2
}

function configureStandalonePet(view: SliceViewport, layer: LayerDisplay, op: ViewOperationPayload) {
  const display = view.display
  if (op.petUnit && op.petUnit !== display.petUnit) {
    const option = view.frame.header.metadata.petInfo!.unitOptions!.find(o => o.unit === op.petUnit && o.available)!
    display.petUnit = op.petUnit
    display.petControlWindowMax = option.controlWindowMax ?? undefined
    layer.scale = option.scale!
    layer.offset = option.offset ?? 0
    if (option.autoWindowMin != null && option.autoWindowMax != null) {
      adjustStandalonePet(view, layer, option.autoWindowMin, option.autoWindowMax)
    }
  }
  if (op.petControlWindowMax != null) display.petControlWindowMax = op.petControlWindowMax
  const low = op.petWindowMin ?? (layer.center - layer.width / 2)
  const high = op.petWindowMax ?? Math.min(layer.center + layer.width / 2, display.petControlWindowMax ?? Infinity)
  adjustStandalonePet(view, layer, low, high)
  layer.preset = op.pseudocolorPreset ?? layer.preset
  view.drag = undefined
}

function applyPetSettings(view: SliceViewport, layer: LayerDisplay | undefined, unit?: string,
  min?: number, max?: number, control?: number): void {
  const { display } = view, { fusion } = display
  const option = view.frame.header.metadata.petInfo?.unitOptions?.find(item => item.unit === unit && item.available && item.scale != null)
  const unitChanged = option && display.petUnit !== option.unit
  const reset = option && min != null && max != null && min === option.autoWindowMin && max === option.autoWindowMax
  if (option && option.scale != null) {
    if (unitChanged || (fusion && reset)) display.petControlWindowMax = option.controlWindowMax ?? undefined
    display.petUnit = option.unit
    if (layer) { layer.scale = option.scale; layer.offset = option.offset ?? 0 }
    if (fusion) {
      fusion.petUnit = option.unit
      fusion.petUnitLabel = option.label
    }
    if (!fusion || (unitChanged && min == null && max == null)) {
      min ??= option.autoWindowMin ?? undefined
      max ??= option.autoWindowMax ?? undefined
    }
  }
  // Apply a new ceiling before interpreting endpoints from the same action.
  if (control != null) display.petControlWindowMax = Math.max(control, PET_MINIMUM_SPAN)
  const cap = display.petControlWindowMax ?? Infinity
  if (max == null && fusion && (min != null || (fusion.petWindowMax ?? 0) > cap)) max = fusion.petWindowMax ?? undefined
  if (max == null || !Number.isFinite(max)) return
  const calibrated = fusion && (reset || (unitChanged && min === option?.autoWindowMin && max === option?.autoWindowMax))
  const low = automaticPetLowerBound(option, min, max)
  const high = calibrated ? Math.min(max, cap) : Math.max(PET_MINIMUM_SPAN, Math.min(max, cap))
  const width = Math.max(PET_MINIMUM_SPAN, high - low), center = (high + low) / 2
  if (layer) {
    layer.width = width
    layer.center = center
  }
  if (fusion) {
    fusion.petWindowMin = center - width / 2
    fusion.petWindowMax = center + width / 2
  }
}

function applyLocalFusion(view: SliceViewport, payload: ViewOperationPayload): boolean {
  const control = payload.fusionPetControlWindowMax
  if (control != null && (!Number.isFinite(control) || control <= 0)) return false
  if (!view.display.fusion || payload.fusionManualRegistration != null || payload.fusionRegistrationFile || payload.subOpType) return false
  const group = view.frame.header.metadata.viewGroupId
  const peers = group ? [...viewports.values()].filter(item => item.frame.header.metadata.viewGroupId === group) : [view]
  for (const peer of peers) {
    const display = peer.display, fusion = display.fusion
    if (!fusion) continue
    if (payload.fusionAlpha != null) fusion.alpha = display.alpha = Math.max(0, Math.min(1, payload.fusionAlpha))
    if (payload.fusionWindowTarget) fusion.fusionWindowTarget = payload.fusionWindowTarget
    if (payload.pseudocolorPreset) fusion.petPseudocolorPreset = payload.pseudocolorPreset
    if (payload.fusionPetPanePseudocolorPreset) fusion.petPanePseudocolorPreset = payload.fusionPetPanePseudocolorPreset
    const petLayer = display.layers.pet
    // Opacity and palette edits must leave the calibrated PET window intact.
    if (payload.fusionPetUnit || payload.fusionPetWindowMin != null || payload.fusionPetWindowMax != null || control != null) {
      applyPetSettings(peer, petLayer, payload.fusionPetUnit, payload.fusionPetWindowMin, payload.fusionPetWindowMax, control)
    }
    if (petLayer) petLayer.preset = String(fusion.paneRole === 'fusion-pet-ax' ? fusion.petPanePseudocolorPreset ?? 'bw' :
      fusion.paneRole === 'fusion-pet-cor-mip' ? fusion.mipPseudocolorPreset ?? 'bw' : fusion.petPseudocolorPreset)
    publish(peer)
  }
  return true
}

function applyFusionPseudocolor(view: SliceViewport, payload: ViewOperationPayload): boolean {
  if (!view.display.fusion) return false
  const preset = payload.pseudocolorPreset
  if (!preset) return true
  const roles = payload.fusionPseudocolorTargets?.length ? payload.fusionPseudocolorTargets : [view.display.fusion.paneRole]
  const group = view.frame.header.metadata.viewGroupId
  const peers = group ? [...viewports.values()].filter(peer => peer.frame.header.metadata.viewGroupId === group) : [view]
  for (const peer of peers) {
    const fusion = peer.display.fusion
    if (!fusion) continue
    if (roles.includes('fusion-ct-ax')) {
      fusion.ctPseudocolorPreset = preset
      if (peer.display.layers.ct) peer.display.layers.ct.preset = preset
    }
    if (roles.includes('fusion-overlay-ax')) fusion.petPseudocolorPreset = preset
    if (roles.includes('fusion-pet-ax')) fusion.petPanePseudocolorPreset = preset
    if (roles.includes('fusion-pet-cor-mip')) fusion.mipPseudocolorPreset = preset
    if (roles.includes(fusion.paneRole) && peer.display.layers.pet) peer.display.layers.pet.preset = preset
  }
  peers.forEach(view => publish(view))
  return true
}

/** End the matching local draft without applying a final delta to another image. */
export function cancelLocalSliceDrag(viewId: string, interactionId: string): void {
  const view = viewports.get(viewId)
  if (view?.drag?.interactionId === interactionId) view.drag = undefined
}

export function applyLocalSliceOperation(payload: ViewOperationPayload, onWindowRejected?: () => void): boolean {
  const view = viewports.get(payload.viewId)
  if (view && payload.expectedPetUnit !== undefined) {
    if (!checkedPetCommand(view, payload)) {
      onWindowRejected?.()
      return true
    }
    if (payload.opType === 'petConfig') {
      // Unit conversion on PET MPR must wait for the paired segmentation
      // statistics. An intensity edit, by contrast, changes only the display.
      const mpr = isMprPlane(view.frame)
      if (mpr && payload.petUnit && payload.petUnit !== view.display.petUnit) return false
      const group = view.frame.header.metadata.viewGroupId
      const targets = mpr && group ? [...viewports.values()].filter(peer =>
        peer === view || (isMprPlane(peer.frame) && peer.frame.header.metadata.viewGroupId === group)
      ) : [view]
      if (!targets.every(peer => checkedPetCommand(peer, payload))) {
        onWindowRejected?.()
        return true
      }
      for (const peer of targets) {
        configureStandalonePet(peer, peer.display.layers[peer.frame.layers[0].descriptor.key], payload)
      }
      targets.forEach(peer => publish(peer))
      return true
    }
  }
  if (view && payload.expectedPetUnit === undefined && (payload.opType === 'window' || (payload.opType === 'reset' && payload.subOpType === 'window')) &&
      (payload.expectedWindowDomain !== undefined || payload.expectedDataVersion !== undefined)) {
    const { metadata, dataVersion } = view.frame.header
    if (metadata.viewType !== 'Stack' || !metadata.supportsWindowCheck || hasPendingSlice(view) ||
        !metadata.windowDomain || metadata.windowDomain !== payload.expectedWindowDomain ||
        dataVersion !== payload.expectedDataVersion) {
      onWindowRejected?.()
      return true
    }
  }
  if (view && (payload.opType === 'measurement' || payload.opType === 'annotation') && hasPendingSlice(view)) {
    rejectSliceOperation(payload.viewId, 'Wait for the requested slice before editing.')
    return true
  }
  if (view && payload.opType === 'annotation') {
    if (editNumericAnnotation(view, payload)) publish(view, 'measurements')
    else rejectSliceOperation(payload.viewId, 'Unable to edit the annotation on this frame.')
    return true
  }
  if (view && payload.opType === 'reset' && payload.subOpType === 'annotations') {
    clearNumericAnnotations(payload.viewId)
    publish(view, 'measurements')
    return true
  }
  try {
    if (view && payload.opType === 'measurement') {
      // The first leg ends before the third click, including on reconstructed and fused planes.
      if (payload.actionType === 'end' && payload.subOpType === 'angle' && !payload.measurementId && payload.points?.length === 2)
        payload = { ...payload, actionType: 'move' }
      if (isStack(view)) {
        if (payload.actionType === 'start' || payload.actionType === 'move') measurementDrafts.add(payload.viewId)
        else if (payload.actionType === 'end' || payload.actionType === 'delete') measurementDrafts.delete(payload.viewId)
      }
    } else if (view && isStack(view) && payload.opType === 'reset' && (payload.subOpType === 'measurements' || payload.subOpType === 'all')) {
      measurementDrafts.delete(payload.viewId)
    }
    if (view && applyNumericMeasurement(view, payload, measurementRefresh(view))) return true
  } catch (error) {
    rejectSliceOperation(payload.viewId, `Unable to save measurement: ${error instanceof Error ? error.message : String(error)}`)
    return true
  }
  if (view && payload.opType === 'reset') {
    if (payload.subOpType === 'window') {
      if (view.frame.header.metadata.viewType !== 'Stack' || view.frame.layers[0].descriptor.unit === 'source') return false
      Object.assign(view.display.layers.image, resetScalarWindow(view.frame))
      view.explicitWidth = undefined
      view.windowEdited = false
      view.drag = undefined
      publish(view)
      return true
    }
    const group = view.frame.header.metadata.viewGroupId
    for (const [id, peer] of viewports) {
      if (id === payload.viewId || (group && peer.frame.header.metadata.viewGroupId === group)) mprRotationDrags.delete(id)
    }
    const target = (payload.subOpType ?? 'view').toLowerCase()
    if (['zoom', 'transformzoom', 'transform-zoom', 'transform:zoom'].includes(target)) {
      view.display.transform.zoom = 1; view.display.transform.pan = [0, 0]; view.drag = undefined
      publish(view); return true
    }
    if (['view', 'all'].includes(target)) {
      // Keep unsaved arrows if the persisted measurement scope has changed elsewhere.
      if (target === 'all') clearNumericAnnotations(payload.viewId)
      const group = view.frame.header.metadata.viewGroupId
      const peers = group ? [...viewports.values()].filter(item => item.frame.header.metadata.viewGroupId === group &&
        (!scalarMpr(view.frame) || sameScalarGroup(view.frame, item.frame))) : [view]
      peers.forEach(item => resetLocalSliceDisplay(item.frame.header.viewId))
      // MPR reset also resets sampling; keep that part on the server.
      if (target === 'view' && ['Stack', 'PET'].includes(String(view.frame.header.metadata.viewType))) {
        if (payload.petUnit || payload.petWindowMax != null) applyLocalSliceOperation({ ...payload, opType: 'petConfig' })
        return true
      }
    }
    return false
  }
  if (view && payload.opType === 'fusionConfig') return applyLocalFusion(view, payload)
  if (view && payload.opType === 'pseudocolor' && applyFusionPseudocolor(view, payload)) return true
  if (view && payload.opType === 'scroll' && ['Stack', 'PET'].includes(String(view.frame.header.metadata.viewType))) {
    const info = view.frame.header.metadata.slice_info
    if (info) requestStackIndex(view, Math.max(0, Math.min(info.total - 1, (view.requestedIndex ?? info.current) + (payload.delta ?? 0))))
    return true
  }
  if (!view || !LOCAL_OPERATIONS.has(payload.opType)) return false
  if (payload.opType === 'setSize') return true
  // Consume invalid numeric input before beginning a gesture or propagating
  // it to linked layers. A false return would forward it to the server.
  if (payload.opType === 'window' && (
    (payload.ww !== undefined && (!Number.isFinite(payload.ww) || payload.ww <= 0)) ||
    (payload.wl !== undefined && !Number.isFinite(payload.wl)) ||
    (payload.x !== undefined && !Number.isFinite(payload.x)) ||
    (payload.y !== undefined && !Number.isFinite(payload.y))
  )) return true
  const display = view.display
  if (payload.actionType === 'start') {
    view.drag = { operation: payload.opType, display: structuredClone(display), interactionId: payload.interactionId,
      windowEdited: view.windowEdited }
    return true
  }
  const gesture = view.drag?.operation === payload.opType ? view.drag : undefined
  const base = gesture?.display ?? structuredClone(display)
  const layerKey = display.fusion && display.fusion.fusionWindowTarget === 'pet' && display.layers.pet ? 'pet' : view.frame.layers[0].descriptor.key
  const layer = display.layers[layerKey], original = base.layers[layerKey]
  const dx = payload.x ?? 0, dy = payload.y ?? 0
  let edited: boolean | undefined = true
  let explicitWidth = view.explicitWidth
  let chooseCurve = false
  if (payload.opType === 'window') {
    const pet = view.frame.layers.find(item => item.descriptor.key === layerKey)?.descriptor.unit === 'source'
    if (pet) {
      const high = original.center + original.width / 2
      const maximum = payload.ww != null && payload.wl != null ? payload.wl + payload.ww / 2 :
        payload.ww ?? (payload.wl != null ? payload.wl * 2 : high + (dx - dy) * Math.max(.001, Math.abs(high) * .01))
      if (standalonePet(view)) {
        const low = payload.ww != null && payload.wl != null && payload.expectedPetUnit
          ? payload.wl - payload.ww / 2 : original.center - original.width / 2
        const capped = Math.min(maximum, display.petControlWindowMax ?? Infinity)
        adjustStandalonePet(view, layer, low, Math.max(low + PET_MINIMUM_SPAN, capped))
      } else applyPetSettings(view, layer, undefined, 0, maximum)
    } else {
      const manual = payload.ww != null || payload.wl != null
      if (!manual && payload.actionType === 'end' && payload.x == null && payload.y == null) {
        view.drag = undefined
        return true
      }
      const { width, center } = manual
        ? { width: payload.ww ?? original.width, center: payload.wl ?? original.center }
        : dragScalarWindow(view.frame, original, explicitWidth, dx, dy)
      const unchanged = !manual && width === original.width && center === original.center
      if (unchanged && layer.width === width && layer.center === center && layer.windowFunction === original.windowFunction) {
        if (payload.actionType === 'end') view.drag = undefined
        return true
      }
      if (payload.ww != null) explicitWidth = width
      if (unchanged) edited = gesture?.windowEdited
      chooseCurve = !unchanged && layerKey === 'image'
      layer.width = width
      layer.center = center
      layer.windowFunction = unchanged ? original.windowFunction : 'LINEAR_EXACT'
    }
  } else if (payload.opType === 'pan') {
    display.transform.pan = [base.transform.pan[0] + dx, base.transform.pan[1] + dy]
  } else if (payload.opType === 'zoom') {
    display.transform.zoom = Math.max(.01, Math.min(1000, payload.zoom ?? base.transform.zoom * Math.exp(-dy / Math.max(1, payload.canvasHeight ?? view.height) * ZOOM_DRAG_LOG_SENSITIVITY)))
    if (payload.anchorX != null && payload.anchorY != null) {
      const ratio = display.transform.zoom / base.transform.zoom
      display.transform.pan = [ratio * base.transform.pan[0] + (1 - ratio) * (payload.anchorX - view.width / 2),
        ratio * base.transform.pan[1] + (1 - ratio) * (payload.anchorY - view.height / 2)]
    }
  } else if (payload.opType === 'transform2d') {
    display.transform.pan = [payload.x ?? display.transform.pan[0], payload.y ?? display.transform.pan[1]]
    display.transform.rotation = payload.rotationDegrees ?? display.transform.rotation
    display.transform.flipX = payload.hor_flip ?? display.transform.flipX
    display.transform.flipY = payload.ver_flip ?? display.transform.flipY
    if (payload.zoom != null) display.transform.zoom = Math.max(.01, payload.zoom)
  } else if (payload.opType === 'pseudocolor') {
    layer.preset = payload.pseudocolorPreset ?? layer.preset
  } else if (payload.opType === 'petConfig') {
    if (payload.petUnit && payload.petUnit !== display.petUnit && isMprPlane(view.frame)) return false
    if (payload.petControlWindowMax != null) display.petControlWindowMax = payload.petControlWindowMax
    applyPetSettings(view, layer, payload.petUnit, payload.petWindowMin, payload.petWindowMax)
    if (payload.petControlWindowMax != null) {
      display.petControlWindowMax = payload.petControlWindowMax
      const upper = layer.center + layer.width / 2
      if (upper > payload.petControlWindowMax) applyPetSettings(view, layer, undefined, 0, upper)
    }
    layer.preset = payload.pseudocolorPreset ?? layer.preset
  }
  if (payload.actionType === 'end') view.drag = undefined
  if (payload.opType === 'window') {
    const group = view.frame.header.metadata.viewGroupId
    const peers = group ? [...viewports.values()].filter(peer => peer !== view && peer.frame.header.metadata.viewGroupId === group &&
      (!scalarMpr(view.frame) || sameScalarGroup(view.frame, peer.frame)) &&
      (!standalonePet(view) || (standalonePet(peer) && peer.display.petUnit === display.petUnit &&
        peer.frame.header.dataVersion === view.frame.header.dataVersion))) : []
    for (const peer of [view, ...peers]) {
      peer.windowEdited = edited
      if (layerKey === 'image') peer.explicitWidth = explicitWidth
      const target = peer.display.layers[layerKey]
      if (target) {
        target.width = layer.width
        target.center = layer.center
        target.windowFunction = chooseCurve ? scalarWindowFunction(peer.frame, layer.width, layer.center) : layer.windowFunction
      }
      if (peer.display.fusion) {
        if (layerKey === 'pet') {
          peer.display.fusion.petWindowMin = 0; peer.display.fusion.petWindowMax = layer.width
          peer.display.fusion.petWindow = { ww: layer.width, wl: layer.center }
        } else peer.display.fusion.ctWindow = { ww: layer.width, wl: layer.center }
      }
    }
    peers.forEach(view => publish(view))
  }
  publish(view)
  return true
}

export function resetLocalSliceDisplay(viewId: string): boolean {
  const view = viewports.get(viewId)
  if (!view) return false
  mprRotationDrags.delete(viewId)
  const { header } = view.frame
  if (header.metadata.mprPlane && (header.metadata.mprSegmentationConfig || header.metadata.mprSegmentationOverlay)) {
    // The server restarts segmentation at revision 0 on a whole-view reset.
    // Publishing the previous config here would make every new plane look stale.
    view.frame = { ...view.frame, header: { ...header, metadata: {
      ...header.metadata, mprSegmentationConfig: null, mprSegmentationOverlay: null
    } } }
  }
  view.windowEdited = false
  view.explicitWidth = undefined
  view.display = initialDisplay(view.frame)
  if (view.display.layers.image && header.metadata.sourceWindow) {
    Object.assign(view.display.layers.image, resetScalarWindow(view.frame))
  }
  view.display.transform = defaultTransform(); view.drag = undefined
  publish(view); return true
}

export function hoverSlice(viewId: string, x: number, y: number): ViewHoverResponse | null {
  const view = viewports.get(viewId)
  if (!view) return null
  const { geometry } = view.frame.header
  if (!view.width || !view.height || !Number.isFinite(x) || !Number.isFinite(y)) return null
  const dpr = slicePixelRatio()
  const { a, b, c, d, ox, oy, cx, cy, spanX, spanY, w, h } = rasterTransform(geometry, view.display.transform, view.width, view.height, dpr)
  const project = (u: number, v: number) => [
    (a * (u - ox) + c * (v - oy)) / spanX + cx, (b * (u - ox) + d * (v - oy)) / spanY + cy
  ]
  // Use the continuous pointer to find the source sample. A painted pixel
  // can straddle the image border, so check its center for padding too.
  const center = (p: number, count: number) => Math.min(Math.floor(p * count), count - 1) + .5
  const u = center(x, w), v = center(y, h)
  const displayed = project(u, v)
  const pixel = project(x === u / w ? u : x * w, y === v / h ? v : y * h)
  // A pointer at the outer edge of the canvas can address its last pixel.
  // An internal image boundary followed by padding stays half-open.
  const inside = (p: number, sample: number, extent: number, du: number, dv: number) => {
    const end = extent - .5
    const outer = (x === 0 && du < 0) || (x === 1 && du > 0) || (y === 0 && dv < 0) || (y === 1 && dv > 0)
    return p >= -.5 && (p < end || (outer && p === end)) && sample >= -.5 && sample < end
  }
  if (!inside(pixel[0], displayed[0], geometry.width, a, c) ||
      !inside(pixel[1], displayed[1], geometry.height, b, d)) {
    return { viewId, row: 0, col: 0, pixelValue: null, displayText: null }
  }
  // Nearest mode uses the upper cell at an exact half-step. Keep the
  // existing source-sample convention for a continuously interpolated view.
  const index = view.display.interpolation === 'nearest' ? Math.round : roundTiesToEven
  const col = Math.min(index(pixel[0]), geometry.width - 1)
  const row = Math.min(index(pixel[1]), geometry.height - 1)
  const samples = view.frame.layers.map(layer => {
    const settings = view.display.layers[layer.descriptor.key]
    const bounds = view.frame.header.metadata.petSamplingBounds
    const covered = !isPetLayer(view.frame, layer.descriptor) || (
      hasPetSample(layer.values, geometry, pixel[0], pixel[1], bounds) &&
      hasPetSample(layer.values, geometry, displayed[0], displayed[1], bounds)
    )
    const raw = covered ? layer.values[(row * geometry.width + col) * layer.descriptor.channels] : NaN
    const value = raw * settings.scale + settings.offset
    const unit = (layer.descriptor.unit === 'source'
      ? view.frame.header.metadata.petInfo?.unitOptions?.find(item => item.unit === view.display.petUnit)?.label
      : undefined) ?? layer.descriptor.unit ?? ''
    const prefix = view.frame.layers.length > 1 ? layer.descriptor.key.toUpperCase() + ' ' : ''
    return { value, unit, text: `${prefix}${Number.isFinite(value) ? value.toFixed(3) : '--'} ${unit}` }
  })
  const { value, unit } = samples.at(-1)!
  // The viewer's remote contract reserves (0,0) for an empty sample.
  return { viewId, row: row + 1, col: col + 1, pixelValue: Number.isFinite(value) ? value : null, valueUnit: unit,
    displayText: samples.some(sample => Number.isFinite(sample.value))
      ? `X:${col + 1} Y:${row + 1} ${samples.map(sample => sample.text).join('  ')}` : null }
}
