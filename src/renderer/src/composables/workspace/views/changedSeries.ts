import type { ViewerTabItem } from '../../../types/viewer'
import { COMPARE_STACK_PANE_KEYS } from './viewerWorkspaceTabs'
import { viewerRuntime } from '../../../platform/runtime'

export class ChangedSeries extends Error {}

export function isChangedSeries(error: unknown): boolean {
  if (error instanceof ChangedSeries) return true
  const response = (error as { response?: { status?: number; data?: { detail?: { code?: string } } } } | null)?.response
  return response?.status === 409 && response.data?.detail?.code === 'source-changed'
}

export function changedSeriesMessage(locale: string): string {
  const zh = locale === 'zh-CN'
  const action = zh ? '影像来源已变化，请重新加载该序列的全部原片。'
    : 'The image source changed. Reload all files for this series.'
  if (viewerRuntime.folderSourceMode !== 'web-upload') return action
  return action + (zh ? '如有“重复文件保留已载入的完整序列”选项，请取消勾选。'
    : ' If shown, uncheck “Keep loaded series intact for duplicate files”.')
}

// Resolve the actual recipient pane. The active tab's launch series can be
// different from a linked, inactive or newly attached viewport.
export function sourcesOfView(tab: ViewerTabItem, viewId: string): string[] {
  if (tab.viewType === 'PETCTFusion') {
    const pair = tab.fusionSeriesIds
    return pair ? [pair.ctSeriesId, pair.petSeriesId] : []
  }
  if (tab.viewType === 'Layout') {
    const id = tab.layoutSlots?.find(slot => slot.viewId === viewId)?.seriesId
    return id ? [id] : []
  }
  if (tab.viewType === 'CompareStack') {
    const key = COMPARE_STACK_PANE_KEYS.find(name => tab.compareViewIds?.[name] === viewId)
    const id = key && tab.compareSeriesIds?.[key]
    return id ? [id] : []
  }
  // Virtual 4D phases have their own identity and playback checks. A parent
  // registration version must never be used as a phase's data version.
  return tab.viewType === '4D' ? [] : [tab.seriesId]
}
