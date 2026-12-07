import type { AirEdit } from './airPlacement'
import type { WaterEdit } from './waterCircle'
import type { QaWaterGeometryPayload } from '@shared/generated/backendApi'

export interface WaterGeometryEditor {
  viewId: string
  water: boolean
  uniformity: boolean
  noise: boolean
  settings?: QaWaterGeometryPayload
  hasEdits?: boolean
  apply: (settings?: QaWaterGeometryPayload) => void
}
import type {
  QaWaterAnalysis,
  QaWaterMetrics,
  QaWaterMetricKey
} from '../../types/viewer'

export async function analyzeWaterPhantomView(
  viewId: string,
  viewportKey: string,
  metrics: QaWaterMetricKey[],
  source: string,
  edit?: Pick<AirEdit, 'sourceSlice'> & Partial<Pick<AirEdit, 'placements'> & Pick<WaterEdit,'waterPlacements'>>,
  waterGeometry?: QaWaterGeometryPayload
): Promise<QaWaterAnalysis> {
  let sourceSlice = edit?.sourceSlice
  if (source.startsWith('slice:')) {
    const { getSliceViewport } = await import('../../rendering/slice/runtime')
    const viewport = getSliceViewport(viewId)
    const metadata = viewport?.frame.header.metadata
    const index = metadata?.slice_info?.current
    if (viewport?.source !== source || index == null || !metadata?.sourceSopInstanceUid || !metadata.seriesId) {
      throw new Error('The displayed QA slice is no longer available.')
    }
    sourceSlice = { index, seriesId: metadata.seriesId, sopInstanceUid: metadata.sourceSopInstanceUid }
    if (edit && (viewport.requestedIndex != null && viewport.requestedIndex !== index ||
        edit.sourceSlice.index !== index || edit.sourceSlice.seriesId !== sourceSlice.seriesId ||
        edit.sourceSlice.sopInstanceUid !== sourceSlice.sopInstanceUid)) throw new Error('Source changed')
  }
  const { postApi } = await import('../../services/typedApi')
  const layout = edit?.placements
  const single = layout?.length === 1 && layout[0].id === 'air' ? layout[0] : undefined
  const data = await postApi('AnalyzeQaWaterApiV1ViewQaWaterAnalyzePost', {
    viewId,
    waterGeometry,
    waterPlacements:edit?.waterPlacements,
    viewportKey,
    metrics,
    sourceSlice,
    airPlacement: single && {center:single.center,diameterMm:single.diameterMm},
    airPlacements: single ? undefined : layout
  })

  return {
    source,
    sample: data.sample,
    viewId: data.viewId,
    viewportKey: data.viewportKey,
    rois: data.rois ?? [],
    metrics: (data.metrics ?? {}) as QaWaterMetrics,
    status: data.status ?? 'ready',
    message: data.message ?? undefined
  }
}
