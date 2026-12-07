<script setup lang="ts">
import { computed, ref } from 'vue'
import { useQaNumberFormat } from '../../../composables/qa/useQaNumberFormat'
import QaPrintPreview from './QaPrintPreview.vue'
import AppIcon from '../../AppIcon.vue'
import type { QaWaterAnalysis } from '../../../types/viewer'
import type { QaReportKind } from '../../../composables/qa/qaReportCapture'
import { qaReportDocument, isAirRow, type QaReportRow } from '../../../composables/qa/qaReportDocument'

const props = defineProps<{ analysis: QaWaterAnalysis; rows: QaReportRow[]; warning: string; zh: boolean }>()
const formatNumber = useQaNumberFormat()
const kinds = computed(() => (['water','air'] as const).filter(k => props.rows.some(r => isAirRow(r.key) === (k === 'air'))))
const html = ref(''), error = ref(false)
const title = computed(() => props.zh ? 'QA 报告预览' : 'QA report preview')
function buttonLabel(k: QaReportKind) {
  return props.zh ? `预览${k === 'air' ? '空气' : '水模'} QA 报告` : `Preview ${k} QA report`
}
async function open(k: QaReportKind) {
  const analysis = props.analysis
  error.value = false
  try {
    const { captureQaReportImage } = await import('../../../composables/qa/qaReportCapture')
    if (analysis !== props.analysis) throw new Error('Source changed')
    const image = captureQaReportImage(analysis, k)
    html.value = qaReportDocument(analysis, k, image, props.rows, props.warning, props.zh, formatNumber)
  } catch { error.value = true }
}
</script>

<template>
  <div v-if="analysis.sample && analysis.source" class="qa-export">
    <button v-for="k in kinds" :key="k" type="button" :aria-label="buttonLabel(k)" :title="buttonLabel(k)" @click="open(k)">
      <AppIcon name="print" :size="15" />
      {{ k === 'air' ? (zh ? '空气' : 'Air') : (zh ? '水模' : 'Water') }}
    </button>
    <span v-if="error" role="alert">{{ zh ? '未能捕获匹配的切片，请重新分析。' : 'Matching slice unavailable. Run the analysis again.' }}</span>
  </div>
  <QaPrintPreview v-if="html" :html="html" :title="title" :zh="zh" @error="error=true" @close="html=''" />
</template>

<style scoped>
.qa-export, header, button { display:flex; align-items:center; gap:6px }
.qa-export { flex-wrap:wrap; margin:6px 12px }
button { padding:4px 7px; border:1px solid var(--theme-border-soft); border-radius:4px; color:var(--theme-text-primary); background:var(--theme-surface-panel); cursor:pointer }
button:disabled { opacity:.5; cursor:default }
</style>
