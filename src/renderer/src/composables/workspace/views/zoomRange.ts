import type { ViewerTabItem } from '../../../types/viewer'
import { MONTAGE_ZOOM_MIN, MONTAGE_ZOOM_MAX } from './montageTransform'

function range(min: number, max: number, choices: number[]) {
  return { min, max, step: 0.01, ticks: choices.map((value) => ({ value, label: `${value}x` })) }
}

// The 2D and 3D bounds match the corresponding DicomVision server operations.
// A fitted small PET matrix can legitimately be above 10. The montage transform
// is local, with a separate range and a pan constraint of its own.
const slice = range(0.01, 64, [0.1, 1, 2, 5, 10, 20, 40, 64])
const volume = range(0.65, 2.35, [0.65, 1, 1.5, 2, 2.35])
const montage = range(MONTAGE_ZOOM_MIN, MONTAGE_ZOOM_MAX, [MONTAGE_ZOOM_MIN, 0.5, 1, 2, 5, MONTAGE_ZOOM_MAX])

export function fittedScale(value: number | null | undefined): number {
  return value != null && Number.isFinite(value) && value > 0 ? value : 1
}

export function zoomRange(type: ViewerTabItem['viewType'] | undefined, volumePane: boolean, fitZoom?: number | null) {
  if (type === 'Montage') return montage
  if (type === '3D' || volumePane) return volume
  const base = fittedScale(fitZoom)
  if (base === 1) return slice
  // Keep both physical limits reachable, including a small matrix that fits
  // at a large scale. Never offer a preset that would be silently clamped.
  const min = slice.min / base
  const max = slice.max / base
  const choices = max < 10 ? [.1, .25, .5, .75, 1, 1.5, 2, 4, 8] : slice.ticks.map(tick => tick.value)
  return range(min, max, choices.filter(value => value >= min && value <= max))
}

export function boundedZoom(limits: ReturnType<typeof zoomRange>, value: number): number {
  return Math.max(limits.min, Math.min(limits.max, value))
}
