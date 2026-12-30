import { computed, inject, onBeforeUnmount, shallowRef, watch, type Ref } from 'vue'
import { MPR_SLAB_READING } from '../../composables/workspace/views/mprSlabReading'
import { createDefaultMprMipConfig, formatMprProjection, type MprProjectionFrame, type MprViewportKey, type ViewerTabItem } from '../../types/viewer'

export const MPR_SLAB_MM = [5, 10, 20, 40] as const

export function uniformMprProjection(thickness: number) {
  const config = createDefaultMprMipConfig()
  config.enabled = thickness > 0
  if (config.enabled) {
    for (const plane of Object.values(config.viewports)) plane.thickness = thickness
  }
  return config
}

export function useMobileMprProjection(
  tab: Readonly<Ref<ViewerTabItem | null>>,
  active: Readonly<Ref<MprViewportKey>>,
  modality: Readonly<Ref<string>>
) {
  type Painted = Partial<Record<MprViewportKey, MprProjectionFrame | null>>
  const painted = shallowRef<Painted>({})
  const pendingMm = shallowRef<number | null>(null)
  const readings = inject(MPR_SLAB_READING, null)
  const waitingFor = computed(() => {
    const requested = readings?.pending(tab.value?.viewportViewIds?.[active.value])
    return typeof requested === 'number' ? requested : null
  })
  const expired = shallowRef(false)
  const available = computed(() => !!tab.value && ['CT', 'MR'].includes(modality.value) &&
    !!tab.value.viewportViewIds?.[active.value])
  const current = computed(() => painted.value[active.value])
  const label = computed(() => {
    const seen = current.value
    return (seen && formatMprProjection(seen)) || 'MIP'
  })
  const matches = (mm: number) => current.value?.algorithm === (mm ? 'maximum' : 'slice') &&
    current.value.thickness === mm
  let deadline: ReturnType<typeof setTimeout> | undefined
  function reset() {
    if (deadline !== undefined) clearTimeout(deadline)
    deadline = undefined
    expired.value = false
    pendingMm.value = null
  }
  function expectThickness(mm: number) {
    reset()
    pendingMm.value = mm
    deadline = setTimeout(() => { expired.value = true }, 8000)
  }
  function present(key: MprViewportKey, source?: string) {
    // A previous request may finish decoding after a new source is bound.
    // Never copy the optimistic tab controls or another pane's receipt.
    const item = tab.value
    if (!item || !source || item.viewportImages?.[key] !== source) return
    const id = item.viewportViewIds?.[key]
    if (id) readings?.present(id, source)
    const confirmed = item.viewportProjections?.[key]
    const next = confirmed?.source === source ? confirmed : null
    const prior = painted.value[key]
    if (prior?.algorithm !== next?.algorithm || prior?.thickness !== next?.thickness) {
      painted.value = { ...painted.value, [key]: next }
    }
    if (next && !next.provisional && active.value === key && pendingMm.value != null && matches(pendingMm.value)) reset()
  }
  watch(() => [tab.value?.key, tab.value?.seriesId, ...Object.values(tab.value?.viewportViewIds ?? {})].join('|'),
    () => { reset(); painted.value = {} }, { flush: 'sync' })
  watch(active, reset)
  watch(waitingFor, (next, previous) => { if (next == null && previous != null) reset() })
  onBeforeUnmount(reset)
  return { available, label, current, pendingMm: computed(() => waitingFor.value ?? pendingMm.value),
    expired, expectThickness, present, matches }
}
