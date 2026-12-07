<script setup lang="ts">
import { viewerRuntime } from '../../../platform/runtime'

defineProps<{ enabled?: boolean; zh: boolean; mobile?: boolean }>()
const emit = defineEmits<{ change: [enabled: boolean] }>()
const available = viewerRuntime.platform === 'desktop' && typeof window.viewerApi?.openExportLocation === 'function'
</script>

<template>
  <label v-if="available" class="reveal-png-setting">
    {{ zh ? '保存 PNG 后在文件管理器中显示' : 'Show PNG in file manager after saving' }}
    <input type="checkbox" :checked="enabled === true"
      :data-testid="mobile ? 'mobile-settings-reveal-png-after-save' : 'settings-reveal-png-after-save'"
      @change="emit('change', ($event.target as HTMLInputElement).checked)" />
  </label>
</template>

<style scoped>
.reveal-png-setting {
  display: flex; align-items: center; justify-content: space-between; gap: 12px; min-height: 44px; padding: 6px 12px;
  background: var(--theme-surface-panel); border: 1px solid var(--theme-border-soft); border-radius: 6px;
  color: var(--theme-text-primary); font-size: .875rem; font-weight: 600; cursor: pointer;
}
input { flex: none; width: 1rem; height: 1rem; accent-color: var(--theme-accent); }
input:focus-visible { outline: 2px solid var(--theme-accent); outline-offset: 2px; }
</style>
