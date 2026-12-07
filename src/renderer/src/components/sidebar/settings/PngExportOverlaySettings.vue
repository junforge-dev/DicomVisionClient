<script setup lang="ts">
import type { ExportPreference } from '../../../composables/ui/useUiPreferences'

type OverlayPreference = Pick<ExportPreference, 'includePngDirections' | 'includePngScale'>
defineProps<{ preference: OverlayPreference; zh: boolean; mobile?: boolean }>()
const emit = defineEmits<{ patch: [patch: Partial<OverlayPreference>] }>()
const options = [
  { key: 'includePngDirections', id: 'directions', en: 'Include PNG directions', zh: 'PNG 包含方位标记' },
  { key: 'includePngScale', id: 'scale', en: 'Include PNG scale bar', zh: 'PNG 包含比例尺' }
] as const
</script>

<template>
  <div class="png-export-overlays">
    <label v-for="option in options" :key="option.key">
      {{ zh ? option.zh : option.en }}
      <input type="checkbox" :data-testid="(mobile ? 'mobile-' : '') + 'settings-export-png-' + option.id"
        :checked="preference[option.key] ?? true"
        @change="emit('patch', { [option.key]: ($event.target as HTMLInputElement).checked })" />
    </label>
  </div>
</template>

<style scoped>
.png-export-overlays { display: grid; gap: 6px; }
label {
  display: flex; align-items: center; justify-content: space-between; gap: 12px; min-height: 44px; padding: 6px 12px;
  border: 1px solid var(--theme-border-soft); border-radius: 6px; background: var(--theme-surface-panel);
  color: var(--theme-text-primary); font-size: .875rem; font-weight: 600; cursor: pointer;
}
input { flex: none; width: 1rem; height: 1rem; accent-color: var(--theme-accent); }
input:focus-visible { outline: 2px solid var(--theme-accent); outline-offset: 2px; }
</style>
