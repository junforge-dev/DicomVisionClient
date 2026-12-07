<script setup lang="ts">
import { useQaNumberFormat } from '../../../composables/qa/useQaNumberFormat'
import { computed, inject } from 'vue'
import { AIR_PLACEMENT, airRows } from '../../../composables/qa/airPlacement'
import QaReportExport from './QaReportExport.vue'
import QaWaterGeometryForm from './QaWaterGeometryForm.vue'
import type { WaterGeometryEditor } from '../../../composables/qa/waterPhantomQa'
import AppIcon from '../../AppIcon.vue'
import type { QaWaterAnalysis } from '../../../types/viewer'
import { useUiLocale } from '../../../composables/ui/useUiLocale'

const formatNumber = useQaNumberFormat()

const props = defineProps<{
  analysis: QaWaterAnalysis | null
  geometry?: WaterGeometryEditor
}>()

const { locale, overlayCopy } = useUiLocale()
const isZh = computed(() => locale.value === 'zh-CN')
const editor = inject(AIR_PLACEMENT, null)
const snapshotCopy = computed(() => {
  const zh = isZh.value
  switch (editor?.snapshotState.value) {
    case 'saved': return zh ? '已保存到本机' : 'Saved on this device'
    case 'modified': return zh ? '与本机记录不同' : 'Differs from saved layout'
    case 'invalid': return zh ? '本机记录无效' : 'Invalid saved layout'
    case 'unavailable': return zh ? '本机存储不可用' : 'Device storage unavailable'
    default: return zh ? '本层未保存' : 'Slice not saved'
  }
})
const circles = computed(() => airRows(props.analysis?.metrics))
function selectCircle(event: Event) {
  const item = circles.value.find(r => r.id === (event.target as HTMLSelectElement).value)
  if (editor && item) { editor.selectedId.value = item.id; editor.diameter.value = item.diameterMm }
}
const undoLabel = computed(() => isZh.value ? '撤销空气 ROI 编辑' : 'Undo air ROI edit')
const redoLabel = computed(() => isZh.value ? '重做空气 ROI 编辑' : 'Redo air ROI edit')
const placementErrors: Record<string,string> = {
  'Saved air layout was not restored. Showing automatic analysis.':'未能恢复本机记录，当前显示自动分析。',
  'Air layout could not be saved on this device.':'未能保存到本机，当前编辑仍然保留。',
  'Saved air layout could not be removed.':'未能移除本机记录。',
  'Air edit history could not be restored.':'未能恢复空气 ROI 编辑，原结果已保留。',
  'The air ROI extends outside the source image.':'圆超出了原图范围。',
  'The air ROI overlaps the detected phantom.':'圆与已识别的模体相交。',
  'The air ROI requires at least 16 pixels and all samples must be valid.':'圆内必须至少有 16 个像素，且不能包含填充值或无效值。',
  'Constant samples cannot be distinguished from unmarked padding.':'圆内全部像素相同，无法区分空气与未标记的填充区域。',
  'Air placement failed.':'无法在该位置取样，请在当前切片重试。'
}

function formatMetricValue(value: number, unit: string): string {
  return `${formatNumber(value, 2)} ${unit}`
}

function formatSizeValue(value: number, unit: string): string {
  return `${formatNumber(value, 1)} ${unit}`
}

const resultState = computed<'empty' | 'loading' | 'error' | 'ready'>(() => {
  if (!props.analysis) {
    return 'empty'
  }
  if (props.analysis.status === 'loading') {
    return 'loading'
  }
  if (props.analysis.status === 'error') {
    return 'error'
  }
  return 'ready'
})

function getQaErrorMessage(message: string | undefined): string {
  if (isZh.value && message) {
    const reasons: Record<string,string> = {
      'Five separate water ROIs do not fit with this diameter and edge clearance.':'当前圆径和边缘间距无法容纳五个互不重叠的水模圆。',
      'The center ROI diameter exceeds the detected phantom diameter.':'中心圆直径超过识别到的水模直径。',
      'The noise ROI diameter exceeds the detected phantom diameter.':'噪声圆直径超过识别到的水模直径。'
    }
    if (reasons[message]) return reasons[message]
  }
  const fallback = overlayCopy.value.qaWaterFailed
  const trimmedMessage = message?.trim()
  if (!trimmedMessage) {
    return fallback
  }

  const normalizedMessage = trimmedMessage.toLowerCase()
  if (trimmedMessage === 'Automatic external air placement requires an identifiable phantom boundary.') {
    return isZh.value ? '无法自动放置空气 ROI：当前切片没有可识别的模体边界。' : trimmedMessage
  }
  if (trimmedMessage === 'Water phantom QA requires a calibrated HU CT series.') {
    return isZh.value ? '此项测量需要像素单位已确认为 HU 的 CT 序列。' : trimmedMessage
  }
  if (trimmedMessage === 'The requested QA slice no longer matches this view.') {
    return isZh.value ? '切片已改变，请在当前切片重新测量。' : trimmedMessage
  }
  if (trimmedMessage === 'No reliable external air ROI was found on this source slice.') {
    return isZh.value ? '当前原始切片未找到可靠的水模外部空气区域。' : trimmedMessage
  }
  if (trimmedMessage === 'Accuracy requires a complete center ROI with at least 16 finite samples.') {
    return isZh.value ? '准确性未测得：中心 ROI 必须完整，至少包含 16 个像素，且所有像素值均有效。' : trimmedMessage
  }
  if (trimmedMessage === 'The center ROI contains no valid samples.') {
    return isZh.value ? '中心 ROI 没有有效样本，无法计算所选指标。' : trimmedMessage
  }
  if (trimmedMessage === 'Noise requires a complete ROI with at least 16 finite samples.') {
    return isZh.value ? '噪声未测得：ROI 必须完整，至少包含 16 个像素，且所有像素值均有效。' : trimmedMessage
  }
  if (trimmedMessage === 'Physical pixel spacing is required for water phantom QA.') {
    return isZh.value ? '缺少有效的像素间距，无法按物理尺寸测量水模。' : trimmedMessage
  }
  if (trimmedMessage === 'Uniformity requires valid samples in the center and all four peripheral ROIs.') {
    return isZh.value ? '均匀性未测得：中心和四个外周 ROI 均需包含有效样本。' : trimmedMessage
  }
  const isGenericQaFailure =
    normalizedMessage === 'water phantom qa analysis failed.' ||
    normalizedMessage === 'qa analysis failed.' ||
    normalizedMessage.includes('phantom') ||
    normalizedMessage.includes('roi') ||
    trimmedMessage.includes('水模') ||
    trimmedMessage.includes('自动识别') ||
    trimmedMessage.includes('检测失败')

  return isGenericQaFailure ? fallback : trimmedMessage
}

const stateLabel = computed(() => {
  switch (resultState.value) {
    case 'loading':
      return isZh.value ? '分析中' : 'Analyzing'
    case 'error':
      return isZh.value ? '失败' : 'Failed'
    case 'ready':
      return isZh.value ? '已生成' : 'Ready'
    default:
      return isZh.value ? '未生成' : 'No result'
  }
})

const stateMessage = computed(() => {
  if (resultState.value === 'loading') {
    return isZh.value ? '正在分析 QA...' : 'Analyzing QA...'
  }
  if (resultState.value === 'error') {
    return getQaErrorMessage(props.analysis?.message)
  }
  if (resultState.value === 'empty') {
    return isZh.value ? '暂无 QA 结果。' : 'No QA result yet.'
  }
  return ''
})

const metricRows = computed(() => {
  const metrics = props.analysis?.metrics
  if (!metrics) {
    return []
  }

  const rows: Array<{ key: string; label: string; value: string; detail: string }> = []
  for (const air of circles.value) {
    const number = circles.value.length > 1 || air.id !== 'air' ? ' '+(air.id.slice(4) || '1') : ''
    rows.push({
      key: air.id,
      label: (isZh.value ? '外部空气均值' : 'External air mean')+number,
      value: formatMetricValue(air.mean, air.unit ?? 'HU'),
      detail: `SD ${formatMetricValue(air.stdDev, air.unit ?? 'HU')} · Ø ${formatSizeValue(air.diameterMm, 'mm')} · n=${air.sampleCount}`
    })
  }
  if (metrics.accuracy) {
    rows.push({
      key: 'accuracy',
      label: overlayCopy.value.qaAccuracy,
      value: formatMetricValue(metrics.accuracy.deviationHu, metrics.accuracy.unit),
      detail: `${isZh.value ? '中心均值' : 'Center mean'} ${formatMetricValue(metrics.accuracy.centerMean, metrics.accuracy.unit)}`
    })
  }
  if (metrics.uniformity) {
    rows.push({
      key: 'uniformity',
      label: overlayCopy.value.qaUniformity,
      value: formatMetricValue(metrics.uniformity.maxDeviation, metrics.uniformity.unit),
      detail: `${isZh.value ? '中心均值' : 'Center mean'} ${formatMetricValue(metrics.uniformity.centerMean, metrics.uniformity.unit)}`
    })
    for (const [key, zh, en] of [
      ['consistencyRange', '五圆均值极差', 'Five-ROI range'],
      ['horizontalDifference', '左右均值差', 'Left–right difference'],
      ['verticalDifference', '上下均值差', 'Top–bottom difference']
    ] as const) {
      const value = metrics.uniformity[key]
      if (value != null) rows.push({key, label:isZh.value ? zh : en,
        value:formatMetricValue(value, metrics.uniformity.unit), detail:''})
    }
  }
  if (metrics.noise) {
    rows.push({
      key: 'noise',
      label: overlayCopy.value.qaNoise,
      value: formatMetricValue(metrics.noise.stdDev, metrics.noise.unit),
      detail: metrics.noise.diameterMm != null && metrics.noise.sampleCount != null && metrics.noise.noisePercent != null
        ? `Ø ${formatSizeValue(metrics.noise.diameterMm, 'mm')} · n=${metrics.noise.sampleCount} · ${formatNumber(metrics.noise.noisePercent, 2)}%`
        : isZh.value ? 'ROI 标准差' : 'ROI standard deviation'
    })
  }
  return rows
})

const mixedWaterSizes = computed(() => {
  const rows = props.analysis?.metrics?.uniformity?.roiStats ?? []
  return rows.some(r => r.width !== rows[0].width || r.height !== rows[0].height || r.area !== rows[0].area)
})
const roiSizeSummary = computed(() => {
  const firstRoi = props.analysis?.metrics?.uniformity?.roiStats[0]
  if (!firstRoi) {
    return []
  }
  if (mixedWaterSizes.value) return [{key:'size',label:overlayCopy.value.roiSize,value:isZh.value ? '尺寸不一' : 'Mixed'}]

  return [
    {
      key: 'size',
      label: overlayCopy.value.roiSize,
      value: `${formatSizeValue(firstRoi.width, firstRoi.sizeUnit)} x ${formatSizeValue(firstRoi.height, firstRoi.sizeUnit)}`
    },
    {
      key: 'area',
      label: overlayCopy.value.roiArea,
      value: formatSizeValue(firstRoi.area, firstRoi.areaUnit)
    }
  ]
})

const uniformityRoiRows = computed(() => {
  const unit = props.analysis?.metrics?.uniformity?.unit ?? 'HU'
  return props.analysis?.metrics?.uniformity?.roiStats.map((item) => ({
    id: item.id,
    label: item.label,
    diameter:formatSizeValue(item.width,item.sizeUnit),
    mean: formatMetricValue(item.mean, unit),
    deviation:
      item.deviationFromCenter == null
        ? '-'
        : `${item.deviationFromCenter >= 0 ? '+' : ''}${formatNumber(item.deviationFromCenter, 2)} ${unit}`
  })) ?? []
})
</script>

<template>
  <div class="qa-water-result-panel-content" :class="`qa-water-result-panel-content--${resultState}`">
    <section class="qa-water-result-panel-content__report" :aria-busy="resultState === 'loading'">
      <header class="qa-water-result-panel-content__header">
        <div>
          <div class="qa-water-result-panel-content__eyebrow">{{ isZh ? 'QA 报告' : 'QA Report' }}</div>
        </div>
        <span class="qa-water-result-panel-content__state">{{ stateLabel }}</span>
      </header>

      <QaWaterGeometryForm v-if="geometry" :editor="geometry" :zh="isZh" :phantom-diameter="analysis?.sample?.phantomDiameterMm" />
      <form v-if="editor?.available.value" class="air-placement-controls" @submit.prevent="editor.begin">
        <select v-if="circles.length > 1" :aria-label="isZh ? '选中空气圆' : 'Selected air ROI'"
          :value="editor.selectedId.value" :disabled="editor.busy.value || editor.armed.value || editor.dragging.value" @change="selectCircle">
          <option v-for="c in circles" :key="c.id" :value="c.id">{{ isZh ? '空气' : 'Air' }} {{ c.id.slice(4) || '1' }}</option>
        </select>
        <label>{{ isZh ? '直径 (mm)' : 'Diameter (mm)' }}
          <input v-model.number="editor.diameter.value" type="number" min="2" step="any" required :disabled="editor.busy.value" />
        </label>
        <button v-if="!editor.armed.value" type="submit" :disabled="editor.busy.value">
          {{ editor.busy.value ? (isZh ? '计算中' : 'Calculating') : (isZh ? '定位空气圆' : 'Place air ROI') }}
        </button>
        <button v-else type="button" @click="editor.cancel">{{ isZh ? '取消定位' : 'Cancel placement' }}</button>
        <template v-if="circles.length && !editor.armed.value">
          <button type="button" :aria-label="isZh ? '复制选中空气圆' : 'Copy selected air ROI'" :title="isZh ? '复制选中空气圆' : 'Copy selected air ROI'"
            :disabled="!analysis?.sample?.sourceSize || circles.length >= 32 || editor.busy.value || editor.dragging.value" @click="editor.copy"><AppIcon name="copy" :size="16" /></button>
          <button type="button" :aria-label="isZh ? '新增空气圆' : 'Add air ROI'" :title="isZh ? '新增空气圆' : 'Add air ROI'"
            :disabled="circles.length >= 32 || editor.busy.value || editor.dragging.value" @click="editor.add"><AppIcon name="plus" :size="16" /></button>
          <button type="button" :aria-label="isZh ? '删除选中空气圆' : 'Delete selected air ROI'" :title="isZh ? '删除选中空气圆' : 'Delete selected air ROI'"
            :disabled="editor.busy.value || editor.dragging.value" @click="editor.remove"><AppIcon name="trash" :size="16" /></button>
        </template>
        <button type="button" :aria-label="undoLabel" :title="undoLabel" :disabled="!editor.canUndo.value" @click="editor.undo"><AppIcon name="undo" :size="16" /></button>
        <button type="button" :aria-label="redoLabel" :title="redoLabel" :disabled="!editor.canRedo.value" @click="editor.redo"><AppIcon name="redo" :size="16" /></button>
        <span v-if="editor.error.value" role="alert">{{ isZh ? placementErrors[editor.error.value] ?? editor.error.value : editor.error.value }}</span>
        <div v-if="analysis?.sample?.sourceFingerprint" class="air-local-record">
          <small role="status">{{ snapshotCopy }}</small>
          <button type="button" :disabled="!editor.canSave.value" :title="isZh ? '保存本层空气圆到本机' : 'Save air circles on this device'"
            :aria-label="isZh ? '保存本层空气圆到本机' : 'Save air circles on this device'" @click="editor.save"><AppIcon name="save" :size="16" /></button>
          <button v-if="editor.canForget.value" type="button" :title="isZh ? '移除本机记录，保留当前编辑' : 'Forget saved layout and keep current edits'"
            :aria-label="isZh ? '移除本机记录，保留当前编辑' : 'Forget saved layout and keep current edits'" @click="editor.forget"><AppIcon name="trash" :size="16" /></button>
        </div>
      </form>
      <div v-if="resultState !== 'ready'" class="qa-water-result-panel-content__message">
        <span v-if="resultState === 'loading'" class="qa-water-result-panel-content__spinner" />
        <span>{{ stateMessage }}</span>
      </div>

      <template v-if="resultState === 'ready'">
        <QaReportExport v-if="analysis && !editor?.busy.value && !editor?.armed.value && !editor?.dragging.value" :analysis="analysis" :rows="metricRows" :zh="isZh"
          :warning="analysis.message ? getQaErrorMessage(analysis.message) : ''" />
        <div v-if="analysis?.message" class="qa-water-result-panel-content__message">{{ getQaErrorMessage(analysis.message) }}</div>
        <section class="qa-water-result-panel-content__section">
          <div class="qa-water-result-panel-content__section-title">{{ isZh ? '结果指标' : 'Metrics' }}</div>
          <table class="qa-water-result-panel-content__table">
            <tbody>
              <tr v-for="row in metricRows" :key="row.key">
                <th scope="row">
                  <span>{{ row.label }}</span>
                  <small>{{ row.detail }}</small>
                </th>
                <td>{{ row.value }}</td>
              </tr>
            </tbody>
          </table>
        </section>

        <section v-if="roiSizeSummary.length" class="qa-water-result-panel-content__section">
          <div class="qa-water-result-panel-content__section-title">{{ isZh ? 'ROI 概览' : 'ROI Summary' }}</div>
          <table class="qa-water-result-panel-content__table qa-water-result-panel-content__table--compact">
            <tbody>
              <tr v-for="row in roiSizeSummary" :key="row.key">
                <th scope="row">{{ row.label }}</th>
                <td>{{ row.value }}</td>
              </tr>
            </tbody>
          </table>
        </section>

        <section v-if="uniformityRoiRows.length" class="qa-water-result-panel-content__section">
          <div class="qa-water-result-panel-content__section-title">{{ isZh ? 'ROI 明细' : 'ROI Details' }}</div>
          <table class="qa-water-result-panel-content__table qa-water-result-panel-content__table--roi">
            <thead>
              <tr>
                <th scope="col">{{ overlayCopy.roi }}</th>
                  <th v-if="mixedWaterSizes" scope="col">Ø</th>
                <th scope="col">{{ overlayCopy.mean }}</th>
                <th scope="col">{{ overlayCopy.delta }}</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="row in uniformityRoiRows" :key="row.id">
                <th scope="row">{{ row.label }}</th>
                <td v-if="mixedWaterSizes">{{ row.diameter }}</td>
                <td>{{ row.mean }}</td>
                <td>{{ row.deviation }}</td>
              </tr>
            </tbody>
          </table>
        </section>
      </template>

      <div v-else class="qa-water-result-panel-content__placeholder">
        <div class="qa-water-result-panel-content__placeholder-line" />
        <div class="qa-water-result-panel-content__placeholder-line qa-water-result-panel-content__placeholder-line--short" />
        <div class="qa-water-result-panel-content__placeholder-grid">
          <span />
          <span />
          <span />
          <span />
          <span />
          <span />
        </div>
      </div>
    </section>
  </div>
</template>

<style scoped>
.air-placement-controls { display:flex; align-items:center; flex-wrap:wrap; gap:6px; padding:8px 12px; font-size:12px }
.air-placement-controls input, .air-placement-controls button { padding:3px 6px; border:1px solid var(--theme-border-soft); border-radius:4px; color:var(--theme-text-primary); background:var(--theme-surface-panel) }
.air-placement-controls select { max-width:100%; color:var(--theme-text-primary); background:var(--theme-surface-panel) }
.air-placement-controls input { width:62px }
.air-local-record { display:flex; align-items:center; gap:6px; flex-basis:100% }
.air-local-record small { margin-inline-end:auto; color:var(--theme-text-muted) }
.air-placement-controls button[aria-label] { display:inline-grid; place-items:center; min-width:28px; min-height:28px }
.air-placement-controls button:disabled { opacity:.5 }
.air-placement-controls span { flex-basis:100%; color:var(--theme-status-danger-text) }
.qa-water-result-panel-content {
  display: flex;
  min-height: 100%;
  flex-direction: column;
  color: var(--theme-text-primary);
}

.qa-water-result-panel-content__report {
  display: flex;
  min-height: 420px;
  flex: 1 1 auto;
  flex-direction: column;
  overflow: hidden;
  border: 0;
  border-radius: 0;
  background: transparent;
}

.qa-water-result-panel-content__header {
  display: flex;
  flex: 0 0 auto;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  border-bottom: 1px solid color-mix(in srgb, var(--theme-border-soft) 76%, transparent);
  padding: 12px;
}

.qa-water-result-panel-content__eyebrow,
.qa-water-result-panel-content__section-title {
  color: var(--theme-text-muted);
  font-size: 10px;
  font-weight: 850;
  letter-spacing: 0.14em;
  text-transform: uppercase;
}

.qa-water-result-panel-content__state {
  flex: 0 0 auto;
  border: 1px solid color-mix(in srgb, var(--theme-accent) 26%, transparent);
  border-radius: 999px;
  background: color-mix(in srgb, var(--theme-accent) 10%, transparent);
  padding: 4px 9px;
  color: var(--theme-text-primary);
  font-size: 11px;
  font-weight: 800;
}

.qa-water-result-panel-content--error .qa-water-result-panel-content__state {
  border-color: color-mix(in srgb, var(--theme-status-danger) 36%, transparent);
  background: color-mix(in srgb, var(--theme-status-danger) 12%, transparent);
  color: var(--theme-status-danger-text);
}

.qa-water-result-panel-content__message {
  display: flex;
  flex: 0 0 auto;
  align-items: center;
  gap: 8px;
  border-bottom: 1px solid color-mix(in srgb, var(--theme-border-soft) 56%, transparent);
  padding: 10px 12px;
  color: var(--theme-text-secondary);
  font-size: 12px;
  line-height: 1.45;
}

.qa-water-result-panel-content__spinner {
  width: 14px;
  height: 14px;
  flex: 0 0 auto;
  border: 2px solid color-mix(in srgb, var(--theme-accent) 20%, transparent);
  border-top-color: var(--theme-accent);
  border-radius: 999px;
  animation: qa-water-spin 850ms linear infinite;
}

.qa-water-result-panel-content__section {
  flex: 0 0 auto;
  border-bottom: 1px solid color-mix(in srgb, var(--theme-border-soft) 56%, transparent);
  padding: 11px 12px;
}

.qa-water-result-panel-content__section:last-child {
  border-bottom: 0;
}

.qa-water-result-panel-content__section-title {
  margin-bottom: 7px;
}

.qa-water-result-panel-content__table {
  width: 100%;
  border-collapse: collapse;
  table-layout: fixed;
  font-size: 12px;
}

.qa-water-result-panel-content__table th,
.qa-water-result-panel-content__table td {
  border-top: 1px solid color-mix(in srgb, var(--theme-border-soft) 50%, transparent);
  padding: 8px 0;
  vertical-align: top;
}

.qa-water-result-panel-content__table tr:first-child th,
.qa-water-result-panel-content__table tr:first-child td {
  border-top: 0;
}

.qa-water-result-panel-content__table th {
  color: var(--theme-text-secondary);
  font-weight: 700;
  text-align: left;
}

.qa-water-result-panel-content__table th span {
  display: block;
  color: var(--theme-text-primary);
  font-size: 13px;
  font-weight: 850;
}

.qa-water-result-panel-content__table th small {
  display: block;
  margin-top: 3px;
  color: var(--theme-text-muted);
  font-size: 11px;
  font-weight: 650;
}

.qa-water-result-panel-content__table td {
  color: var(--theme-text-primary);
  font-weight: 850;
  text-align: right;
  font-variant-numeric: tabular-nums;
}

.qa-water-result-panel-content__table--compact th {
  width: 50%;
}

.qa-water-result-panel-content__table--roi th,
.qa-water-result-panel-content__table--roi td {
  padding: 6px 0;
}

.qa-water-result-panel-content__table--roi thead th {
  border-top: 0;
  color: var(--theme-text-muted);
  font-size: 10px;
  font-weight: 850;
  letter-spacing: 0.08em;
  text-transform: uppercase;
}

.qa-water-result-panel-content__table--roi th:nth-child(n + 2),
.qa-water-result-panel-content__table--roi td {
  text-align: right;
}

.qa-water-result-panel-content__placeholder {
  display: flex;
  flex: 1 1 auto;
  flex-direction: column;
  gap: 10px;
  padding: 14px 12px;
}

.qa-water-result-panel-content__placeholder-line,
.qa-water-result-panel-content__placeholder-grid span {
  border-radius: 999px;
  background: color-mix(in srgb, var(--theme-text-primary) 8%, transparent);
}

.qa-water-result-panel-content__placeholder-line {
  width: 72%;
  height: 10px;
}

.qa-water-result-panel-content__placeholder-line--short {
  width: 46%;
}

.qa-water-result-panel-content__placeholder-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 9px;
  margin-top: 8px;
}

.qa-water-result-panel-content__placeholder-grid span {
  height: 38px;
  border-radius: 10px;
}

@keyframes qa-water-spin {
  to {
    transform: rotate(360deg);
  }
}
</style>
