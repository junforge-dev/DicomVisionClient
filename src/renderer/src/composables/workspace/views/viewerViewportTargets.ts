import type { ViewOperationType } from '@shared/viewerConstants'
import type { CompareStackPaneKey, FusionPaneKey, MprViewportKey, ViewerLayoutSlot, ViewerTabItem } from '../../../types/viewer'
import {
  COMPARE_STACK_SOURCE_PANE_KEY,
  COMPARE_STACK_TARGET_PANE_KEY,
  FUSION_OVERLAY_AXIAL_PANE_KEY,
  isCompareStackPaneKey,
  isFusionPaneKey,
  isMprViewportKey
} from './viewerWorkspaceTabs'
import { shouldSyncViewOperation } from '../sync/viewSyncConfig'
import { filterWindowTargets, type WindowOwner } from '../sync/windowSync'

export { COMPARE_STACK_SOURCE_PANE_KEY, COMPARE_STACK_TARGET_PANE_KEY } from './viewerWorkspaceTabs'

export const MPR_PRIMARY_VIEWPORT_KEY: MprViewportKey = 'mpr-ax'

export type ViewportOperationTargetKind = 'single' | 'compare' | 'layout' | 'mpr' | 'mpr-volume' | 'fusion'

export interface ViewportOperationTarget {
  viewId: string
  viewportKey: string
  kind: ViewportOperationTargetKind
  window?: WindowOwner
}

export function isMprLikeViewType(viewType: ViewerTabItem['viewType'] | undefined): boolean {
  return viewType === 'MPR' || viewType === '4D'
}

export function isStackLikeViewType(viewType: ViewerTabItem['viewType'] | undefined): boolean {
  return viewType === 'Stack' || viewType === 'PET' || viewType === 'Montage' || viewType === 'CompareStack' || viewType === 'Layout' || viewType === 'PETCTFusion'
}

export function usesContinuousDragPreview(tab: ViewerTabItem, viewportKey: string): boolean {
  if (tab.viewType === '3D' || isMprLikeViewType(tab.viewType)) {
    return true
  }
  if (tab.viewType !== 'Layout') {
    return false
  }
  const slot = tab.layoutSlots?.find((item) => item.id === viewportKey)
  return Boolean(slot?.viewId && (slot.viewType === '3D' || slot.sourceViewType === '3D'))
}

export function resolveMprViewportKey(viewportKey: string): MprViewportKey {
  return isMprViewportKey(viewportKey) ? viewportKey : MPR_PRIMARY_VIEWPORT_KEY
}

export function resolveComparePaneKey(viewportKey: string): CompareStackPaneKey {
  return isCompareStackPaneKey(viewportKey) ? viewportKey : COMPARE_STACK_SOURCE_PANE_KEY
}

export function resolveFusionPaneKey(viewportKey: string): FusionPaneKey {
  return isFusionPaneKey(viewportKey) ? viewportKey : FUSION_OVERLAY_AXIAL_PANE_KEY
}

export function resolveViewIdForTabViewport(tab: ViewerTabItem, viewportKey: string): string {
  if (isMprLikeViewType(tab.viewType)) {
    if (tab.viewType === 'MPR' && viewportKey === 'volume') {
      return tab.viewId
    }
    return tab.viewportViewIds?.[resolveMprViewportKey(viewportKey)] ?? ''
  }
  if (tab.viewType === 'CompareStack') {
    return tab.compareViewIds?.[resolveComparePaneKey(viewportKey)] ?? ''
  }
  if (tab.viewType === 'PETCTFusion') {
    return tab.fusionViewIds?.[resolveFusionPaneKey(viewportKey)] ?? ''
  }
  if (tab.viewType === 'Layout') {
    return resolveLayoutSlotForViewport(tab, viewportKey)?.viewId ?? ''
  }
  return tab.viewId
}

export function resolveMprResetOperationViewIds(tab: ViewerTabItem, viewportKey: string): string[] {
  if (!isMprLikeViewType(tab.viewType)) {
    return []
  }
  const viewId = resolveViewIdForTabViewport(tab, viewportKey)
  return viewId ? [viewId] : []
}

export function resolveRotate3dResetViewId(tab: ViewerTabItem, viewportKey: string): string {
  if (isMprLikeViewType(tab.viewType)) {
    if (isMprViewportKey(viewportKey)) {
      const activeViewId = tab.viewportViewIds?.[viewportKey]
      if (activeViewId) {
        return activeViewId
      }
    }
    return (
      Object.values(tab.viewportViewIds ?? {}).find(
        (viewId): viewId is string => Boolean(viewId)
      ) ?? ''
    )
  }
  return tab.viewType === '3D' ? tab.viewId : ''
}

export function hasOperableView(tab: ViewerTabItem): boolean {
  if (isMprLikeViewType(tab.viewType)) {
    return Object.values(tab.viewportViewIds ?? {}).some(Boolean) || Boolean(tab.viewType === 'MPR' && tab.viewId)
  }
  if (tab.viewType === 'CompareStack') {
    return Object.values(tab.compareViewIds ?? {}).some(Boolean)
  }
  if (tab.viewType === 'PETCTFusion') {
    return Object.values(tab.fusionViewIds ?? {}).some(Boolean)
  }
  if (tab.viewType === 'Layout') {
    return (tab.layoutSlots ?? []).some((slot) => Boolean(slot.viewId))
  }
  return Boolean(tab.viewId)
}

export function resolveLayoutSlotForViewport(tab: ViewerTabItem, viewportKey: string) {
  const slots = tab.layoutSlots ?? []
  return slots.find((slot) => slot.id === viewportKey) ?? slots.find((slot) => Boolean(slot.viewId)) ?? null
}

function isPetModality(modality?: string | null): boolean {
  const value = modality?.trim().toUpperCase()
  return value === 'PT' || value === 'PET'
}

function isPetLayoutSlot(slot: ViewerLayoutSlot): boolean {
  return slot.viewType === 'PET' || slot.sourceViewType === 'PET' || isPetModality(slot.seriesModality) || Boolean(slot.petInfo)
}

function compareIntensityKind(tab: ViewerTabItem, paneKey: CompareStackPaneKey): 'pet' | 'stack' | null {
  const modality = tab.compareSeriesModalities?.[paneKey]?.trim()
  if (tab.comparePetInfos?.[paneKey] || isPetModality(modality)) return 'pet'
  return modality ? 'stack' : null
}

// A committed edit must not fall back to the first occupied pane while the
// selected slot is being replaced or has lost its source.
export function selectedPetPaneViewId(tab: ViewerTabItem, key: string): string | undefined {
  if (tab.viewType === 'Layout') {
    const slot = tab.layoutSlots?.find(item => item.id === key)
    if (slot?.viewId && slot.seriesId && slot.petInfo?.seriesId === slot.seriesId) return slot.viewId
  }
  if (tab.viewType === 'CompareStack' && isCompareStackPaneKey(key)) {
    const seriesId = tab.compareSeriesIds?.[key]
    if (seriesId && tab.comparePetInfos?.[key]?.seriesId === seriesId) return tab.compareViewIds?.[key]
  }
}

// The tab-level PET cache may still describe the previously focused pane.
export function resolveViewportPetTarget(tab: ViewerTabItem, viewportKey: string) {
  if (tab.viewType === 'Layout') {
    const layoutSlot = resolveLayoutSlotForViewport(tab, viewportKey)
    return {
      layoutSlot, comparePaneKey: null, petInfo: layoutSlot?.petInfo,
      isPet: layoutSlot ? isPetLayoutSlot(layoutSlot) : false
    }
  }
  if (tab.viewType === 'CompareStack') {
    const comparePaneKey = resolveComparePaneKey(viewportKey)
    const petInfo = tab.comparePetInfos?.[comparePaneKey]
    return {
      layoutSlot: null, comparePaneKey, petInfo,
      isPet: compareIntensityKind(tab, comparePaneKey) === 'pet'
    }
  }
  return { layoutSlot: null, comparePaneKey: null, petInfo: tab.petInfo, isPet: tab.viewType === 'PET' || Boolean(tab.petInfo) }
}

export function isMrVolumeModality(modality?: string | null): boolean {
  const name = modality?.trim().toUpperCase()
  return name === 'MR' || name === 'MRI'
}

export function canRemoveVolumeBed(source: ViewerLayoutSlot | ViewerTabItem | null, viewportKey: string): boolean {
  return !!source?.viewId && source.seriesModality?.trim().toUpperCase() === 'CT' &&
    (!('id' in source) || source.id === viewportKey) &&
    !source.petInfo && source.volumeRenderOptions?.supportsRemoveBed === true
}

// Layout panels have independent backends. Do not borrow a previous panel's
// modality or transfer function while the selected one is loading.
export function resolveVolumeTarget(tab: ViewerTabItem, viewportKey: string) {
  const source = tab.viewType === 'Layout' ? resolveLayoutSlotForViewport(tab, viewportKey) : tab
  return {
    source,
    isPet: Boolean(source?.petInfo) || isPetModality(source?.seriesModality),
    isMr: isMrVolumeModality(source?.seriesModality)
  }
}

function needsCompatibleIntensity(opType: ViewOperationType | string): boolean {
  return opType === 'window' || opType === 'pseudocolor' || opType === 'petConfig'
}

export function resolveCompareOperationPaneKeys(
  tab: ViewerTabItem,
  viewportKey: string,
  opType: ViewOperationType | string
): CompareStackPaneKey[] {
  if (tab.viewType === 'CompareStack' && opType === 'window') {
    return resolveOperationTargets(tab, viewportKey, opType).map(target => resolveComparePaneKey(target.viewportKey))
  }
  return comparePaneCandidates(tab, viewportKey, opType)
}

function comparePaneCandidates(
  tab: ViewerTabItem,
  viewportKey: string,
  opType: ViewOperationType | string
): CompareStackPaneKey[] {
  const paneKey = resolveComparePaneKey(viewportKey)
  if (tab.viewType !== 'CompareStack' || !shouldSyncViewOperation(tab, opType)) {
    return [paneKey]
  }

  const orderedPaneKeys = paneKey === COMPARE_STACK_SOURCE_PANE_KEY
    ? [COMPARE_STACK_SOURCE_PANE_KEY, COMPARE_STACK_TARGET_PANE_KEY]
    : [COMPARE_STACK_TARGET_PANE_KEY, COMPARE_STACK_SOURCE_PANE_KEY]
  if (!needsCompatibleIntensity(opType)) {
    return orderedPaneKeys
  }

  // A missing modality can arrive before PET display metadata. Keep the
  // adjustment local until both panes have a known intensity type.
  const kind = compareIntensityKind(tab, paneKey)
  if (!kind) return [paneKey]
  return orderedPaneKeys.filter(candidate => compareIntensityKind(tab, candidate) === kind)
}

export function resolveCompareOperationViewIds(
  tab: ViewerTabItem,
  viewportKey: string,
  opType: ViewOperationType | string
): string[] {
  return resolveOperationTargets(tab, viewportKey, opType).map((target) => target.viewId)
}

export function resolveOperationTargets(
  tab: ViewerTabItem,
  viewportKey: string,
  opType: ViewOperationType | string,
  restoreWindow = false
): ViewportOperationTarget[] {
  const targets = viewportCandidates(tab, viewportKey, opType)
  if (opType !== 'window' || (tab.viewType !== 'Layout' && tab.viewType !== 'CompareStack' && tab.viewType !== 'Stack')) return targets
  // A missing active pane must never promote the other pane to the operation owner.
  if (tab.viewType === 'CompareStack' && targets[0]?.viewportKey !== resolveComparePaneKey(viewportKey)) return []
  return filterWindowTargets(tab, targets, restoreWindow)
}

function viewportCandidates(
  tab: ViewerTabItem,
  viewportKey: string,
  opType: ViewOperationType | string
): ViewportOperationTarget[] {
  if (tab.viewType === 'Layout') {
    const activeSlot = resolveLayoutSlotForViewport(tab, viewportKey)
    if (!activeSlot?.viewId) {
      return []
    }

    const matchIntensity = needsCompatibleIntensity(opType)
    const slots = shouldSyncViewOperation(tab, opType)
      ? [
          activeSlot,
          ...(tab.layoutSlots ?? []).filter((slot) =>
            slot.id !== activeSlot.id && slot.viewId && (!matchIntensity || isPetLayoutSlot(slot) === isPetLayoutSlot(activeSlot))
          )
        ]
      : [activeSlot]

    return slots.flatMap((slot): ViewportOperationTarget[] =>
      slot.viewId
        ? [
            {
              viewId: slot.viewId,
              viewportKey: slot.id,
              kind: 'layout'
            }
          ]
        : []
    )
  }

  if (tab.viewType !== 'CompareStack') {
    const viewId = resolveViewIdForTabViewport(tab, viewportKey)
    if (!viewId) {
      return []
    }

    return [
      {
        viewId,
        viewportKey: tab.viewType === 'PETCTFusion'
          ? resolveFusionPaneKey(viewportKey)
          : isMprLikeViewType(tab.viewType)
          ? tab.viewType === 'MPR' && viewportKey === 'volume'
            ? 'volume'
            : resolveMprViewportKey(viewportKey)
          : viewportKey || 'single',
        kind: tab.viewType === 'PETCTFusion'
          ? 'fusion'
          : isMprLikeViewType(tab.viewType)
          ? tab.viewType === 'MPR' && viewportKey === 'volume'
            ? 'mpr-volume'
            : 'mpr'
          : 'single'
      }
    ]
  }

  return comparePaneCandidates(tab, viewportKey, opType)
    .flatMap((paneKey): ViewportOperationTarget[] => {
      const viewId = tab.compareViewIds?.[paneKey] ?? ''
      return viewId
        ? [
            {
              viewId,
              viewportKey: paneKey,
              kind: 'compare'
            }
          ]
        : []
    })
}
