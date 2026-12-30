<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import type { ViewerTabItem } from '../../types/viewer'
import type { ViewerToolbarActionPayload } from '../../composables/workspace/operations/viewActionTypes'
import { PET_MINIMUM_SPAN, validPetInterval } from '../../composables/workspace/operations/petIntensityRange'
import { petDisplayReset } from '../../composables/workspace/operations/petDisplayReset'
import { resolvePetRangeUpperLimit } from '../../constants/pseudocolor'

const props = defineProps<{ tab: ViewerTabItem; isZh: boolean }>()
const emit = defineEmits<{ action: [payload: ViewerToolbarActionPayload] }>()
const info = computed(() => props.tab.petInfo)
const fusion = computed(() => props.tab.fusionInfo)
const pending = computed(() => Boolean(props.tab.pendingFusionPetUnit))
const choices = computed(() => info.value?.unitOptions?.filter(item => item.unit && item.label) ?? [])
const current = computed(() => choices.value.find(item => item.available && item.unit === fusion.value?.petUnit))
const ready = computed(() => {
  const ids = props.tab.fusionSeriesIds
  return props.tab.viewType === 'PETCTFusion' && !pending.value &&
    Boolean(ids?.ctSeriesId && ids.petSeriesId && props.tab.fusionViewIds?.['fusion-overlay-ax']) &&
    info.value?.seriesId === ids?.petSeriesId && fusion.value?.petSeriesId === ids?.petSeriesId &&
    fusion.value?.ctSeriesId === ids?.ctSeriesId && current.value != null && info.value?.petUnit === current.value.unit
})
const maximum = computed(() => fusion.value?.petWindowMax)
const signedRange = computed(() => {
  const low = fusion.value?.petWindowMin
  const high = maximum.value
  if (low == null || high == null || !Number.isFinite(low) || !Number.isFinite(high) || low >= 0 || high <= low) return null
  return `−${-low} – ${high} ${current.value?.label}`
})
const rangeLimit = computed(() => {
  // The server clamps to the current control range, including fractional ranges.
  const control = info.value?.controlWindowMax
  return control ?? resolvePetRangeUpperLimit(maximum.value ?? 0, info.value?.autoWindowMax, current.value?.unit)
})
const canSetRange = computed(() => ready.value && fusion.value?.petWindowMin === 0 &&
  Number.isFinite(maximum.value) && Number(maximum.value) > 0 &&
  Number.isFinite(rangeLimit.value) && rangeLimit.value >= PET_MINIMUM_SPAN)
// Hide float32 noise around the display limit. Keep the confirmed value untouched
// and compare with its displayed form so opening the panel never edits it.
const displayMaximum = computed(() => {
  if (!canSetRange.value || maximum.value == null) return null
  const rounded = Number(maximum.value.toPrecision(7))
  return rounded <= rangeLimit.value && Math.abs(rounded - maximum.value) <= maximum.value * 2 ** -23
    ? rounded
    : maximum.value
})
const draft = ref('')
// Never commit an edit after its source, unit or confirmed range has changed.
const editKey = computed(() => JSON.stringify([
  props.tab.key, props.tab.fusionViewIds, props.tab.sourceRevision, props.tab.fusionSeriesIds,
  current.value?.unit, pending.value, canSetRange.value, maximum.value, rangeLimit.value
]))
watch(editKey, () => {
  draft.value = String(displayMaximum.value ?? '')
}, { immediate: true, flush: 'sync' })
const valid = computed(() => canSetRange.value && validPetInterval(0, Number(draft.value)) &&
  Number(draft.value) <= rangeLimit.value)
const canReset = computed(() => {
  if (!ready.value) return false
  const unit = petDisplayReset(info.value).petUnit
  const option = choices.value.find(item => item.available && item.unit === unit)
  const high = option?.autoWindowMax ?? (current.value?.unit === unit ? info.value?.autoWindowMax : null)
  return !!option && Number.isFinite(high) && Number(high) > 0
})
function changeUnit(unit: string) {
  if (!ready.value || current.value?.unit === unit || !choices.value.some(item => item.unit === unit && item.available)) return
  emit('action', { action: 'fusionPetUnit', value: `fusionPetUnit:${unit}` })
}
function apply() {
  if (valid.value && Number(draft.value) !== displayMaximum.value) {
    emit('action', { action: 'fusionPetWindow', value: `fusionPetWindow:0:${Number(draft.value)}` })
  }
}
</script>

<template>
  <div class="mobile-pet-display" data-testid="mobile-fusion-display" :aria-busy="pending">
    <p v-if="pending" role="status">{{ isZh ? '正在同步 PET 单位…' : 'Updating PET units…' }}</p>
    <p v-else-if="!ready" role="status">{{ isZh ? '暂时无法核对 PET 单位。' : 'PET units cannot be verified yet.' }}</p>
    <template v-else>
      <p>{{ isZh ? '单位和显示上限同时应用于 PET、融合及 MIP。' : 'Unit and upper limit apply to PET, fusion and MIP.' }}</p>
      <div class="mobile-pet-display__units" role="group" :aria-label="isZh ? '单位' : 'Unit'">
        <button
          v-for="item in choices"
          :key="item.unit"
          type="button"
          :data-testid="`mobile-pet-unit-${item.unit}`"
          :aria-pressed="current?.unit === item.unit"
          :disabled="!item.available"
          :title="item.available ? item.label : item.reason || item.label"
          @click="changeUnit(item.unit)"
        >{{ item.label }}</button>
      </div>
      <p v-if="choices.some(item => !item.available)">
        {{ isZh ? '灰显的单位缺少可用的换算信息。' : 'Dimmed units lack conversion data.' }}
      </p>
      <form v-if="canSetRange" :key="editKey" @submit.prevent="apply">
        <label for="mobile-pet-upper">{{ isZh ? '显示上限' : 'Display upper limit' }} · {{ current?.label }}</label>
        <div class="mobile-pet-display__range">
          <input
            id="mobile-pet-upper"
            data-testid="mobile-pet-upper"
            type="number"
            inputmode="decimal"
            :min="PET_MINIMUM_SPAN"
            :max="rangeLimit"
            step="any"
            :value="draft"
            aria-describedby="mobile-pet-range-note"
            :aria-invalid="!valid"
            @input="draft = ($event.target as HTMLInputElement).value"
          />
          <button type="button" data-testid="mobile-pet-upper-apply" :disabled="!valid || Number(draft) === displayMaximum" @click="apply">
            {{ isZh ? '应用' : 'Apply' }}
          </button>
        </div>
        <p id="mobile-pet-range-note">
          {{ isZh
            ? `下限固定为 0。上限可设为 ${PET_MINIMUM_SPAN} 至 ${rangeLimit}。`
            : `Lower limit is 0. Set the upper limit from ${PET_MINIMUM_SPAN} to ${rangeLimit}.` }}
        </p>
      </form>
      <p v-else-if="signedRange" data-testid="mobile-pet-signed-range">
        {{ signedRange }}
        {{ isZh ? '当前范围包含负值，无法单独编辑上限。' : 'This range includes negative values. The upper limit cannot be edited separately.' }}
      </p>
      <p id="mobile-pet-reset-note">
        <template v-if="canReset">
          {{ isZh
            ? '重置将恢复默认单位、范围和 PET 首选色图，融合色图恢复为 HotIron。保留 MIP 色图和配准。'
            : 'Reset restores the default unit, range and preferred PET colors. Fusion returns to HotIron. MIP colors and registration stay unchanged.' }}
        </template>
        <template v-else>{{ isZh ? '缺少默认显示范围，暂时无法重置。' : 'The default range is unavailable. Reset is disabled.' }}</template>
      </p>
      <button
        type="button"
        aria-describedby="mobile-pet-reset-note"
        :disabled="!canReset"
        data-testid="mobile-fusion-pet-display-reset"
        @click="canReset && emit('action', { action: 'fusionPetDisplayReset' })"
      >{{ isZh ? '重置 PET 显示' : 'Reset PET display' }}</button>
    </template>
  </div>
</template>

<style scoped>
.mobile-pet-display {
  display: grid;
  gap: 8px;
  padding: 4px;
  color: var(--theme-text-primary);
  font-size: 13px;
}
.mobile-pet-display p {
  margin: 0;
  color: var(--theme-text-secondary);
  line-height: 1.45;
  overflow-wrap: anywhere;
}
.mobile-pet-display__units,
.mobile-pet-display__range {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 6px;
}
.mobile-pet-display__range {
  grid-template-columns: minmax(0, 1fr) minmax(80px, auto);
  margin: 6px 0;
}
.mobile-pet-display button,
.mobile-pet-display input {
  min-height: 44px;
  min-width: 0;
  border: 1px solid var(--theme-border-soft);
  border-radius: 8px;
  background: var(--theme-surface-card);
  color: inherit;
  padding: 7px;
  overflow-wrap: anywhere;
}
.mobile-pet-display input { font-size: 16px; }
.mobile-pet-display button { font-weight: 800; }
.mobile-pet-display button[aria-pressed="true"] {
  border-color: var(--theme-accent);
  background: color-mix(in srgb, var(--theme-accent) 18%, var(--theme-surface-card));
}
.mobile-pet-display button:disabled { opacity: .52; }
</style>
