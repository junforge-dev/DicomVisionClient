import { onScopeDispose, watch, type WatchHandle } from 'vue'
import { useWorkspaceRequestScope } from '../useWorkspaceRequestScope'
import type { ViewerTabItem } from '../../../types/viewer'

export function useFusionRegistrationImport(
  active: () => ViewerTabItem | null | undefined,
  confirmLegacy: () => boolean,
  load: (file:Record<string, unknown>) => void,
  invalid: () => void
) {
  // Discard a pending read if the CT/PET pair or view changes before
  // reading finishes. Watch only while the picker or read is pending.
  function target() {
    const t = active()
    if (t?.viewType !== 'PETCTFusion') return
    return JSON.stringify([t.key, t.viewId, t.seriesId, t.fusionSeriesIds, t.fusionViewIds])
  }
  let pending: WatchHandle | undefined
  function cancel() {
    pending?.()
    pending = undefined
  }
  useWorkspaceRequestScope(cancel)
  onScopeDispose(cancel)

  return () => {
    cancel()
    if (!target()) return
    const ticket = watch(target, cancel, { flush: 'sync' })
    pending = ticket
    return async (file: Pick<Blob, 'text'> | null) => {
      try {
        if (!file || ticket !== pending) return
        const parsed = JSON.parse(await file.text()) as Record<string, unknown>
        if (ticket !== pending) return
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          invalid()
          return
        }
        if (parsed.format === 'DicomVisionFusionRegistration'
          && (parsed.version === undefined || parsed.version === 1)
          && !confirmLegacy()) return
        if (ticket === pending) load(parsed)
      } catch {
        if (ticket === pending) invalid()
      } finally {
        if (ticket === pending) cancel()
      }
    }
  }
}
