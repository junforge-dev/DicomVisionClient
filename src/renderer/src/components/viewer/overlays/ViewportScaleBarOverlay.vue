<script setup lang="ts">
import { computed } from 'vue'
import { useUiPreferences } from '../../../composables/ui/useUiPreferences'
import type { OrientationInfo, ScaleBarInfo } from '../../../types/viewer'

const props = withDefaults(
  defineProps<{
    stageHeight: number
    stageWidth: number
    /** Width in CSS pixels of the presented image, excluding any side margins. */
    imageWidth?: number
    scaleBar?: ScaleBarInfo | null
    orientation?: OrientationInfo
    cornerInsets?: { top: number; bottom: number }
    colorOverride?: string | null
  }>(),
  {
    colorOverride: null,
    scaleBar: null
  }
)

const { scaleBarPreference } = useUiPreferences()

// Use the same contrast threshold as the PNG label renderer. The image
// under the scale can contain both black and white, even on a dark surface.
function outlineColor(color: string): string {
  if (!/^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i.test(color)) return 'black'
  const hex = color.slice(1)
  const rgb = Number.parseInt(hex.length === 3 ? hex.replace(/./g, '$&$&') : hex, 16)
  const luma = 299 * (rgb >> 16) + 587 * ((rgb >> 8) & 255) + 114 * (rgb & 255)
  return luma < 96000 ? 'white' : 'black'
}

const metrics = computed(() => {
  if (!scaleBarPreference.value.enabled || !props.scaleBar || props.stageWidth <= 0 || props.stageHeight <= 0) {
    return null
  }

  const roundedStageWidth = Math.round(props.stageWidth)
  const roundedStageHeight = Math.round(props.stageHeight)
  const rawLengthPx = props.scaleBar.lengthNorm * (props.imageWidth ?? roundedStageWidth)
  if (!Number.isFinite(rawLengthPx) || rawLengthPx < 8) {
    return null
  }

  const maxWidth = Math.max(0, roundedStageWidth - 32)
  if (rawLengthPx > maxWidth) {
    return null
  }
  const lengthPx = Math.round(rawLengthPx)
  const totalHeight = 34
  const left = Math.round(Math.max(12, (roundedStageWidth - lengthPx) / 2))
  // Corner blocks are at most 360 px wide. Use their whole height when
  // space is shared, so changing coordinates cannot make the scale jump.
  const insets = left <= 364 ? props.cornerInsets : undefined
  // Direction letters are 18 px high with a 14 px inset and a 4 px gap.
  const upper = Math.max(props.orientation?.top ? 36 : 12, insets?.top ?? 0)
  const lower = Math.max(props.orientation?.bottom ? 36 : 12, insets?.bottom ?? 0)
  const top = roundedStageHeight - totalHeight - lower
  if (top < upper) return null

  const color = props.colorOverride?.trim() || scaleBarPreference.value.color.trim()
  const outline = outlineColor(color)
  return {
    color,
    textShadow: `1px 0 ${outline}, -1px 0 ${outline}, 0 -1px ${outline}, 0 1px ${outline}`,
    barShadow: `0 0 0 1px ${outline}`,
    // Stop the vertical edges at the two-pixel baseline so it stays continuous.
    tickShadow: `1px -2px ${outline}, -1px -2px ${outline}, 0 -1px ${outline}`,
    label: props.scaleBar.label,
    left,
    top,
    lengthPx
  }
})
defineExpose({ metrics })
</script>

<template>
  <div
    v-if="metrics"
    data-png-scale
    class="pointer-events-none absolute z-[3] select-none"
    :style="{ left: `${metrics.left}px`, top: `${metrics.top}px`, width: `${metrics.lengthPx}px` }"
  >
    <div
      data-png-scale-label
      class="relative left-1/2 mb-1 w-max min-w-full -translate-x-1/2 whitespace-nowrap text-center text-[11px] font-semibold leading-[14px] tracking-[0.12em]"
      :style="{ color: metrics.color, textShadow: metrics.textShadow }"
    >
      {{ metrics.label }}
    </div>
    <div class="relative h-4" :style="{ width: `${metrics.lengthPx}px` }">
      <div
        data-png-scale-mark
        class="absolute inset-x-0 bottom-0 rounded-full"
        :style="{ height: '2px', backgroundColor: metrics.color, boxShadow: metrics.barShadow }"
      ></div>
      <div
        v-for="tick in 11"
        data-png-scale-mark
        :key="tick"
        class="absolute bottom-0 -translate-x-1/2"
        :style="{
          left: `${((tick - 1) / 10) * metrics.lengthPx}px`,
          width: tick === 1 || tick === 6 || tick === 11 ? '2px' : '1px',
          height: tick === 1 || tick === 6 || tick === 11 ? '12px' : '6px',
          backgroundColor: metrics.color,
          boxShadow: metrics.tickShadow
        }"
      ></div>
    </div>
  </div>
</template>
