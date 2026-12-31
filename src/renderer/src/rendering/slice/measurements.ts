import type { MeasurementDraftPayload, MeasurementOverlay, MeasurementToolType } from '../../types/viewer'
import { randomUuid } from '../../utils/randomUuid'
import type { ViewOperationPayload } from '../../services/socket'
import type { SliceViewport } from './runtime'
import { displayMatrix, invertDisplay, project2, project3, registeredCtPlaneKey, type Point2 } from './geometry'
import type { CprPatientPlane, Point3, SliceGeometry } from './protocol'
import { isReachableLabelPixel } from './measurementLabelAnchor'
import { isMeasurementToolType } from '../../composables/measurements/measurementToolRules'
import { freeformBoundary, isValidMeasurement, openCurvePixelPath, type FreeformMode } from '../../composables/measurements/measurementGeometry'
import { measureNumericSlice, measurementGeometryLabels, measurementLabels, type NumericMeasurementInput, type NumericMeasurementMetrics } from './measurementMetrics'
import { useUiPreferences, type MeasurementDecimalPlaces } from '../../composables/ui/useUiPreferences'
import { measurementFrameKey, measurementSeriesKey, parseMeasurementRecords, readMeasurementRecords, writeMeasurementRecords } from './measurementStorage'
import { measuredSection } from './cprSectionHistory'

interface Record {
  id: string
  frameId: string
  frameKey?: string
  source?: { instance: string; version: string }
  volumeVersion?: string
  referencePose?: CprPatientPlane
  points: Point3[]
  labelAnchor?: Point3
  freeformMode?: FreeformMode
  roiCorners?: Point3[]
  scope: 'image' | 'series'
  seriesId: string
  frameOfReferenceUid: string | null
  patient: boolean
  tool: MeasurementToolType
  layer: string
}
const precision = useUiPreferences().measurementDecimalPlaces
const records = new Map<string, Map<string, Record>>()
const persistentRecords = new Map<string, Map<string, Record>>()
const storageBaseline = new WeakMap<Map<string, Record>, string | null>()
const unreadableStores = new Set<string>()
const boundaries = new WeakMap<Record, { frameId: string; path: Point2[] | null }>()
let storageError: (viewId: string, message: string) => void = () => {}
export function onMeasurementStorageError(handler: typeof storageError): void { storageError = handler }

export function stackMeasurementSource(header: SliceViewport['frame']['header']): Record['source'] {
  const instance = header.metadata.sourceInstanceContentKey
  if (!instance || !['Stack', 'PET'].includes(header.metadata.viewType ?? 'Stack')) return undefined
  return { instance, version: header.dataVersion }
}

function isVolumeMeasurement(header: SliceViewport['frame']['header']): boolean {
  const meta = header.metadata
  return !!(meta.mprPlane || meta.fusionInfo || ['AX', 'COR', 'SAG', 'MPR'].includes(meta.viewType ?? ''))
}

function measurementVolumeVersion(header: SliceViewport['frame']['header']): string | undefined {
  const version = header.dataVersion
  return isVolumeMeasurement(header) && typeof version === 'string' && version.trim() ? version : undefined
}

// UIDs and plane geometry can survive replacement of the underlying pixels.
// A single-image vector can follow its unchanged file into a larger Stack.
function matchesSource(r: Record, header: SliceViewport['frame']['header'], frameKey: string): boolean {
  const samePlane = r.frameKey === frameKey
  // Different respiratory phases can share every DICOM UID and the same plane.
  // Registration can change the PET samples while the source volumes stay fixed.
  if (r.volumeVersion !== undefined) return r.volumeVersion === measurementVolumeVersion(header)
  if (isVolumeMeasurement(header)) {
    // A pre-upgrade vector proves only the exact frame on which it was created.
    return (!r.frameKey || samePlane) && r.frameId === header.frameId
  }
  if (!r.source) {
    // Older local vectors have only the server frame digest. Keep unverifiable
    // records in storage without attaching them to a newly registered file.
    return !header.metadata.sourceInstanceContentKey || (samePlane && r.frameId === header.frameId)
  }
  if ((!samePlane || r.scope === 'series') && r.source.version !== header.dataVersion) return false
  return !samePlane || r.source.instance === header.metadata.sourceInstanceContentKey
}

// A display-only workspace cannot carry measurements on any slice in this series.
// Inspect without initializing stores, recalculating overlays, or notifying listeners.
export function hasStackWorkspaceMeasurements(view: SliceViewport): boolean {
  try { return stackMeasurementSnapshot(view.frame.header).rows.length !== 0 } catch { return true }
}

// Drafts and imported overlays are not committed records. Only probe a
// store already bound to this view, without reading background documents.
export function hasVolatileMeasurements(view: SliceViewport, active: boolean): boolean {
  const { header } = view.frame
  if (!records.get(header.viewId)?.size) return false
  const key = measurementSeriesKey(header)
  if (!key) return true
  try {
    return active ? localStorage.getItem(key) === null : !(key in localStorage)
  } catch {
    return true
  }
}

function validRecord(value: unknown): value is Record {
  if (!value || typeof value !== 'object') return false
  const item = value as Record
  const points = (p: unknown): boolean => Array.isArray(p) && p.length > 0 && p.length <= 10000 &&
    p.every(point => Array.isArray(point) && point.length === 3 && point.every(Number.isFinite))
  return typeof item.id === 'string' && typeof item.frameKey === 'string' && typeof item.seriesId === 'string' &&
    (item.volumeVersion === undefined || (typeof item.volumeVersion === 'string' && !!item.volumeVersion.trim())) &&
    (item.source === undefined || !!item.source && typeof item.source.instance === 'string' && typeof item.source.version === 'string') &&
    typeof item.patient === 'boolean' && (item.scope === 'image' || item.scope === 'series') &&
    isMeasurementToolType(item.tool) && ['image', 'ct', 'pet'].includes(item.layer) && points(item.points) &&
    (item.labelAnchor === undefined || points([item.labelAnchor]) && validStoredAnchor(item,item.labelAnchor)) &&
    (item.freeformMode === undefined || item.freeformMode === 'smooth' || item.freeformMode === 'polygon') &&
    (item.roiCorners === undefined || item.roiCorners.length === 4 && points(item.roiCorners))
}
function itemsFor(view: SliceViewport): Map<string, Record> {
  const id = view.frame.header.viewId, key = measurementSeriesKey(view.frame.header)
  if (!key) {
    if (!records.has(id)) records.set(id, new Map())
    return records.get(id)!
  }
  let items = persistentRecords.get(key)
  if (!items) {
    items = new Map()
    try {
      const raw = localStorage.getItem(key)
      const saved = parseMeasurementRecords(raw)
      if (!saved.every(validRecord)) throw new Error('Invalid stored measurement geometry')
      saved.forEach((item: Record & {metrics?:unknown;metricsFrameId?:unknown}) => {
        const {metrics:_ignored,metricsFrameId:_frame,...vectors} = item
        items!.set(item.id,vectors)
      })
      if (isVolumeMeasurement(view.frame.header) || ['Stack', 'PET'].includes(view.frame.header.metadata.viewType ?? 'Stack')) {
        storageBaseline.set(items, raw)
      }
    } catch {
      unreadableStores.add(key)
      storageError(id, 'Unable to restore local measurements. Existing stored data has not been removed.')
    }
    persistentRecords.set(key, items)
  }
  records.set(id, items)
  return items
}
function persist(view: SliceViewport, items: Map<string, Record>, refresh: () => void): void {
  const key = measurementSeriesKey(view.frame.header)
  if (!key) return
  if (unreadableStores.has(key)) throw new Error('Stored measurements could not be read; refusing to overwrite them.')
  const cached = persistentRecords.get(key)
  if (cached && storageBaseline.has(cached) && localStorage.getItem(key) !== storageBaseline.get(cached)) {
    reloadMeasurementScope(key)
    refresh()
    throw new Error('Measurements changed in another window. Your edit was not saved; review the current measurements before retrying.')
  }
  // Store vectors only, never pixels, patient names or derived statistics.
  const raw = writeMeasurementRecords(key, [...items.values()],
    measuredSection(view.frame.header),view.frame.header.metadata.viewType==='CPR:section')
  if (cached && storageBaseline.has(cached)) storageBaseline.set(cached, raw)
}
const draftHandlers = new Set<(payload: MeasurementDraftPayload) => void>()
const generations = new Map<string, number>()
const activeDrafts = new Map<string, {frameId:string; viewportKey:MeasurementDraftPayload['viewportKey']; record:Record; metrics:NumericMeasurementMetrics}>()
export function cancelNumericMeasurementDraft(id:string) {
  activeDrafts.delete(id)
  discardPending(job => job.viewId === id && !job.sample)
  if (generations.has(id)) generations.set(id,generations.get(id)!+1)
}
export function republishNumericMeasurementDraft(view:SliceViewport) {
  const {viewId,frameId}=view.frame.header, draft=activeDrafts.get(viewId)
  if (draft?.frameId !== frameId) return
  const payload={viewId,viewportKey:draft.viewportKey,toolType:draft.record.tool,labelLines:labels(view,draft.record,draft.metrics)}
  draftHandlers.forEach(handler=>handler(payload))
}
let worker: Worker | undefined, nextJob = 0
let workerUnavailable = false
// A per-job closure created alongside the worker's long-lived handlers can
// keep the first frame alive even after that job has been removed from the map.
type SamplingTarget = { viewId: string; record: Record; sample?: Sample }
type PendingMeasurement = SamplingTarget & { input: NumericMeasurementInput; done: (metrics: NumericMeasurementMetrics) => void }
const pending = new Map<number, PendingMeasurement>()

function discardPending(remove: (job: PendingMeasurement) => boolean, replacing = false): void {
  const before = pending.size
  for (const [id, job] of pending) {
    if (!remove(job)) continue
    pending.delete(id)
    // Never leave a placeholder without a producer on a cached plane.
    if (job.sample) {
      job.sample.discarded = true
      delete job.sample.readers
    }
  }
  // A stalled worker also owns structured clones. Retire it only when the
  // last consumer goes away, never between pointer moves or for a live peer.
  if (before && !replacing) retireUnusedWorker()
}

function retireUnusedWorker(): void {
  if (pending.size) return
  const idle = worker
  worker = undefined
  idle?.terminate()
}

function detachMeasurementView(viewId: string): void {
  records.delete(viewId)
  cancelNumericMeasurementDraft(viewId)
  discardPending(job => {
    const readers = job.sample?.readers
    const detached = readers?.delete(viewId)
    return !readers?.size && (job.viewId === viewId || !!detached)
  })
}

export function onLocalMeasurementDraft(handler: (payload: MeasurementDraftPayload) => void): void { draftHandlers.add(handler) }
export function offLocalMeasurementDraft(handler: (payload: MeasurementDraftPayload) => void): void { draftHandlers.delete(handler) }
export function clearNumericMeasurements(viewId?: string): void {
  if (viewId) { detachMeasurementView(viewId); return }
  discardPending(() => true)
  records.clear(); persistentRecords.clear(); unreadableStores.clear(); activeDrafts.clear(); generations.clear()
  worker?.terminate(); worker = undefined; workerUnavailable = false
}
// Ephemeral overlays allocate a unique ID for their lifetime, never reused by a later draft.
export function releaseEphemeralMeasurements(id:string){detachMeasurementView(id);generations.delete(id)}
// Invalidate only the changed scope and detach callbacks from its old vectors.
export function reloadMeasurementScope(key:string){
  const old = persistentRecords.get(key)
  for (const [viewId, items] of records) {
    if (items !== old) continue
    detachMeasurementView(viewId)
  }
  persistentRecords.delete(key);unreadableStores.delete(key)
}
export function checkedStoredMeasurements(key:string):Record[]{
  const items=readMeasurementRecords(key)
  if(!items.every(validRecord))throw new Error('Invalid local measurement records')
  return items
}

export type StoredMeasurement = Record

// Workspace transactions must not initialize a cache from a corrupt or stale store.
export function stackMeasurementSnapshot(header: SliceViewport['frame']['header']): {
  key: string | null; raw: string | null; rows: StoredMeasurement[]
} {
  const key = measurementSeriesKey(header)
  const invalid = () => { throw new Error('workspace-measurement-storage') }
  if (!key) {
    const series = header.metadata.seriesId ?? header.dataVersion
    if ([...records.values()].some(map => [...map.values()].some(r => r.seriesId === series))) invalid()
    return {key, raw:null, rows:[]}
  }
  try {
    // Only workspace save/restore scans sibling scopes. A Stack can cross FoRs.
    const prefix = key.slice(0, key.indexOf('[')) +
      JSON.stringify([header.metadata.studyInstanceUid, header.metadata.seriesInstanceUid]).slice(0, -1) + ','
    const keys = new Set(persistentRecords.keys())
    for (let i = 0; i < localStorage.length; i++) {
      const candidate = localStorage.key(i)
      if (candidate?.startsWith(prefix)) keys.add(candidate)
    }
    for (const candidate of keys) {
      if (candidate === key || !candidate.startsWith(prefix)) continue
      const scope = JSON.parse(candidate.slice(candidate.indexOf('[')))
      if (scope[3] !== (header.metadata.viewType ?? 'Stack')) continue
      if (unreadableStores.has(candidate)) invalid()
      if (persistentRecords.get(candidate)?.size || readMeasurementRecords(candidate).length)
        throw new Error('workspace-measurement-conflict')
    }
    if (unreadableStores.has(key)) invalid()
    const raw = localStorage.getItem(key)
    const doc = raw === null ? {version:1, records:[]} : JSON.parse(raw)
    if (doc.version !== 1 || !Array.isArray(doc.records) ||
        !Object.keys(doc).every(k => k === 'version' || k === 'records') || !doc.records.every(validRecord)) invalid()
    const rows: StoredMeasurement[] = doc.records
    const frameKey = measurementFrameKey(header)
    if (rows.some(row => !matchesSource(row, header, frameKey))) throw new Error('workspace-measurement-conflict')
    const live = persistentRecords.get(key)
    if (live) {
      if (storageBaseline.has(live) && storageBaseline.get(live) !== raw) invalid()
      const identity = (r: StoredMeasurement) => JSON.stringify([r.id, r.seriesId, r.frameId, r.frameKey, r.source,
        r.frameOfReferenceUid, r.patient, r.scope, r.layer, r.tool, r.points, r.roiCorners, r.freeformMode, r.referencePose, r.labelAnchor])
      if (live.size !== rows.length || rows.some(r => {
        const cached = live.get(r.id)
        return !cached || identity(cached) !== identity(r)
      })) invalid()
    }
    return {key, raw, rows}
  } catch (error) {
    if (error instanceof Error && error.message === 'workspace-measurement-conflict') throw error
    throw new Error('workspace-measurement-storage')
  }
}
function completeMeasurement({ input, done }: PendingMeasurement, metrics?: NumericMeasurementMetrics): void {
  done(metrics ?? measureNumericSlice(input))
}

function fallBackToLocalMeasurements(failed: Worker): void {
  if (worker !== failed) return
  workerUnavailable = true
  worker = undefined
  failed.terminate()
  // Complete only outstanding jobs through their existing frame and draft guards.
  // Publishing one completion can release another view or start a new worker.
  for (const id of [...pending.keys()]) {
    const job = pending.get(id)
    pending.delete(id)
    if (job) completeMeasurement(job)
  }
}

function calculate(input: NumericMeasurementInput, target: SamplingTarget, done: (metrics: NumericMeasurementMetrics) => void): void {
  if (!['rect', 'ellipse', 'freeform'].includes(input.tool) || typeof Worker === 'undefined' || workerUnavailable) {
    done(measureNumericSlice(input))
    return
  }
  if (!worker) {
    try {
      worker = new Worker(new URL('./measurement.worker.ts', import.meta.url), { type: 'module' })
    } catch {
      workerUnavailable = true
      done(measureNumericSlice(input))
      return
    }
    const current = worker
    current.onmessage = (event: MessageEvent<{ id: number; metrics: NumericMeasurementMetrics }>) => {
      if (worker !== current) return
      const job = pending.get(event.data.id)
      pending.delete(event.data.id)
      if (job) completeMeasurement(job, event.data.metrics)
    }
    current.onerror = event => {
      event.preventDefault()
      fallBackToLocalMeasurements(current)
    }
    current.onmessageerror = () => fallBackToLocalMeasurements(current)
  }
  const id = ++nextJob
  pending.set(id, { ...target, input, done })
  if (target.sample) target.sample.jobId = id
  try {
    worker.postMessage({ id, input })
  } catch {
    fallBackToLocalMeasurements(worker)
  }
}

function registeredCt(view: SliceViewport, record: Record) {
  if (record.layer !== 'pet' || !['rect', 'ellipse', 'freeform'].includes(record.tool)) return undefined
  return view.frame.layers.find(layer => layer.descriptor.key === 'ct' && layer.descriptor.channels === 1)?.values
}

function layerUnits(view: SliceViewport, key: string) {
  const layer = view.display.layers[key]
  const descriptor = view.frame.layers.find(item => item.descriptor.key === key)?.descriptor
  const unit = descriptor?.unit === 'source' ? view.frame.header.metadata.petInfo?.unitOptions?.find(item => item.unit === view.display.petUnit)?.label ?? '' : descriptor?.unit ?? ''
  return { unit, scale: layer?.scale ?? 1, offset: layer?.offset ?? 0 }
}

function statisticGroups(view: SliceViewport, key: string, metrics: NumericMeasurementMetrics) {
  return metrics.registeredCt
    ? [{ ...layerUnits(view, 'ct'), metrics: metrics.registeredCt, prefix: 'CT ' },
       { ...layerUnits(view, key), metrics, prefix: 'PET ' }]
    : [{ ...layerUnits(view, key), metrics, prefix: '' }]
}

function labels(view: SliceViewport, record: Record, metrics: NumericMeasurementMetrics,
  places: MeasurementDecimalPlaces = precision?.value ?? 'auto'): string[] {
  return [...measurementGeometryLabels(metrics,record.tool,places), ...statisticGroups(view, record.layer, metrics).flatMap(group =>
    measurementLabels({ ...group.metrics, labels: [] }, group.scale, group.offset, group.unit, places)
      .map(label => group.prefix + label))]
}
function recordPixelPoints(view: SliceViewport, record: Record, points = record.points): Point2[] {
  return points.map(point => {
    const pixel = record.patient ? project3(view.frame.header.geometry.patientToPixel!, point) : point
    return [pixel[0], pixel[1]]
  })
}
function boundaryFor(view: SliceViewport, record: Record) {
  const frameId = view.frame.header.frameId, cached = boundaries.get(record)
  if (cached?.frameId === frameId) return cached.path
  const path = freeformBoundary(recordPixelPoints(view, record), record.freeformMode)
  boundaries.set(record, {frameId, path})
  return path
}
function metricInput(view: SliceViewport, record: Record): NumericMeasurementInput | undefined {
  const layer = view.frame.layers.find(item => item.descriptor.key === record.layer)
  if (!layer) return
  const {spacing,width,height} = view.frame.header.geometry
  return {tool:record.tool, freeformMode:record.freeformMode, points:recordPixelPoints(view,record),
    roiCorners:record.roiCorners ? recordPixelPoints(view,record,record.roiCorners) : undefined,
    spacing,width,height,channels:layer.descriptor.channels,values:layer.values,registeredCt:registeredCt(view,record)}
}
// A series vector can be displayed on multiple live planes. Cache by sampled
// layers, not just the most recently painted plane, without retaining pixel buffers.
type Sample = {metrics: NumericMeasurementMetrics; readers?:Map<string,()=>void>; discarded?:boolean; jobId?:number}
const frameSamples = new WeakMap<SliceViewport['frame']['layers'],WeakMap<Record,Sample>>()
function beginSample(view:SliceViewport,record:Record) {
  const layers=view.frame.layers
  let entries=frameSamples.get(layers)
  if (!entries) { entries=new WeakMap(); frameSamples.set(layers,entries) }
  const sample:Sample={metrics:{labels:[]},readers:new Map()}
  entries.set(record,sample)
  return sample
}
function finishSample(sample:Sample,record:Record,metrics:NumericMeasurementMetrics) {
  sample.metrics=metrics
  delete sample.jobId
  const readers=sample.readers
  delete sample.readers
  // The sampled pixels and vectors remain valid even when the initiating view closes.
  readers?.forEach((notify,id)=>{if(records.get(id)?.get(record.id)===record) notify()})
}
function metricsForFrame(view: SliceViewport, record: Record, changed: (() => void) | undefined, cachedOnly:boolean): NumericMeasurementMetrics {
  const id=view.frame.header.viewId
  const cached=frameSamples.get(view.frame.layers)?.get(record)
  if (cached && !cached.discarded) {
    if (changed) cached.readers?.set(id,changed)
    return cached.metrics
  }
  if (cachedOnly) return {labels:[]}
  const input = metricInput(view,record)
  if (!input) return {labels:[]}
  const sample=beginSample(view,record)
  calculate(input,{viewId:id,record,sample},metrics=>finishSample(sample,record,metrics))
  // Synchronous metrics are already part of this paint; only pending jobs need a notification.
  if (changed) sample.readers?.set(id,changed)
  return sample.metrics
}
// PET movement can enlarge or translate the common sampling grid. A CT
// vector is stored in patient coordinates and can be projected again when
// the source volumes, CT basis and through-plane position are unchanged.
function onRegisteredCtPlane(h: SliceViewport['frame']['header'], r: Record): boolean {
  if (h.metadata.fusionInfo?.paneRole !== 'fusion-ct-ax' || r.layer !== 'ct' ||
      !r.volumeVersion || !r.patient || !r.frameOfReferenceUid) return false
  const origin = originalPlane(r)
  const key = origin && registeredCtPlaneKey(origin)
  return !!key && key === registeredCtPlaneKey(h.geometry)
}

function visibleRecord(view: SliceViewport, r: Record, seriesId: string, frameKey: string) {
  const h = view.frame.header
  return r.seriesId === seriesId && matchesSource(r, h, frameKey) &&
    (!r.patient || h.geometry.patientToPixel && r.frameOfReferenceUid === h.geometry.frameOfReferenceUid) &&
    (r.scope === 'series' || (r.frameKey ? r.frameKey === frameKey : r.frameId === h.frameId) || onRegisteredCtPlane(h, r))
}

const originalPlanes = new WeakMap<Record, SliceGeometry | null>()
function originalPlane(record: Record): SliceGeometry | null {
  if (originalPlanes.has(record)) return originalPlanes.get(record)!
  let plane: SliceGeometry | null = null
  try {
    const key = JSON.parse(record.frameKey ?? '')
    const g: SliceGeometry = key[2]
    if (Array.isArray(key) && key.length === 5 && g.frameOfReferenceUid === record.frameOfReferenceUid &&
        [g.patientToPixel,g.pixelToPatient].every(m => Array.isArray(m) && m.length === 4 &&
          m.every(row => Array.isArray(row) && row.length === 4 && row.every(Number.isFinite)))) plane = g
  } catch { /* A volatile frame ID has no recoverable geometry. */ }
  originalPlanes.set(record, plane)
  return plane
}
function validStoredAnchor(r: Record, point: Point3) {
  if (!r.patient) return isReachableLabelPixel(point)
  const inverse = originalPlane(r)?.patientToPixel
  return !!inverse && isReachableLabelPixel(project3(inverse,point))
}

function labelPlane(view: SliceViewport, r: Record, frameKey: string) {
  const g = view.frame.header.geometry
  if (r.patient !== !!g.pixelToPatient || r.patient !== !!g.patientToPixel) return null
  if (r.frameKey ? r.frameKey === frameKey : r.frameId === view.frame.header.frameId) return g
  if (!r.patient || !r.frameOfReferenceUid || !g.patientToPixel) return null
  const origin = originalPlane(r)
  if (!origin?.patientToPixel) return null
  const normal = (p: readonly number[]) => {
    const len = Math.hypot(p[0],p[1],p[2])
    return [p[0]/len,p[1]/len,p[2]/len]
  }
  const a = normal(origin.patientToPixel[2]), b = normal(g.patientToPixel[2])
  // Parallel (including reversed) planes have a unique through-plane projection.
  return Math.abs(a.reduce((dot,n,i) => dot + n*b[i], 0)) >= 1-1e-12 ? origin : null
}

const tokenIds = new WeakMap<object, number>()
let nextTokenId = 0
function tokenId(key: object) {
  if (!tokenIds.has(key)) tokenIds.set(key, ++nextTokenId)
  return tokenIds.get(key)!
}
function labelToken(view: SliceViewport, r: Record, matrix: readonly number[], linkRevision: number) {
  return [tokenId(view.frame),tokenId(r),linkRevision,view.navigationGeneration,view.width,view.height,...matrix].join(':')
}

type ViewPoint = {x:number; y:number}
export type StackMeasurementEdit = { kind:'label'; end:ViewPoint; start?:ViewPoint } |
  { kind:'geometry'; points:ViewPoint[]; start:ViewPoint }

function onGrid([x,y]: Point2, g: SliceGeometry) {
  return x >= -.50001 && x <= g.width-.49999 && y >= -.50001 && y <= g.height-.49999
}
function validControls(r: Record, controls: Point2[], g: SliceGeometry) {
  if (r.tool === 'rect' || r.tool === 'ellipse') {
    if (controls.length === 2) return Math.abs((controls[1][0]-controls[0][0])*(controls[1][1]-controls[0][1])) > 1e-8
    if (controls.length !== 4) return false
    const [a,b,c,d] = controls, [sx,sy] = g.spacing ?? [1,1]
    const ux=b[0]-a[0], uy=b[1]-a[1], vx=d[0]-a[0], vy=d[1]-a[1]
    return Math.hypot(c[0]-b[0]-vx,c[1]-b[1]-vy) < 1e-5 && Math.abs(ux*vy-uy*vx)>1e-8 &&
      Math.abs(ux*vx*sx*sx+uy*vy*sy*sy) <= 1e-5*Math.hypot(ux*sx,uy*sy)*Math.hypot(vx*sx,vy*sy)
  }
  if (r.tool === 'freeform') return !!freeformBoundary(controls,r.freeformMode)
  return isValidMeasurement(r.tool,controls.map(([x,y]) => ({x,y})))
}
function center(points: Point2[]): Point2 {
  let x=0,y=0
  for (const p of points) { x+=p[0]; y+=p[1] }
  return [x/points.length,y/points.length]
}
export function editNumericStackMeasurement(view: SliceViewport, id: string, token: string, edit: StackMeasurementEdit,
  linked: boolean, linkRevision: number, changed: () => void): boolean {
  const h = view.frame.header, items = itemsFor(view), r = items.get(id), frameKey = measurementFrameKey(h)
  if (!r || r.layer !== 'image' || !visibleRecord(view,r,measurementSeriesKey(h) ?? h.metadata.seriesId ?? h.dataVersion,frameKey)) return false
  const origin = labelPlane(view,r,frameKey), matrix = displayMatrix(h.geometry,view.display.transform,view.width,view.height)
  if (!origin || labelToken(view,r,matrix,linkRevision) !== token || (edit.kind === 'geometry' && !linked)) return false
  const inverse = invertDisplay(matrix)
  const pixel = (p:ViewPoint) => project2(inverse,[p.x*view.width,p.y*view.height])
  const originalPixel = ([x,y]:Point2):Point2 => {
    if (!r.patient || origin === h.geometry) return [x,y]
    const world = project3(h.geometry.pixelToPatient!,[x,y,0])
    const [ax,ay] = project3(origin.patientToPixel!,world)
    return [ax,ay]
  }
  const stored = ([x,y]:Point2):Point3 => r.patient ? project3(origin.pixelToPatient!,[x,y,0]) : [x,y,0]
  const validLabel = (p:ViewPoint | undefined) => p && [p.x,p.y].every(n=>Number.isFinite(n) && n>=0 && n<=1)
  if ((linked && !validLabel(edit.start)) || (edit.kind==='label' && !validLabel(edit.end))) return false

  const currentControls = () => recordPixelPoints(view,r,r.roiCorners ?? r.points)
  const samePixel = (p:Point2,q:Point2) => Math.hypot(p[0]-q[0],p[1]-q[1]) < 1e-8
  let controls: Point2[] | undefined, label: Point2
  if (edit.kind === 'label') {
    label = pixel(edit.end)
    if (edit.start && samePixel(label,pixel(edit.start))) return false
    if (linked) {
      // The displayed card may be auto-positioned or clamped away from its stored anchor.
      const start = pixel(edit.start!)
      controls = currentControls().map(([x,y]) => [x+(label[0]-start[0]),y+(label[1]-start[1])])
    }
  } else {
    const before = currentControls()
    const legacyBox = !r.roiCorners && (r.tool==='rect' || r.tool==='ellipse') && edit.points.length===4
    if ((!legacyBox && edit.points.length !== before.length) || !edit.points.length || edit.points.length>10000) return false
    controls = edit.points.map(pixel)
    if (before.length === controls.length && before.every((p,i)=>samePixel(p,controls![i]))) return false
    const oldCenter = center(before), newCenter = center(controls)
    const from = pixel(edit.start)
    label = [from[0]+(newCenter[0]-oldCenter[0]),from[1]+(newCenter[1]-oldCenter[1])]
  }
  const labelPixel = originalPixel(label), anchor = stored(labelPixel)
  if (!isReachableLabelPixel([...label,0]) || !isReachableLabelPixel([...labelPixel,0]) ||
      !isReachableLabelPixel(r.patient ? project3(origin.patientToPixel!,anchor) : anchor)) return false
  const next = new Map(items)
  if (!controls) {
    next.set(id,{...r,labelAnchor:anchor})
    persist(view,next,changed)
    r.labelAnchor = anchor // Keep any in-flight metrics callback attached to this record.
    tokenIds.delete(r)
  } else {
    const source = controls.map(originalPixel)
    if (!controls.every(p=>onGrid(p,h.geometry)) || !source.every(p=>onGrid(p,origin)) || !validControls(r,source,origin)) return false
    const vectors = source.map(stored)
    if (!vectors.every(p=>p.every(Number.isFinite))) return false
    const corners = (r.tool==='rect' || r.tool==='ellipse') && vectors.length===4 ? vectors : undefined
    const updated: Record = {...r,labelAnchor:anchor,points:corners?[corners[0],corners[2]]:vectors,roiCorners:corners}
    const input = metricInput(view,updated)
    if (!input) return false
    next.set(id,updated)
    persist(view,next,changed)
    items.set(id,updated)
    discardPending(job => job.record === r, true)
    const sample=beginSample(view,updated)
    calculate(input,{viewId:h.viewId,record:updated,sample},metrics=>finishSample(sample,updated,metrics))
    sample.readers?.set(h.viewId,changed)
  }
  changed()
  return true
}

export function numericMeasurementOverlays(view: SliceViewport, changed?: () => void, allowLabelMove = false, linkRevision = 0, cachedOnly = false): MeasurementOverlay[] {
  const matrix = displayMatrix(view.frame.header.geometry, view.display.transform, view.width, view.height)
  const seriesId = measurementSeriesKey(view.frame.header) ?? view.frame.header.metadata.seriesId ?? view.frame.header.dataVersion
  const imported: MeasurementOverlay[] = (view.frame.header.metadata.presentationPolylines ?? []).map(path => ({
    measurementId: path.measurementId, toolType: 'polyline', labelLines: path.labelLines,
    points: path.pixelPoints.map(pixel => {
      const [x, y] = project2(matrix, pixel)
      return { x: x / view.width, y: y / view.height }
    })
  }))
  const frameKey = measurementFrameKey(view.frame.header)
  const editable = [...itemsFor(view).values()].filter(r => visibleRecord(view,r,seriesId,frameKey)).map(record => {
    const metrics = metricsForFrame(view,record,changed,cachedOnly)
    const plane = (allowLabelMove || record.labelAnchor) && record.layer === 'image' && labelPlane(view,record,frameKey)
    const screenPoint = (pixel: Point2) => {
      const [x,y] = project2(matrix, pixel)
      return {x:x/view.width, y:y/view.height}
    }
    return {
      measurementId: record.id, toolType: record.tool, scope: record.scope, sliceIndex: view.frame.header.metadata.slice_info?.current,
      ...(plane && record.labelAnchor ? {labelPosition:screenPoint(recordPixelPoints(view,record,[record.labelAnchor])[0])} : {}),
      ...(allowLabelMove && plane ? {labelMoveToken:labelToken(view,record,matrix,linkRevision)} : {}),
      ...(record.tool === 'freeform' ? {outlinePoints:(boundaryFor(view, record) ?? []).map(screenPoint),
        pixelToViewport:[matrix[0]/view.width, matrix[1]/view.height, matrix[2]/view.width,
          matrix[3]/view.height, matrix[4]/view.width, matrix[5]/view.height] as const,
        freeformMode:record.freeformMode ?? 'polygon' as const} : {}),
      labelLines: labels(view, record,metrics), points: recordPixelPoints(view, record, record.roiCorners ?? record.points).map(screenPoint)
    }
  })
  return [...imported, ...editable]
}

// A silent worker can leave a displayed ROI waiting indefinitely. A PNG
// snapshot has just measured these exact layers and this immutable record.
// Publish through the original job only after the current capture has checked
// the visible labels. The user must see the values and explicitly retry.
function settleCapturedRoi(id: number, metrics: NumericMeasurementMetrics): void {
  queueMicrotask(() => {
    const job = pending.get(id)
    // Edits, navigation, tab closure or a normal reply can retire this ID.
    if (job?.sample?.jobId !== id || job.sample.discarded) return
    pending.delete(id)
    retireUnusedWorker()
    completeMeasurement(job, metrics)
  })
}

export function numericExportMeasurements(view: SliceViewport, options?: { settlePendingRois?: boolean }) {
  const h=view.frame.header, key=measurementFrameKey(h), seriesId=measurementSeriesKey(h) ?? h.metadata.seriesId ?? h.dataVersion
  const editable = [...itemsFor(view).values()].filter(item => visibleRecord(view,item,seriesId,key)).map(record => {
    const points = recordPixelPoints(view, record)
    const corners = record.roiCorners ? recordPixelPoints(view, record, record.roiCorners) : undefined
    const layer = view.frame.layers.find(item => item.descriptor.key === record.layer)!
    const geometry = view.frame.header.geometry
    // Recompute synchronously for the export snapshot, never export a pending worker result.
    const metrics = measureNumericSlice({ tool: record.tool, freeformMode:record.freeformMode, points, roiCorners: corners,
      spacing: geometry.spacing, width: geometry.width, height: geometry.height,
      channels: layer.descriptor.channels, values: layer.values, registeredCt: registeredCt(view, record) })
    if (options?.settlePendingRois) {
      const sample = frameSamples.get(view.frame.layers)?.get(record)
      if (sample?.jobId != null && sample.readers?.has(h.viewId)) settleCapturedRoi(sample.jobId, metrics)
    }
    let outline = record.tool === 'curve' ? openCurvePixelPath(points) : points
    if (corners && record.tool === 'rect') outline = [...corners, corners[0]]
    else if (corners && record.tool === 'ellipse') {
      const [a, b, c, d] = corners
      outline = Array.from({ length: 65 }, (_, i): Point2 => {
        const angle = i * Math.PI / 32
        return [(a[0] + c[0]) / 2 + (b[0] - a[0]) / 2 * Math.cos(angle) + (d[0] - a[0]) / 2 * Math.sin(angle),
          (a[1] + c[1]) / 2 + (b[1] - a[1]) / 2 * Math.cos(angle) + (d[1] - a[1]) / 2 * Math.sin(angle)]
      })
    } else if (record.tool === 'freeform') {
      const path = boundaryFor(view, record)
      if (!path) throw new Error('Cannot export an invalid freeform ROI boundary.')
      outline = [...path, path[0]]
    }
    const quantities = [...(metrics.quantities ?? [])]
    for (const group of statisticGroups(view, record.layer, metrics)) {
      for (const key of ['mean', 'min', 'max', 'sd'] as const) {
        const value = group.metrics[key]
        if (value != null) quantities.push({ name: group.prefix + key, unit: group.unit,
          value: key === 'sd' ? value * Math.abs(group.scale) : value * group.scale + group.offset })
      }
      if (group.metrics.count != null) quantities.push({ name: group.prefix + 'Sample count', value: group.metrics.count, unit: '1' })
    }
    return { measurementId: record.id, toolType: record.tool, layer: layer.descriptor.key,
      pixelPoints: outline, labelLines: labels(view,record,metrics), quantities }
  })
  const imported = (view.frame.header.metadata.presentationPolylines ?? []).map(path => ({
    ...path, toolType: 'polyline' as const, layer: 'image' as const, quantities: []
  }))
  return [...editable, ...imported]
}
export function applyNumericMeasurement(view: SliceViewport, payload: ViewOperationPayload, changed: () => void): boolean {
  if (payload.opType === 'reset' && (payload.subOpType === 'measurements' || payload.subOpType === 'all')) {
    cancelNumericMeasurementDraft(payload.viewId)
    const items = itemsFor(view), h = view.frame.header, key = measurementFrameKey(h)
    const retained = new Map([...items].filter(([, r]) => !matchesSource(r, h, key)))
    persist(view, retained, changed)
    discardPending(({record}) => items.get(record.id) === record && !retained.has(record.id))
    for (const id of items.keys()) if (!retained.has(id)) items.delete(id)
    // A whole reset still needs its display and server reset. Publish only the final state.
    if (payload.subOpType === 'all') return false
    changed(); return true
  }
  if (payload.opType !== 'measurement') return false
  activeDrafts.delete(payload.viewId)
  discardPending(job => job.viewId === payload.viewId && !job.sample, true)
  const generation = (generations.get(payload.viewId) ?? 0) + 1
  generations.set(payload.viewId, generation)
  const items = itemsFor(view)
  const existing = payload.measurementId ? items.get(payload.measurementId) : undefined
  const frameKey = measurementFrameKey(view.frame.header)
  if (existing && !matchesSource(existing, view.frame.header, frameKey)) return true
  if (payload.actionType === 'delete') {
    const next = new Map(items); next.delete(payload.measurementId ?? ''); persist(view, next, changed)
    if (existing) discardPending(job => job.record === existing)
    items.delete(payload.measurementId ?? ''); changed(); return true
  }
  if (!isMeasurementToolType(payload.subOpType) || !payload.points?.length) return true
  const geometry = view.frame.header.geometry, inverse = invertDisplay(displayMatrix(geometry, view.display.transform, view.width, view.height))
  const toPixel = (p: { x: number; y: number }): Point2 => project2(inverse, [p.x * view.width, p.y * view.height])
  const a = payload.points[0], b = payload.points.at(-1)!
  const roiCorners = ['rect', 'ellipse'].includes(payload.subOpType)
    ? (payload.points.length === 4 ? payload.points : [a, { x:b.x,y:a.y }, b, { x:a.x,y:b.y }]).map(toPixel)
    : undefined
  const points = roiCorners ? [roiCorners[0],roiCorners[2]] : payload.points.map(toPixel)
  const layer = view.frame.layers.at(-1)!
  const toStoredPoint = (p: Point2): Point3 => geometry.pixelToPatient ? project3(geometry.pixelToPatient, [p[0], p[1], 0]) : [p[0], p[1], 0]
  const record: Record = { id: payload.measurementId ?? randomUuid(), frameId: view.frame.header.frameId, frameKey,
    source: stackMeasurementSource(view.frame.header),
    volumeVersion: measurementVolumeVersion(view.frame.header),
    referencePose:view.frame.header.metadata.cprReference?.pose,
    scope: payload.scope ?? existing?.scope ?? 'image', seriesId: measurementSeriesKey(view.frame.header) ?? view.frame.header.metadata.seriesId ?? view.frame.header.dataVersion,
    frameOfReferenceUid: geometry.frameOfReferenceUid,
    tool: payload.subOpType, points: points.map(toStoredPoint), roiCorners: roiCorners?.map(toStoredPoint),
    ...(payload.subOpType === 'freeform' ? {freeformMode:existing ? existing.freeformMode ?? 'polygon' : payload.freeformMode ?? 'smooth'} as const : {}),
    patient: Boolean(geometry.pixelToPatient), layer: layer.descriptor.key }
  const committed = payload.actionType === 'end'
  const sample=committed ? beginSample(view,record) : undefined
  if (committed) {
    if (existing?.labelAnchor) {
      if (!labelPlane(view,existing,record.frameKey!)) throw new Error('Cannot transfer the label between these measurement planes.')
      if (existing.frameKey === record.frameKey) record.labelAnchor = existing.labelAnchor
      else {
        const [pixel] = recordPixelPoints(view,existing,[existing.labelAnchor])
        if (!isReachableLabelPixel([...pixel,0])) throw new Error('Label outside supported coordinates.')
        record.labelAnchor = toStoredPoint(pixel)
      }
    }
    if (record.tool === 'freeform' && !boundaryFor(view,record)) throw new Error('Invalid or overly complex freeform ROI boundary.')
    const next = new Map(items); next.set(record.id, record); persist(view, next, changed)
    items.set(record.id, record); records.set(payload.viewId, items)
    if (existing) discardPending(job => job.record === existing, true)
  }
  calculate({ tool: record.tool, freeformMode:record.freeformMode, points, roiCorners, spacing: geometry.spacing, width: geometry.width, height: geometry.height,
    channels: layer.descriptor.channels, values: layer.values, registeredCt: registeredCt(view, record) }, {viewId:payload.viewId,record,sample}, metrics => {
    if (sample) finishSample(sample,record,metrics)
    if (generations.get(payload.viewId) === generation && (!committed || records.get(payload.viewId)?.get(record.id) === record)) {
      const viewportKey=payload.viewportKey ?? 'single'
      if (!committed) activeDrafts.set(payload.viewId,{frameId:view.frame.header.frameId,viewportKey,record,metrics})
      const labelLines=labels(view,record,metrics)
      draftHandlers.forEach(handler => handler({viewId:payload.viewId,viewportKey,toolType:record.tool,labelLines}))
    }
  })
  if (sample) {
    sample.readers?.set(payload.viewId,changed)
    changed()
  }
  return true
}
