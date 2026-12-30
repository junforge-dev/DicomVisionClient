import type { FolderSeriesItem, ViewerTabItem } from '../../../types/viewer'
import { getPresentedFrameIdentity, getPresentedMprDataVersion, isVolumeDataVersion } from '../../../rendering/presentedExportFrame'
import {
  COMPARE_STACK_SOURCE_PANE_KEY,
  COMPARE_STACK_TARGET_PANE_KEY,
  isFusionPaneKey,
  resolveFusionPaneSeriesId
} from './viewerWorkspaceTabs'
import { resolveFourDSelection } from './fourDPhaseState'

export function resolveTagSource(tab: ViewerTabItem | null | undefined, key: string): string {
  if (!tab) {
    return ''
  }
  // The tab's launch series is not necessarily the image on screen.
  // Resolve again on activation, even if the user pressed an older button.
  if (tab.viewType === '4D') {
    const selection = resolveFourDSelection(tab)
    return selection.locked || tab.fourDIsPlaying || tab.fourDIsPreloading ? '' : selection.seriesId.trim()
  }
  if (tab.viewType === 'CompareStack') {
    if (key !== COMPARE_STACK_SOURCE_PANE_KEY && key !== COMPARE_STACK_TARGET_PANE_KEY) return ''
    return tab.compareViewIds?.[key] ? tab.compareSeriesIds?.[key]?.trim() ?? '' : ''
  }
  if (tab.viewType === 'PETCTFusion') {
    if (!isFusionPaneKey(key) || !tab.fusionViewIds?.[key]) return ''
    return resolveFusionPaneSeriesId(key, tab.fusionSeriesIds, '').trim()
  }
  if (tab.viewType === 'Layout') {
    return tab.layoutSlots?.find(slot => slot.id === key && slot.viewId)?.seriesId?.trim() ?? ''
  }
  return tab.seriesId?.trim() ?? ''
}

export interface PresentedTagSource {
  dataVersion: string
  index?: number
  total?: number
  sopInstanceUid?: string
}

/** A single acquisition can supply independent phase IDs with no list rows.
 * A missing member of a group of separate series is never its parent. */
export function virtualPhaseParent(
  seriesList: readonly FolderSeriesItem[], tab: ViewerTabItem | null | undefined, seriesId: string
): FolderSeriesItem | null {
  if (!seriesId || tab?.viewType !== '4D') return null
  const phases = tab.fourDPhaseItems
  if (!phases || phases.length < 2 || !phases.some(phase => phase.seriesId === seriesId)) return null
  const parent = seriesList.find(item => item.seriesId === tab.seriesId)
  if (!parent || parent.viewCapabilities?.['4d']?.supported === false ||
      parent.sourceRevision !== tab.sourceRevision) return null
  const listed = new Set(seriesList.map(item => item.seriesId))
  if (phases.some(phase => !phase.seriesId || listed.has(phase.seriesId))) return null
  return parent
}

/**
 * Temporal positions in a single series have independent registered IDs but
 * only their parent appears in the sidebar. Do not copy its version or count.
 */
export function resolveTagSeries(
  seriesList: readonly FolderSeriesItem[], tab: ViewerTabItem | null | undefined, seriesId: string
): FolderSeriesItem | null {
  const listed = seriesList.find(item => item.seriesId === seriesId)
  if (listed) return listed
  if (!seriesId || tab?.viewType !== '4D' || resolveTagSource(tab, '') !== seriesId) return null
  const parent = virtualPhaseParent(seriesList, tab, seriesId)
  if (!parent) return null
  return { ...parent, seriesId, dataVersion: undefined, instanceCount: 0 }
}

/** A projection or reconstruction can identify a volume, never an instance. */
export function resolvePresentedTagSource(
  tab: ViewerTabItem | null | undefined, key: string, seriesId: string
): PresentedTagSource | null {
  if (!tab || !seriesId || resolveTagSource(tab, key) !== seriesId) return null
  if (tab.viewType === '4D' || tab.viewType === 'MPR') {
    const dataVersion = getPresentedMprDataVersion(tab.viewportViewIds)
    return dataVersion ? { dataVersion } : null
  }
  let viewId: string | undefined = tab.viewId
  let original = tab.viewType === 'Stack' || tab.viewType === 'PET'
  if (tab.viewType === 'CompareStack') {
    if (key !== COMPARE_STACK_SOURCE_PANE_KEY && key !== COMPARE_STACK_TARGET_PANE_KEY) return null
    viewId = tab.compareViewIds?.[key]
    original = true
  } else if (tab.viewType === 'PETCTFusion') {
    if (!isFusionPaneKey(key)) return null
    viewId = tab.fusionViewIds?.[key]
  } else if (tab.viewType === 'Layout') {
    const slot = tab.layoutSlots?.find(slot => slot.id === key)
    viewId = slot?.viewId ?? undefined
    const type = slot?.sourceViewType ?? slot?.viewType
    original = type === 'Stack' || type === 'PET' || type === 'CompareStack'
  } else if (!original && tab.viewType !== '3D') {
    return null
  }
  const frame = viewId ? getPresentedFrameIdentity(viewId, key) : null
  if (!frame) return null
  const dataVersion = tab.viewType === 'PETCTFusion' || frame.sourceDataVersions
    ? frame.sourceDataVersions?.[seriesId] : frame.dataVersion
  if (!isVolumeDataVersion(dataVersion)) return null
  return original && frame.stackSource ? { dataVersion, ...frame.stackSource } : { dataVersion }
}
