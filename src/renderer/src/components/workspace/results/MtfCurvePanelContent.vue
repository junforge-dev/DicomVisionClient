<script setup lang="ts">
import { useQaNumberFormat } from '../../../composables/qa/useQaNumberFormat'
import { computed, ref, watch } from 'vue'
import MtfResponseChart from './MtfResponseChart.vue'
import MtfSensitivityPanel from './MtfSensitivityPanel.vue'
import type { MtfCommitPayload, ViewerMtfItem } from '../../../types/viewer'
import { useUiLocale } from '../../../composables/ui/useUiLocale'
import { useUiPreferences } from '../../../composables/ui/useUiPreferences'
import { presentMtf } from '../../../composables/qa/mtfPresentation'
import DockInfoPopover from '../shell/DockInfoPopover.vue'

const formatNumber = useQaNumberFormat()

const props = defineProps<{
  mtfItem: ViewerMtfItem | null
  hideActions?: boolean
}>()

const emit = defineEmits<{
  reanalyze: [payload: MtfCommitPayload]
  copy: []
  delete: []
}>()

const { locale, overlayCopy } = useUiLocale()
function changeMethod(event: Event): void {
  const method = (event.target as HTMLSelectElement).value
  const item = props.mtfItem
  if (!item?.sourceSopInstanceUid || (method !== 'direct_fft' && method !== 'legacy' && method !== 'tukey_fft' && method !== 'gaussian') ||
      method === item.analysisMethod || item.status === 'calculating') return
  emit('reanalyze', {
    mtfId: item.mtfId, viewportKey: item.viewportKey, points: item.points,
    sourceSliceIndex: item.sliceIndex, sourceSopInstanceUid: item.sourceSopInstanceUid, analysisMethod: method
  })
}
const isZh = computed(() => locale.value === 'zh-CN')
const {mtfFrequencyUnit,setMtfFrequencyUnit} = useUiPreferences()
const showEquivalent=ref(false)
watch(()=>props.mtfItem?.mtfId,()=>{showEquivalent.value=false})
const hasDirections=computed(()=>Boolean(props.mtfItem?.curveW?.length || props.mtfItem?.curveH?.length))
const fitted=computed(()=>props.mtfItem?.actualMethod==='gaussian')
const model=computed(()=>showEquivalent.value && hasDirections.value && !fitted.value)
const presented=computed(()=>presentMtf(props.mtfItem,model.value,mtfFrequencyUnit.value==='lp/cm'))
const metrics = computed(() => presented.value?.metrics ?? null)
const status = computed(() => props.mtfItem?.status ?? null)
const isReady = computed(() => status.value === 'ready')
const canUseSelectedMtf = computed(() => Boolean(props.mtfItem?.mtfId))

const metricPresentation = computed(() => {
  const currentMetrics = metrics.value
  if (!currentMetrics) {
    return null
  }

  const frequencyUnit = currentMetrics.unit || 'lp/mm'
  const fwhmUnit = frequencyUnit === 'lp/mm' || frequencyUnit === 'lp/cm' ? 'mm' : 'px'

  const warningCodes = new Set((props.mtfItem?.qualityWarnings ?? []).map((warning) => warning.code))
  const unavailable = isZh.value ? '不可测' : 'Not measurable'
  const formatFrequency = (value: number | null | undefined, nyquist: number | null | undefined, warningCode: string) => {
    if (value != null) {
      return `${formatNumber(value, 3)} ${frequencyUnit}`
    }
    if (!model.value && nyquist != null && warningCodes.has(warningCode)) {
      return `> ${formatNumber(nyquist, 3)} ${frequencyUnit}`
    }
    return unavailable
  }

  return {
    radial: [
      {
        label: 'MTF50',
        value: formatFrequency(currentMetrics.mtf50, currentMetrics.radialNyquist, 'mtf50-beyond-nyquist')
      },
      {
        label: 'MTF10',
        value: formatFrequency(currentMetrics.mtf10, currentMetrics.radialNyquist, 'mtf10-beyond-nyquist')
      }
    ],
    directional: [
      {
        label: fitted.value ? (isZh.value?'拟合 MTF50':'Fitted MTF50') : model.value ? (isZh.value?'等效 MTF50':'Equivalent MTF50') : 'MTF50',
        w: formatFrequency(currentMetrics.mtf50W, currentMetrics.nyquistW, 'mtf50-w-beyond-nyquist'),
        h: formatFrequency(currentMetrics.mtf50H, currentMetrics.nyquistH, 'mtf50-h-beyond-nyquist')
      },
      {
        label: fitted.value ? (isZh.value?'拟合 MTF10':'Fitted MTF10') : model.value ? (isZh.value?'实测 MTF10':'Measured MTF10') : 'MTF10',
        w: formatFrequency(currentMetrics.mtf10W, currentMetrics.nyquistW, 'mtf10-w-beyond-nyquist'),
        h: formatFrequency(currentMetrics.mtf10H, currentMetrics.nyquistH, 'mtf10-h-beyond-nyquist')
      },
      {
        label: fitted.value ? (isZh.value?'拟合 FWHM':'Fitted FWHM') : model.value ? (isZh.value?'实测 FWHM':'Measured FWHM') : 'FWHM',
        w: currentMetrics.fwhmW != null ? `${formatNumber(currentMetrics.fwhmW, 3)} ${fwhmUnit}` : unavailable,
        h: currentMetrics.fwhmH != null ? `${formatNumber(currentMetrics.fwhmH, 3)} ${fwhmUnit}` : unavailable
      },
      ...(fitted.value && currentMetrics.fitQuality ? [{label:'R²',w:formatNumber(currentMetrics.fitQuality[0], 3),
        h:formatNumber(currentMetrics.fitQuality[1], 3)}] : [])
    ]
  }
})

const directionalAssessment = computed(() => {
  const w = metrics.value?.mtf50W
  const h = metrics.value?.mtf50H
  if (w == null || h == null || w <= 0 || h <= 0) {
    return null
  }

  const ratio = Math.max(w, h) / Math.min(w, h)
  if (ratio < 2) {
    return null
  }

  return isZh.value
    ? `W/H 方向的 MTF50 相差 ${formatNumber(ratio, 1)} 倍，请检查点源是否完整、近似圆形且 ROI 四周留有背景。`
    : `W/H MTF50 differs by ${formatNumber(ratio, 1)}x. Check that the point source is complete, approximately round, and surrounded by background.`
})

const warningRows = computed(() => {
  const translations: Record<string, string> = {
    'gaussian-poor-fit-w':'列向高斯拟合度较低，请核对 R²。',
    'gaussian-poor-fit-h':'行向高斯拟合度较低，请核对 R²。',
    'gaussian-fallback-w':'列向主峰附近有负旁瓣，两个方向均改用 Tukey 加权 FFT。',
    'gaussian-fallback-h':'行向主峰附近有负旁瓣，两个方向均改用 Tukey 加权 FFT。',
    'gaussian-negative-w':'列向剖面的负信号不能由高斯模型表示。',
    'gaussian-negative-h':'行向剖面的负信号不能由高斯模型表示。',
    'tukey-expanded':'已从原切片扩展背景取样，点源位置不变。',
    'tukey-neighbor':'积分窗内可能包含另一处明显响应，请检查相邻点源。',
    'tukey-taper-signal':'积分窗的衰减区仍有明显响应。',
    'profile-edge-w': 'W 向剖面端点信号超过峰值的 5%，请检查选框是否完整覆盖点源。',
    'profile-edge-h': 'H 向剖面端点信号超过峰值的 5%，请检查选框是否完整覆盖点源。',
    'profile-baseline-w': 'W 向基线校正幅度超过校正后峰值的 10%。',
    'profile-baseline-h': 'H 向基线校正幅度超过校正后峰值的 10%。',
    'multiple-threshold-crossings': '曲线多次向下穿过同一阈值；MTF50/10 取首次向下穿越的频率。',
    'source-size-uncorrected': '未进行有限点源尺寸修正。',
    'roi-auto-expanded': '所选 ROI 小于 9 × 9 像素，分析时已围绕其中心自动补足最小范围。',
    'unstable-dc-fallback': '有符号点扩散函数的零频响应不稳定，已使用峰值连通的正信号分量完成低置信度计算。',
    'roi-small': 'ROI 小于 21 × 21 像素，频率估计可能不稳定。',
    'point-near-roi-edge': '点源距离 ROI 边缘过近，可能没有包含完整 PSF。',
    'fwhm-w-incomplete': 'FWHM-W 的两个半高交点未完整落在 ROI 内。',
    'fwhm-h-incomplete': 'FWHM-H 的两个半高交点未完整落在 ROI 内。',
    'low-snr': '点源信噪比较低，建议使用更大或背景更干净的 ROI。',
    'nonuniform-background': 'ROI 背景不均匀，结果可能受到背景趋势影响。',
    'mtf50-beyond-nyquist': '径向 MTF50 高于 Nyquist，无法给出精确值。',
    'mtf10-beyond-nyquist': '径向 MTF10 高于 Nyquist，无法给出精确值。',
    'mtf50-w-beyond-nyquist': 'MTF50-W 高于 Nyquist，无法给出精确值。',
    'mtf10-w-beyond-nyquist': 'MTF10-W 高于 Nyquist，无法给出精确值。',
    'mtf50-h-beyond-nyquist': 'MTF50-H 高于 Nyquist，无法给出精确值。',
    'mtf10-h-beyond-nyquist': 'MTF10-H 高于 Nyquist，无法给出精确值。'
  }
  const rows = (props.mtfItem?.qualityWarnings ?? []).map((warning) => ({
    code: warning.code,
    message: isZh.value ? (translations[warning.code] ?? warning.message) : warning.message
  }))
  if (metrics.value && metrics.value.sourceSizeCorrected === false && !rows.some((row) => row.code === 'source-size-uncorrected')) {
    rows.unshift({
      code: 'source-size-uncorrected',
      message: isZh.value
        ? translations['source-size-uncorrected']
        : 'Finite point-source size correction was not applied; this is a measured point-source MTF.'
    })
  }
  return rows
})

const errorTitle = computed(() => isZh.value ? 'MTF 分析失败' : 'MTF analysis failed')
const errorMessage = computed(() =>
  props.mtfItem?.errorMessage?.trim() || (isZh.value ? '当前 ROI 无法完成 MTF 分析。' : 'The current ROI could not be analyzed.')
)
const errorSuggestion = computed(() =>
  props.mtfItem?.errorSuggestion?.trim() || (
    isZh.value
      ? '请重新框选完整点源，并在四周保留足够的背景区域。'
      : 'Draw a new ROI around the complete point source with sufficient background margin.'
  )
)

function stripGuidePrefix(value: string, label: 'MTF50' | 'MTF10'): string {
  return value.replace(new RegExp(`^${label}\\s*`, 'i'), '').trim()
}

const guideRows = computed(() => [
  {
    key: 'mtf50',
    label: 'MTF50',
    text: stripGuidePrefix(overlayCopy.value.mtf50Guide, 'MTF50')
  },
  {
    key: 'mtf10',
    label: 'MTF10',
    text: stripGuidePrefix(overlayCopy.value.mtf10Guide, 'MTF10')
  }
])
const readingGuideText = computed(() => [
  overlayCopy.value.mtfGuideIntro,
  ...guideRows.value.map((row) => `${row.label}: ${row.text}`)
].join('\n'))
</script>

<template>
  <div class="mtf-curve-panel-content">
    <div class="mtf-curve-panel-content__scroll">
      <label v-if="mtfItem?.analysisMethod && mtfItem.sourceSopInstanceUid" class="mtf-method">
        {{ isZh ? '点源分析方法' : 'Point-source method' }}
        <select :value="mtfItem.analysisMethod" :disabled="mtfItem.status === 'calculating'" @change="changeMethod">
          <option value="direct_fft">{{ isZh ? '直接 FFT' : 'Direct FFT' }}</option>
          <option value="tukey_fft">{{ isZh ? 'Tukey 加权 FFT' : 'Tukey-weighted FFT' }}</option>
          <option value="gaussian">{{ isZh ? '高斯 LSF 拟合' : 'Gaussian LSF fit' }}</option>
          <option value="legacy">{{ isZh ? '拟合平面（原方法）' : 'Fitted plane (legacy)' }}</option>
        </select>
      </label>
      <section v-if="status === 'calculating'" class="mtf-curve-panel-content__state" aria-live="polite">
        <span class="mtf-curve-panel-content__spinner" aria-hidden="true" />
        <div>
          <strong>{{ overlayCopy.mtfCalculating }}</strong>
          <p>{{ overlayCopy.mtfSubmitting }}</p>
        </div>
      </section>

      <section v-else-if="status === 'error'" class="mtf-curve-panel-content__state mtf-curve-panel-content__state--error" role="alert">
        <div class="mtf-curve-panel-content__eyebrow">{{ errorTitle }}</div>
        <strong>{{ errorMessage }}</strong>
        <p>{{ errorSuggestion }}</p>
        <code v-if="mtfItem?.errorCode">{{ mtfItem.errorCode }}</code>
      </section>

      <section v-if="isReady" class="mtf-curve-panel-content__card">
        <p v-if="mtfItem?.analysisMethod==='gaussian' && mtfItem.actualMethod==='tukey_fft'" role="status">
          {{isZh?'检测到负旁瓣，实际方法：Tukey 加权 FFT。':'Negative sidelobe detected. Actual method: Tukey-weighted FFT.'}}
        </p>
        <div class="mtf-presentation">
          <label v-if="hasDirections && !fitted"><input v-model="showEquivalent" type="checkbox" />{{isZh?'高斯等效（基于 MTF10）':'Gaussian equivalent (from MTF10)'}}</label>
          <label v-if="mtfItem?.metrics?.unit==='lp/mm'">{{isZh?'频率单位':'Frequency unit'}}
            <select :value="mtfFrequencyUnit" @change="setMtfFrequencyUnit(($event.target as HTMLSelectElement).value==='lp/cm'?'lp/cm':'lp/mm')">
              <option>lp/mm</option><option>lp/cm</option>
            </select>
          </label>
        </div>
        <MtfResponseChart v-if="!model || presented?.curveW?.length || presented?.curveH?.length" :item="presented" :model="model" />
        <p v-if="model && (!presented?.curveW?.length || !presented?.curveH?.length)" role="status">
          {{isZh?'缺少有效实测 MTF10 的方向不生成等效曲线。':'No equivalent curve for a direction without a valid measured MTF10.'}}
        </p>
      </section>

      <section v-if="isReady && metricPresentation" class="mtf-curve-panel-content__card mtf-curve-panel-content__card--metrics">
        <MtfSensitivityPanel v-if="mtfItem?.actualMethod==='tukey_fft' && mtfItem.sourceSopInstanceUid" :item="mtfItem"
          :zh="isZh" :equivalent="model" :unit="metrics?.unit || 'lp/pixel'"
          @run="emit('reanalyze',{mtfId:mtfItem.mtfId,viewportKey:mtfItem.viewportKey,points:mtfItem.points,sourceSliceIndex:mtfItem.sliceIndex,
            sourceSopInstanceUid:mtfItem.sourceSopInstanceUid,analysisMethod:mtfItem.analysisMethod,checkStability:true})"/>
        <div class="mtf-curve-panel-content__section-header">
          <div class="mtf-curve-panel-content__eyebrow">{{ overlayCopy.keyMetrics }}</div>
          <div v-if="!model && !fitted" class="mtf-curve-panel-content__guide-heading">
            <span>{{ overlayCopy.readingGuide }}</span>
            <DockInfoPopover :text="readingGuideText" />
          </div>
        </div>

        <div v-if="!model && !fitted" class="mtf-curve-panel-content__radial" :aria-label="isZh ? '径向指标' : 'Radial metrics'">
          <div
            v-for="row in metricPresentation.radial"
            :key="row.label"
            class="mtf-curve-panel-content__radial-metric"
          >
            <span>{{ row.label }} <small>{{ isZh ? '径向' : 'Radial' }}</small></span>
            <strong>{{ row.value }}</strong>
          </div>
        </div>

        <div class="mtf-curve-panel-content__direction-table" role="table" :aria-label="isZh ? '方向指标对照' : 'Directional metric comparison'">
          <div class="mtf-curve-panel-content__direction-row mtf-curve-panel-content__direction-row--header" role="row">
            <span role="columnheader">{{ isZh ? '指标' : 'Metric' }}</span>
            <span role="columnheader">W</span>
            <span role="columnheader">H</span>
          </div>
          <div
            v-for="row in metricPresentation.directional"
            :key="row.label"
            class="mtf-curve-panel-content__direction-row"
            role="row"
          >
            <strong role="rowheader">{{ row.label }}</strong>
            <span role="cell">{{ row.w }}</span>
            <span role="cell">{{ row.h }}</span>
          </div>
        </div>

        <p v-if="!model && directionalAssessment" class="mtf-curve-panel-content__direction-warning" role="status">
          {{ directionalAssessment }}
        </p>
      </section>

      <details v-if="isReady && warningRows.length" class="mtf-curve-panel-content__warnings">
        <summary>
          <span>{{ model ? (isZh?'实测质量提示':'Measured quality notes') : (isZh ? '质量提示' : 'Quality Notes') }}</span>
          <strong>{{ warningRows.length }}</strong>
        </summary>
        <ul>
          <li v-for="warning in warningRows" :key="warning.code">{{ warning.message }}</li>
          <template v-if="metrics?.sampling">
            <li v-for="[label,size] in [
              [isZh?'积分范围':'Integration size',metrics.sampling.integrationSize],
              [isZh?'背景内界':'Background inner size',metrics.sampling.backgroundInnerSize],
              [isZh?'背景外界':'Background outer size',metrics.sampling.backgroundOuterSize]
            ] as const" :key="label">{{label}}: {{size.map(v=>formatNumber(v, 2)).join(' × ')}} {{metrics.unit==='lp/pixel'?'px':'mm'}}</li>
          </template>
        </ul>
      </details>
    </div>

    <div v-if="!hideActions" class="mtf-curve-panel-content__actions">
      <button
        type="button"
        class="mtf-curve-panel-content__action-button"
        :disabled="!canUseSelectedMtf"
        @click="emit('copy')"
      >
        {{ overlayCopy.copyMtfRoi }}
      </button>
      <button
        type="button"
        class="mtf-curve-panel-content__action-button mtf-curve-panel-content__action-button--danger"
        :disabled="!canUseSelectedMtf"
        @click="emit('delete')"
      >
        {{ overlayCopy.deleteMtfRoi }}
      </button>
    </div>
  </div>
</template>

<style scoped>
.mtf-presentation,.mtf-presentation label {display:flex;align-items:center;flex-wrap:wrap;gap:6px}
.mtf-presentation {justify-content:space-between;margin-bottom:6px;font-size:12px}
.mtf-presentation select {appearance:auto;color:var(--theme-text-primary);background:var(--theme-surface-panel-strong-solid)}
.mtf-method { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 6px; font-size: 12px; }
.mtf-method select { appearance: auto; color: var(--theme-text-primary); background: var(--theme-surface-panel-strong-solid); border: 1px solid var(--theme-border-soft); padding: 5px; }
.mtf-curve-panel-content {
  display: flex;
  width: 100%;
  height: 100%;
  min-height: 0;
  flex-direction: column;
  overflow: hidden;
  color: var(--theme-text-primary);
}

.mtf-curve-panel-content__scroll {
  display: grid;
  min-height: 0;
  flex: 1 1 auto;
  align-content: start;
  gap: 10px;
  overflow-y: auto;
  overscroll-behavior: contain;
  padding-right: 2px;
  scrollbar-gutter: stable;
  scrollbar-width: thin;
}

.mtf-curve-panel-content__card {
  border: 0;
  border-radius: 0;
  background: transparent;
  padding: 6px 2px;
}

.mtf-curve-panel-content__state {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  border-left: 2px solid var(--theme-accent);
  background: color-mix(in srgb, var(--theme-accent) 8%, transparent);
  padding: 12px;
}

.mtf-curve-panel-content__state strong {
  display: block;
  color: var(--theme-text-primary);
  font-size: 13px;
}

.mtf-curve-panel-content__state p {
  margin: 6px 0 0;
  color: var(--theme-text-secondary);
  font-size: 11px;
  line-height: 1.5;
}

.mtf-curve-panel-content__state code {
  display: block;
  margin-top: 8px;
  color: var(--theme-text-muted);
  font-size: 10px;
}

.mtf-curve-panel-content__state--error {
  display: block;
  border-left-color: var(--theme-status-danger);
  background: color-mix(in srgb, var(--theme-status-danger) 8%, transparent);
}

.mtf-curve-panel-content__state--error strong {
  margin-top: 7px;
  color: var(--theme-status-danger-text);
}

.mtf-curve-panel-content__spinner {
  width: 16px;
  height: 16px;
  flex: 0 0 auto;
  margin-top: 1px;
  border: 2px solid color-mix(in srgb, var(--theme-accent) 24%, transparent);
  border-top-color: var(--theme-accent);
  border-radius: 999px;
  animation: mtf-panel-spin 800ms linear infinite;
}

@keyframes mtf-panel-spin {
  to {
    transform: rotate(360deg);
  }
}

.mtf-curve-panel-content__warnings {
  border-left: 2px solid var(--theme-status-warning, #d8a13a);
  background: color-mix(in srgb, var(--theme-status-warning, #d8a13a) 8%, transparent);
  padding: 0 10px;
}

.mtf-curve-panel-content__warnings summary {
  display: flex;
  min-height: 38px;
  cursor: pointer;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  color: var(--theme-text-secondary);
  font-size: 11px;
  font-weight: 800;
  list-style: none;
}

.mtf-curve-panel-content__warnings summary::-webkit-details-marker {
  display: none;
}

.mtf-curve-panel-content__warnings summary strong {
  display: grid;
  min-width: 22px;
  height: 22px;
  place-items: center;
  border-radius: 999px;
  background: color-mix(in srgb, var(--theme-status-warning, #d8a13a) 16%, transparent);
  color: var(--theme-status-warning-text, #f3c96f);
  font-size: 10px;
}

.mtf-curve-panel-content__warnings ul {
  display: grid;
  gap: 5px;
  margin: 0 0 10px;
  padding-left: 17px;
  color: var(--theme-text-secondary);
  font-size: 11px;
  line-height: 1.45;
}

.mtf-curve-panel-content__section-header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 10px;
}

.mtf-curve-panel-content__eyebrow {
  color: var(--theme-text-muted);
  font-size: 10px;
  font-weight: 800;
  letter-spacing: 0.14em;
  text-transform: uppercase;
}

.mtf-curve-panel-content__card--metrics {
  display: grid;
  gap: 8px;
}

.mtf-curve-panel-content__radial {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 6px;
  margin-top: 8px;
}

.mtf-curve-panel-content__radial-metric {
  display: grid;
  min-width: 0;
  gap: 5px;
  border-left: 2px solid color-mix(in srgb, var(--theme-accent) 72%, transparent);
  background: color-mix(in srgb, var(--theme-surface-card-soft) 42%, transparent);
  padding: 7px 8px;
}

.mtf-curve-panel-content__radial-metric span {
  min-width: 0;
  color: var(--theme-text-muted);
  font-size: 10px;
  font-weight: 800;
}

.mtf-curve-panel-content__radial-metric small {
  color: var(--theme-text-muted);
  font-size: 9px;
  font-weight: 650;
}

.mtf-curve-panel-content__radial-metric strong {
  min-width: 0;
  color: var(--theme-text-primary);
  font-size: 11px;
  font-weight: 800;
  line-height: 1.25;
  overflow-wrap: anywhere;
}

.mtf-curve-panel-content__direction-table {
  min-width: 0;
  overflow: hidden;
  border-top: 1px solid color-mix(in srgb, var(--theme-border-soft) 68%, transparent);
  border-bottom: 1px solid color-mix(in srgb, var(--theme-border-soft) 68%, transparent);
}

.mtf-curve-panel-content__direction-row {
  display: grid;
  min-width: 0;
  grid-template-columns: minmax(50px, 0.7fr) repeat(2, minmax(0, 1.35fr));
  align-items: center;
  gap: 6px;
  min-height: 34px;
  border-top: 1px solid color-mix(in srgb, var(--theme-border-soft) 44%, transparent);
  padding: 5px 4px;
}

.mtf-curve-panel-content__direction-row:first-child {
  border-top: 0;
}

.mtf-curve-panel-content__direction-row--header {
  min-height: 27px;
  color: var(--theme-text-muted);
  font-size: 9px;
  font-weight: 800;
  text-transform: uppercase;
}

.mtf-curve-panel-content__direction-row--header span:not(:first-child) {
  text-align: right;
}

.mtf-curve-panel-content__direction-row strong {
  color: var(--theme-text-secondary);
  font-size: 10px;
  font-weight: 800;
}

.mtf-curve-panel-content__direction-row span[role='cell'] {
  min-width: 0;
  color: var(--theme-text-primary);
  font-size: 10px;
  font-weight: 750;
  line-height: 1.25;
  overflow-wrap: anywhere;
  text-align: right;
}

.mtf-curve-panel-content__direction-warning {
  margin: 0;
  border-left: 2px solid var(--theme-status-warning, #d8a13a);
  background: color-mix(in srgb, var(--theme-status-warning, #d8a13a) 7%, transparent);
  padding: 7px 8px;
  color: var(--theme-text-secondary);
  font-size: 10px;
  line-height: 1.45;
}

.mtf-curve-panel-content__guide-heading {
  display: flex;
  align-items: center;
  gap: 3px;
  color: var(--theme-text-muted);
  font-size: 9px;
  font-weight: 750;
}

.mtf-curve-panel-content__actions {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px;
  flex: 0 0 auto;
  margin-top: 10px;
  border-top: 1px solid color-mix(in srgb, var(--theme-border-soft) 72%, transparent);
  padding-top: 10px;
}

.mtf-curve-panel-content__action-button {
  min-height: 36px;
  border: 1px solid color-mix(in srgb, var(--theme-border-soft) 84%, transparent);
  border-radius: 12px;
  background: color-mix(in srgb, var(--theme-surface-card) 82%, transparent);
  color: var(--theme-text-primary);
  font-size: 12px;
  font-weight: 800;
  transition:
    border-color 150ms ease,
    background 150ms ease,
    color 150ms ease;
}

.mtf-curve-panel-content__action-button:hover:not(:disabled) {
  border-color: var(--theme-hover-border);
  background: var(--theme-hover-surface);
}

.mtf-curve-panel-content__action-button--danger {
  border-color: color-mix(in srgb, var(--theme-status-danger) 28%, var(--theme-border-soft));
  background: color-mix(in srgb, var(--theme-status-danger) 10%, var(--theme-surface-card));
  color: var(--theme-status-danger-text);
}

.mtf-curve-panel-content__action-button:disabled {
  cursor: not-allowed;
  opacity: 0.46;
}
</style>
