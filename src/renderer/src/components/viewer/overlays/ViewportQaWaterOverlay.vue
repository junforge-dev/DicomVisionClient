<script setup lang="ts">
import { computed, inject } from 'vue'
import QaEditableCircle from './QaEditableCircle.vue'
import { WATER_CIRCLE } from '../../../composables/qa/waterCircle'
import { airRows } from '../../../composables/qa/airPlacement'
import type { QaWaterAnalysis } from '../../../types/viewer'
import { project2, type Affine2 } from '../../../rendering/slice/geometry'

const props = defineProps<{
  analysis: QaWaterAnalysis | null
  numericMatrix?: Affine2 | null
  airEditable?: boolean
  waterEditable?: boolean
  imageFrame: {
    left: number
    top: number
    width: number
    height: number
  }
}>()

const water = inject(WATER_CIRCLE,null)
const markers = computed(() => (props.analysis?.rois ?? []).flatMap(roi => {
  const air = airRows(props.analysis?.metrics).find(item => item.id === roi.id)
  if (props.numericMatrix) {
    if (!roi.sourceCenter || !roi.sourceRadii) return []
    const m = props.numericMatrix
    const [cx, cy] = project2(m, roi.sourceCenter)
    const [rx, ry] = roi.sourceRadii
    const [a, b, c, d] = [m[0]*rx, m[1]*rx, m[2]*ry, m[3]*ry]
    return { roi, air, cx, labelY: cy - Math.hypot(b, d) - 7, matrix: [a,b,c,d,cx,cy] as Affine2 }
  }
  const { width, height, left, top } = props.imageFrame
  const cx = left + roi.center.x * width
  const cy = top + roi.center.y * height
  const radius = roi.radius * Math.min(width, height)
  const [a, b] = roi.axisX ? [roi.axisX[0] * width, roi.axisX[1] * height] : [radius, 0]
  const [c, d] = roi.axisY ? [roi.axisY[0] * width, roi.axisY[1] * height] : [0, radius]
  return {
    roi, air, cx, labelY: cy - Math.hypot(b, d) - 7,
    matrix: [a,b,c,d,cx,cy] as Affine2
  }
}))
</script>

<template>
  <div v-if="analysis?.status === 'ready' && analysis.rois.length" class="pointer-events-none absolute inset-0 z-[4]">
    <svg
      class="absolute inset-0"
      aria-hidden="true"
      shape-rendering="geometricPrecision"
      width="100%"
      height="100%"
      preserveAspectRatio="none"
    >
      <g v-for="{ roi, air, matrix, cx, labelY } in markers" :key="roi.id" :data-qa-roi="roi.id">
        <QaEditableCircle v-if="airEditable && roi.kind === 'air' && analysis.source && roi.sourceCenter && roi.sourceRadii && air && analysis.sample?.sourceSize"
          :key="analysis.source" :source="analysis.source" :label="roi.label" :roi-id="roi.id" :multiple="markers.length > 1"
          :basis="{center:roi.sourceCenter,radii:roi.sourceRadii,diameter:air.diameterMm,size:analysis.sample.sourceSize,matrix}" />
        <QaEditableCircle v-else-if="waterEditable && water?.available.value && water.selectedId.value === roi.id && roi.kind !== 'air' && analysis.source && roi.sourceCenter && roi.sourceRadii && analysis.sample?.sourceSize"
          :key="analysis.source" water multiple :source="analysis.source" :label="roi.label" :roi-id="roi.id"
          :basis="{center:roi.sourceCenter,radii:roi.sourceRadii,diameter:2*roi.sourceRadii[0]*analysis.sample.spacingXY[0],size:analysis.sample.sourceSize,matrix}" />
        <template v-else>
        <circle
          :transform="`matrix(${matrix.join(' ')})`"
          r="1"
          vector-effect="non-scaling-stroke"
          :stroke-dasharray="roi.kind === 'noise' ? '5 4' : undefined"
          :fill="roi.kind === 'air' ? 'rgba(251,191,36,0.09)' : 'rgba(56,189,248,0.09)'"
          :stroke="roi.kind === 'air' ? 'rgba(251,191,36,0.95)' : 'rgba(125,211,252,0.95)'"
          stroke-width="2.5"
        />
        <text
          :x="cx"
          :y="labelY"
          fill="rgba(248,250,252,0.94)"
          font-size="11"
          font-weight="700"
          text-anchor="middle"
        >
          {{ roi.label }}
        </text>
        </template>
      </g>
    </svg>
  </div>
</template>
