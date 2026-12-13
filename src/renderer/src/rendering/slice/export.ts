import { drawSlice } from './renderer'
import { getSliceViewport } from './runtime'
import { numericExportMeasurements } from './measurements'
import { measurementCsv } from './measurementCsv'
import { displayMatrix, invertDisplay, project2 } from './geometry'
import type { AnnotationOverlay } from '../../types/viewer'

function confirmedView(viewId: string) {
  const view = getSliceViewport(viewId)
  if (!view) return undefined
  const header = view.frame.header
  if (view.requestedIndex != null && view.requestedIndex !== header.metadata.slice_info?.current) {
    throw new Error('Wait for the requested slice before exporting.')
  }
  return view
}

export function captureMeasurementCsv(viewId: string) {
  const view = confirmedView(viewId)
  if (!view) throw new Error('Measurement CSV requires a loaded numeric slice.')
  const {geometry,metadata} = view.frame.header
  const column = (i:number) => geometry.pixelToPatient?.slice(0,3).map(row=>row[i])
  const index = metadata.slice_info?.current
  return measurementCsv({view:metadata.viewType ?? '', slice:index == null ? null : index+1,
    sourceFrame:metadata.sourceSopInstanceUid ? metadata.sourceFrameNumber ?? null : null,
    origin:column(3) ?? null,columnStep:column(0),rowStep:column(1)},numericExportMeasurements(view))
}

export function captureNumericExport(viewId: string, format: string, annotations: AnnotationOverlay[] = []) {
  const view = confirmedView(viewId)
  if (!view) return undefined
  const header = view.frame.header
  const screenToPixel = invertDisplay(displayMatrix(header.geometry, view.display.transform, view.width, view.height))
  const outputGeometry = (width: number, height: number) => {
    const sx = view.width / width, sy = view.height / height
    const [a, b, c, d, e, f] = screenToPixel
    return { width, height, screenToPixel: [a * sx, b * sx, c * sy, d * sy, e, f] satisfies [number, number, number, number, number, number] }
  }
  const display = structuredClone(view.display)
  const snapshot = {
    protocol: 'slice-v1' as const, frameId: header.frameId, dataVersion: header.dataVersion,
    sliceIndex: header.metadata.mprPlane ? undefined : header.metadata.slice_info?.current,
    expectedMprRevision: header.metadata.mprRevision ?? undefined,
    ...outputGeometry(Math.max(1, Math.round(view.width)), Math.max(1, Math.round(view.height))),
    measurements: numericExportMeasurements(view),
    annotations: [
      ...(header.metadata.presentationAnnotations ?? []),
      ...annotations.map(item => ({ annotationId: item.annotationId, toolType: item.toolType,
        text: item.text, color: item.color, size: item.size,
        pixelPoints: item.points.map((point): [number, number] => [...project2(screenToPixel, [point.x * view.width, point.y * view.height])]) })),
    ],
    display: { ...display, transform: { ...display.transform, pan: [...display.transform.pan] satisfies [number, number] } }
  }
  if (format === 'dicom-sr' || format === 'dicom-gsps') return snapshot
  // Snapshot synchronously so later display gestures cannot change the bitmap.
  const canvas = document.createElement('canvas')
  drawSlice(view.frame, structuredClone(view.display), canvas, view.width, view.height)
  return {
    ...snapshot,
    ...outputGeometry(canvas.width, canvas.height),
    imagePng: canvas.toDataURL('image/png').split(',')[1]
  }
}
