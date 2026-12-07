<script setup lang="ts">
import { computed, ref } from 'vue'
import type { ViewerMtfItem } from '../../../types/viewer'
import { useUiLocale } from '../../../composables/ui/useUiLocale'

const props = defineProps<{ item: ViewerMtfItem | null; model?:boolean }>()
const { locale } = useUiLocale()
const zh = computed(() => locale.value === 'zh-CN')
const checked = ref({ W: true, H: true, radial: false })
const series = computed(() => {
  const m = props.item?.metrics
  return [
    { key: 'W', name: zh.value ? '列向 W' : 'Columns W', points: props.item?.curveW, crossings: [m?.mtf50W, m?.mtf10W], color: 'var(--theme-accent)' },
    { key: 'H', name: zh.value ? '行向 H' : 'Rows H', points: props.item?.curveH, crossings: [m?.mtf50H, m?.mtf10H], color: 'var(--theme-accent-warm)' },
    { key: 'radial', name: zh.value ? '径向' : 'Radial', points: props.item?.curve, crossings: [m?.mtf50, m?.mtf10], color: 'var(--theme-text-secondary)' }
  ] as const
})
const available = computed(() => series.value.filter(s => s.points?.length))
const visible = computed(() => {
  const selection = available.value.filter(s => checked.value[s.key])
  return selection.length ? selection : available.value.slice(-1)
})
// Do not change the frequency scale when toggling an axis, or truncate overshoots above 1.
const extent = computed(() => {
  let frequency = 0, value = 1
  for (const s of available.value) for (const p of s.points!) {
    frequency = Math.max(frequency, p.frequency)
    value = Math.max(value, p.value)
  }
  return { frequency: frequency || 1, value }
})
const x = (f: number) => 4 + 94 * f / extent.value.frequency
const y = (v: number) => 90 - 82 * v / extent.value.value
const plots = computed(() => visible.value.map(s => ({
  ...s, path: s.points!.map((p, i) => `${i ? 'L' : 'M'} ${x(p.frequency).toFixed(2)} ${y(p.value).toFixed(2)}`).join(' ')
})))
</script>

<template>
  <div class="mtf-curve-panel-content__chart">
    <div class="mtf-legend" :aria-label="zh ? '曲线' : 'Curves'" role="group">
      <label v-for="s in available" :key="s.key" :style="{color:s.color}">
        <input type="checkbox" :value="s.key" :checked="visible.includes(s)"
          :disabled="visible.length === 1 && visible.includes(s)"
          @change="checked[s.key] = ($event.target as HTMLInputElement).checked" />
        {{ s.name }}
      </label>
    </div>
    <svg viewBox="0 0 100 100" class="mtf-curve-panel-content__svg" role="img" :aria-label="model ? (zh?'高斯等效频率响应':'Gaussian equivalent response') : (zh ? '点源 MTF 频率响应' : 'Point-source MTF response')">
      <path d="M 4 8 V 90 H 98" class="axis" />
      <g v-for="level in [extent.value, 0.5, 0.1]" :key="level">
        <line x1="4" x2="98" :y1="y(level)" :y2="y(level)" class="grid" />
        <text x="4" :y="y(level)-1.5" class="mtf-curve-panel-content__tick">{{ level.toFixed(1) }}</text>
      </g>
      <text x="4" y="97" class="mtf-curve-panel-content__tick">0</text>
      <text x="98" y="97" text-anchor="end" class="mtf-curve-panel-content__tick">{{ extent.frequency.toFixed(3) }}</text>
      <g v-for="s in plots" :key="s.key" :style="{color:s.color}">
        <path :data-mtf-curve="s.key" class="mtf-curve-panel-content__curve" :d="s.path"
          :stroke-dasharray="s.key === 'H' ? '4 2' : s.key === 'radial' ? '1 2' : undefined" />
        <template v-for="(frequency, i) in s.crossings" :key="i">
          <circle v-if="frequency != null" :cx="x(frequency)" :cy="y(i ? .1 : .5)" r="1.4" fill="currentColor">
            <title>{{ s.name }} MTF{{ i ? 10 : 50 }}: {{ frequency }} {{ item?.metrics?.unit }}</title>
          </circle>
        </template>
      </g>
    </svg>
    <div class="axis-label">{{ zh ? '空间频率' : 'Spatial frequency' }} ({{ item?.metrics?.unit }})</div>
    <p v-if="!model && item?.qualityWarnings?.some(w => w.code === 'multiple-threshold-crossings')" class="crossing-note">
      {{ zh ? '曲线多次穿越阈值，标记取首次下降交点。' : 'Multiple threshold crossings. Markers show the first downward crossing.' }}
    </p>
  </div>
</template>

<style scoped>
.mtf-legend { display: flex; flex-wrap: wrap; gap: 4px 12px; }
.mtf-legend label { display: inline-flex; align-items: center; gap: 4px; font-size: 12px; }
.mtf-legend input { accent-color: currentColor; }
svg { display: block; width: 100%; height: clamp(142px, 21vh, 200px); }
.axis, .grid, .mtf-curve-panel-content__curve { fill: none; stroke: currentColor; }
.axis { color: var(--theme-text-muted); stroke-width: .6; }
.grid { color: var(--theme-border-soft); stroke-width: .5; stroke-dasharray: 2 2; }
.mtf-curve-panel-content__curve { stroke-width: 1.1; stroke-linejoin: round; }
text { fill: var(--theme-text-secondary); font-size: 4px; }
.axis-label { text-align: center; font-size: 11px; color: var(--theme-text-secondary); }
.crossing-note { margin: 6px 0 0; font-size: 12px; color: var(--theme-status-warning-text); }
</style>
