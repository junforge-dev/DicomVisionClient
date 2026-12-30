import {
  MPR_SEGMENTATION_DEPTH_LIMITS,
  MPR_SEGMENTATION_MAX_THRESHOLD_REGIONS,
  MPR_SEGMENTATION_MAX_VOI_SPHERES,
  normalizeMprSegmentationConfig,
  supportsHuInterval,
  validUpperHu,
  normalizeMprThresholdRegion,
  normalizeMprVoiSphere,
  type MprSegmentationConfig,
  type MprThresholdRegion,
  type MprVoiSphere
} from '../../../types/viewer'

export const MPR_SEGMENTATION_SIDECAR_KIND = 'dicomvision.mpr-segmentation'
export const MPR_SEGMENTATION_SIDECAR_VERSION = 1
// v1 readers ignore unknown fields. A bounded selection would silently grow.
const HU_INTERVAL_VERSION = 2
export const MPR_SEGMENTATION_SIDECAR_EXTENSION = 'dvsseg.json'

export interface MprSegmentationSidecarSource {
  dataVersion?: string
  intensityUnit?: string
  seriesId?: string | null
  seriesLabel?: string | null
  viewType: 'MPR'
}

export interface MprSegmentationSidecar {
  kind: typeof MPR_SEGMENTATION_SIDECAR_KIND
  version: typeof MPR_SEGMENTATION_SIDECAR_VERSION | typeof HU_INTERVAL_VERSION
  createdAt: string
  appVersion?: string | null
  source: MprSegmentationSidecarSource
  items: {
    thresholdRegions: MprThresholdRegion[]
    voiSpheres: MprVoiSphere[]
  }
}

export interface BuildMprSegmentationSidecarParams {
  appVersion?: string | null
  config: MprSegmentationConfig
  createdAt?: Date
  selectedThresholdRegionIds?: Iterable<string>
  selectedVoiSphereIds?: Iterable<string>
  source?: Partial<MprSegmentationSidecarSource> | null
}

export interface ParsedMprSegmentationSidecarItems {
  source?: MprSegmentationSidecarSource
  thresholdRegions: MprThresholdRegion[]
  voiSpheres: MprVoiSphere[]
}

export interface MergedMprSegmentationSidecar {
  config: MprSegmentationConfig
  importedThresholdRegionIds: string[]
  importedVoiSphereIds: string[]
  skippedThresholdRegionCount: number
  skippedVoiSphereCount: number
}

export interface MergeMprSegmentationSidecarItemsOptions {
  maxThresholdRegions?: number
  maxVoiSpheres?: number
}

function cloneVec3(value: [number, number, number]): [number, number, number] {
  return [value[0], value[1], value[2]]
}

function stripThresholdRegionStats(region: MprThresholdRegion): MprThresholdRegion {
  return {
    id: region.id,
    enabled: region.enabled,
    label: region.label,
    thresholdHu: region.thresholdMode === 'absolute' ? region.thresholdValue ?? region.thresholdHu : region.thresholdHu,
    ...(region.upperThreshold !== undefined && { upperThreshold: region.upperThreshold }),
    ...(region.thresholdValue != null && { thresholdValue: region.thresholdValue }),
    ...(region.thresholdPercentMax != null && { thresholdPercentMax: region.thresholdPercentMax }),
    componentMode: region.componentMode,
    thresholdMode: region.thresholdMode,
    thresholdPercentile: region.thresholdPercentile,
    color: region.color,
    box: {
      centerWorld: cloneVec3(region.box.centerWorld),
      rowWorld: cloneVec3(region.box.rowWorld),
      colWorld: cloneVec3(region.box.colWorld),
      normalWorld: cloneVec3(region.box.normalWorld),
      widthMm: region.box.widthMm,
      heightMm: region.box.heightMm,
      depthMm: region.box.depthMm,
      sourceViewport: region.box.sourceViewport
    }
  }
}

function stripVoiSphereStats(sphere: MprVoiSphere): MprVoiSphere {
  return {
    id: sphere.id,
    enabled: sphere.enabled,
    label: sphere.label,
    centerWorld: cloneVec3(sphere.centerWorld),
    radiusMm: sphere.radiusMm,
    color: sphere.color
  }
}

function normalizeSelectedIds(ids: Iterable<string> | undefined): Set<string> | null {
  if (!ids) {
    return null
  }
  return new Set(Array.from(ids).filter((id) => id.trim().length > 0))
}

function compactOptionalText(value: string | null | undefined): string | null {
  const normalized = value?.trim() ?? ''
  return normalized || null
}

export function buildMprSegmentationSidecar(params: BuildMprSegmentationSidecarParams): MprSegmentationSidecar {
  if (params.config.thresholdRegions.some(r => !validBoxDirections(r.box))) throw new SegmentationSourceError()
  if (params.config.thresholdRegions.some(r => r.upperThreshold !== undefined && !validUpperHu(r))) {
    throw new SegmentationSourceError()
  }
  const config = normalizeMprSegmentationConfig(params.config)
  const selectedThresholdIds = normalizeSelectedIds(params.selectedThresholdRegionIds)
  const selectedVoiIds = normalizeSelectedIds(params.selectedVoiSphereIds)
  const thresholdRegions = config.thresholdRegions
    .filter((region) => !selectedThresholdIds || selectedThresholdIds.has(region.id))
    .map(stripThresholdRegionStats)
  const bounded = thresholdRegions.some(region => region.upperThreshold !== undefined)
  if (bounded && (!supportsHuInterval(config) || !readSource(params.source)?.dataVersion)) throw new SegmentationSourceError()
  const absolute = thresholdRegions.some(region => region.thresholdMode === 'absolute' || region.thresholdMode === 'hu')
  // Export the computation's unit code only, without labels, warning text or scan metadata.
  const unit = config.intensityContext?.unit
  if (absolute && unit != null && !isUnitCode(unit)) throw new SegmentationSourceError()
  return {
    kind: MPR_SEGMENTATION_SIDECAR_KIND,
    version: bounded ? HU_INTERVAL_VERSION : MPR_SEGMENTATION_SIDECAR_VERSION,
    createdAt: (params.createdAt ?? new Date()).toISOString(),
    appVersion: compactOptionalText(params.appVersion),
    source: {
      ...(params.source?.dataVersion !== undefined && { dataVersion: params.source.dataVersion }),
      ...(absolute && unit && { intensityUnit: unit }),
      seriesId: compactOptionalText(params.source?.seriesId),
      seriesLabel: compactOptionalText(params.source?.seriesLabel),
      viewType: 'MPR'
    },
    items: {
      thresholdRegions,
      voiSpheres: config.voiSpheres
        .filter((sphere) => !selectedVoiIds || selectedVoiIds.has(sphere.id))
        .map(stripVoiSphereStats)
    }
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

export class SegmentationSourceError extends Error {}

function isUnitCode(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z][A-Za-z0-9]{0,31}$/.test(value)
}

function readSource(value: unknown): MprSegmentationSidecarSource | undefined {
  // Preserve missing legacy evidence. Invalid evidence cannot be downgraded into that path.
  if (value === undefined) return undefined
  if (!isRecord(value) || ('viewType' in value && value.viewType !== 'MPR') ||
      (value.seriesId != null && typeof value.seriesId !== 'string')) throw new SegmentationSourceError()
  const source: MprSegmentationSidecarSource = { viewType: 'MPR', seriesId: compactOptionalText(value.seriesId) }
  if ('intensityUnit' in value) {
    if (!isUnitCode(value.intensityUnit)) throw new SegmentationSourceError()
    source.intensityUnit = value.intensityUnit
  }
  if ('dataVersion' in value) {
    if (typeof value.dataVersion !== 'string' || !/^volume::[0-9a-f]{64}$/.test(value.dataVersion)) {
      throw new SegmentationSourceError()
    }
    source.dataVersion = value.dataVersion
  }
  return source
}

function isVector(value: unknown): value is [number, number, number] {
  return Array.isArray(value) && value.length === 3 && value.every(Number.isFinite)
}

function validBoxDirections(box: object | null | undefined): boolean {
  if (!box || !('rowWorld' in box) || !('colWorld' in box) || !('normalWorld' in box)) return false
  const axes = [box.rowWorld, box.colWorld, box.normalWorld]
  if (!axes.every(isVector)) return false
  const lengths = axes.map(axis => Math.hypot(...axis))
  if (lengths.some(len => !Number.isFinite(len) || len <= 1e-6)) return false
  // Degenerate or skewed directions do not define the rectangular box
  // used for voxel counts. The sign of each direction is unrestricted.
  const [row, col, normal] = axes.map((axis, i) => axis.map(v => v / lengths[i]))
  const orthogonal = (a: number[], b: number[]) =>
    Math.abs(a[0] * b[0] + a[1] * b[1] + a[2] * b[2]) <= 1e-4
  return orthogonal(row, col) && orthogonal(col, normal) && orthogonal(normal, row)
}

function inRange(value: unknown, min: number, max: number): boolean {
  return typeof value === 'number' && value >= min && value <= max
}

// UI defaults are useful for a new region, but must never silently repair a file
// with a missing coordinate or change a saved measurement into a different one.
function readRegion(value: unknown): MprThresholdRegion {
  if (!isRecord(value) || !isRecord(value.box)) throw new Error('Invalid threshold region.')
  const box = value.box
  if (!isVector(box.centerWorld) || !validBoxDirections(box)
      || !inRange(box.widthMm, 0.1, 10000) || !inRange(box.heightMm, 0.1, 10000)
      || !inRange(box.depthMm, MPR_SEGMENTATION_DEPTH_LIMITS.min, MPR_SEGMENTATION_DEPTH_LIMITS.max)
      || (typeof box.sourceViewport !== 'string' || !['mpr-ax', 'mpr-sag', 'mpr-cor'].includes(box.sourceViewport))) {
    throw new Error('Invalid threshold region geometry.')
  }
  const mode = value.thresholdMode ?? 'hu'
  if (typeof mode !== 'string' || !['hu', 'absolute', 'percentile', 'percentMax'].includes(mode)
      || (value.componentMode !== undefined && value.componentMode !== 'all' && value.componentMode !== 'hotspotConnected')
      || (mode === 'percentMax' && !inRange(value.thresholdPercentMax, 0, 100))
      || (mode === 'percentile' && !inRange(value.thresholdPercentile, 0, 100))
      || ((mode === 'hu' || mode === 'absolute') && !Number.isFinite(value.thresholdValue ?? value.thresholdHu))) {
    throw new Error('Invalid threshold parameters.')
  }
  const normalized = normalizeMprThresholdRegion(value)
  if (!normalized) throw new Error('Invalid threshold region.')
  return stripThresholdRegionStats(normalized)
}

function readSphere(value: unknown, index: number): MprVoiSphere {
  if (!isRecord(value) || !isVector(value.centerWorld) || !inRange(value.radiusMm, 0.1, 10000)) {
    throw new Error('Invalid sphere geometry.')
  }
  const normalized = normalizeMprVoiSphere(value, null, index + 1)
  if (!normalized) throw new Error('Invalid sphere.')
  return stripVoiSphereStats(normalized)
}

export function parseMprSegmentationSidecarPayload(
  payload: unknown, target?: { pet: boolean }
): ParsedMprSegmentationSidecarItems {
  if (!isRecord(payload)) {
    throw new Error('Invalid segmentation file.')
  }
  if (payload.kind !== MPR_SEGMENTATION_SIDECAR_KIND) {
    throw new Error('Unsupported segmentation file type.')
  }
  if (payload.version !== MPR_SEGMENTATION_SIDECAR_VERSION && payload.version !== HU_INTERVAL_VERSION) {
    throw new Error('Unsupported segmentation file version.')
  }
  if (!isRecord(payload.items)) {
    throw new Error('Segmentation file has no items.')
  }

  const { thresholdRegions: regions = [], voiSpheres: spheres = [] } = payload.items
  if (!Array.isArray(regions) || !Array.isArray(spheres)) throw new Error('Invalid segmentation items.')
  const source = readSource(payload.source)
  const bounded = regions.some(region => isRecord(region) && region.upperThreshold !== undefined)
  if (bounded !== (payload.version === HU_INTERVAL_VERSION) ||
      (bounded && (target?.pet || source?.intensityUnit !== 'HU' || !source.dataVersion))) throw new SegmentationSourceError()
  // Check before normalisation, which can backfill a missing thresholdValue from a CT alias.
  const thresholdRegions = regions.map(region => {
    if (!target?.pet) return readRegion(region)
    if (!isRecord(region)) throw new SegmentationSourceError()
    // PET used percentile as an older spelling of percentMax. CT supports
    // both algorithms, so this conversion must remain specific to PET.
    if (region.thresholdMode === 'percentile') {
      return readRegion({ ...region, thresholdMode: 'percentMax', thresholdPercentMax: region.thresholdPercentile })
    }
    if (region.thresholdMode !== 'percentMax' &&
        (region.thresholdMode !== 'absolute' || !Number.isFinite(region.thresholdValue))) throw new SegmentationSourceError()
    return readRegion(region)
  })
  const voiSpheres = spheres.map(readSphere)

  if (thresholdRegions.length === 0 && voiSpheres.length === 0) {
    throw new Error('Segmentation file has no valid items.')
  }

  return { thresholdRegions, voiSpheres, source }
}

export function parseMprSegmentationSidecarText(text: string, target?: { pet: boolean }): ParsedMprSegmentationSidecarItems {
  let payload: unknown
  try {
    payload = JSON.parse(text)
  } catch {
    throw new Error('Segmentation file is not valid JSON.')
  }
  return parseMprSegmentationSidecarPayload(payload, target)
}

function createUniqueId(id: string, usedIds: Set<string>): string {
  const baseId = id.trim() || 'item'
  if (!usedIds.has(baseId)) {
    usedIds.add(baseId)
    return baseId
  }

  let suffix = 2
  while (usedIds.has(`${baseId}-${suffix}`)) {
    suffix += 1
  }
  const uniqueId = `${baseId}-${suffix}`
  usedIds.add(uniqueId)
  return uniqueId
}

export function mergeMprSegmentationSidecarItems(
  currentConfig: MprSegmentationConfig,
  importedItems: ParsedMprSegmentationSidecarItems,
  options: MergeMprSegmentationSidecarItemsOptions = {}
): MergedMprSegmentationSidecar {
  const current = normalizeMprSegmentationConfig(currentConfig)
  if (importedItems.thresholdRegions.some(r => r.upperThreshold !== undefined) &&
      (!supportsHuInterval(current) || importedItems.source?.intensityUnit !== 'HU' || !importedItems.source.dataVersion)) {
    throw new SegmentationSourceError()
  }
  const maxThresholdRegions = Math.max(0, Math.floor(options.maxThresholdRegions ?? MPR_SEGMENTATION_MAX_THRESHOLD_REGIONS))
  const maxVoiSpheres = Math.max(0, Math.floor(options.maxVoiSpheres ?? MPR_SEGMENTATION_MAX_VOI_SPHERES))
  const remainingThresholdRegionSlots = Math.max(0, maxThresholdRegions - current.thresholdRegions.length)
  const remainingVoiSphereSlots = Math.max(0, maxVoiSpheres - current.voiSpheres.length)
  const usedRegionIds = new Set(current.thresholdRegions.map((region) => region.id))
  const usedVoiIds = new Set(current.voiSpheres.map((sphere) => sphere.id))
  const importedThresholdRegionIds: string[] = []
  const importedVoiSphereIds: string[] = []

  const thresholdRegionCandidates = importedItems.thresholdRegions.slice(0, remainingThresholdRegionSlots)
  const voiSphereCandidates = importedItems.voiSpheres.slice(0, remainingVoiSphereSlots)
  const skippedThresholdRegionCount = Math.max(0, importedItems.thresholdRegions.length - thresholdRegionCandidates.length)
  const skippedVoiSphereCount = Math.max(0, importedItems.voiSpheres.length - voiSphereCandidates.length)

  const thresholdRegions = thresholdRegionCandidates.map((region) => {
    const id = createUniqueId(region.id, usedRegionIds)
    importedThresholdRegionIds.push(id)
    return {
      ...stripThresholdRegionStats(region),
      id
    }
  })
  const voiSpheres = voiSphereCandidates.map((sphere) => {
    const id = createUniqueId(sphere.id, usedVoiIds)
    importedVoiSphereIds.push(id)
    return {
      ...stripVoiSphereStats(sphere),
      id
    }
  })

  const firstImportedRegionId = importedThresholdRegionIds[0] ?? null
  const firstImportedVoiId = firstImportedRegionId ? null : importedVoiSphereIds[0] ?? null
  const config = normalizeMprSegmentationConfig({
    ...current,
    enabled: true,
    clientRevision: current.clientRevision + 1,
    selectedRegionId: firstImportedRegionId,
    selectedVoi: firstImportedVoiId !== null,
    selectedVoiId: firstImportedVoiId,
    thresholdRegions: [...current.thresholdRegions, ...thresholdRegions],
    voiSpheres: [...current.voiSpheres, ...voiSpheres]
  })

  return {
    config,
    importedThresholdRegionIds,
    importedVoiSphereIds,
    skippedThresholdRegionCount,
    skippedVoiSphereCount
  }
}

function padTimestampPart(value: number): string {
  return String(value).padStart(2, '0')
}

export function buildMprSegmentationSidecarFileName(date = new Date()): string {
  const stamp = [
    date.getFullYear(),
    padTimestampPart(date.getMonth() + 1),
    padTimestampPart(date.getDate())
  ].join('') + '-' + [
    padTimestampPart(date.getHours()),
    padTimestampPart(date.getMinutes()),
    padTimestampPart(date.getSeconds())
  ].join('')
  return `dicomvision-mpr-segmentation-${stamp}.${MPR_SEGMENTATION_SIDECAR_EXTENSION}`
}
