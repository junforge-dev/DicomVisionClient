import type { Ref, InjectionKey } from 'vue'

// Display confirmation is client state; data_revision comes only from protected preflight.
export interface LocalAiTarget {
  // Re-registering unchanged image files retires backend mask and job handles.
  registration?: number
  fourDSourceSeriesId?: string
  expectedStablePhaseKey?: string
  viewId: string
  seriesId: string
  // Confirmed display phase key, not the API's registered source phase_id.
  phaseId: string | null
  // Local display identity only; never sent as a backend source revision.
  displayFrame?: string | number
  confirmed: boolean
  editing: boolean
}
export const LOCAL_AI_TARGET: InjectionKey<Readonly<Ref<LocalAiTarget | null>>> = Symbol('local-ai-target')
