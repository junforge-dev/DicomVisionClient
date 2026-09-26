import type { MeasurementDraftPayload, MeasurementOverlay, MeasurementToolType } from '../../types/viewer'
import type { ViewOperationPayload } from '../../services/socket'
import type { SliceViewport } from './runtime'
import { displayMatrix, invertDisplay, project2, project3, type Point2 } from './geometry'
import type { Point3 } from './protocol'
import { isMeasurementToolType } from '../../composables/measurements/measurementToolRules'
import { measureNumericSlice, measurementLabels, type NumericMeasurementInput, type NumericMeasurementMetrics } from './measurementMetrics'
import { measurementFrameKey, measurementSeriesKey, readMeasurementRecords, writeMeasurementRecords } from './measurementStorage'

interface Record {
  id: string
  frameId: string
  frameKey?: string
  points: Point3[]
  roiCorners?: Point3[]
  scope: 'image' | 'series'
  seriesId: string
  frameOfReferenceUid: string | null
  patient: boolean
  tool: MeasurementToolType
  metrics: NumericMeasurementMetrics
  layer: string
  metricsFrameId: string
}
const records = new Map<string, Map<string, Record>>()
const persistentRecords = new Map<string, Map<string, Record>>()
const unreadableStores = new Set<string>()
let storageError: (viewId: string, message: string) => void = () => {}
export function onMeasurementStorageError(handler: typeof storageError): void { storageError = handler }
function validRecord(value: unknown): value is Record {
  if (!value || typeof value !== 'object') return false
  const item = value as Record
  const points = (p: unknown): boolean => Array.isArray(p) && p.length > 0 && p.length <= 10000 &&
    p.every(point => Array.isArray(point) && point.length === 3 && point.every(Number.isFinite))
  return typeof item.id === 'string' && typeof item.frameKey === 'string' && typeof item.seriesId === 'string' &&
    typeof item.patient === 'boolean' && (item.scope === 'image' || item.scope === 'series') &&
    isMeasurementToolType(item.tool) && ['image', 'ct', 'pet'].includes(item.layer) && points(item.points) &&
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
      const saved = readMeasurementRecords(key)
      if (!saved.every(validRecord)) throw new Error('Invalid stored measurement geometry')
      saved.forEach(item => items!.set(item.id, { ...item, metrics: { labels: [] }, metricsFrameId: '' }))
    } catch {
      unreadableStores.add(key)
      storageError(id, 'Unable to restore local measurements. Existing stored data has not been removed.')
    }
    persistentRecords.set(key, items)
  }
  records.set(id, items)
  return items
}
function persist(view: SliceViewport, items: Map<string, Record>): void {
  const key = measurementSeriesKey(view.frame.header)
  if (!key) return
  if (unreadableStores.has(key)) throw new Error('Stored measurements could not be read; refusing to overwrite them.')
  // Store vectors only, never pixels, patient names or derived statistics.
  writeMeasurementRecords(key, [...items.values()].map(({ metrics: _metrics, metricsFrameId: _frame, ...record }) => record))
}
const draftHandlers = new Set<(payload: MeasurementDraftPayload) => void>()
const generations = new Map<string, number>()
let worker: Worker | undefined, nextJob = 0
const pending = new Map<number, (metrics: NumericMeasurementMetrics) => void>()
export function onLocalMeasurementDraft(handler: (payload: MeasurementDraftPayload) => void): void { draftHandlers.add(handler) }
export function offLocalMeasurementDraft(handler: (payload: MeasurementDraftPayload) => void): void { draftHandlers.delete(handler) }
export function clearNumericMeasurements(viewId?: string): void {
  if (viewId) { records.delete(viewId); generations.set(viewId, (generations.get(viewId) ?? 0) + 1); return }
  records.clear(); persistentRecords.clear(); unreadableStores.clear(); generations.clear(); pending.clear(); worker?.terminate(); worker = undefined
}
function calculate(input: NumericMeasurementInput, done: (metrics: NumericMeasurementMetrics) => void): void {
  if (!['rect', 'ellipse', 'freeform'].includes(input.tool) || typeof Worker === 'undefined') { done(measureNumericSlice(input)); return }
  worker ??= new Worker(new URL('./measurement.worker.ts', import.meta.url), { type: 'module' })
  worker.onmessage = (event: MessageEvent<{ id: number; metrics: NumericMeasurementMetrics }>) => {
    const callback = pending.get(event.data.id); pending.delete(event.data.id); callback?.(event.data.metrics)
  }
  const id = ++nextJob; pending.set(id, done); worker.postMessage({ id, input })
}
function labels(view: SliceViewport, record: Record): string[] {
  const layer = view.display.layers[record.layer]
  const descriptor = view.frame.layers.find(item => item.descriptor.key === record.layer)?.descriptor
  const unit = descriptor?.unit === 'source' ? view.frame.header.metadata.petInfo?.unitOptions?.find(item => item.unit === view.display.petUnit)?.label ?? '' : descriptor?.unit ?? ''
  return measurementLabels(record.metrics, layer?.scale ?? 1, layer?.offset ?? 0, unit)
}
function recordPixelPoints(view: SliceViewport, record: Record, points = record.points): Point2[] {
  return points.map(point => {
    const pixel = record.patient ? project3(view.frame.header.geometry.patientToPixel!, point) : point
    return [pixel[0], pixel[1]]
  })
}
function refreshSeriesMetrics(view: SliceViewport, record: Record, changed: () => void): void {
  const frameId = view.frame.header.frameId
  if (record.metricsFrameId === frameId) return
  record.metricsFrameId = frameId
  // A new plane needs its own samples; never label it with the previous plane's statistics.
  record.metrics = { labels: [] }
  const layer = view.frame.layers.find(item => item.descriptor.key === record.layer)
  if (!layer) return
  const geometry = view.frame.header.geometry
  calculate({ tool: record.tool, points: recordPixelPoints(view, record),
    roiCorners: record.roiCorners ? recordPixelPoints(view, record, record.roiCorners) : undefined,
    spacing: geometry.spacing, width: geometry.width, height: geometry.height,
    channels: layer.descriptor.channels, values: layer.values }, metrics => {
    if (records.get(view.frame.header.viewId)?.get(record.id) !== record || record.metricsFrameId !== frameId) return
    record.metrics = metrics
    queueMicrotask(changed)
  })
}
export function numericMeasurementOverlays(view: SliceViewport, changed: () => void = () => {}): MeasurementOverlay[] {
  const matrix = displayMatrix(view.frame.header.geometry, view.display.transform, view.width, view.height)
  const seriesId = measurementSeriesKey(view.frame.header) ?? view.frame.header.metadata.seriesId ?? view.frame.header.dataVersion
  return [...itemsFor(view).values()].filter(record =>
    record.seriesId === seriesId && (!record.patient || Boolean(view.frame.header.geometry.patientToPixel) &&
      record.frameOfReferenceUid === view.frame.header.geometry.frameOfReferenceUid) &&
    (record.scope === 'series' || (record.frameKey ? record.frameKey === measurementFrameKey(view.frame.header) : record.frameId === view.frame.header.frameId))
  ).map(record => {
    refreshSeriesMetrics(view, record, changed)
    return {
      measurementId: record.id, toolType: record.tool, scope: record.scope, sliceIndex: view.frame.header.metadata.slice_info?.current,
      labelLines: labels(view, record), points: recordPixelPoints(view, record).map(pixel => {
        const screen = project2(matrix, [pixel[0], pixel[1]])
        return { x: screen[0] / view.width, y: screen[1] / view.height }
      })
    }
  })
}

export function numericExportMeasurements(view: SliceViewport) {
  const visible = new Set(numericMeasurementOverlays(view).map(item => item.measurementId))
  return [...itemsFor(view).values()].filter(item => visible.has(item.id)).map(record => {
    const points = recordPixelPoints(view, record)
    const corners = record.roiCorners ? recordPixelPoints(view, record, record.roiCorners) : undefined
    const layer = view.frame.layers.find(item => item.descriptor.key === record.layer)!
    const geometry = view.frame.header.geometry
    // Recompute synchronously for the export snapshot, never export a pending worker result.
    const metrics = measureNumericSlice({ tool: record.tool, points, roiCorners: corners,
      spacing: geometry.spacing, width: geometry.width, height: geometry.height,
      channels: layer.descriptor.channels, values: layer.values })
    let outline = points
    if (corners && record.tool === 'rect') outline = [...corners, corners[0]]
    else if (corners && record.tool === 'ellipse') {
      const [a, b, c, d] = corners
      outline = Array.from({ length: 65 }, (_, i): Point2 => {
        const angle = i * Math.PI / 32
        return [(a[0] + c[0]) / 2 + (b[0] - a[0]) / 2 * Math.cos(angle) + (d[0] - a[0]) / 2 * Math.sin(angle),
          (a[1] + c[1]) / 2 + (b[1] - a[1]) / 2 * Math.cos(angle) + (d[1] - a[1]) / 2 * Math.sin(angle)]
      })
    } else if (record.tool === 'freeform' && points.length > 2) outline = [...points, points[0]]
    const quantities = [...(metrics.quantities ?? [])]
    const display = view.display.layers[record.layer]
    const unit = layer.descriptor.unit === 'source'
      ? view.frame.header.metadata.petInfo?.unitOptions?.find(item => item.unit === view.display.petUnit)?.label ?? ''
      : layer.descriptor.unit ?? ''
    for (const key of ['mean', 'min', 'max', 'sd'] as const) {
      const value = metrics[key]
      if (value != null) quantities.push({ name: key, unit,
        value: key === 'sd' ? value * Math.abs(display.scale) : value * display.scale + display.offset })
    }
    if (metrics.count != null) quantities.push({ name: 'Sample count', value: metrics.count, unit: '1' })
    return { measurementId: record.id, toolType: record.tool, layer: record.layer,
      pixelPoints: outline, labelLines: labels(view, { ...record, metrics }), quantities }
  })
}
export function applyNumericMeasurement(view: SliceViewport, payload: ViewOperationPayload, changed: () => void): boolean {
  if (payload.opType === 'reset' && payload.subOpType === 'measurements') {
    const items = itemsFor(view); persist(view, new Map()); items.clear(); changed(); return true
  }
  if (payload.opType !== 'measurement') return false
  const generation = (generations.get(payload.viewId) ?? 0) + 1
  generations.set(payload.viewId, generation)
  const items = itemsFor(view)
  if (payload.actionType === 'delete') {
    const next = new Map(items); next.delete(payload.measurementId ?? ''); persist(view, next)
    items.delete(payload.measurementId ?? ''); changed(); return true
  }
  if (!isMeasurementToolType(payload.subOpType) || !payload.points?.length) return true
  const geometry = view.frame.header.geometry, inverse = invertDisplay(displayMatrix(geometry, view.display.transform, view.width, view.height))
  const toPixel = (p: { x: number; y: number }): Point2 => project2(inverse, [p.x * view.width, p.y * view.height])
  const points = payload.points.map(toPixel)
  const a = payload.points[0], b = payload.points.at(-1)!
  const roiCorners = ['rect', 'ellipse'].includes(payload.subOpType) ? [a, { x: b.x, y: a.y }, b, { x: a.x, y: b.y }].map(toPixel) : undefined
  const layer = view.frame.layers.at(-1)!
  const toStoredPoint = (p: Point2): Point3 => geometry.pixelToPatient ? project3(geometry.pixelToPatient, [p[0], p[1], 0]) : [p[0], p[1], 0]
  const existing = payload.measurementId ? records.get(payload.viewId)?.get(payload.measurementId) : undefined
  const record: Record = { id: payload.measurementId ?? crypto.randomUUID(), frameId: view.frame.header.frameId, frameKey: measurementFrameKey(view.frame.header),
    scope: payload.scope ?? existing?.scope ?? 'image', seriesId: measurementSeriesKey(view.frame.header) ?? view.frame.header.metadata.seriesId ?? view.frame.header.dataVersion,
    frameOfReferenceUid: geometry.frameOfReferenceUid, metricsFrameId: view.frame.header.frameId,
    tool: payload.subOpType, points: points.map(toStoredPoint), roiCorners: roiCorners?.map(toStoredPoint),
    patient: Boolean(geometry.pixelToPatient), layer: layer.descriptor.key, metrics: { labels: [] } }
  const committed = payload.actionType === 'end'
  if (committed) {
    const next = new Map(items); next.set(record.id, record); persist(view, next)
    items.set(record.id, record); records.set(payload.viewId, items); changed()
  }
  calculate({ tool: record.tool, points, roiCorners, spacing: geometry.spacing, width: geometry.width, height: geometry.height,
    channels: layer.descriptor.channels, values: layer.values }, metrics => {
    const isCurrentDraft = generations.get(payload.viewId) === generation
    if (!isCurrentDraft && !committed) return
    if (committed && records.get(payload.viewId)?.get(record.id) !== record) return
    if (record.metricsFrameId !== view.frame.header.frameId) return
    record.metrics = metrics
    const labelLines = labels(view, record)
    if (isCurrentDraft) draftHandlers.forEach(handler => handler({ viewId: payload.viewId, viewportKey: payload.viewportKey ?? 'single', toolType: record.tool, labelLines }))
    if (committed) changed()
  })
  return true
}
