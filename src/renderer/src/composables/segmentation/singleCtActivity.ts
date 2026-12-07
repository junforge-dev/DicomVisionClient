import { provide, ref, type InjectionKey, type Ref } from 'vue'

// Scoped to a workspace so closing a dialog doesn't unlock its still-running job.
export const SINGLE_CT_ACTIVITY: InjectionKey<Ref<boolean>> = Symbol('single-ct-activity')
export function provideSingleCtActivity() {
  provide(SINGLE_CT_ACTIVITY, ref(false))
}
