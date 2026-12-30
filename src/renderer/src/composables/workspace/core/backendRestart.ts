import { computed, inject, onScopeDispose, shallowReactive, type InjectionKey } from 'vue'

// Draft owners can be lazy panels. Keep their blockers scoped to this viewer
// and remove them when the panel goes away, even on an aborted operation.
export function createBackendRestartGuard(busy: () => boolean) {
  const blockers = shallowReactive(new Set<() => boolean>())
  const blocked = computed(() => busy() || Array.from(blockers).some(check => check()))
  return { blocked, blockers }
}

export const BACKEND_RESTART: InjectionKey<ReturnType<typeof createBackendRestartGuard>> = Symbol('backend-restart')

export function protectBackendWork(active: () => boolean): void {
  const guard = inject(BACKEND_RESTART, null)
  if (!guard) return
  guard.blockers.add(active)
  onScopeDispose(() => guard.blockers.delete(active))
}
