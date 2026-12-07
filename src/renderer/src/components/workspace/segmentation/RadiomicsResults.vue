<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import type { RadiomicsReport } from '@shared/generated/backendApi'
import AppIcon from '../../AppIcon.vue'
import { useUiPreferences } from '../../../composables/ui/useUiPreferences'
import { radiomicsCsv } from '../../../composables/segmentation/radiomicsCsv'
import { saveExportedFile } from '../../../platform/exporting'

const props = defineProps<{ report: RadiomicsReport; zh: boolean }>()
const { exportPreference } = useUiPreferences()
const busy = ref(false), failed = ref(false)
watch(() => props.report, () => { failed.value = false })
const groups = computed(() => [
  ['shape', props.zh ? '形状' : 'Shape'], ['firstorder', props.zh ? '一阶统计' : 'First order'],
  ['glcm', props.zh ? '灰度共生矩阵' : 'GLCM']
].map(([key, label]) => ({ key, label, rows: props.report.features.filter(f => f.group === key) })))
async function save() {
  if (busy.value) return
  const report = props.report
  busy.value = true; failed.value = false
  try {
    await saveExportedFile({ data: radiomicsCsv(report), fileName: 'ct-radiomics.csv',
      exportPreference: exportPreference.value, mimeType: 'text/csv;charset=utf-8' })
  } catch { if (props.report === report) failed.value = true }
  finally { busy.value = false }
}
</script>
<template>
  <table>
    <caption>{{ report.preset }} · {{ report.voxel_count }} {{ zh ? '体素' : 'voxels' }}
      <button type="button" :disabled="busy" @click="save" :title="zh ? '导出特征 CSV' : 'Export features CSV'"
        :aria-label="zh ? '导出特征 CSV' : 'Export features CSV'"><AppIcon name="export" :size="16"/></button>
    </caption>
    <tbody v-for="g in groups" :key="g.key">
      <tr><th scope="rowgroup" colspan="3">{{ g.label }}</th></tr>
      <tr v-for="f in g.rows" :key="f.name">
        <th scope="row">{{ f.name }}</th><td :title="String(f.value)">{{ Number(f.value.toPrecision(6)) }}</td><td>{{ f.unit }}</td>
      </tr>
    </tbody>
  </table>
  <p v-if="failed" role="alert">{{ zh ? 'CSV 导出失败。' : 'CSV export failed.' }}</p>
</template>
<style scoped>
table { width: 100%; font-size: 12px; border-collapse: collapse; font-variant-numeric: tabular-nums; }
caption { padding: 8px 0; text-align: left; }
button { vertical-align: middle; }
th { text-align: left; font-weight: normal; }
th[scope=rowgroup] { padding-top: 8px; font-weight: 600; }
td { text-align: right; }
td, th { padding: 3px 0; border-bottom: 1px solid var(--theme-border-soft); }
</style>
