import type { FolderSeriesItem } from '../../types/viewer'
import { resolveBackendAssetUrl } from '../../services/apiBase'

export function getSeriesThumbnailSrc(series: FolderSeriesItem): string {
  const phasePreview = series.fourDPhases?.find((phase) => phase.imageSrc || phase.viewportImages?.['mpr-ax'])
  const src = resolveBackendAssetUrl(
    series.thumbnailSrc ||
      series.thumbnailUrl ||
      phasePreview?.imageSrc ||
      phasePreview?.viewportImages?.['mpr-ax'] ||
      ''
  )
  if (!series.sourceRevision || !/^https?:/i.test(src)) return src
  const url = new URL(src)
  url.searchParams.set('sourceRevision', series.sourceRevision)
  return url.toString()
}

export function getSeriesFallbackLabel(series: FolderSeriesItem, fallback = 'DCM'): string {
  const modality = String(series.modality || '').trim()
  if (modality) {
    return modality.slice(0, 3).toUpperCase()
  }
  return fallback
}
