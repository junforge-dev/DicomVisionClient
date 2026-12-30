import { onScopeDispose } from 'vue'
import { getBackendOrigin, onApiBaseURLChange } from '../../services/apiBase'
import { getWorkspaceId, onWorkspaceIdRotation, pinWorkspaceRequest } from '../../services/workspaceIdentity'

/** A later visit to the same server and workspace cannot revive an old command. */
export function useWorkspaceRequestScope(onChange?: () => void) {
  let controller = new AbortController()
  function changed() {
    const previous = controller
    controller = new AbortController()
    previous.abort()
    onChange?.()
  }
  const detachOrigin = onApiBaseURLChange(changed)
  const detachOwner = onWorkspaceIdRotation(changed)
  onScopeDispose(() => {
    detachOwner()
    detachOrigin()
    controller.abort()
  })

  return function capture() {
    const owner = { origin: getBackendOrigin(), workspace: getWorkspaceId() }
    const { signal } = controller
    return {
      request: pinWorkspaceRequest(owner, signal),
      active: () => !signal.aborted && getBackendOrigin() === owner.origin && getWorkspaceId() === owner.workspace
    }
  }
}
