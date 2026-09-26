import { drawSlice } from './renderer'
import { getSliceViewport } from './runtime'
import { numericExportMeasurements } from './measurements'
import { displayMatrix, invertDisplay, project2 } from './geometry'
import type { AnnotationOverlay } from '../../types/viewer'

export function captureNumericExport(viewId: string, format: string, annotations: AnnotationOverlay[] = []) {
  const view = getSliceViewport(viewId)
  if (!view) return undefined
  const header = view.frame.header
  if (view.requestedIndex != null && view.requestedIndex !== header.metadata.slice_info?.current) {
    throw new Error('Wait for the requested slice before exporting.')
  }
  const screenToPixel = invertDisplay(displayMatrix(header.geometry, view.display.transform, view.width, view.height))
  const snapshot = {
    protocol: 'slice-v1' as const, frameId: header.frameId, dataVersion: header.dataVersion,
    sliceIndex: header.metadata.mprPlane ? undefined : header.metadata.slice_info?.current,
    expectedMprRevision: header.metadata.mprRevision ?? undefined,
    width: view.width, height: view.height,
    measurements: numericExportMeasurements(view),
    annotations: annotations.map(item => ({ annotationId: item.annotationId, toolType: item.toolType,
      text: item.text, color: item.color, size: item.size,
      pixelPoints: item.points.map(point => project2(screenToPixel, [point.x * view.width, point.y * view.height])) })),
    display: structuredClone(view.display),
    screenToPixel
  }
  if (format === 'dicom-sr' || format === 'dicom-gsps') return snapshot
  // Snapshot synchronously so later display gestures cannot change the bitmap.
  const canvas = document.createElement('canvas')
  drawSlice(view.frame, structuredClone(view.display), canvas, view.width, view.height)
  return {
    ...snapshot,
    width: canvas.width,
    height: canvas.height,
    imagePng: canvas.toDataURL('image/png').split(',')[1]
  }
}
