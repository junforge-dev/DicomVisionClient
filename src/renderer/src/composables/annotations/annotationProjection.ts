import { drawingPoint, drawingRect, visibleRaster } from '../../rendering/bitmapCoordinates'
import type { MeasurementDraftPoint } from '../../types/viewer'
import type { AnnotationProjectionFrame, AnnotationScreenPoint } from './annotationGeometry'

export function resolvePointerContainer(event: PointerEvent): HTMLElement | null {
  const target = event.target
  if (!(target instanceof Element)) {
    return null
  }

  return target.closest('.viewer-viewport')
}

interface AnnotationPointerProjection {
  sourcePoint: MeasurementDraftPoint
  screenPoint: AnnotationScreenPoint
  frame: AnnotationProjectionFrame
}

export function getAnnotationPointerProjection(event: PointerEvent): AnnotationPointerProjection | null {
  const container = resolvePointerContainer(event)
  if (!container) return null
  const surface = visibleRaster(container)
  if (!surface) return null
  const naturalWidth = surface instanceof HTMLCanvasElement ? surface.width : surface.naturalWidth
  const naturalHeight = surface instanceof HTMLCanvasElement ? surface.height : surface.naturalHeight
  const rect = drawingRect(surface)
  const sourcePoint = drawingPoint(event, surface, rect)
  if (!sourcePoint) return null

  const frame: AnnotationProjectionFrame = {
    left: rect.left,
    top: rect.top,
    width: rect.width,
    height: rect.height,
    naturalWidth: naturalWidth || rect.width,
    naturalHeight: naturalHeight || rect.height
  }
  const screenPoint = {
    x: event.clientX,
    y: event.clientY
  }

  return {
    sourcePoint,
    screenPoint,
    frame
  }
}
