import { onScopeDispose, watch } from 'vue'
import { VIEW_OPERATION_TYPES } from '@shared/viewerConstants'
import { getPresentedFrameIdentity } from '../../../rendering/presentedExportFrame'
import { emitViewOperationWithAck } from '../../../services/socket'
import type { ViewerTabItem } from '../../../types/viewer'
import { useWorkspaceRequestScope } from '../useWorkspaceRequestScope'
import { FUSION_OVERLAY_AXIAL_PANE_KEY as overlay } from '../views/viewerWorkspaceTabs'
import { registrationTabKey } from './fusionRegistrationSource'

function alignmentVisible(tab: ViewerTabItem, viewId: string, file: Record<string, unknown>): boolean {
  if (!registrationTabKey(tab)) return false
  const frame = getPresentedFrameIdentity(viewId, overlay)
  const shown = frame?.registration
  const requested = file.registration as Record<string, unknown> | undefined
  if (!shown || !requested || shown.ctSeriesId !== tab.fusionSeriesIds?.ctSeriesId ||
      shown.petSeriesId !== tab.fusionSeriesIds?.petSeriesId) return false
  return (['translateRowMm', 'translateColMm', 'rotationDegrees'] as const).every(key => {
    const value = requested[key]
    return typeof value === 'number' && Number.isFinite(value) && Math.abs(value - shown[key]) <= 1e-7 &&
      tab.fusionInfo?.registration[key] === shown[key]
  })
}

/** A socket response precedes the display of the accepted registration. */
export function useFusionRegistrationLoad(
  active: () => ViewerTabItem | null,
  zh: () => boolean,
  notify: (message: string, tone: 'success' | 'warning' | 'error') => void
) {
  let pending: AbortController | null = null
  function cancel() { pending?.abort(); pending = null }
  function identity() {
    const tab = active()
    if (!tab || tab.viewType !== 'PETCTFusion') return null
    return JSON.stringify([tab.key, tab.fusionViewIds?.[overlay], tab.fusionSeriesIds])
  }
  const capture = useWorkspaceRequestScope(cancel)
  watch(identity, cancel, { flush: 'sync' })
  onScopeDispose(cancel)

  return async function load(file: Record<string, unknown>) {
    cancel()
    const tab = active()
    if (tab?.viewType !== 'PETCTFusion') return
    const viewId = tab.fusionViewIds?.[overlay]
    if (!viewId) {
      notify(zh() ? '融合视图尚未初始化，请等待图像加载完成后再加载配准文件。'
        : 'Wait for the fusion images to load before importing registration data.', 'warning')
      return
    }
    const owner = capture()
    const command = new AbortController()
    pending = command
    const current = () => !command.signal.aborted && owner.active()
    try {
      // Sending drag end would only acknowledge queuing, before validation.
      const ok = await emitViewOperationWithAck({
        viewId, opType: VIEW_OPERATION_TYPES.fusionRegistration, subOpType: 'load', fusionRegistrationFile: file
      }).catch(() => false)
      if (!current()) return
      if (!ok) {
        notify(zh() ? '加载配准文件失败，请确认 CT/PET 序列匹配。'
          : 'Unable to load registration data. Verify that the CT and PET series match.', 'error')
        return
      }
      const until = performance.now() + 5000
      while (current()) {
        const selected = active()
        if (!selected || selected.fusionRegistrationDragActive) return
        if (alignmentVisible(selected, viewId, file)) {
          notify(zh() ? '配准文件已加载。' : 'Registration data loaded.', 'success')
          return
        }
        if (performance.now() >= until) {
          notify(zh() ? '服务端已接收配准，尚未确认画面更新。请核对叠加位置。'
            : 'Registration accepted. Check the overlay before continuing. The display update is unconfirmed.', 'warning')
          return
        }
        await new Promise(resolve => setTimeout(resolve, 32))
      }
    } finally {
      if (pending === command) pending = null
    }
  }
}
