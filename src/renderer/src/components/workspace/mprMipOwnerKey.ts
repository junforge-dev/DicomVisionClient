import type { ViewerTabItem } from '../../types/viewer'

// A cached 4D phase or a replacement view can become active without closing
// the panel. Retire the previous slider (and its timer) on that same render.
export function mprMipOwnerKey(tab: ViewerTabItem | null): string {
  const ids = tab?.viewportViewIds
  return JSON.stringify([
    tab?.key, tab?.seriesId, tab?.sourceRevision, tab?.fourDPhaseIndex,
    ids?.['mpr-ax'], ids?.['mpr-cor'], ids?.['mpr-sag']
  ])
}
