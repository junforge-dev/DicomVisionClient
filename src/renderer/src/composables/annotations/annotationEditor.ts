import { onScopeDispose, watch, type Ref } from 'vue'
import type { AnnotationDraft, ViewerTabItem } from '../../types/viewer'
import { getSliceViewport } from '../../rendering/slice/runtime'
import { paneSource } from '../workspace/views/paneSource'
import { renderedFrameIdentity } from '../workspace/views/renderedImageUrlRegistry'
import { resolveViewIdForTabViewport } from '../workspace/views/viewerViewportTargets'

type Drafts = Ref<Partial<Record<string, AnnotationDraft | null>>>
type Discard = (viewId: string, key: string, id: string) => void
const editors = new Set<Discard>()

export const rejectAnnotationEdit: Discard = (viewId, key, id) => {
  for (const discard of editors) discard(viewId, key, id)
}

// A text editor can outlive pointer capture. Bind it to the displayed plane
// and its transform, including when a numeric view returns to a cached slice.
function editorKey(tab: ViewerTabItem, key: string, id: string) {
  const viewId = resolveViewIdForTabViewport(tab, key)
  const source = paneSource(tab, key)
  const numeric = source.startsWith('slice:') && getSliceViewport(viewId)
  const frame = numeric ? null : renderedFrameIdentity(source, viewId)
  return JSON.stringify([tab.key, viewId, id, frame?.frameId ?? source, frame?.dataVersion,
    numeric && [numeric.width, numeric.height, numeric.frame.header.dataVersion, numeric.display.transform]])
}

export function guardAnnotationEditor(active: () => ViewerTabItem | null | undefined, drafts: Drafts, cancel: () => void) {
  const clear = (key: string) => {
    drafts.value = { ...drafts.value, [key]: null }
    cancel()
  }
  const discard: Discard = (viewId, key, id) => {
    const tab = active()
    if (tab && drafts.value[key]?.annotationId === id && resolveViewIdForTabViewport(tab, key) === viewId) clear(key)
  }
  editors.add(discard)
  onScopeDispose(() => editors.delete(discard))
  watch(() => {
    const keys = new Map<string, { id: string; origin: string }>()
    for (const [key, draft] of Object.entries(drafts.value)) {
      if (!draft?.annotationId) continue
      const tab = active()
      keys.set(key, { id: draft.annotationId, origin: tab ? editorKey(tab, key, draft.annotationId) : '' })
    }
    return keys
  }, (current, previous) => {
    for (const [key, { id, origin }] of current) {
      const before = previous.get(key)
      if (before?.id === id && before.origin !== origin) clear(key)
    }
  }, { flush: 'sync' })
}
