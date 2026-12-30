<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import type { PetInfo } from '../../../types/viewer'
import { petAutoRange, petIntensityText, petRangeRequest, type PetRangePresentation } from '../../../composables/workspace/operations/petIntensityRange'

const props = defineProps<{
  info: PetInfo
  owner: string
  zh: boolean
  busy?: boolean
  presentation?: PetRangePresentation
  mobile?: boolean
}>()
const emit = defineEmits<{ select: [value: string] }>()
const low = ref('')
const high = ref('')
const unit = computed(() => props.info.petUnitLabel || props.info.petUnit)
const range = computed(() => petRangeRequest(`${low.value}:${high.value}`))
const owner = computed(() => JSON.stringify([props.owner, props.info.seriesId, props.info.petUnit, props.busy]))
const disabled = computed(() => props.busy || !props.info.supportsPetWindowCheck || !props.info.petUnit)
const presentation = computed(() => props.presentation ?? 'ready')
const waiting = ref('')
const retry = ref(false)
const confirmed = ref(false)
const unavailable = computed(() => disabled.value || !!waiting.value || !confirmed.value)
const binding = computed(() => JSON.stringify([
  owner.value, props.info.petWindowMin, props.info.petWindowMax,
  props.info.supportsPetWindowCheck, petAutoRange(props.info),
  props.info.unitOptions?.filter(option => option.available).map(option => option.unit)
]))

// A replacement bitmap can arrive between pointerdown and click. Keep a
// single choice only for the same previously confirmed range and volume.
// The caller still resolves the actual painted target at dispatch.
let timer: ReturnType<typeof setTimeout> | undefined
let deadline = 0
function clearWaiting() {
  if (timer !== undefined) clearTimeout(timer)
  timer = undefined
  waiting.value = ''
}
watch([binding, presentation], ([key, state], [previous]) => {
  if (key !== previous || state === 'blocked') {
    clearWaiting()
    confirmed.value = false
    retry.value = false
  }
  if (state !== 'ready' || disabled.value) return
  confirmed.value = true
  if (!waiting.value) return
  const value = waiting.value
  clearWaiting()
  if (Date.now() >= deadline) retry.value = true
  else emit('select', value)
}, { immediate: true })
onBeforeUnmount(clearWaiting)

function submit(value: string) {
  if (unavailable.value) return
  retry.value = false
  if (presentation.value === 'ready') {
    emit('select', value)
  } else if (presentation.value === 'refreshing') {
    waiting.value = value
    deadline = Date.now() + 3000
    timer = setTimeout(() => {
      clearWaiting()
      retry.value = true
    }, 3000)
  }
}
const dirty = computed(() => low.value !== petIntensityText(props.info.petWindowMin) ||
  high.value !== petIntensityText(props.info.petWindowMax))
function restore() {
  low.value = petIntensityText(props.info.petWindowMin)
  high.value = petIntensityText(props.info.petWindowMax)
}
watch([owner, () => props.info.petWindowMin, () => props.info.petWindowMax], restore, { immediate: true })
function apply() {
  const next = range.value
  if (!next || unavailable.value || !dirty.value) return
  submit(`petWindow:${next.petWindowMin}:${next.petWindowMax}`)
}
function changeUnit(event: Event) {
  const select = event.target as HTMLSelectElement
  const next = select.value
  select.value = props.info.petUnit ?? ''
  if (!unavailable.value && next !== props.info.petUnit && props.info.unitOptions?.some(o => o.available && o.unit === next)) {
    restore()
    submit(`petUnit:${next}`)
  }
}
function auto() {
  if (unavailable.value || !petAutoRange(props.info)) return
  restore()
  submit('petWindow:auto')
}
function toggle(text: string) {
  const value = text.trim()
  return /^[-−]/.test(value) ? value.slice(1) : '-' + value.replace(/^\+/, '')
}
</script>

<template>
  <div :key="owner" class="pet-interval" :class="{ 'pet-interval--touch': mobile }"
    role="group" :aria-label="zh ? 'PET 显示范围' : 'PET display range'" :aria-busy="busy || presentation !== 'ready'">
    <label v-if="mobile && info.unitOptions?.length" class="pet-interval__unit">
      {{ zh ? 'PET 单位' : 'PET unit' }}
      <select :value="info.petUnit" :disabled="unavailable" data-testid="pet-range-unit" @change="changeUnit">
        <option v-for="option in info.unitOptions" :key="option.unit" :value="option.unit"
          :disabled="!option.available" :title="option.reason || undefined">{{ option.label }}</option>
      </select>
    </label>
    <div v-else class="pet-interval__unit">{{ zh ? '显示范围' : 'Display range' }} <strong>{{ unit }}</strong></div>
    <div class="pet-interval__pair" @keydown.enter.prevent="apply" @keydown.esc.stop="restore">
      <label>
        {{ zh ? '下限' : 'Lower' }}
        <input v-model="low" inputmode="decimal" autocomplete="off" data-testid="pet-range-low"
          :disabled="disabled || !!waiting" :aria-invalid="dirty && !range" />
      </label>
      <button v-if="mobile" type="button" :disabled="disabled || !!waiting"
        :aria-label="zh ? '切换下限正负号' : 'Change lower sign'" @click="low = toggle(low)">±</button>
      <label>
        {{ zh ? '上限' : 'Upper' }}
        <input v-model="high" inputmode="decimal" autocomplete="off" data-testid="pet-range-high"
          :disabled="disabled || !!waiting" :aria-invalid="dirty && !range" />
      </label>
      <button v-if="mobile" type="button" :disabled="disabled || !!waiting"
        :aria-label="zh ? '切换上限正负号' : 'Change upper sign'" @click="high = toggle(high)">±</button>
    </div>
    <div class="pet-interval__actions">
      <button type="button" data-testid="pet-range-auto" :disabled="unavailable || !petAutoRange(info)" @click="auto">
        {{ zh ? '自动范围' : 'Auto range' }}
      </button>
      <button type="button" data-testid="pet-range-apply" :disabled="unavailable || !range || !dirty" @click="apply">
        {{ zh ? '应用' : 'Apply' }}
      </button>
    </div>
    <span class="pet-interval__note" role="status">
      <template v-if="busy">{{ zh ? '正在转换单位…' : 'Converting units…' }}</template>
      <template v-else-if="retry">{{ zh ? '影像更新较慢，请重试。' : 'Image delayed. Please retry.' }}</template>
      <template v-else-if="waiting">{{ zh ? '画面更新后应用…' : 'Applying after redraw…' }}</template>
      <template v-else-if="presentation !== 'ready'">{{ zh ? '正在更新影像…' : 'Updating image…' }}</template>
      <template v-else-if="dirty && !range">{{ zh ? '请填写数字，上限至少比下限大 0.000001。' : 'Enter numbers at least 0.000001 apart, lower first.' }}</template>
      <template v-else-if="dirty">{{ zh ? '当前' : 'Current' }} {{ petIntensityText(info.petWindowMin) }} – {{ petIntensityText(info.petWindowMax) }} {{ unit }}</template>
    </span>
  </div>
</template>

<style scoped>
.pet-interval {
  --control-size: 30px;
  display: grid;
  min-width: 0;
  width: 100%;
  gap: 8px;
  font-size: 12px;
  color: var(--theme-text-secondary);
  font-variant-numeric: tabular-nums;
}
.pet-interval--touch { --control-size: 44px; gap: 12px; font-size: 14px; padding-block: 6px; }
.pet-interval__unit, .pet-interval__pair, .pet-interval__actions {
  display: grid;
  gap: 8px;
  min-width: 0;
  align-items: end;
  grid-template-columns: repeat(2, minmax(0, 1fr));
}
.pet-interval__unit { grid-template-columns: auto minmax(0, 1fr); align-items: center; }
.pet-interval__unit strong { color: var(--theme-text-primary); overflow-wrap: anywhere; text-align: right; }
.pet-interval--touch .pet-interval__pair { grid-template-columns: repeat(2, minmax(0, 1fr) 44px); gap: 6px; }
.pet-interval__pair label { display: grid; min-width: 0; gap: 4px; }
.pet-interval :is(button, input, select) {
  appearance: auto;
  min-height: var(--control-size);
  box-sizing: border-box;
  width: 100%;
  min-width: 0;
  border: 1px solid var(--theme-border-strong);
  border-radius: 8px;
  background: var(--theme-surface-card);
  padding-inline: 7px;
  color: var(--theme-text-primary);
  font: inherit;
}
.pet-interval--touch :is(input, select) { font-size: 16px; }
.pet-interval input { text-align: right; }
.pet-interval button { cursor: pointer; }
.pet-interval button:disabled { opacity: .6; cursor: default; }
.pet-interval__actions button:last-child:enabled {
  border-color: var(--theme-selection-border);
  background: var(--theme-selection-surface);
}
.pet-interval :focus-visible { outline: 2px solid var(--theme-focus-ring); outline-offset: 1px; }
.pet-interval__note { line-height: 1.3; min-height: 1.3em; color: var(--theme-text-secondary); overflow-wrap: anywhere; }
</style>
