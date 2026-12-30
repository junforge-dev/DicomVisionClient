import type { MeasurementDraftPoint, MtfAnalysisMethod, ViewerTabItem } from '../../../types/viewer'
import type { MtfPlane } from '@shared/generated/backendApi'
import type { Affine2 } from '../../../rendering/slice/geometry'

export function mtfEdgeMatrix([a,b,c,d,e,f]: Affine2, columns: number, rows: number,
  width: number, height: number): MtfPlane['matrix'] {
  // Numeric textures address pixel centers; ROI coordinates are fractions of the outer edges.
  return [a*columns/width, b*columns/height, c*rows/width, d*rows/height,
    (e-(a+c)/2)/width, (f-(b+d)/2)/height]
}

// Old remote matrices use normalized pixel indices, with zero at the first
// sample center on both sides. MTF ROIs use the outside pixel edges.
// Use the decoded bitmap size here, never the CSS size or the current DPR.
export function bitmapMtfPlane(plane: MtfPlane, width: number, height: number): MtfPlane {
  if (plane.pixelOrigin === 'edge') return plane
  const [a, b, c, d, e, f] = plane.matrix
  return { ...plane, pixelOrigin: 'edge', matrix: [
    a, b, c, d,
    e + .5 * (1 / width - a / plane.width - c / plane.height),
    f + .5 * (1 / height - b / plane.width - d / plane.height)
  ] }
}

export function matchesMtfPlane(item: {sourceSopInstanceUid?: string; sliceIndex?: number | null}, plane?: MtfPlane | null) {
  return item.sourceSopInstanceUid ? item.sourceSopInstanceUid === plane?.sopInstanceUid && item.sliceIndex === plane.sliceIndex : !plane
}

export function buildMtfAnalysisRequest(payload: {
  viewId: string
  viewportKey: string
  points: MeasurementDraftPoint[]
  sourceSliceIndex: number
  plane?: MtfPlane | null
  analysisMethod?: MtfAnalysisMethod
  checkStability?: boolean
}) {
  const {plane} = payload
  const toPixel = (p: MeasurementDraftPoint): [number,number] => [p.x*plane!.width-.5,p.y*plane!.height-.5]
  return {
    viewId: payload.viewId,
    ...(payload.checkStability ? {checkStability:true} : {}),
    ...(payload.analysisMethod ? { analysisMethod: payload.analysisMethod } : {}),
    viewportKey: payload.viewportKey,
    // Old servers must reject a source-region request, never interpret it as screen coordinates.
    points: plane ? [] : payload.points,
    ...(plane ? {sourceRegion:{sopInstanceUid:plane.sopInstanceUid,
      pixelCorners:[toPixel(payload.points[0]),toPixel(payload.points[1])] as [[number,number],[number,number]]}} : {}),
    sourceSliceIndex: payload.sourceSliceIndex
  }
}

export function applyMtfAnalysisResultToTabs(
  tabs: ViewerTabItem[],
  tabKey: string,
  mtfId: string,
  updater: (tab: ViewerTabItem) => ViewerTabItem
): ViewerTabItem[] {
  return tabs.map((tab) => {
    if (tab.key !== tabKey || !tab.mtfState?.items.some((item) => item.mtfId === mtfId)) {
      return tab
    }
    return updater(tab)
  })
}
