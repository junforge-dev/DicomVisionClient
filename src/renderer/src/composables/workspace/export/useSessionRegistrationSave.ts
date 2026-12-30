import { shallowRef, watch } from 'vue'
import { VIEW_OPERATION_TYPES } from '@shared/viewerConstants'
import type { ViewerTabItem } from '../../../types/viewer'
import { emitViewOperationWithAck } from '../../../services/socket'
import { useWorkspaceRequestScope } from '../useWorkspaceRequestScope'
import { registrationFailure, registrationTabKey, registrationTarget } from './fusionRegistrationSource'

/** Mobile's Save in session operation writes no file. It needs its own server acknowledgement. */
export function useSessionRegistrationSave(
  tab: () => ViewerTabItem | null,
  zh: () => boolean,
  notify: (message: string, tone: 'success' | 'error') => void,
  markSaved: (stamp: string) => void
) {
  const pending = shallowRef<{ stamp: string } | null>(null)
  const capture = useWorkspaceRequestScope(() => { pending.value = null })
  watch(() => pending.value && registrationTabKey(tab()), (next, previous) => {
    if (previous && next !== previous) pending.value = null
  }, { flush: 'sync' })
  return async function save() {
    if (pending.value) return
    const target = registrationTarget(tab(), 'session')
    if (typeof target === 'string') {
      notify(registrationFailure(target, zh()), 'error')
      return
    }
    const owner = capture()
    pending.value = target
    try {
      const ok = await emitViewOperationWithAck({
        viewId: target.viewId,
        opType: VIEW_OPERATION_TYPES.fusionRegistration,
        subOpType: 'save',
        expectedRegistration: target.expectedRegistration
      }).catch(() => false)
      if (pending.value !== target || !owner.active()) return
      const shown = registrationTarget(tab(), 'session')
      if (!ok || typeof shown === 'string' || shown.stamp !== target.stamp) {
        notify(registrationFailure(ok ? 'changed' : 'failed', zh()), 'error')
        return
      }
      markSaved(target.stamp)
      notify(zh() ? '配准位置已保存到当前会话。' : 'Registration saved in this session.', 'success')
    } finally {
      if (pending.value === target) pending.value = null
    }
  }
}
