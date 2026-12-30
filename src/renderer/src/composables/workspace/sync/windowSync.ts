import { getPresentedFrameIdentity, getRefreshingWindowCalibration, isVolumeDataVersion } from '../../../rendering/presentedExportFrame'
import type { CompareStackPaneKey, StackWindowSource, ViewerTabItem, WindowLevelInfo } from '../../../types/viewer'
import type { ViewportOperationTarget } from '../views/viewerViewportTargets'
import { getViewSyncEnabled } from './viewSyncConfig'

export interface WindowOwner {
  seriesId: string
  initial: WindowLevelInfo
  source: StackWindowSource
}

type Target = ViewportOperationTarget

function stackWindow(tab: ViewerTabItem, key: string) {
  if (tab.viewType === 'Stack') {
    if (tab.petInfo || /^(PT|PET)$/i.test(tab.seriesModality?.trim() ?? '')) return
    return { seriesId: tab.seriesId, initial: tab.initialWindowInfo, viewId: tab.viewId, modality: tab.seriesModality }
  }
  if (tab.viewType === 'Layout') {
    const slot = tab.layoutSlots?.find(item => item.id === key)
    if (slot?.viewType !== 'Stack' || slot.petInfo || /^(PT|PET)$/i.test(slot.seriesModality?.trim() ?? '')) return
    return { seriesId: slot.seriesId, initial: slot.initialWindowInfo, viewId: slot.viewId, modality: slot.seriesModality }
  }
  if (tab.viewType !== 'CompareStack') return
  const pane = key as CompareStackPaneKey
  if (tab.comparePetInfos?.[pane] || /^(PT|PET)$/i.test(tab.compareSeriesModalities?.[pane]?.trim() ?? '')) return
  return {
    seriesId: tab.compareSeriesIds?.[pane], initial: tab.compareInitialWindowInfos?.[pane],
    viewId: tab.compareViewIds?.[pane], modality: tab.compareSeriesModalities?.[pane]
  }
}

export function resetsLinkedWindows(tab: ViewerTabItem, key: string): boolean {
  return (tab.viewType === 'Layout' || tab.viewType === 'CompareStack') &&
    getViewSyncEnabled(tab, 'window') && !!stackWindow(tab, key)?.initial
}

function displayedWindow(tab: ViewerTabItem, target: Target): WindowOwner | undefined {
  const pane = stackWindow(tab, target.viewportKey)
  const initial = pane?.initial
  const source = initial?.windowSource
  if (!initial || !source || !pane?.seriesId || source.viewId !== target.viewId || pane.viewId !== target.viewId ||
      !isVolumeDataVersion(source.dataVersion)) return
  // An incoming frame may name the next domain before that image has been decoded.
  const frame = getPresentedFrameIdentity(target.viewId, target.viewportKey) ??
    getRefreshingWindowCalibration(target.viewId, target.viewportKey)
  if (!frame?.windowSource || frame.dataVersion !== source.dataVersion ||
      frame.windowSource.domain !== source.domain || frame.windowSource.unit !== source.unit) return
  if (source.unit === 'HU' && pane.modality?.trim().toUpperCase() !== 'CT') return
  return { source, initial, seriesId: pane.seriesId }
}

function compatible(active: WindowOwner, peer: WindowOwner, reset: boolean): boolean {
  // A domain index only has meaning within one version of one series.
  if (active.seriesId === peer.seriesId) {
    return active.source.dataVersion === peer.source.dataVersion &&
      (reset || (active.source.domain === peer.source.domain && active.source.unit === peer.source.unit))
  }
  return reset || (active.source.unit === 'HU' && peer.source.unit === 'HU')
}

export function filterWindowTargets(tab: ViewerTabItem, targets: Target[], reset: boolean): Target[] {
  const [active, ...others] = targets
  if (!active) return []
  const origin = displayedWindow(tab, active)
  if (!origin) {
    // Older servers can change the selected image, but cannot confirm a peer.
    return stackWindow(tab, active.viewportKey)?.initial?.windowSource ? [] : [active]
  }
  const result: Target[] = [{ ...active, window: origin }]
  for (const other of others) {
    const peer = displayedWindow(tab, other)
    if (peer && compatible(origin, peer, reset)) result.push({ ...other, window: peer })
  }
  return result
}

export function windowGuard(target: Target) {
  const source = target.window?.source
  return source ? { expectedWindowDomain: source.domain, expectedDataVersion: source.dataVersion } : {}
}

// Do not enroll a newly enabled peer or an A → B → A replacement mid-drag.
// The initial object is stable for one continuous range of equally calibrated slices.
export function retainWindowTargets(tab: ViewerTabItem, targets: Target[]): Target[] {
  const live = (target: Target) => {
    if (!target.window) return true
    const pane = stackWindow(tab, target.viewportKey)
    return pane?.viewId === target.viewId && pane.seriesId === target.window.seriesId &&
      pane.initial === target.window.initial
  }
  if (!targets.length || !live(targets[0])) return []
  return targets.filter((target, index) => !index || (getViewSyncEnabled(tab, 'window') && live(target)))
}
