import type { ViewOperationPayload } from '../../services/socket'
import type { AnnotationOverlay } from '../../types/viewer'
import { displayMatrix, invertDisplay, project2, project3, registeredCtPlaneKey, type Point2 } from './geometry'
import type { Point3 } from './protocol'
import type { SliceViewport } from './runtime'

// A normalized point belongs to a particular canvas transform. Keep editable
// arrows in source pixels, in memory only, for the lifetime of this view.
interface Note extends Omit<AnnotationOverlay, 'points'> {
  plane: string
  pixels: Point2[]
  patientPoints?: Point3[]
}
const notes = new Map<string, Map<string, Note>>()

function registeredCt(view: SliceViewport, series: boolean) {
  const { header: h } = view.frame
  const m = h.metadata
  if (m.fusionInfo?.paneRole !== 'fusion-ct-ax' || !m.fusionSourceUids?.ct ||
      !m.fusionSourceUids.pet || !h.dataVersion) return null
  return registeredCtPlaneKey(h.geometry, series)
}

function planeKey(view: SliceViewport, scope?: AnnotationOverlay['scope']): string {
  const { header: h } = view.frame
  const m = h.metadata
  const ct = registeredCt(view, scope === 'series')
  if (ct) return JSON.stringify(['ct', h.dataVersion, m.studyInstanceUid, m.seriesInstanceUid,
    m.seriesId, m.viewType, m.fusionSourceUids, ct])
  if (scope === 'series') {
    // Reuse in-plane pixels only on parallel planes of this same sampling grid.
    // Keep the in-plane basis, but exclude translation along the acquisition.
    const g = h.geometry
    return JSON.stringify([h.dataVersion, m.studyInstanceUid, m.seriesInstanceUid, m.seriesId,
      m.viewType, m.fusionSourceUids, m.fusionInfo?.revision, g.frameOfReferenceUid, g.width, g.height,
      g.spacing, g.pixelToPatient?.slice(0, 3).map(row => row.slice(0, 2))])
  }
  return JSON.stringify([h.dataVersion, h.frameId, m.viewType, m.seriesId, m.sourceSopInstanceUid,
    m.sourceFrameNumber, m.sourceInstanceContentKey, m.slice_info?.current, m.fusionSourceUids, h.geometry])
}

export function hasNumericAnnotations(viewId: string): boolean {
  return Boolean(notes.get(viewId)?.size)
}

export function clearNumericAnnotations(viewId?: string): void {
  if (viewId == null) notes.clear()
  else notes.delete(viewId)
}

function currentNotes(view: SliceViewport): Note[] {
  const stored = notes.get(view.frame.header.viewId)
  if (!stored?.size) return []
  const plane = planeKey(view)
  let series: string | undefined
  const inverse = view.frame.header.geometry.patientToPixel
  return [...stored.values()]
    .filter(item => item.plane === (item.scope === 'series' ? (series ??= planeKey(view, 'series')) : plane))
    .map(({patientPoints, ...item}) => {
      if (!patientPoints || !inverse) return item
      return {...item, pixels: patientPoints.map((p): Point2 => {
        const [x, y] = project3(inverse, p)
        return [x, y]
      })}
    })
}

export function numericAnnotationOverlays(view: SliceViewport): AnnotationOverlay[] {
  const items = currentNotes(view)
  if (!items.length) return []
  const matrix = displayMatrix(view.frame.header.geometry, view.display.transform, view.width, view.height)
  return items.map(({ plane: _, pixels, ...item }) => ({
    ...item,
    points: pixels.map(p => {
      const [x, y] = project2(matrix, p)
      return { x: x / view.width, y: y / view.height }
    })
  }))
}

export function numericExportAnnotations(view: SliceViewport) {
  return currentNotes(view).map(({ annotationId, toolType, text, color, size, pixels }) => ({
    annotationId, toolType, text, color, size,
    pixelPoints: pixels.map(([x, y]): [number, number] => [x, y])
  }))
}

export function editNumericAnnotation(view: SliceViewport, op: ViewOperationPayload): boolean {
  const { header } = view.frame
  const index = header.metadata.slice_info?.current
  const id = op.annotationId
  if (!id || op.viewId !== header.viewId || view.drag) return false
  const items = notes.get(header.viewId) ?? new Map<string, Note>()
  const existing = items.get(id)
  const scope = existing?.scope ?? op.scope ?? 'image'
  const plane = planeKey(view, scope)
  if (existing && existing.plane !== plane) return false
  if ((!existing || scope !== 'series') && op.sliceIndex != null && index != null && op.sliceIndex !== index) return false
  if (op.actionType === 'delete') return items.delete(id)
  if (op.actionType !== 'end' || (op.toolType ?? op.subOpType) !== 'arrow' ||
      op.points?.length !== 2 || op.points.some(p => !Number.isFinite(p.x) || !Number.isFinite(p.y))) return false
  const matrix = invertDisplay(displayMatrix(header.geometry, view.display.transform, view.width, view.height))
  const pixels = op.points.map(p => project2(matrix, [p.x * view.width, p.y * view.height]))
  if (pixels.some(point => !point.every(Number.isFinite)) ||
      pixels[0][0] === pixels[1][0] && pixels[0][1] === pixels[1][1]) return false
  const size = op.size ?? existing?.size ?? 'md'
  if (size !== 'sm' && size !== 'md' && size !== 'lg') return false
  items.set(id, {
    patientPoints: registeredCt(view, scope === 'series')
      ? pixels.map(([x,y]) => project3(header.geometry.pixelToPatient!, [x, y, 0])) : undefined,
    annotationId: id, toolType: 'arrow', plane, pixels, color: op.color ?? existing?.color ?? '#ffd166',
    size, text: op.text ?? existing?.text ?? '', scope, sliceIndex: existing?.sliceIndex ?? index
  })
  notes.set(header.viewId, items)
  return true
}
