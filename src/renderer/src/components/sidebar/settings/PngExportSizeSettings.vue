<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import type { ExportPreference } from '../../../composables/ui/useUiPreferences'
import {
  DEFAULT_CUSTOM_PNG_LONG_EDGE, isPngLongEdge, MAX_PNG_LONG_EDGE, MIN_PNG_LONG_EDGE,
  PNG_PRESET_EDGES, type PngSizePreset
} from '../../../constants/pngExportSize'

type SizePreference = Pick<ExportPreference, 'pngSizePreset' | 'pngCustomLongEdge'>
const props = defineProps<{ preference: SizePreference; zh: boolean; mobile?: boolean }>()
const emit = defineEmits<{ patch: [patch: Partial<SizePreference>] }>()
const prefix = computed(() => props.mobile ? 'mobile-settings-png-' : 'settings-png-')
const preset = computed(() => props.preference.pngSizePreset ?? 'current')
const saved = computed(() => props.preference.pngCustomLongEdge ?? DEFAULT_CUSTOM_PNG_LONG_EDGE)
const options = computed<Array<{ value: PngSizePreset; label: string }>>(() => [
  { value: 'current', label: props.zh ? '当前尺寸' : 'Current size' },
  { value: 'hd', label: `HD (${PNG_PRESET_EDGES.hd} px)` },
  { value: '2k', label: `2K (${PNG_PRESET_EDGES['2k']} px)` },
  { value: '4k', label: `4K (${PNG_PRESET_EDGES['4k']} px)` },
  { value: 'custom', label: props.zh ? '自定义长边' : 'Custom long edge' }
])
const draft = ref(String(saved.value))
const restored = ref(false)
const valid = computed(() => /^\d+$/.test(draft.value) && isPngLongEdge(Number(draft.value)))
const range = `${MIN_PNG_LONG_EDGE}–${MAX_PNG_LONG_EDGE}`
watch([saved, preset], () => {
  draft.value = String(saved.value)
  restored.value = false
})

function selectPreset(event: Event) {
  const option = options.value.find(item => item.value === (event.target as HTMLSelectElement).value)
  if (!option) return
  // Older preferences may not have a custom edge yet.
  emit('patch', option.value === 'custom' && props.preference.pngCustomLongEdge === undefined
    ? { pngSizePreset: option.value, pngCustomLongEdge: saved.value } : { pngSizePreset: option.value })
}
function edit(event: Event) {
  draft.value = (event.target as HTMLInputElement).value
  restored.value = false
}
function commit() {
  if (!valid.value) {
    draft.value = String(saved.value)
    restored.value = true
    return
  }
  const edge = Number(draft.value)
  draft.value = String(edge)
  if (edge !== saved.value) emit('patch', { pngCustomLongEdge: edge })
}
</script>

<template>
  <div class="png-size-settings">
    <label :for="prefix + 'size-preset'">{{ zh ? 'PNG 导出尺寸' : 'PNG export size' }}</label>
    <select :id="prefix + 'size-preset'" :data-testid="prefix + 'size-preset'" :value="preset"
      :aria-describedby="prefix + 'size-hint'" @change="selectPreset">
      <option v-for="option in options" :key="option.value" :value="option.value">{{ option.label }}</option>
    </select>
    <p :id="prefix + 'size-hint'">{{ zh ? '按长边缩放，保持宽高比。放大不会增加细节。' : 'Sizes use the long edge. Aspect ratio is preserved. Enlarging does not add detail.' }}</p>
    <template v-if="preset === 'custom'">
      <label :for="prefix + 'custom-edge'">{{ zh ? '自定义长边' : 'Custom long edge' }} ({{ range }} px)</label>
      <input :id="prefix + 'custom-edge'" :data-testid="prefix + 'custom-long-edge'" :value="draft" type="text"
        inputmode="numeric" autocomplete="off" :aria-invalid="!valid" :aria-describedby="prefix + 'size-feedback'"
        @input="edit" @blur="commit" @keydown.enter.stop.prevent="commit" />
      <p :id="prefix + 'size-feedback'" :data-testid="prefix + 'size-feedback'" role="status" class="feedback">
        <template v-if="!valid">{{ zh ? `请输入 ${range} 范围内的整数。当前仍为 ${saved} px。` : `Enter a whole number from ${range} px. The saved size is still ${saved} px.` }}</template>
        <template v-else-if="restored">{{ zh ? `输入无效，已恢复为 ${saved} px。` : `Invalid size. Restored to ${saved} px.` }}</template>
      </p>
    </template>
  </div>
</template>

<style scoped>
.png-size-settings { display: grid; gap: .4rem; min-width: 0; }
label { color: var(--theme-text-primary); font-size: .875rem; font-weight: 600; }
select, input {
  width: 100%; min-width: 0; min-height: 40px; padding: .45rem .65rem; border-radius: 6px;
  border: 1px solid var(--theme-border-strong); background: var(--theme-surface-panel-strong-solid); color: var(--theme-text-primary);
}
select { appearance: auto; }
select:focus-visible, input:focus-visible { outline: 2px solid var(--theme-accent); outline-offset: 1px; }
p { margin: 0; color: var(--theme-text-secondary); font-size: .75rem; line-height: 1.5; }
p + label { margin-top: .3rem; }
.feedback { color: var(--theme-text-primary); }
input[aria-invalid="true"] { border-color: var(--theme-accent-warm); }
</style>
