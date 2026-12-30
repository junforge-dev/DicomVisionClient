import type { FolderSeriesItem, FourDPhaseItem, FourDPhasesResponse } from '../../../types/viewer'
import { createDefaultFourDPhaseItems } from './viewerWorkspaceTabs'
import { getDistinctFourDPhaseSeriesIds } from './fourDPhaseMetadata'
import { countDistinctFourDPhaseSeriesIds, normalizeFourDPhaseItems } from './fourDPhaseState'
import { isFourDSourceConflict } from './seriesViewSupport'

export interface FourDPhasePlan {
  phaseCount: number
  phaseItems: FourDPhaseItem[]
  hasBackendManifest: boolean
}

function hasCanonicalMapping(phases: FourDPhaseItem[], existing: FourDPhaseItem[]): boolean {
  // Older servers sometimes return only labels. Preserve the more specific
  // series mapping only for a matching cycle with no new stable phase keys.
  const distinct = countDistinctFourDPhaseSeriesIds(phases)
  return phases.length > 0 && (distinct > 1 ||
    phases.some(phase => phase.stablePhaseKey) ||
    existing.length !== phases.length ||
    countDistinctFourDPhaseSeriesIds(existing) <= distinct)
}

export function normalizeFourDManifestResponse(
  value: Partial<FourDPhasesResponse> | null | undefined,
  fallbackSeriesId: string
): FourDPhasesResponse | null {
  if (!value) {
    return null
  }

  const normalizedPhases = normalizeFourDPhaseItems(value.fourDPhases)
  return {
    seriesId: value.seriesId || fallbackSeriesId,
    isFourDSeries: value.isFourDSeries ?? (value.fourDPhaseCount ?? normalizedPhases.length) > 1,
    fourDPhaseCount: Math.max(0, Number(value.fourDPhaseCount ?? normalizedPhases.length)),
    fourDPhases: normalizedPhases,
    ...(value.viewCapability ? { viewCapability: value.viewCapability } : {})
  }
}

export function mergeFourDManifestIntoSeriesList(
  seriesList: FolderSeriesItem[],
  openedSeriesId: string,
  manifest: FourDPhasesResponse
): FolderSeriesItem[] {
  const normalizedPhases = normalizeFourDPhaseItems(manifest.fourDPhases)
  const relatedSeriesIds = new Set(getDistinctFourDPhaseSeriesIds(normalizedPhases, openedSeriesId))

  return seriesList.map((item) => {
    if (!manifest.isFourDSeries) {
      // Every member of the former cycle can advertise its own copy of the same list.
      if (item.seriesId !== openedSeriesId &&
          !item.fourDPhases?.some(phase => phase.seriesId === openedSeriesId)) return item
      return {
        ...item,
        isFourDSeries: false,
        fourDPhaseCount: null,
        fourDPhases: null,
        viewCapabilities: {
          ...item.viewCapabilities,
          '4d': manifest.viewCapability?.supported === false
            ? manifest.viewCapability
            : { supported: false, blockedCode: 'not-four-d-series' }
        }
      }
    }
    if (!relatedSeriesIds.has(item.seriesId)) return item

    const existing = normalizeFourDPhaseItems(item.fourDPhases)
    const nextPhases = hasCanonicalMapping(normalizedPhases, existing) ? normalizedPhases : item.fourDPhases
    return {
      ...item,
      isFourDSeries: true,
      fourDPhaseCount: manifest.fourDPhaseCount || normalizedPhases.length || item.fourDPhaseCount || nextPhases?.length || null,
      fourDPhases: nextPhases,
      viewCapabilities: manifest.viewCapability
        ? { ...item.viewCapabilities, '4d': manifest.viewCapability }
        : item.viewCapabilities
    }
  })
}

export function mergeFourDSeriesMetadataIntoSeriesList(
  seriesList: FolderSeriesItem[],
  sourceSeriesList: FolderSeriesItem[]
): FolderSeriesItem[] {
  return sourceSeriesList.reduce((nextSeriesList, sourceSeries) => {
    const normalizedPhases = normalizeFourDPhaseItems(sourceSeries.fourDPhases)
    if (!sourceSeries.isFourDSeries && !normalizedPhases.length) {
      return nextSeriesList
    }

    return mergeFourDManifestIntoSeriesList(nextSeriesList, sourceSeries.seriesId, {
      seriesId: sourceSeries.seriesId,
      isFourDSeries: Boolean(sourceSeries.isFourDSeries || normalizedPhases.length),
      fourDPhaseCount: sourceSeries.fourDPhaseCount ?? normalizedPhases.length,
      fourDPhases: normalizedPhases,
      viewCapability: sourceSeries.viewCapabilities?.['4d']
    })
  }, seriesList)
}

export function resolveFourDPhasePlan(
  series: FolderSeriesItem | undefined,
  manifest: FourDPhasesResponse | null,
  fallbackPhaseCount = 10
): FourDPhasePlan {
  if (manifest && (!manifest.isFourDSeries || manifest.viewCapability?.supported === false)) {
    return { phaseCount: 0, phaseItems: [], hasBackendManifest: true }
  }
  if (!manifest && isFourDSourceConflict(series?.viewCapabilities?.['4d'])) {
    return { phaseCount: 0, phaseItems: [], hasBackendManifest: false }
  }
  const backendPhaseItems = normalizeFourDPhaseItems(manifest?.fourDPhases)
  const seriesPhaseItems = normalizeFourDPhaseItems(series?.fourDPhases)
  if (manifest?.isFourDSeries && hasCanonicalMapping(backendPhaseItems, seriesPhaseItems)) {
    return {
      phaseCount: Math.max(1, manifest.fourDPhaseCount || backendPhaseItems.length),
      phaseItems: backendPhaseItems,
      hasBackendManifest: true
    }
  }

  if (seriesPhaseItems.length) {
    return {
      phaseCount: Math.max(1, series?.fourDPhaseCount ?? seriesPhaseItems.length),
      phaseItems: seriesPhaseItems,
      hasBackendManifest: false
    }
  }

  const fallbackCount = Math.max(1, series?.fourDPhaseCount ?? fallbackPhaseCount)
  return {
    phaseCount: fallbackCount,
    phaseItems: createDefaultFourDPhaseItems(fallbackCount),
    hasBackendManifest: false
  }
}
