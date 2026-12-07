<script setup lang="ts">
import { VDialog } from 'vuetify/components'
import AppIcon from '../../AppIcon.vue'
import MtfCurvePanelContent from '../../workspace/results/MtfCurvePanelContent.vue'
import { useUiLocale } from '../../../composables/ui/useUiLocale'
import type { MtfCommitPayload, ViewerMtfItem } from '../../../types/viewer'

defineProps<{ isOpen: boolean; mtfItem: ViewerMtfItem | null }>()
const emit = defineEmits<{ close: []; reanalyze: [payload: MtfCommitPayload] }>()
const { locale, overlayCopy } = useUiLocale()
</script>

<template>
  <VDialog :model-value="isOpen" max-width="520" :aria-label="overlayCopy.mtfCurveTitle"
    @update:model-value="open => { if (!open) emit('close') }">
    <section class="mtf-mobile-result">
      <header>
        <strong>{{ overlayCopy.mtfCurveTitle }}</strong>
        <button type="button" :aria-label="locale === 'zh-CN' ? '关闭 MTF 曲线' : 'Close MTF curve'"
          @click="emit('close')"><AppIcon name="close" :size="18" /></button>
      </header>
      <MtfCurvePanelContent :mtf-item="mtfItem" :hide-actions="true" @reanalyze="emit('reanalyze', $event)" />
    </section>
  </VDialog>
</template>

<style scoped>
.mtf-mobile-result {
  display: flex;
  flex-direction: column;
  height: min(620px, calc(100dvh - 48px));
  padding: 12px;
  background: var(--theme-surface-panel-strong-solid);
  color: var(--theme-text-primary);
  border: 1px solid var(--theme-border-soft);
  border-radius: 8px;
}
header { display: flex; align-items: center; justify-content: space-between; flex: none; }
button { width: 44px; height: 44px; display: grid; place-items: center; }
</style>
