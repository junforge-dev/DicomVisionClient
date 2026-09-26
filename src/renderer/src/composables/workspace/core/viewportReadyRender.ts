import type { ViewerTabItem, WorkspaceReadyPayload } from '../../../types/viewer'
import { isStackLikeViewType } from '../views/viewerViewportTargets'

export function shouldRenderOnViewportReady(
  tab: ViewerTabItem | null,
  payload: WorkspaceReadyPayload,
  loading: boolean
): boolean {
  if (!tab || loading) return false
  const ready = (key: string): boolean => {
    const element = payload.viewportElements?.[key] ?? payload.element
    return Boolean(element?.isConnected && element.dataset.activeRenderSurface && element.dataset.viewportKey === key)
  }
  const missing = (ids: Partial<Record<string, string>> = {}, images: Partial<Record<string, string>> = {}): boolean =>
    Object.entries(ids).some(([key, id]) => Boolean(id && !images[key] && ready(key)))
  if (tab.viewType === '3D') return Boolean(tab.viewId && !tab.imageSrc && ready('volume'))
  if (tab.viewType === 'MPR' || tab.viewType === '4D') return missing(tab.viewportViewIds, tab.viewportImages)
  if (tab.viewType === 'CompareStack') return missing(tab.compareViewIds, tab.compareImages)
  if (tab.viewType === 'PETCTFusion') return missing(tab.fusionViewIds, tab.fusionImages)
  if (tab.viewType === 'Layout') return (tab.layoutSlots ?? []).some(slot => Boolean(slot.viewId && !slot.imageSrc && ready(slot.id)))
  if (isStackLikeViewType(tab.viewType)) return Boolean(tab.viewId && !tab.imageSrc && ready('single'))
  return false
}
