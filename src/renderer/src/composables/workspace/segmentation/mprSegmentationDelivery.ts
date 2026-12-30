import type { SegmentationOutcome } from '../../../services/socket'
import type { InjectionKey, Ref } from 'vue'
import type { ConnectionState, MprSegmentationConfig, ViewerTabItem } from '../../../types/viewer'

export const MPR_SEGMENTATION_OFFLINE: InjectionKey<Readonly<Ref<boolean>>> = Symbol('MPR segmentation offline')

export function segmentationOffline(state?: ConnectionState): boolean {
  return state === 'disconnected' || state === 'reconnecting' || state === 'connecting' || state === 'starting'
}

// A move is a preview. Changing a different field after reconnect must not
// also commit the last slider position or a partial number from that drag.
export function interruptSegmentation(tab: ViewerTabItem): ViewerTabItem {
  const prior = tab.mprSegmentationBeforeMove
  const current = tab.mprSegmentationConfig
  if (!prior || !current || tab.mprSegmentationPreviewRevision !== current.clientRevision) return tab
  const edit = tab.mprSegmentationDelivery
  const restored = { ...tab, mprSegmentationBeforeMove: null }
  if (edit?.state === 'moving' && edit.revision === current.clientRevision) {
    return invalidatePreview(restored, prior, edit.revision, { ...edit, state: 'unconfirmed' })
  }
  // Keep an unversioned backend's last preview below the restored revision.
  return invalidatePreview(restored, prior, current.clientRevision + 1, null)
}

export interface SegmentationDelivery {
  readonly viewId: string
  readonly revision: number
  readonly dataVersion: string
  readonly state: 'moving' | 'waiting' | Exclude<SegmentationOutcome, 'applied'>
}

export function segmentationRejected(delivery: SegmentationDelivery | null | undefined): boolean {
  return !!delivery && delivery.state !== 'moving' && delivery.state !== 'waiting'
}

// The tab can receive new appearances of the same volume during a drag.
// A replacement volume with the same series/view id must not inherit the edit.
export function deliveryVersion(tab: ViewerTabItem, visible: string | null): string | null | undefined {
  const prior = tab.mprSegmentationDelivery
  if (prior && prior.revision === tab.mprSegmentationConfig?.clientRevision) return prior.dataVersion
  return tab.mprSegmentationConfig?.supportsDataVersionCheck ? visible : undefined
}

export function settleSegmentation(tab: ViewerTabItem, edit: SegmentationDelivery, result: SegmentationOutcome): ViewerTabItem {
  const config = tab.mprSegmentationConfig
  if (tab.mprSegmentationDelivery !== edit || edit.state !== 'waiting' ||
      config?.clientRevision !== edit.revision || !Object.values(tab.viewportViewIds ?? {}).includes(edit.viewId)) return tab
  if (result === 'applied') return { ...tab, mprSegmentationDelivery: null }

  return invalidatePreview(tab, config, edit.revision, { ...edit, state: result })
}

function invalidatePreview(
  tab: ViewerTabItem, config: MprSegmentationConfig, revision: number, delivery: SegmentationDelivery | null
): ViewerTabItem {
  // Preserve the user's editable geometry but no metrics or highlights from
  // an earlier volume. All of these readouts need a fresh confirmed edit.
  return {
    ...tab, mprSegmentationDelivery: delivery,
    mprSegmentationConfig: {
      ...config, clientRevision: revision,
      thresholdRegions: config.thresholdRegions.map(region => ({ ...region, stats: null })),
      voiSpheres: config.voiSpheres.map(sphere => ({ ...sphere, stats: null })),
      voiSphere: config.voiSphere ? { ...config.voiSphere, stats: null } : null
    },
    mprSegmentationPreviewRevision: revision,
    viewportSegmentationOverlays: {},
    viewportLoadingProgress: Object.fromEntries(Object.entries(tab.viewportLoadingProgress ?? {})
      .filter(([, p]) => !delivery || p?.viewId !== delivery.viewId))
  }
}

export function segmentationRejectionText(state: SegmentationDelivery['state'] | undefined, zh: boolean): string {
  switch (state) {
    case 'invalid-region-geometry':
      return zh ? '区域方向无效。请删除该区域并重新绘制。' : 'Invalid box directions. Delete this region and redraw it.'
    case 'invalid-threshold-range':
      return zh ? '分割范围未生效。请检查上下限。' : 'Range not applied. Check the lower and upper limits.'
    case 'stale-interaction':
    case 'segmentation-intensity-mismatch':
      return zh ? '影像或单位已变化。本次分割未生效，请重新打开并核对来源。' :
        'Image or units changed. Reopen and check the source before editing again.'
    case 'unconfirmed':
      return zh ? '未确认分割结果。请核对连接和影像后重新调整。' :
        'Edit unconfirmed. Check the connection and image before adjusting again.'
    default:
      return ''
  }
}
