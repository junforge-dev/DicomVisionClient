import type { AnnotationOverlay, CornerInfo, MeasurementOverlay } from '../types/viewer'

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

interface ExportPane {
  matches(viewId: string, viewportKey: string): boolean
  read(selection?: PngGuideSelection): PresentedExportFrame | null
  readNumericCorners(frameId: string, dataVersion: string, selection?: PngGuideSelection): NumericCorners | null
}

const panes = new Set<ExportPane>()

export function registerPresentedExportPane(pane: ExportPane): () => void {
  panes.add(pane)
  return () => { panes.delete(pane) }
}

function findPane(viewId: string, viewportKey: string): ExportPane | null {
  const matches = [...panes].filter(pane => pane.matches(viewId, viewportKey))
  return matches.length === 1 ? matches[0]! : null
}

export function getPresentedNumericCorners(viewId: string, viewportKey: string, frameId: string, dataVersion: string, selection?: PngGuideSelection) {
  return findPane(viewId, viewportKey)?.readNumericCorners(frameId, dataVersion, selection) ?? null
}

export function getPresentedExportFrame(viewId: string, viewportKey: string, selection?: PngGuideSelection): PresentedExportFrame | null {
  const frame = findPane(viewId, viewportKey)?.read(selection)
  return frame ? copyExportFrame(frame) : null
}
