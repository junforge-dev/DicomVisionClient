import { formatWindowNumber } from '../../utils/windowValue'
import { watch } from 'vue'
import { useUiPreferences } from '../../composables/ui/useUiPreferences'
import type { ViewOperationPayload } from '../../services/socket'
import type { StackWorkspaceDisplay } from '../workspace/workspaceDocument'
import { PSEUDOCOLOR_PRESET_OPTIONS } from '../../constants/pseudocolor'
import type { CornerInfo, MeasurementDraftPoint, ViewHoverResponse, ViewImageResponse } from '../../types/viewer'
import { mergeMprSegmentationPreviewConfig, normalizeMprSegmentationConfig } from '../../types/viewer'
import { decodeHttpSlice, decodeSlice, type Point3, type SliceFrame, type SliceHeader, type SliceGeometry } from './protocol'
import { api } from '../../services/api'
import { mtfEdgeMatrix } from '../../composables/workspace/core/mtfAnalysisState'
import { LatestSliceQueue, SliceCache } from './cache'
import { localCrosshair, localOrientation, localScaleBar } from './overlays'
import { initialDisplay, sourceWindowFunction, type LayerDisplay, type SliceDisplay } from './display'
import { clearSliceRendererCache } from './renderer'
import { applyNumericMeasurement, cancelNumericMeasurementDraft, clearNumericMeasurements, editNumericStackMeasurement, hasStackWorkspaceMeasurements,
  numericMeasurementOverlays, onMeasurementStorageError, republishNumericMeasurementDraft, type StackMeasurementEdit } from './measurements'
import { imagingModeController } from '../modes/imagingMode'
import { defaultTransform, displayMatrix, invertDisplay, project2, retainPhysicalScale, roundTiesToEven, screenToPatient, type Affine2 } from './geometry'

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
  drag?: { operation: string; display: SliceDisplay }
  windowEdited?: boolean
  requestedIndex?: number
  navigationGeneration?: number
  renderRevision?: number
}
const viewports = new Map<string, SliceViewport>()
const measurementDrafts = new Set<string>()
const listeners = new Set<(view: SliceViewport) => void>()
const sliceErrors = new Set<(error: { viewId: string; message: string }) => void>()
onMeasurementStorageError((viewId, message) => sliceErrors.forEach(listener => listener({ viewId, message })))
const sliceCache = new SliceCache((typeof navigator !== 'undefined' && /Android|iPhone|iPad|Mobile/i.test(navigator.userAgent) ? 64 : 128) * 1024 * 1024)
const sliceQueues = new Map<string, LatestSliceQueue<number>>()
const registrationDrags = new Map<string, { geometry: SliceGeometry; matrix: Affine2; revision: number; interactionId: string }>()
const mprRotationDrags = new Map<string, { geometry: SliceGeometry; matrix: Affine2; width: number; height: number;
  revision?: number; samplingRevision: number; interactionId: string; anchor: Point3; point: Point3; dataVersion: string }>()
const pendingBatches = new Map<string, { id: string; revision: number; keys: string[]; frames: Map<string, SliceFrame>; expires: number }>()
export function subscribeSliceErrors(listener: (error: { viewId: string; message: string }) => void): () => void {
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
      publish(view)
      if (viewports.get(view.frame.header.viewId)===view && !hasPendingSlice(view)) republishNumericMeasurementDraft(view)
    }
  } finally { precisionRefresh=previous }
}, {flush:'sync'})
let linkRevision = 0
watch(() => labelLink?.value === true, () => {
  linkRevision++
  for (const view of viewports.values()) if (isStack(view)) publish(view)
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
      interactionId: payload.interactionId ?? crypto.randomUUID(), dataVersion: header.dataVersion }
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
        revision, interactionId: payload.interactionId ?? crypto.randomUUID() })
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
export function subscribeSlices(listener: (view: SliceViewport) => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}
function publish(viewport:SliceViewport):void {
  const id=viewport.frame.header.viewId
  for (const listener of listeners) {
    // A previous listener can synchronously navigate or release the viewport.
    if (viewports.get(id)!==viewport) break
    listener(viewport)
  }
}
function measurementRefresh(view:SliceViewport) {
  const {layers,header:{viewId}}=view.frame
  return () => {
    const current=viewports.get(viewId)
    if (current?.frame.layers===layers) publish(current)
  }
}
export function clearStackWorkspaceMeasurementDraft(viewId: string): void {
  measurementDrafts.delete(viewId)
  cancelNumericMeasurementDraft(viewId)
}
export function releaseSliceViewport(viewId: string): void {
  clearStackWorkspaceMeasurementDraft(viewId)
  clearNumericMeasurements(viewId)
  const group = viewports.get(viewId)?.frame.header.metadata.viewGroupId
  if (group) pendingBatches.delete(group)
  viewports.delete(viewId); sliceQueues.get(viewId)?.dispose(); sliceQueues.delete(viewId)
  registrationDrags.delete(viewId)
  mprRotationDrags.delete(viewId)
  if (viewports.size === 0) clearSliceRendererCache()
}
export function clearSliceViewports(): void {
  measurementDrafts.clear()
  clearNumericMeasurements()
  viewports.clear()
  sliceQueues.forEach(queue => queue.dispose())
  sliceQueues.clear()
  sliceCache.clear()
  pendingBatches.clear()
  registrationDrags.clear()
  mprRotationDrags.clear()
  clearSliceRendererCache()
}

function stackKey(frame: SliceFrame, index: number): string {
  return JSON.stringify([frame.header.dataVersion, frame.header.metadata.seriesId, index])
}

export function invalidateCachedSeries(seriesId: string): void {
  sliceCache.removeSeries(seriesId)
}

function requestStackIndex(view: SliceViewport, index: number): void {
  const viewId = view.frame.header.viewId
  let queue = sliceQueues.get(viewId)
  if (!queue) {
    queue = new LatestSliceQueue(sliceCache, async (sliceIndex, generation) => {
      const source = viewports.get(viewId)?.frame.header
      if (!source) throw new Error('Stack view is no longer open.')
      const requestId = crypto.randomUUID()
      const result = await api.post<ArrayBuffer>('/view/slice', {
        protocol: 'slice-v1', viewId, requestId, generation, sliceIndex
      }, { responseType: 'arraybuffer' })
      const frame = decodeHttpSlice(result.data), h = frame.header, m = h.metadata
      const current = viewports.get(viewId)?.frame.header
      if (h.requestId !== requestId || h.generation !== generation || h.viewId !== viewId ||
          (m.viewId != null && m.viewId !== viewId) || m.slice_info?.current !== sliceIndex ||
          m.slice_info.total !== source.metadata.slice_info?.total || m.viewType !== source.metadata.viewType ||
          m.seriesId !== source.metadata.seriesId || h.dataVersion !== source.dataVersion ||
          current?.dataVersion !== source.dataVersion || current.metadata.seriesId !== source.metadata.seriesId) {
        throw new Error('The slice response does not match the requested Stack frame.')
      }
      return frame
    }, frame => {
      const previous = viewports.get(viewId)
      if (!previous) return
      const rebound = { ...frame, header: { ...frame.header, viewId, metadata: { ...frame.header.metadata, viewId,
        viewGroupId: previous.frame.header.metadata.viewGroupId, viewType: previous.frame.header.metadata.viewType } } }
      const next = { ...previous, frame: rebound, display: displayForFrame(rebound, previous), source: `slice:${viewId}:${frame.header.frameId}`, requestedIndex: frame.header.metadata.slice_info?.current }
      cancelNumericMeasurementDraft(viewId)
      viewports.set(viewId, next); publish(next)
    }, error => {
      const current = viewports.get(viewId)
      if (current) current.requestedIndex = current.frame.header.metadata.slice_info?.current
      sliceErrors.forEach(listener => listener({ viewId, message: String(error) }))
    })
    sliceQueues.set(viewId, queue)
  }
  if (index !== view.frame.header.metadata.slice_info?.current) cancelNumericMeasurementDraft(viewId)
  view.requestedIndex = index
  view.navigationGeneration = (view.navigationGeneration ?? 0) + 1
  queue.request(stackKey(view.frame, index), index)
}

function displayForFrame(frame: SliceFrame, previous?: SliceViewport): SliceDisplay {
  if (!previous) return initialDisplay(frame)
  const display = previous.display
  if (frame.header.metadata.viewType !== 'Stack' || !display.layers.image ||
      frame.layers[0].descriptor.unit === 'source') return display
  const image = { ...display.layers.image }
  if (previous.frame.layers[0].descriptor.monochrome1 !== frame.layers[0].descriptor.monochrome1)
    image.invert = !image.invert
  if (!previous.windowEdited) {
    const next = sourceWindowFunction(frame)
    if (next === 'LUT' || image.windowFunction === 'LUT') {
      const { width, center } = initialDisplay(frame).layers.image
      image.width = width
      image.center = center
    }
    image.windowFunction = next
  }
  return { ...display, layers: { ...display.layers, image } }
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

function commitSlice(frame: SliceFrame): SliceViewport {
  const header = frame.header, previous = viewports.get(header.viewId)
  if (previous) cancelNumericMeasurementDraft(header.viewId)
  const viewport: SliceViewport = {
    frame, display: displayForFrame(frame, previous), windowEdited: previous?.windowEdited,
    width: previous?.width ?? 1, height: previous?.height ?? 1,
    source: `slice:${header.viewId}:${header.frameId}`, drag: previous?.drag,
    requestedIndex: header.metadata.slice_info?.current,
    navigationGeneration: previous?.navigationGeneration ?? header.metadata.numericNavigationGeneration ?? 0,
    renderRevision: header.metadata.renderRevision ?? previous?.renderRevision
  }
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
    committed.forEach(publish)
    return committed.find(item => item.frame.header.viewId === header.viewId) ?? null
  }
  const committed = commitSlice(frame)
  publish(committed)
  return committed
}

export function resizeSliceViewport(viewId: string, width: number, height: number): void {
  const view = viewports.get(viewId)
  if (!view || width <= 0 || height <= 0 || (view.width === width && view.height === height)) return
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
      !workspaceImageLayer(view.frame) || view.display.fusion ||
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
    // Phase changes share display settings, never pixels, geometry or measurements.
    target.windowEdited = source.windowEdited
    target.display = structuredClone(displayForFrame(target.frame, source))
    target.drag = undefined
    changed.push(target)
  }
  changed.forEach(publish)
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
  return { ...meta, viewId: frame.header.viewId, cornerInfo, mprPlane: plane, mtfPlane, measurements: numericMeasurementOverlays(view,
    measurementRefresh(view), canMoveStackLabel(view), linkRevision, precisionRefresh === view),
    mpr_crosshair: localCrosshair(meta.crosshairPatient, frame.header.geometry, matrix, view.width, view.height),
    orientation: localOrientation(frame.header.geometry, matrix), scaleBar: localScaleBar(frame.header.geometry, matrix, view.width),
    petInfo: pet, fusionInfo: meta.fusionInfo && display.fusion ? { ...meta.fusionInfo, ...display.fusion,
      paneRole: meta.fusionInfo.paneRole, revision: meta.fusionInfo.revision, registration: meta.fusionInfo.registration } : meta.fusionInfo,
    window_info: { ww: state.width, wl: state.center }, color: { pseudocolorPreset: colorPreset },
    transform: { rotationDegrees: transform.rotation, horFlip: transform.flipX, verFlip: transform.flipY,
      zoom: transform.zoom, offsetX: transform.pan[0], offsetY: transform.pan[1] } }
}

const LOCAL_OPERATIONS = new Set(['window', 'pan', 'zoom', 'transform2d', 'pseudocolor', 'petConfig', 'setSize'])
function applyPetSettings(view: SliceViewport, layer: LayerDisplay | undefined, unit?: string, min?: number, max?: number): void {
  const option = view.frame.header.metadata.petInfo?.unitOptions?.find(item => item.unit === unit && item.available && item.scale != null)
  if (option && option.scale != null) {
    if (view.display.petUnit !== option.unit) view.display.petControlWindowMax = option.controlWindowMax ?? undefined
    view.display.petUnit = option.unit
    if (layer) { layer.scale = option.scale; layer.offset = option.offset ?? 0 }
    min ??= option.autoWindowMin ?? undefined; max ??= option.autoWindowMax ?? undefined
  }
  if (layer && max != null && Number.isFinite(max)) {
    min = 0
    max = Math.max(1e-6, Math.min(max, view.display.petControlWindowMax ?? Infinity))
    layer.width = max; layer.center = max / 2
  }
  const fusion = view.display.fusion
  if (fusion) {
    fusion.petUnit = view.display.petUnit
    if (option) fusion.petUnitLabel = option.label
    if (min != null) fusion.petWindowMin = min
    if (max != null) fusion.petWindowMax = max
  }
}

function applyLocalFusion(view: SliceViewport, payload: ViewOperationPayload): boolean {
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
    applyPetSettings(peer, petLayer, payload.fusionPetUnit,
      payload.fusionPetWindowMin ?? fusion.petWindowMin ?? undefined,
      payload.fusionPetWindowMax ?? (payload.fusionPetUnit ? undefined : fusion.petWindowMax ?? undefined))
    if (payload.fusionPetControlWindowMax != null) {
      display.petControlWindowMax = payload.fusionPetControlWindowMax
      if ((fusion.petWindowMax ?? 0) > payload.fusionPetControlWindowMax) applyPetSettings(peer, petLayer, undefined, 0, payload.fusionPetControlWindowMax)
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
  peers.forEach(publish)
  return true
}

export function applyLocalSliceOperation(payload: ViewOperationPayload): boolean {
  const view = viewports.get(payload.viewId)
  if (view && payload.opType === 'measurement' && hasPendingSlice(view)) {
    rejectSliceOperation(payload.viewId, 'Wait for the requested slice before editing.')
    return true
  }
  try {
    if (view && isStack(view)) {
      if (payload.opType === 'measurement') {
        // The pointer ends the first leg of an angle before its third click.
        if (payload.actionType === 'end' && payload.subOpType === 'angle' && !payload.measurementId && payload.points?.length === 2)
          payload = { ...payload, actionType: 'move' }
        if (payload.actionType === 'start' || payload.actionType === 'move') measurementDrafts.add(payload.viewId)
        else if (payload.actionType === 'end' || payload.actionType === 'delete') measurementDrafts.delete(payload.viewId)
      } else if (payload.opType === 'reset' && payload.subOpType === 'measurements') measurementDrafts.delete(payload.viewId)
    }
    if (view && applyNumericMeasurement(view, payload, measurementRefresh(view))) return true
  } catch (error) {
    rejectSliceOperation(payload.viewId, `Unable to save measurement: ${error instanceof Error ? error.message : String(error)}`)
    return true
  }
  if (view && payload.opType === 'reset') {
    if (payload.subOpType === 'window') {
      if (view.frame.header.metadata.viewType !== 'Stack' || view.frame.layers[0].descriptor.unit === 'source') return false
      const { width, center, windowFunction } = initialDisplay(view.frame).layers.image
      Object.assign(view.display.layers.image, { width, center, windowFunction })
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
      const group = view.frame.header.metadata.viewGroupId
      const peers = group ? [...viewports.values()].filter(item => item.frame.header.metadata.viewGroupId === group) : [view]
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
  const display = view.display
  if (payload.actionType === 'start') {
    view.drag = { operation: payload.opType, display: structuredClone(display) }
    return true
  }
  const base = view.drag?.operation === payload.opType ? view.drag.display : structuredClone(display)
  const layerKey = display.fusion && display.fusion.fusionWindowTarget === 'pet' && display.layers.pet ? 'pet' : view.frame.layers[0].descriptor.key
  const layer = display.layers[layerKey], original = base.layers[layerKey]
  const dx = payload.x ?? 0, dy = payload.y ?? 0
  if (payload.opType === 'window') {
    const pet = view.frame.layers.find(item => item.descriptor.key === layerKey)?.descriptor.unit === 'source'
    if (pet) {
      const high = original.center + original.width / 2
      const maximum = payload.ww != null && payload.wl != null ? payload.wl + payload.ww / 2 :
        payload.ww ?? (payload.wl != null ? payload.wl * 2 : high + (dx - dy) * Math.max(.001, Math.abs(high) * .01))
      applyPetSettings(view, layer, undefined, 0, maximum)
    } else {
      const mr = view.frame.header.metadata.modality?.toUpperCase() === 'MR'
      const sensitivity = Math.max(mr ? .0000025 : .01, Math.min(2, original.width / 400))
      layer.windowFunction = 'LINEAR_EXACT'
      layer.width = Math.max(payload.ww != null ? 1e-8 : mr ? .001 : 1, payload.ww ?? original.width + dx * sensitivity)
      layer.center = payload.wl ?? original.center - dy * sensitivity
    }
  } else if (payload.opType === 'pan') {
    display.transform.pan = [base.transform.pan[0] + dx, base.transform.pan[1] + dy]
  } else if (payload.opType === 'zoom') {
    display.transform.zoom = Math.max(.01, Math.min(1000, payload.zoom ?? base.transform.zoom * Math.exp(-dy / Math.max(1, payload.canvasHeight ?? view.height) * 3.2)))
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
    if (payload.petControlWindowMax != null) display.petControlWindowMax = payload.petControlWindowMax
    applyPetSettings(view, layer, payload.petUnit, payload.petWindowMin, payload.petWindowMax)
    if (payload.petControlWindowMax != null) {
      display.petControlWindowMax = payload.petControlWindowMax
      applyPetSettings(view, layer, undefined, 0, layer.center + layer.width / 2)
    }
    layer.preset = payload.pseudocolorPreset ?? layer.preset
  }
  if (payload.actionType === 'end') view.drag = undefined
  if (payload.opType === 'window') {
    const group = view.frame.header.metadata.viewGroupId
    const peers = group ? [...viewports.values()].filter(peer => peer !== view && peer.frame.header.metadata.viewGroupId === group) : []
    for (const peer of [view, ...peers]) {
      peer.windowEdited = true
      const target = peer.display.layers[layerKey]
      if (target) { target.width = layer.width; target.center = layer.center; target.windowFunction = layer.windowFunction }
      if (peer.display.fusion) {
        if (layerKey === 'pet') {
          peer.display.fusion.petWindowMin = 0; peer.display.fusion.petWindowMax = layer.width
          peer.display.fusion.petWindow = { ww: layer.width, wl: layer.center }
        } else peer.display.fusion.ctWindow = { ww: layer.width, wl: layer.center }
      }
    }
    peers.forEach(publish)
  }
  publish(view)
  return true
}

export function resetLocalSliceDisplay(viewId: string): boolean {
  const view = viewports.get(viewId)
  if (!view) return false
  mprRotationDrags.delete(viewId)
  view.windowEdited = false
  view.display = initialDisplay(view.frame); view.display.transform = defaultTransform(); view.drag = undefined
  publish(view); return true
}

export function hoverSlice(viewId: string, x: number, y: number): ViewHoverResponse | null {
  const view = viewports.get(viewId)
  if (!view) return null
  const { geometry } = view.frame.header
  const pixel = project2(invertDisplay(displayMatrix(geometry, view.display.transform, view.width, view.height)), [x * view.width, y * view.height])
  const col = roundTiesToEven(pixel[0]), row = roundTiesToEven(pixel[1])
  const inside = row >= 0 && col >= 0 && row < geometry.height && col < geometry.width
  const samples = view.frame.layers.map(layer => {
    const settings = view.display.layers[layer.descriptor.key]
    const raw = inside ? layer.values[(row * geometry.width + col) * layer.descriptor.channels] : NaN
    const value = raw * settings.scale + settings.offset
    const unit = (layer.descriptor.unit === 'source'
      ? view.frame.header.metadata.petInfo?.unitOptions?.find(item => item.unit === view.display.petUnit)?.label
      : undefined) ?? layer.descriptor.unit ?? ''
    const prefix = view.frame.layers.length > 1 ? layer.descriptor.key.toUpperCase() + ' ' : ''
    return { value, unit, text: `${prefix}${Number.isFinite(value) ? value.toFixed(3) : '--'} ${unit}` }
  })
  const { value, unit } = samples.at(-1)!
  return { viewId, row, col, pixelValue: Number.isFinite(value) ? value : null, valueUnit: unit,
    displayText: `X:${col} Y:${row} ${samples.map(sample => sample.text).join('  ')}` }
}
