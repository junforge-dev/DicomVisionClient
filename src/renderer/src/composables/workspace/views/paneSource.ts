import type { ViewerTabItem } from '../../../types/viewer'
import { isMprLikeViewType, resolveComparePaneKey, resolveFusionPaneKey, resolveMprViewportKey } from './viewerViewportTargets'

/** Resolve the actual pane. Never borrow a neighbour's image for a detached layout slot. */
export function paneSource(tab: ViewerTabItem, key: string): string {
  if (tab.viewType === 'Layout') return tab.layoutSlots?.find(slot => slot.id === key)?.imageSrc ?? ''
  if (tab.viewType === 'CompareStack') return tab.compareImages?.[resolveComparePaneKey(key)] ?? ''
  if (tab.viewType === 'PETCTFusion') return tab.fusionImages?.[resolveFusionPaneKey(key)] ?? ''
  if (isMprLikeViewType(tab.viewType)) return tab.viewportImages?.[resolveMprViewportKey(key)] ?? ''
  return tab.imageSrc ?? ''
}
