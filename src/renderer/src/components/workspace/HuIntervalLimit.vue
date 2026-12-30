<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { MPR_SEGMENTATION_HU_LIMITS } from '../../types/viewer'

const props = defineProps<{ lower: number; upper?: number; zh: boolean; mobile?: boolean; busy?: boolean }>()
const emit = defineEmits<{ commit: [upper: number | undefined] }>()
const draft = ref('')
const limit = MPR_SEGMENTATION_HU_LIMITS.max
function restore() {
  draft.value = props.upper === undefined ? '' : String(props.upper)
}
watch(() => [props.lower, props.upper], restore, { immediate: true })
const parsed = computed(() => {
  const raw = draft.value.trim().replace(/^−/, '-').replace(',', '.')
  const value = Number(raw)
  if (/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(raw) && props.lower < value && value <= limit) return value
})
const invalid = computed(() => !!draft.value.trim() && parsed.value === undefined)
function commit() {
  if (!props.busy && parsed.value !== undefined && parsed.value !== props.upper) emit('commit', parsed.value)
}
function toggleSign() {
  const text = draft.value.trim()
  draft.value = /^[-−]/.test(text) ? text.slice(1) : '-' + text.replace(/^\+/, '')
}
</script>

<template>
  <div class="hu-limit" :class="{ 'hu-limit--mobile': mobile }" @click.stop>
    <label>
      <span>HU ≤</span>
      <input v-model="draft" type="text" inputmode="decimal" autocomplete="off"
        data-testid="mpr-hu-upper" :aria-label="zh ? '上限（含，HU）' : 'Upper limit (inclusive, HU)'"
        :placeholder="zh ? '不限' : 'None'" :aria-invalid="invalid"
        @keydown.enter.stop.prevent="commit" @keydown.esc.stop.prevent="restore" />
    </label>
    <button v-if="mobile" type="button" :aria-label="zh ? '切换上限正负号' : 'Change upper limit sign'"
      @click="toggleSign">±</button>
    <button type="button" class="hu-limit__apply" data-testid="mpr-hu-upper-apply" :disabled="busy || parsed === undefined || parsed === upper"
      @click="commit">{{ zh ? '应用' : 'Set' }}</button>
    <button v-if="upper !== undefined" type="button" data-testid="mpr-hu-upper-clear" :disabled="busy"
      :aria-label="zh ? '移除上限' : 'Remove upper limit'" :title="zh ? '移除上限' : 'Remove upper limit'"
      @click="emit('commit', undefined)">×</button>
    <span v-if="invalid" class="hu-limit__error" role="status">{{ zh ? '请输入有效上限' : 'Enter a valid limit' }}
      ({{ lower }}, {{ limit }}] HU</span>
  </div>
</template>

<style scoped>
.hu-limit, .hu-limit label { display: flex; align-items: center; gap: 5px; min-width: 0; }
.hu-limit {
  flex-wrap: wrap;
  font-size: 12px;
  font-weight: 600;
  color: var(--theme-text-secondary);
}
.hu-limit label { flex: 1; white-space: nowrap; }
.hu-limit input, .hu-limit button {
  min-width: 0;
  height: 28px;
  border-radius: 6px;
  border: 1px solid var(--theme-border-soft);
  color: var(--theme-text-primary);
  background: var(--theme-surface-card);
  padding-inline: 6px;
}
.hu-limit input { flex: 1; width: 0; text-align: right; font-variant-numeric: tabular-nums; }
.hu-limit button { min-width: 28px; }
.hu-limit button:not(:disabled) { cursor: pointer; }
.hu-limit button.hu-limit__apply:not(:disabled) { background: var(--theme-accent); color: white; }
.hu-limit button:disabled { opacity: .6; }
.hu-limit--mobile input { font-size: 16px; }
.hu-limit--mobile button, .hu-limit--mobile input { height: 40px; }
.hu-limit--mobile button { min-width: 38px; }
.hu-limit__error { flex-basis: 100%; }
</style>
