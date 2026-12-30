<script setup lang="ts">
import { ref, watch } from 'vue'

const props = defineProps<{ signed: boolean; zh: boolean; current: number; upper?: number; inline?: boolean; disabled?: boolean }>()
const field = ref<HTMLElement | null>(null)

// Keep partial edits across unrelated image arrivals and rotating status
// controls. A new volume, region or limit must never inherit the old draft.
const pending = ref<string>()
function capture(event: Event) {
  if (!props.disabled && event.target instanceof HTMLInputElement) {
    pending.value = event.type === 'input' ? event.target.value : undefined
  }
}
watch(() => props.upper, () => { pending.value = undefined })
watch(() => props.current, current => {
  if (Number(pending.value) !== current) pending.value = undefined
})

// Decimal keyboards on phones need not have a minus key. Preserve focus so a
// still-positive draft isn't committed before the user can change its sign.
function toggleSign() {
  const input = field.value?.querySelector('input')
  if (props.disabled || !input || input.disabled || input.readOnly || !Number.isFinite(input.valueAsNumber)) return
  input.valueAsNumber = -input.valueAsNumber
  input.dispatchEvent(new Event('input', { bubbles: true }))
  input.dispatchEvent(new Event('change', { bubbles: true }))
}
</script>

<template>
  <div ref="field" class="threshold-number" :class="{ 'threshold-number--signed': signed, 'threshold-number--inline': signed && inline }"
    @input.capture="capture" @change.capture="capture" @blur.capture="capture">
    <slot :value="pending ?? current" />
    <button v-if="signed" type="button" :disabled="disabled" data-testid="mpr-hu-lower-sign"
      :aria-label="zh ? '切换下限正负号' : 'Change lower limit sign'"
      @pointerdown.stop @mousedown.stop.prevent @click.stop="toggleSign">
      <span v-if="inline">HU </span>±
      <small v-if="inline && upper !== undefined">≤ {{ upper }}</small>
    </button>
  </div>
</template>

<style scoped>
.threshold-number { min-width: 0; }
.threshold-number--signed {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 38px;
  align-items: center;
  gap: 5px;
}
.threshold-number--signed :deep(input) {
  grid-area: auto;
  padding-inline: 4px;
  font-size: 16px;
  height: 40px;
}
.threshold-number :deep(input[aria-invalid=true]) {
  border-color: var(--theme-danger, #f87979);
}
button {
  width: 100%;
  height: 40px;
  border-radius: 6px;
  border: 1px solid var(--theme-border-soft);
  color: var(--theme-text-primary);
  background: var(--theme-surface-card);
  font-size: 14px;
  font-weight: 600;
}
.threshold-number--inline { display: contents; }
.threshold-number--inline button {
  order: -1;
  padding: 0;
  font-size: 12px;
  font-weight: 750;
  line-height: 14px;
  font-variant-numeric: tabular-nums;
}
.threshold-number--inline small {
  display: block;
  font-size: 10px;
  overflow-wrap: anywhere;
}
</style>
