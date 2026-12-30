import { drawSlice } from './renderer'
import { getSliceViewport } from './runtime'
import { numericExportMeasurements } from './measurements'
import { measurementCsv, type CsvProjection } from './measurementCsv'
import type { SliceHeader } from './protocol'
import { mprProjectionFrame } from '../../types/viewer'
import { displayMatrix, invertDisplay } from './geometry'
import { numericExportAnnotations } from './annotations'

function confirmedView(viewId: string) {
  const view = getSliceViewport(viewId)
  if (!view) return undefined
  const header = view.frame.header
  if (view.requestedIndex != null && view.requestedIndex !== header.metadata.slice_info?.current) {
    throw new Error('Wait for the requested slice before exporting.')
  }
  return view
}

function csvProjection({ frameId, metadata }: SliceHeader): CsvProjection | undefined {
  // Use the loaded samples, never the current value of a pending slider.
  const reported = metadata.projection
  const invalid = 'Cannot confirm the projection of the current measurements.'
  if (metadata.fusionInfo?.paneRole === 'fusion-pet-cor-mip') {
    if (reported && (reported.algorithm !== 'maximum' || reported.thickness != null)) throw new Error(invalid)
    return { algorithm: 'maximum', thickness: null, reference: 'projection_plane' }
  }
  // The group can be enabled with a zero-thickness pane. Its sampling
  // metadata still names the group algorithm, but its pixels are a slice.
  const sample = reported?.thickness === 0 ? {algorithm: 'slice' as const, thickness: 0} : reported
  const pane = metadata.mprPlane?.viewport
  const config = metadata.mprMipConfig
  const fromPane = pane === 'mpr-ax' || pane === 'mpr-cor' || pane === 'mpr-sag'
    ? mprProjectionFrame(frameId, pane, config) : null
  if (config?.enabled && !fromPane) throw new Error(invalid)
  if (sample && fromPane && (sample.algorithm !== fromPane.algorithm ||
      (sample.thickness ?? 0) !== fromPane.thickness)) throw new Error(invalid)
  const projection = sample ?? fromPane
  if (!projection || (projection.algorithm === 'slice' && (projection.thickness ?? 0) === 0)) return
  const { algorithm, thickness } = projection
  if (algorithm === 'slice' || !['maximum', 'minimum', 'average', 'sum'].includes(algorithm) ||
      thickness == null || !Number.isInteger(thickness) || thickness <= 0 || thickness > 100) throw new Error(invalid)
  return { algorithm, thickness, reference: 'slab_center_plane' }
}

export function captureMeasurementCsv(viewId: string) {
  const view = confirmedView(viewId)
  if (!view) throw new Error('Measurement CSV requires a loaded numeric slice.')
  const {geometry,metadata} = view.frame.header
  const column = (i:number) => geometry.pixelToPatient?.slice(0,3).map(row=>row[i])
  const index = metadata.slice_info?.current
  return measurementCsv({view:metadata.viewType ?? '', slice:index == null ? null : index+1,
    projection:csvProjection(view.frame.header),
    sourceFrame:metadata.sourceSopInstanceUid ? metadata.sourceFrameNumber ?? null : null,
    origin:column(3) ?? null,columnStep:column(0),rowStep:column(1)},numericExportMeasurements(view))
}

export function captureNumericExport(viewId: string, format: string) {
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
    measurements: numericExportMeasurements(view, { settlePendingRois: format === 'png' }),
    annotations: format === 'dicom-gsps' ? [
      ...(header.metadata.presentationAnnotations ?? []),
      ...numericExportAnnotations(view)
    ] : [],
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
