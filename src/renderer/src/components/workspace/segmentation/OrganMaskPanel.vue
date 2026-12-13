<script setup lang="ts">
import { computed, inject } from 'vue'
import AppIcon from '../../AppIcon.vue'
import MaskArchiveActions from './MaskArchiveActions.vue'
import RadiomicsResults from './RadiomicsResults.vue'
import NoduleReviewPanel from './NoduleReviewPanel.vue'
import { ORGAN_MASKS } from '../../../composables/segmentation/useOrganMasks'
import { SINGLE_CT_ACTIVITY } from '../../../composables/segmentation/singleCtActivity'
import { useUiLocale } from '../../../composables/ui/useUiLocale'
import { organLabel, reasonLabel } from '../../../composables/segmentation/localAiPresentation'
const emit = defineEmits<{ close: []; openSettings: [] }>()
const props = defineProps<{ closable?: boolean }>()
const state = inject(ORGAN_MASKS, null)
const singleBusy = inject(SINGLE_CT_ACTIVITY, null)
const { locale } = useUiLocale()
const zh = computed(() => locale.value === 'zh-CN')
const historyLabels = computed(() => zh.value
  ? { undo: '撤销此影像源的蒙版更改', redo: '重做此影像源的蒙版更改' }
  : { undo: 'Undo source mask change', redo: 'Redo source mask change' })
const directions = ['undo', 'redo'] as const
const editLabel = computed(() => zh.value ? '在当前切片编辑所选蒙版' : 'Edit selected mask in current plane')
const canStartBrush = computed(() => state?.canEdit.value && !state.measuring.value && !state.detecting.value && !state.locating.value &&
  state.masks.value.some(mask => mask.id === state.selectedId.value && mask.visible))
function editSelection() {
  if (state?.startBrushOnSelection() && props.closable) emit('close')
}
const value = (event: Event): string => (event.target as HTMLInputElement).value
const displayName = (mask: { label: string; organ_code: string }): string =>
  mask.label === mask.organ_code ? (zh.value ? organLabel(mask.organ_code) : mask.organ_code.replaceAll('_', ' ')) : mask.label
</script>

<template>
  <section class="organ-mask-panel" data-testid="organ-mask-panel" :data-editable="state?.canEdit.value ? 'true' : 'false'">
    <header><h3>{{ zh ? '器官蒙版' : 'Organ Masks' }}</h3>
      <template v-if="state">
        <button v-for="direction in directions" :key="direction" type="button" :data-testid="`organ-mask-${direction}`"
          :title="historyLabels[direction]" :aria-label="historyLabels[direction]"
          :disabled="!(direction === 'undo' ? state.canUndo : state.canRedo).value" @click="state.moveHistory(direction)">
          <AppIcon :name="direction" :size="18" />
        </button>
      </template>
      <button type="button" data-testid="organ-mask-refresh" :title="zh ? '刷新' : 'Refresh'" :aria-label="zh ? '刷新' : 'Refresh'" @click="state?.refresh()"><AppIcon name="sync" :size="18" /></button>
      <button v-if="closable" type="button" :title="zh ? '关闭' : 'Close'" :aria-label="zh ? '关闭' : 'Close'" @click="emit('close')"><AppIcon name="close" :size="18" /></button>
    </header>
    <MaskArchiveActions v-if="state" :zh="zh" />
    <div v-if="state" class="organ-display">
      <select v-model="state.mode.value" data-testid="organ-mask-mode" :aria-label="zh ? '显示模式' : 'Display mode'">
        <option value="fill">{{ zh ? '填充' : 'Fill' }}</option><option value="outline">{{ zh ? '轮廓' : 'Outline' }}</option>
      </select>
      <label>{{ zh ? '不透明度' : 'Opacity' }}<input data-testid="organ-mask-opacity" type="range" min="0" max="100" :value="state.opacity.value * 100" @input="state.opacity.value = Number(value($event)) / 100" /></label>
    </div>
    <ul v-if="state?.masks.value.length" class="organ-list">
      <li v-for="mask in state.masks.value" :key="mask.id" :data-mask-id="mask.id" :data-mask-revision="mask.revision" :data-selected="state.selectedId.value === mask.id">
        <button type="button" :data-testid="`organ-mask-select-${mask.id}`" :aria-pressed="state.selectedId.value === mask.id" :title="displayName(mask)" @click="state.selectedId.value = mask.id"><AppIcon :name="state.selectedId.value === mask.id ? 'check' : 'segmentation'" :size="16" /></button>
        <input type="color" :data-testid="`organ-mask-color-${mask.id}`" :value="mask.color" :aria-label="`${displayName(mask)} ${zh ? '颜色' : 'color'}`" :disabled="!state.canEdit.value" @change="state.style(mask.id, { color: value($event) })" />
        <input type="text" :data-testid="`organ-mask-name-${mask.id}`" :value="displayName(mask)" maxlength="4096" :aria-label="zh ? '器官名称' : 'Organ name'" :disabled="!state.canEdit.value" @change="state.style(mask.id, { label: value($event) })" />
        <input type="checkbox" :data-testid="`organ-mask-visible-${mask.id}`" :checked="mask.visible" :aria-label="`${displayName(mask)} ${zh ? '可见' : 'visible'}`" :disabled="!state.canEdit.value" @change="state.style(mask.id, { visible: ($event.target as HTMLInputElement).checked })" />
      </li>
    </ul>
    <p v-else>{{ zh ? '暂无器官蒙版' : 'No organ masks' }}</p>
    <template v-if="state?.selectedId.value">
      <button type="button" class="measure" data-testid="organ-mask-edit" :disabled="!canStartBrush" @click="editSelection">
        <AppIcon name="annotate" :size="16" />{{ editLabel }}
      </button>
      <button type="button" class="measure" :disabled="!state.canEdit.value || state.measuring.value || !!singleBusy" @click="!singleBusy && state.measure()">
        {{ state.measuring.value ? (zh ? '计算中…' : 'Calculating…') : (zh ? '计算 CT 影像组学特征' : 'Calculate CT radiomics') }}
      </button>
      <p v-if="state.measurementError.value" role="status">{{ reasonLabel(state.measurementError.value, zh) }}</p>
      <RadiomicsResults v-if="state.report.value" :report="state.report.value" :zh="zh"/>
    </template>
    <p v-if="state?.error.value" role="status">{{ reasonLabel(state.error.value, zh) }}</p>
    <p v-else-if="state && !state.canEdit.value && state.masks.value.length" role="status">{{ zh ? '等待确认切片' : 'Waiting for confirmed slice' }}</p>
    <button v-if="closable && state?.error.value === 'local_ai_unavailable'" type="button"
      class="measure" data-testid="organ-mask-open-ai-settings" @click="emit('openSettings')">
      <AppIcon name="settings" :size="16" />{{ zh ? '打开本地 AI 设置' : 'Open local AI settings' }}
    </button>
    <NoduleReviewPanel v-if="!closable"/>
  </section>
</template>

<style scoped>
.organ-mask-panel { min-width: 0; color: var(--theme-text-primary); background: var(--theme-surface-panel-solid); padding: 12px; }
header { display: flex; align-items: center; gap: 8px; }
h3 { flex: 1; margin: 0; font-size: 14px; }
button { display: inline-flex; align-items: center; justify-content: center; width: 30px; height: 30px; flex-shrink: 0; }
.organ-display { display: flex; align-items: center; gap: 12px; padding: 12px 0; }
.organ-display label { display: flex; align-items: center; gap: 8px; font-size: 12px; min-width: 0; }
input[type=range] { width: 100%; min-width: 40px; max-width: 120px; }
select, input[type=text] { min-width: 0; background: var(--theme-surface-panel-solid); border: 1px solid var(--theme-border-soft); border-radius: 4px; padding: 4px; color: inherit; }
.organ-list { max-height: 45vh; overflow-y: auto; padding: 0; margin: 0; list-style: none; }
li { display: grid; grid-template-columns: 30px 28px minmax(0, 1fr) 24px; gap: 6px; align-items: center; min-height: 40px; border-bottom: 1px solid var(--theme-border-soft); }
li[data-selected=true] { background: color-mix(in srgb, var(--theme-accent) 12%, transparent); }
input[type=color] { width: 26px; height: 26px; padding: 0; border: 0; background: none; }
input[type=checkbox] { width: 16px; height: 16px; }
input:disabled, button:disabled { opacity: .55; }
p { font-size: 12px; margin: 8px 0 0; overflow-wrap: anywhere; }
.measure { width: auto; max-width: 100%; padding: 0 8px; margin-top: 8px; }
</style>
