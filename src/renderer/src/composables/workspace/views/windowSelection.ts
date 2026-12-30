import type { ViewerTabItem, WindowLevelInfo } from '../../../types/viewer'
import { resolveLayoutSlotForViewport } from './viewerViewportTargets'
import {
  COMPARE_STACK_SOURCE_PANE_KEY,
  COMPARE_STACK_TARGET_PANE_KEY,
  FUSION_OVERLAY_AXIAL_PANE_KEY,
  FUSION_PET_AXIAL_PANE_KEY,
  FUSION_PET_CORONAL_MIP_PANE_KEY,
  isFusionPaneKey
} from './viewerWorkspaceTabs'

export interface WindowTarget {
  key: string
  initial?: WindowLevelInfo | null
  current?: WindowLevelInfo | null
}

/** Current display and reset owner must refer to the same pane. */
export function windowTarget(tab: ViewerTabItem, viewport: string): WindowTarget {
  const target = (pane: string, initial?: WindowLevelInfo | null, current?: WindowLevelInfo | null) =>
    ({ key: `${tab.key}:${pane}`, initial, current })
  if (tab.viewType === 'Layout') {
    const slot = resolveLayoutSlotForViewport(tab, viewport)
    return slot?.viewId
      ? target(slot.id, slot.initialWindowInfo, slot.currentWindowInfo)
      : target(slot?.id ?? 'layout')
  }
  if (tab.viewType === 'CompareStack') {
    const pane = viewport === COMPARE_STACK_TARGET_PANE_KEY && tab.compareViewIds?.[viewport]
      ? viewport : COMPARE_STACK_SOURCE_PANE_KEY
    return target(pane, tab.compareInitialWindowInfos?.[pane], tab.compareCurrentWindowInfos?.[pane])
  }
  if (tab.viewType === 'PETCTFusion') {
    const pane = isFusionPaneKey(viewport) && tab.fusionViewIds?.[viewport] ? viewport : FUSION_OVERLAY_AXIAL_PANE_KEY
    return target(pane, tab.fusionInitialWindowInfos?.[pane],
      pane === FUSION_PET_AXIAL_PANE_KEY || pane === FUSION_PET_CORONAL_MIP_PANE_KEY
        ? tab.fusionInfo?.petWindow : tab.fusionInfo?.ctWindow)
  }
  if (tab.viewType === 'MPR' || tab.viewType === '4D') {
    const pane = (viewport === 'mpr-ax' || viewport === 'mpr-cor' || viewport === 'mpr-sag') && tab.viewportViewIds?.[viewport]
      ? viewport : 'mpr-ax'
    return target(pane, tab.viewportInitialWindowInfos?.[pane] ?? tab.initialWindowInfo,
      tab.viewportCurrentWindowInfos?.[pane] ?? tab.currentWindowInfo)
  }
  return target('single', tab.initialWindowInfo, tab.currentWindowInfo)
}

// A newly opened pane may reuse the same key. Keep explicit resets only
// for the lifetime of its initial window, including same-domain scrolling.
export function createWindowPresetMemory() {
  const selected = new WeakMap<WindowLevelInfo, Map<string, string>>()
  return {
    get({ key, initial }: WindowTarget) {
      return initial ? selected.get(initial)?.get(key) : undefined
    },
    set({ key, initial }: WindowTarget, value: string) {
      if (!initial) return
      const panes = selected.get(initial) ?? new Map<string, string>()
      panes.set(key, value)
      selected.set(initial, panes)
    }
  }
}
