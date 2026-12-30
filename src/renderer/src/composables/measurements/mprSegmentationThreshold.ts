import {
  normalizeMprSegmentationConfig, MPR_SEGMENTATION_DEPTH_LIMITS, MPR_SEGMENTATION_HU_LIMITS, type MprPlaneInfo, type MprThresholdRegion, type MprSegmentationConfig, type PetInfo, type ViewerTabItem
} from '../../types/viewer'

// The legacy server reports CT/HU for *empty* PET configurations. Source identity
// comes from the open series, never from a default or an imported region.
export function mprSegmentationSource(tab: ViewerTabItem | null | undefined, modality?: string): 'CT' | 'PT' | null {
  if (tab?.viewType !== 'MPR') return null
  const source = (modality || tab.seriesModality || '').trim().toUpperCase()
  if (source === 'PT' || source === 'PET' || (!source && tab.petInfo)) return 'PT'
  return source === 'CT' && !tab.petInfo ? 'CT' : null
}

export function withPetSegmentationContext(config: MprSegmentationConfig, petInfo?: PetInfo | null): MprSegmentationConfig {
  if (!petInfo || ['PT', 'PET'].includes(config.intensityContext?.modality?.trim().toUpperCase() ?? '')) {
    return config
  }
  return {
    ...config,
    intensityContext: {
      modality: 'PT',
      valueType: petInfo.petUnit || 'source',
      unit: petInfo.petUnit || petInfo.sourceUnit || 'source',
      label: petInfo.petUnitLabel || petInfo.sourceUnitLabel || 'PET',
      quantitative: petInfo.quantitative === true,
      warnings: petInfo.warnings ?? []
    }
  }
}

export function matchesThreshold(value: number, low: number, high?: number): boolean {
  return Number.isFinite(value) && value > low && (high === undefined || value <= high)
}

export function wireMprSegmentationConfig(config: MprSegmentationConfig) {
  const request = normalizeMprSegmentationConfig(config)
  // These fields are returned even for region-only clients. Echoing them when
  // the last region is deleted enables the legacy full-image colour overlay.
  delete request.lowerValue
  delete request.upperValue
  delete request.supportsUpperThreshold
  delete request.supportsDataVersionCheck
  return request
}

export function segmentationThreshold(region: MprThresholdRegion, pet: boolean) {
  const absolute = region.thresholdValue ?? region.thresholdHu
  const relativeMode: 'percentMax' | 'percentile' = pet || region.thresholdMode === 'percentMax' ? 'percentMax' : 'percentile'
  const percent = relativeMode === 'percentMax' ? region.thresholdPercentMax ?? 40 : region.thresholdPercentile ?? 80
  const relative = region.thresholdMode === relativeMode
  const mode: MprThresholdRegion['thresholdMode'] = pet
    ? (relative ? 'percentMax' : 'absolute')
    : (relative ? relativeMode : 'hu')
  return {
    mode,
    relativeMode,
    absolute,
    percent,
    relative,
    value: relative ? percent : absolute,
    min: relative || pet ? 0 : MPR_SEGMENTATION_HU_LIMITS.min,
    max: relative ? 100 : pet
      ? Math.max(1, region.stats?.valueMax ?? 0, absolute * 2)
      : region.upperThreshold === undefined ? MPR_SEGMENTATION_HU_LIMITS.max : Math.ceil(region.upperThreshold) - 1,
    step: relative ? 0.5 : pet ? 0.01 : 1
  }
}

export function thresholdEdit(
  mode: MprThresholdRegion['thresholdMode'],
  value: number
): Partial<MprThresholdRegion> {
  if (mode === 'percentMax' || mode === 'percentile') {
    // Server snapshots expose both aliases for one number. The mode selects the algorithm.
    return { thresholdMode: mode, thresholdPercentMax: value, thresholdPercentile: value }
  }
  // The server prefers thresholdValue on readback. A legacy HU-only edit would be ignored.
  return {
    thresholdMode: mode,
    thresholdValue: value,
    thresholdHu: value,
    componentMode: mode === 'absolute' ? 'hotspotConnected' : 'all'
  }
}

function dotVec3(left: [number, number, number], right: [number, number, number]): number {
  return left[0] * right[0] + left[1] * right[1] + left[2] * right[2]
}

function normalizeVec3(value: [number, number, number] | null | undefined): [number, number, number] | null {
  if (!value) {
    return null
  }
  const length = Math.hypot(value[0], value[1], value[2])
  if (!Number.isFinite(length) || length <= 1e-6) {
    return null
  }
  return [value[0] / length, value[1] / length, value[2] / length]
}

export function segmentationDepthMaximum(region: MprThresholdRegion, plane?: MprPlaneInfo | null): number {
  const normal = normalizeVec3(region.box.normalWorld)
  const bounds = plane?.volumeBoundsWorld
  if (!normal || !bounds || bounds.length !== 8) {
    return Math.max(MPR_SEGMENTATION_DEPTH_LIMITS.max, region.box.depthMm)
  }
  const centerProjection = dotVec3(region.box.centerWorld, normal)
  const projections = bounds.map((point) => dotVec3(point, normal)).filter(Number.isFinite)
  if (projections.length < 2) {
    return Math.max(MPR_SEGMENTATION_DEPTH_LIMITS.max, region.box.depthMm)
  }
  const minProjection = Math.min(...projections)
  const maxProjection = Math.max(...projections)
  const availableDepth = Math.max(0, Math.min(
    Math.abs(centerProjection - minProjection),
    Math.abs(maxProjection - centerProjection)
  ) * 2)
  if (!Number.isFinite(availableDepth) || availableDepth <= MPR_SEGMENTATION_DEPTH_LIMITS.min) {
    return MPR_SEGMENTATION_DEPTH_LIMITS.min
  }
  return Math.max(MPR_SEGMENTATION_DEPTH_LIMITS.min, Math.round(availableDepth * 10) / 10)
}
