import { api } from '../../../services/api'
import { pngExportLongEdge } from '../../../constants/pngExportSize'
import { asFileBlob } from '../../../platform/filePayload'
import { captureMeasurementCsv, captureNumericExport } from '../../../rendering/slice/export'
import { getPresentedExportFrame, getPresentedFrameIdentity, getPresentedNumericCorners, type PresentedPngGuides } from '../../../rendering/presentedExportFrame'
import type { ViewExportRequest } from '@shared/generated/backendApi'
import { captureExportDirectory, openExportLocation, saveFilePayload, type ExportedFileResult } from '../../../platform/exporting'
import { viewerRuntime } from '../../../platform/runtime'
import { useUiPreferences, type ExportPreference } from '../../ui/useUiPreferences'
import { filterMeasurementLabelLines } from '../../measurements/measurementLabelPreferences'
import { isEmptyCoordinateLine } from '../../ui/viewportCoordinates'
import type { AnnotationOverlay, CornerInfo, FusionPaneKey, MeasurementOverlay, MprViewportKey, ViewerTabItem } from '../../../types/viewer'
import { getViewerExportFileExtension, getViewerExportFormatLabel, supportsStructuredPane, type ViewerExportFormat } from './viewExportFormat'
import {
  COMPARE_STACK_TARGET_PANE_KEY,
  MPR_PRIMARY_VIEWPORT_KEY,
  isMprLikeViewType,
  resolveComparePaneKey,
  resolveFusionPaneKey,
  resolveMprViewportKey,
  resolveViewIdForTabViewport
} from '../views/viewerViewportTargets'

export { getViewerExportFileExtension, getViewerExportFormatLabel, type ViewerExportFormat } from './viewExportFormat'

export interface ViewerExportOverlays {
  annotations: AnnotationOverlay[]
  cornerInfo: CornerInfo | null
  measurements: MeasurementOverlay[]
}

function cloneCornerInfo(cornerInfo: CornerInfo | null): CornerInfo | null {
  if (!cornerInfo) {
    return null
  }

  // Invisible hover placeholders reserve layout space but are not displayed readings.
  const visible = (line: string) => !isEmptyCoordinateLine(line)
  return {
    topLeft: cornerInfo.topLeft.filter(visible),
    topRight: cornerInfo.topRight.filter(visible),
    bottomLeft: cornerInfo.bottomLeft.filter(visible),
    bottomRight: cornerInfo.bottomRight.filter(visible)
  }
}

// A numeric snapshot is sampled synchronously. Its visible ROI labels can still
// belong to a previous paint or be waiting for the measurement worker.
function confirmPngRoiLabels(
  overlays: MeasurementOverlay[],
  measurements: NonNullable<ReturnType<typeof captureNumericExport>>['measurements']
): void {
  if (!overlays.length) return
  const captured = new Map(measurements.map(item => [item.measurementId, item]))
  const options = useUiPreferences().roiStatOptions.value
  for (const { measurementId, toolType, labelLines } of overlays) {
    if (toolType !== 'rect' && toolType !== 'ellipse' && toolType !== 'freeform') continue
    const item = captured.get(measurementId)
    if (item?.toolType !== toolType) throw new Error('export-frame-unavailable')
    const expected = filterMeasurementLabelLines(toolType, item.labelLines, options)
    if (expected.length && !labelLines.length) throw new Error('export-roi-pending')
    if (expected.length !== labelLines.length || expected.some((line, i) => line !== labelLines[i])) {
      throw new Error('export-frame-unavailable')
    }
  }
}

function cloneMeasurements(measurements: MeasurementOverlay[], numericBitmap = false): MeasurementOverlay[] {
  return measurements.map((measurement) => ({
    measurementId: measurement.measurementId,
    toolType: measurement.toolType,
    // Projected numeric ROIs can extend beyond [0,1]. Their full source
    // contour already travels in the snapshot; the overlay selects its ID.
    points: (numericBitmap && measurement.toolType === 'polyline') ||
      (measurement.toolType === 'freeform' && (numericBitmap || measurement.outlinePoints != null)) ? [] :
      numericBitmap && (measurement.toolType === 'rect' || measurement.toolType === 'ellipse') && measurement.points.length === 4
      && measurement.points.some(p => p.x < 0 || p.y < 0 || p.x > 1 || p.y > 1)
      ? [] : measurement.points.map((point) => ({ x: point.x, y: point.y })),
    labelLines: [...measurement.labelLines]
  }))
}

function cloneAnnotations(annotations: AnnotationOverlay[]): AnnotationOverlay[] {
  return annotations.map((annotation) => ({
    annotationId: annotation.annotationId,
    toolType: annotation.toolType,
    points: annotation.points.map((point) => ({ x: point.x, y: point.y })),
    text: annotation.text,
    color: annotation.color,
    size: annotation.size
  }))
}

function resolveExportViewportKey(activeViewportKey: string): MprViewportKey {
  return resolveMprViewportKey(activeViewportKey)
}

function getFusionExportPaneLabel(paneKey: FusionPaneKey): string {
  switch (paneKey) {
    case 'fusion-ct-ax':
      return 'ct-ax'
    case 'fusion-pet-ax':
      return 'pet-ax'
    case 'fusion-pet-cor-mip':
      return 'pet-cor-mip'
    case 'fusion-overlay-ax':
    default:
      return 'fusion-ax'
  }
}

export function buildExportFileStem(activeTab: ViewerTabItem, activeViewportKey: string): string {
  const activeLayoutSlot =
    activeTab.viewType === 'Layout'
      ? activeTab.layoutSlots?.find((slot) => slot.id === activeViewportKey) ?? activeTab.layoutSlots?.find((slot) => Boolean(slot.viewId))
      : null
  const safeTitle = (activeLayoutSlot?.seriesTitle ?? activeTab.seriesTitle).replace(/[\\/:*?"<>|]+/g, '-').slice(0, 80) || 'dicom-view'
  if (activeTab.viewType === 'CompareStack') {
    const viewportLabel = resolveComparePaneKey(activeViewportKey) === COMPARE_STACK_TARGET_PANE_KEY ? 'b' : 'a'
    return `${safeTitle}-compare-${viewportLabel}`
  }
  if (activeTab.viewType === 'Layout') {
    const slotLabel = activeLayoutSlot?.id.replace(/[^a-zA-Z0-9_-]+/g, '-') || 'slot'
    return `${safeTitle}-layout-${slotLabel}`
  }
  if (activeTab.viewType === 'PETCTFusion') {
    return `${safeTitle}-${getFusionExportPaneLabel(resolveFusionPaneKey(activeViewportKey))}`
  }
  if (!isMprLikeViewType(activeTab.viewType)) {
    return `${safeTitle}-${activeTab.viewType.toLowerCase()}`
  }

  if (activeTab.viewType === 'MPR' && activeViewportKey === 'volume') return `${safeTitle}-mpr-volume`
  const viewportKey = resolveExportViewportKey(activeViewportKey)
  const viewportLabel =
    viewportKey === 'mpr-cor' ? 'cor' : viewportKey === 'mpr-sag' ? 'sag' : MPR_PRIMARY_VIEWPORT_KEY.replace('mpr-', '')
  return `${safeTitle}-mpr-${viewportLabel}`
}

export interface ViewExportParams {
  activeTab: ViewerTabItem | null
  activeViewportKey: string
  data?: Uint8Array | null
  exportFormat: ViewerExportFormat
  exportPreference: ExportPreference
  fileNameStem?: string | null
  overlays?: ViewerExportOverlays
  signal?: AbortSignal
}

export interface PreparedViewExport {
  pngBlob(): Blob
  save(fileNameStem?: string | null): Promise<ExportedFileResult | null>
}

function freezePngGuides(shown: PresentedPngGuides | undefined, selection: { directions: boolean; scale: boolean }, frameToken?: string) {
  const directions = selection.directions && shown?.directions?.length ? shown.directions.map(label => ({ ...label })) : undefined
  const scale = selection.scale && shown?.scale ? {
    label: { ...shown.scale.label }, marks: shown.scale.marks.map(mark => ({ ...mark }))
  } : undefined
  if (!directions && !scale) return undefined
  return { ...(frameToken && { frameToken }), ...(directions && { directions }), ...(scale && { scale }) }
}

async function captureExportBytes(viewId: string, params: ViewExportParams, pngLongEdge?: number): Promise<Uint8Array> {
  const { activeViewportKey, data, exportFormat, overlays, exportPreference, signal } = params
  if (exportFormat === 'measurement-csv') return captureMeasurementCsv(viewId)
  if (data) return Uint8Array.from(data)
  const captured = captureNumericExport(viewId, exportFormat)
  const bitmap = exportFormat === 'png' || exportFormat === 'dicom'
  const sendAnnotations = exportFormat === 'png' ? exportPreference.includePngAnnotations : exportPreference.includeDicomAnnotations
  const sendMeasurements = exportFormat === 'png' ? exportPreference.includePngMeasurements : exportPreference.includeDicomMeasurements
  // Suppress unselected content in the entire request, not just in the image overlay.
  const clientSnapshot = captured && {
    ...captured,
    ...(captured.annotations && exportFormat !== 'dicom-gsps' && { annotations: [] }),
    measurements: bitmap && !sendMeasurements ? [] : captured.measurements.map(item => ({
      ...item, pixelPoints: item.pixelPoints.map(([x, y]): [number, number] => [x, y]), labelLines: [...item.labelLines]
    }))
  }
  const structuredNumeric = clientSnapshot && (exportFormat === 'dicom-sr' || exportFormat === 'dicom-gsps')
  let selectedOverlays = overlays
  let exportFrameToken: string | undefined
  let cornerInfoFrameToken: string | undefined
  let pngGuides: ReturnType<typeof freezePngGuides>
  const guideSelection = { directions: exportPreference.includePngDirections !== false, scale: exportPreference.includePngScale !== false }
  if (clientSnapshot && exportFormat === 'png') {
    const shown = getPresentedNumericCorners(viewId, activeViewportKey, clientSnapshot.frameId, clientSnapshot.dataVersion, guideSelection)
    if (!shown) throw new Error('export-frame-unavailable')
    if (sendMeasurements) confirmPngRoiLabels(overlays?.measurements ?? [], clientSnapshot.measurements)
    pngGuides = freezePngGuides(shown.pngGuides, guideSelection)
    selectedOverlays = {
      annotations: overlays?.annotations ?? [], measurements: overlays?.measurements ?? [],
      cornerInfo: exportPreference.includePngCornerInfo ? shown.cornerInfo : null
    }
  }
  const stageKey = params.activeTab?.viewType === '3D' ? 'volume' : activeViewportKey
  let expectedFrameId: string | undefined
  if (exportFormat !== 'png') {
    const shown = getPresentedFrameIdentity(viewId, stageKey)
    if (!shown) throw new Error('export-frame-unavailable')
    if (clientSnapshot) {
      if (shown.mode !== 'numeric' || shown.frameId !== clientSnapshot.frameId || shown.dataVersion !== clientSnapshot.dataVersion) {
        throw new Error('export-frame-unavailable')
      }
    } else {
      if (shown.mode !== 'remote' || !shown.frameId) throw new Error('export-frame-unavailable')
      expectedFrameId = shown.frameId
    }
    if ((exportFormat === 'dicom-sr' || exportFormat === 'dicom-gsps') &&
        (!shown.supportsSourceGeometryExport || !params.activeTab ||
         !supportsStructuredPane(exportFormat, params.activeTab, activeViewportKey, shown.mode === 'numeric'))) {
      throw new Error('export-source-unverified')
    }
  }
  if (!clientSnapshot && exportFormat === 'png') {
    const shown = getPresentedExportFrame(viewId, stageKey, guideSelection)
    if (!shown?.exportFrameToken) throw new Error('export-frame-unavailable')
    exportFrameToken = shown.exportFrameToken
    pngGuides = freezePngGuides(shown.pngGuides, guideSelection, exportFrameToken)
    const cornerInfo = exportPreference.includePngCornerInfo ? shown.cornerInfo : null
    if (cornerInfo) {
      if (shown.cornerInfoFrameToken !== exportFrameToken) throw new Error('export-frame-unavailable')
      cornerInfoFrameToken = shown.cornerInfoFrameToken
    }
    selectedOverlays = {
      annotations: exportPreference.includePngAnnotations ? shown.annotations : [],
      cornerInfo,
      measurements: exportPreference.includePngMeasurements ? shown.measurements : []
    }
  }
  const response = await api.post<ArrayBuffer>('/view/export', {
    viewId,
    exportFormat,
    ...(pngLongEdge !== undefined && { pngLongEdge }),
    ...(pngGuides && { pngGuides }),
    clientSnapshot,
    ...(exportFrameToken && { exportFrameToken }),
    ...(expectedFrameId && { expectedFrameId }),
    overlayMode: exportFormat === 'dicom-sr' ? 'structured-report' : exportFormat === 'dicom-gsps' ? 'presentation-state' : 'burned-in',
    overlays: {
      annotations: structuredNumeric || exportFormat === 'dicom-sr' || (bitmap && !sendAnnotations) ? [] : cloneAnnotations(selectedOverlays?.annotations ?? []),
      cornerInfo: cloneCornerInfo(selectedOverlays?.cornerInfo ?? null),
      ...(cornerInfoFrameToken && { cornerInfoFrameToken }),
      measurements: structuredNumeric || (bitmap && !sendMeasurements) ? [] : cloneMeasurements(selectedOverlays?.measurements ?? [], Boolean(clientSnapshot))
    },
    preserveSourceDicom: true
  } satisfies ViewExportRequest, { responseType: 'arraybuffer', ...(signal && { signal }) })
  if (expectedFrameId && response.headers?.['x-dicomvision-export-frame-id'] !== expectedFrameId) {
    throw new Error('export-frame-unconfirmed')
  }
  if (pngGuides && String(response.headers?.['x-dicomvision-png-guides']) !== '1') {
    throw new Error('The server did not confirm PNG guides. Update the server or disable directions and scale for export.')
  }
  return new Uint8Array(response.data)
}

// Older servers may ignore unknown request fields. Never present a native-size
// response as a successful sized export; checking IHDR avoids a second decode.
function matchesPngLongEdge(bytes: Uint8Array, edge: number): boolean {
  if (bytes.length < 33) return false
  const header = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  if (header.getUint32(0) !== 0x89504e47 || header.getUint32(4) !== 0x0d0a1a0a ||
      header.getUint32(8) !== 13 || header.getUint32(12) !== 0x49484452) return false
  const width = header.getUint32(16), height = header.getUint32(20)
  return width > 0 && height > 0 && Math.max(width, height) === edge
}

/** Bind the destination and capture the frame before yielding to UI. */
export async function prepareCurrentView(params: ViewExportParams): Promise<PreparedViewExport | null> {
  const { activeTab, activeViewportKey, exportFormat, fileNameStem, signal } = params
  if (!activeTab || activeTab.viewType === 'Tag' || signal?.aborted) return null
  if (activeTab.viewType === '4D' && activeViewportKey === 'volume') return null
  const viewId = resolveViewIdForTabViewport(activeTab, activeViewportKey)
  if (!viewId) return null
  const exportPreference = { ...params.exportPreference }
  const edge = exportFormat === 'png' ? pngExportLongEdge(exportPreference.pngSizePreset, exportPreference.pngCustomLongEdge) : undefined
  const isCsv = exportFormat === 'measurement-csv'
  const stem = fileNameStem?.trim() || (isCsv ? 'slice-measurements' : buildExportFileStem(activeTab, activeViewportKey))
  const extension = getViewerExportFileExtension(exportFormat)
  const mimeType = isCsv ? 'text/csv;charset=utf-8' : exportFormat === 'png' ? 'image/png' : 'application/dicom'
  const [directory, bytes] = await Promise.all([
    captureExportDirectory(exportPreference),
    captureExportBytes(viewId, params, edge)
  ])
  if (signal?.aborted) return null
  if (edge !== undefined && !matchesPngLongEdge(bytes, edge)) {
    throw new Error('The image does not match the requested PNG size. Update the server or select Current size.')
  }
  let payload: Uint8Array | Blob = bytes
  return {
    pngBlob() {
      if (exportFormat !== 'png') throw new Error('Only a PNG export can be previewed.')
      payload = asFileBlob(payload, mimeType)
      return payload
    },
    async save(customStem) {
      if (signal?.aborted) return null
      const saved = await saveFilePayload({
        data: payload, directory, preference: exportPreference, fileName: `${customStem?.trim() || stem}.${extension}`, mimeType,
        ...(signal && { signal })
      })
      if (exportFormat === 'png' && exportPreference.revealPngAfterSave === true && viewerRuntime.platform === 'desktop'
          && !signal?.aborted && saved.mode === 'filesystem' && saved.filePath) {
        const opened = await openExportLocation({ filePath: saved.filePath, directoryPath: saved.directoryPath }).catch(() => false)
        if (!opened) return { ...saved, revealFailed: true }
      }
      return saved
    }
  }
}

export async function exportCurrentView(params: ViewExportParams): Promise<ExportedFileResult | null> {
  const prepared = await prepareCurrentView(params)
  return prepared ? prepared.save() : null
}

export async function exportCurrentViewFromBackend(params: {
  activeTab: ViewerTabItem | null
  activeViewportKey: string
  exportFormat: ViewerExportFormat
  exportPreference: ExportPreference
  overlays?: ViewerExportOverlays
}): Promise<ExportedFileResult | null> {
  return exportCurrentView(params)
}
