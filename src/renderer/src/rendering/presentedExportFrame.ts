import type { SliceDisplay } from './slice/display'
import type { ExpectedFusionPetDisplay, ExpectedFusionRegistration } from '@shared/generated/backendApi'
import { shallowReactive, type InjectionKey } from 'vue'
import type { AnnotationOverlay, CornerInfo, MeasurementOverlay, MprViewportKey, StackWindowSource } from '../types/viewer'

type GuideLabel = { text: string; x: number; y: number; fontSize: number; color: string }
export type PresentedPngGuides = {
  directions?: GuideLabel[]
  scale?: { label: GuideLabel; marks: { x: number; y: number; width: number; height: number; color: string }[] }
}
export type PngGuideSelection = { directions: boolean; scale: boolean }
type NumericCorners = { cornerInfo: CornerInfo | null; pngGuides?: PresentedPngGuides }

export interface PresentedExportFrame {
  pngGuides?: PresentedPngGuides
  exportFrameToken: string
  cornerInfoFrameToken: string | null
  annotations: AnnotationOverlay[]
  measurements: MeasurementOverlay[]
  cornerInfo: CornerInfo | null
}

/** Overlay DTOs are JSON data, possibly containing nested Vue proxies. */
export function copyExportFrame(frame: PresentedExportFrame): PresentedExportFrame {
  return JSON.parse(JSON.stringify(frame)) as PresentedExportFrame
}

type OriginalImage = { index: number; total: number; sopInstanceUid: string }
type RegistrationEvidence = ExpectedFusionRegistration & {
  ctSeriesId: string
  petSeriesId: string
  canExport: boolean
  canSave: boolean
  canDerive: boolean
  canUseLocal: boolean
  sameReference: boolean
  sourceUnit?: string
  expected?: ExpectedFusionPetDisplay
  displayed?: ExpectedFusionPetDisplay
}

export function petDisplay(unit: unknown, min: unknown, max: unknown): ExpectedFusionPetDisplay | undefined {
  if (typeof unit !== 'string' || !unit.trim() || typeof min !== 'number' || typeof max !== 'number' ||
      !Number.isFinite(min) || !Number.isFinite(max) || max <= min) return
  return { petUnit: unit, petWindowMin: min, petWindowMax: max }
}

// Capture from the layer used by drawSlice. The server header keeps its unrounded, original PET values.
export function numericPetDisplay(display: SliceDisplay): ExpectedFusionPetDisplay | undefined {
  const layer = display.layers.pet
  if (display.fusion?.paneRole !== 'fusion-overlay-ax' || !layer) return
  return petDisplay(display.petUnit, layer.center - layer.width / 2, layer.center + layer.width / 2)
}

type TagEvidence = {
  registration?: RegistrationEvidence
  stackSource?: OriginalImage
  windowSource?: Pick<StackWindowSource, 'domain' | 'unit'>
  sourceDataVersions?: Record<string, string>
}

export function stackWindowCalibration(frame: {
  supportsWindowCheck?: boolean
  windowDomain?: string
  windowUnit?: 'HU'
}) {
  if (frame?.supportsWindowCheck !== true || typeof frame.windowDomain !== 'string' ||
      !/^(?:0|[1-9]\d*)$/.test(frame.windowDomain)) return undefined
  return { domain: frame.windowDomain, unit: frame.windowUnit === 'HU' ? frame.windowUnit : undefined }
}

/** Only retain source fields paired with the pixels that were painted. */
export function tagEvidence(metadata: unknown, numeric: boolean, painted?: ExpectedFusionPetDisplay): TagEvidence {
  const frame = metadata as {
    petInfo?: { seriesId?: string; sourceUnit?: string }
    supportsWindowCheck?: boolean
    windowDomain?: string
    windowUnit?: 'HU'
    fusionInfo?: {
      paneRole?: string
      ctSeriesId?: string
      petSeriesId?: string
      registration?: Partial<ExpectedFusionRegistration>
      supportsRegistrationCheck?: boolean
      supportsRegistrationSaveCheck?: boolean
      supportsRegistrationDisplayCheck?: boolean
      supportsRegistrationGeometryCheck?: boolean
      supportsLocalRegistrationDisplay?: boolean
      frameOfReferenceMatched?: boolean
      petUnit?: string
      petWindowMin?: number
      petWindowMax?: number
    }
    slice_info?: { current: number; total: number }
    sourceSopInstanceUid?: string
    sourceFrameNumber?: number
    mtfPlane?: { sliceIndex: number; sopInstanceUid: string }
    sourceDataVersions?: Record<string, string>
  }
  const result: TagEvidence = {}
  const windowSource = stackWindowCalibration(frame)
  if (windowSource) result.windowSource = windowSource
  if (frame?.sourceDataVersions) result.sourceDataVersions = { ...frame.sourceDataVersions }
  const info = frame?.fusionInfo
  if (info?.paneRole === 'fusion-overlay-ax' && info.ctSeriesId && info.petSeriesId && info.registration) {
    const { translateRowMm, translateColMm, rotationDegrees } = info.registration
    if (typeof translateRowMm === 'number' && typeof translateColMm === 'number' && typeof rotationDegrees === 'number' &&
        [translateRowMm, translateColMm, rotationDegrees].every(Number.isFinite)) {
      const expected = petDisplay(info.petUnit, info.petWindowMin, info.petWindowMax)
      result.registration = {
        ctSeriesId: info.ctSeriesId, petSeriesId: info.petSeriesId, translateRowMm, translateColMm, rotationDegrees,
        canExport: info.supportsRegistrationCheck === true && info.supportsRegistrationDisplayCheck === true,
        canSave: info.supportsRegistrationSaveCheck === true,
        canDerive: info.supportsRegistrationGeometryCheck === true,
        canUseLocal: info.supportsLocalRegistrationDisplay === true,
        sameReference: info.frameOfReferenceMatched === true,
        sourceUnit: frame.petInfo?.seriesId === info.petSeriesId && typeof frame.petInfo.sourceUnit === 'string'
          ? frame.petInfo.sourceUnit.trim() || undefined : undefined,
        expected,
        displayed: numeric ? painted && { ...painted } : expected
      }
    }
  }
  if (!frame?.slice_info) return result
  const { current: index, total } = frame.slice_info
  const uid = numeric ? frame.sourceSopInstanceUid : frame.mtfPlane?.sopInstanceUid
  if ((numeric ? frame.sourceFrameNumber === 1 : frame.mtfPlane?.sliceIndex === index) &&
      typeof uid === 'string' && uid.trim() && Number.isSafeInteger(index) && Number.isSafeInteger(total) &&
      index >= 0 && index < total) {
    result.stackSource = { index, total, sopInstanceUid: uid.trim() }
  }
  return result
}

export interface PresentedFrameIdentity extends TagEvidence {
  volumeClipToken?: string
  mode: 'numeric' | 'remote'
  frameId: string
  dataVersion: string
  supportsFrameCheck?: boolean
  supportsSourceGeometryExport?: boolean
}

export const DRAWING_WARNING: InjectionKey<(reason: 'upgrade' | 'changed') => void> = Symbol('drawing-warning')

type WindowCalibration = Pick<PresentedFrameIdentity, 'dataVersion' | 'windowSource'>

interface ExportPane {
  readRefreshingWindow?(): WindowCalibration | null
  readIdentity?(): PresentedFrameIdentity | null
  readDisplayedVolume?(): string | null
  probePoint?(clientX: number, clientY: number): { x: number; y: number } | null
  readPaintedStack?(seriesId: string): PresentedFrameIdentity | null
  // Undefined means a command without an active stroke, e.g. deleting a saved ROI.
  readDrawingOrigin?(): PresentedFrameIdentity | null | undefined
  matches(viewId: string, viewportKey: string): boolean
  read(selection?: PngGuideSelection): PresentedExportFrame | null
  readNumericCorners(frameId: string, dataVersion: string, selection?: PngGuideSelection): NumericCorners | null
}

const panes = shallowReactive(new Set<ExportPane>())

export function registerPresentedExportPane(pane: ExportPane): () => void {
  panes.add(pane)
  return () => { panes.delete(pane) }
}

function findPane(viewId: string, viewportKey: string): ExportPane | null {
  const matches = [...panes].filter(pane => pane.matches(viewId, viewportKey))
  return matches.length === 1 ? matches[0]! : null
}

export function getPresentedFrameIdentity(viewId: string, viewportKey: string): PresentedFrameIdentity | null {
  return findPane(viewId, viewportKey)?.readIdentity?.() ?? null
}

// Window changes need the same calibrated source image, not the same pixel transform.
// Never grant a frame ID for drawing, probing or exporting through this path.
export function getRefreshingWindowCalibration(viewId: string, viewportKey: string): WindowCalibration | null {
  return findPane(viewId, viewportKey)?.readRefreshingWindow?.() ?? null
}

export function getPresentedProbeFrame(viewId: string, viewportKey: string) {
  const frame = getPresentedFrameIdentity(viewId, viewportKey)
  return frame?.frameId && frame.dataVersion && (frame.mode === 'numeric' || frame.supportsFrameCheck) ? frame : null
}

export function getPresentedProbePoint(viewId: string, viewportKey: string, clientX: number, clientY: number) {
  const frame = getPresentedProbeFrame(viewId, viewportKey)
  if (!frame) return null
  const point = findPane(viewId, viewportKey)?.probePoint?.(clientX, clientY)
  return point && { ...point, frame }
}

// The numeric renderer may already have received the next layer. Bookmarks, unlike
// exports and drawing operations, can target the last painted layer of the same stack.
export function getPresentedStackIdentity(viewId: string, key: string, seriesId: string): PresentedFrameIdentity | null {
  const pane = findPane(viewId, key)
  return pane?.readPaintedStack ? pane.readPaintedStack(seriesId) : pane?.readIdentity?.() ?? null
}

export function getDrawingFrameIdentity(viewId: string, viewportKey: string): PresentedFrameIdentity | null {
  const pane = findPane(viewId, viewportKey)
  const current = pane?.readIdentity?.()
  if (!current) return null
  const start = pane?.readDrawingOrigin?.()
  if (start === undefined) return current
  return start && start.mode === current.mode && start.frameId === current.frameId &&
    start.dataVersion === current.dataVersion && start.supportsFrameCheck === current.supportsFrameCheck ? start : null
}

export function isVolumeDataVersion(value: unknown): value is string {
  return typeof value === 'string' && /^volume::[0-9a-f]{64}$/.test(value)
}

// One visible MPR plane is sufficient on a phone. Never combine conflicting planes.
export function getPresentedMprDataVersion(
  ids?: Partial<Record<MprViewportKey, string>>, purpose: 'confirmed' | 'choose-import' = 'confirmed'
): string | null {
  return volumeBinding(ids, purpose === 'choose-import')
}

// Retired frames can keep a pending input bound to its volume. This is
// never a source of frame identity, an export token or permission to write.
export function repaintVolumeBinding(ids: Partial<Record<MprViewportKey | 'single', string>>) {
  return volumeBinding(ids, true)
}

function volumeBinding(ids: Partial<Record<MprViewportKey | 'single', string>> | undefined, acceptRepaint: boolean) {
  let version: string | null = null
  for (const [key, viewId] of Object.entries(ids ?? {})) {
    if (!viewId) continue
    const pane = findPane(viewId, key)
    const current = pane?.readIdentity?.()?.dataVersion ??
      (acceptRepaint ? pane?.readDisplayedVolume?.() : null)
    if (current == null) continue
    if (!isVolumeDataVersion(current) || (version && version !== current)) return null
    version = current
  }
  return version
}

export function getPresentedNumericCorners(viewId: string, viewportKey: string, frameId: string, dataVersion: string, selection?: PngGuideSelection) {
  return findPane(viewId, viewportKey)?.readNumericCorners(frameId, dataVersion, selection) ?? null
}

export function getPresentedExportFrame(viewId: string, viewportKey: string, selection?: PngGuideSelection): PresentedExportFrame | null {
  const frame = findPane(viewId, viewportKey)?.read(selection)
  return frame ? copyExportFrame(frame) : null
}
