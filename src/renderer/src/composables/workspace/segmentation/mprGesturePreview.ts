import { shallowRef, type InjectionKey } from 'vue'
import { getPresentedFrameIdentity, getPresentedMprDataVersion } from '../../../rendering/presentedExportFrame'
import type { MprSegmentationConfig, MprViewportKey, ViewerTabItem } from '../../../types/viewer'

// Share a preview with the other planes, without making an unfinished drag
// the tab's saved segmentation or a starting point for a second edit.
export function createMprGesturePreview(active: () => ViewerTabItem | null) {
  const config = shallowRef<MprSegmentationConfig | null>(null)
  let owner: (() => boolean) | null = null

  function matches(key: MprViewportKey | null, id?: string | null) {
    return !!key && !!id && active()?.viewportViewIds?.[key] === id
  }

  function begin(key: MprViewportKey | null, id: string | null | undefined, revision: number) {
    const tab = active()
    if (owner || tab?.viewType !== 'MPR' || !key || !id || !matches(key, id)) return null
    // A reference can finish painting before the pane under the pointer.
    // Only that pane can start a drag, and the volume must stay the same.
    const version = tab.mprSegmentationConfig?.supportsDataVersionCheck
      ? getPresentedFrameIdentity(id, key)?.dataVersion ?? null
      : undefined
    if (version === null) return null
    const { key: tabKey, seriesId } = tab
    const current = () => {
      const next = active()
      return next?.key === tabKey && next.seriesId === seriesId && matches(key, id) &&
        !next.pendingMprPetUnit && next.mprSegmentationConfig?.clientRevision === revision &&
        (version === undefined || (getPresentedFrameIdentity(id, key)?.dataVersion === version &&
          getPresentedMprDataVersion(next.viewportViewIds) === version))
    }
    if (!current()) return null
    owner = current
    return {
      valid: () => owner === current && current(),
      preview(value: MprSegmentationConfig) {
        if (owner === current && current()) config.value = value
      },
      close() {
        if (owner !== current) return
        owner = null
        config.value = null
      }
    }
  }

  return {
    begin,
    busy: () => owner !== null,
    read: (key: MprViewportKey | null, id?: string | null) =>
      config.value && owner?.() && matches(key, id) ? config.value : null
  }
}

export const MPR_GESTURE_PREVIEW: InjectionKey<ReturnType<typeof createMprGesturePreview>> = Symbol('mprGesturePreview')
