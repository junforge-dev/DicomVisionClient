<script setup lang="ts">
import { computed } from 'vue'
import { getVerticalPseudocolorGradient } from '../../../constants/pseudocolor'
import type { WindowLevelInfo } from '../../../types/viewer'
import { formatWindowBounds } from '../../../utils/windowValue'

const props = withDefaults(
  defineProps<{
    stageHeight: number
    stageWidth: number
    scalePosition?: { top: number; left: number } | null
    leftOrientation?: string | null
    pseudocolorPreset?: string | null
    windowInfo?: WindowLevelInfo | null
    lightSurface?: boolean
    /**
     * PET quantitative ranges are commonly below one SUV.  Keep their scale
     * endpoints stable (for example 0.00–0.08) instead of stripping the
     * significant zeroes as we do for the general CT window overlay.
     */
    valueDecimalPlaces?: number | null
  }>(),
  {
    pseudocolorPreset: null,
    windowInfo: null,
    lightSurface: false,
    valueDecimalPlaces: null
  }
)

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value))
}

function formatWindowValue(value: number, decimalPlaces: number | null): string {
  if (typeof decimalPlaces === 'number' && Number.isInteger(decimalPlaces) && decimalPlaces >= 0) {
    return value.toFixed(decimalPlaces)
  }
  const magnitude = Math.abs(value)
  if (magnitude === 0) {
    return '0'
  }
  if (magnitude < 1) {
    // PET SUVs commonly use sub-unit display ranges. Rounding these to an
    // integer made both ends of a 0–0.07 range appear as "0".
    return Number(value.toPrecision(3)).toString()
  }
  if (magnitude < 100) {
    return Number(value.toFixed(2)).toString()
  }
  return String(Math.round(value))
}

const metrics = computed(() => {
  const roundedStageWidth = Math.round(props.stageWidth)
  const roundedStageHeight = Math.round(props.stageHeight)
  if (!props.pseudocolorPreset || roundedStageWidth < 96 || roundedStageHeight < 220) {
    return null
  }

  const topSafeInset = Math.round(clamp(roundedStageHeight * 0.3, 78, 250))
  const bottomSafeInset = Math.round(clamp(roundedStageHeight * 0.22, 70, 190))
  const availableHeight = Math.max(72, roundedStageHeight - topSafeInset - bottomSafeInset)
  const normalHeight = Math.round(clamp(availableHeight * 0.9, 72, 360))
  const normalTop = Math.round(topSafeInset + Math.max(0, (availableHeight - normalHeight) / 2))
  // Keep the calibrated ruler fixed. Reserve the same label space while
  // dragging a window, even when the sign or number of digits changes.
  const ruler = props.scalePosition
  const bottom = ruler && ruler.left < 120
    ? Math.min(normalTop + normalHeight, ruler.top - 11)
    : normalTop + normalHeight
  const top = Math.min(normalTop, Math.max(68, bottom - 56))
  const barHeight = bottom - top
  if (barHeight < 28) return null
  const barWidth = roundedStageWidth < 420 ? 6 : 8
  // The left direction marker starts at 14px. Keep both widths outside
  // its text, with a gap even on a 320px phone.
  const left = 12 - barWidth
  const labelOffset = barWidth + 6
  const labelColor = props.lightSurface ? '#132033' : '#f8fafc'
  const textShadow = props.lightSurface
    ? '0 1px 1px rgba(255,255,255,0.82), 0 0 4px rgba(15,23,42,0.24)'
    : '0 1px 6px rgba(0,0,0,0.88)'
  const ww = props.windowInfo?.ww
  const wl = props.windowInfo?.wl
  const hasWindowInfo = typeof ww === 'number' && Number.isFinite(ww) && ww > 0 && typeof wl === 'number' && Number.isFinite(wl)
  const topValue = hasWindowInfo ? wl + ww / 2 : null
  const bottomValue = hasWindowInfo ? wl - ww / 2 : null
  const [bottomLabel, topLabel] = bottomValue == null || topValue == null
    ? ['', '']
    : formatWindowBounds(bottomValue, topValue, (value) => formatWindowValue(value, props.valueDecimalPlaces))
  const labelStyle = {
    left: `${labelOffset}px`,
    color: labelColor,
    textShadow
  }

  // Direction labels are centred on the left edge. In a short pane the
  // endpoint can land on the very same row as the patient direction.
  const direction = props.leftOrientation
  const shift = direction && Math.abs(bottom - roundedStageHeight / 2) < 20
    ? 18 * direction.length : 0
  return {
    // At 11px, allow 8px per digit and 6px of breathing room beyond the label.
    upperLabel: { top: top - 7, inset: Math.max(72, left + labelOffset + topLabel.length * 8 + 6) },
    barStyle: {
      width: `${barWidth}px`,
      height: `${barHeight}px`,
      '--viewport-pseudocolor-gradient': getVerticalPseudocolorGradient(props.pseudocolorPreset)
    },
    bottomLabel,
    bottomLabelStyle: shift ? { ...labelStyle, left: `${labelOffset + shift}px` } : labelStyle,
    containerStyle: {
      left: `${left}px`,
      top: `${top}px`
    },
    topLabel,
    topLabelStyle: labelStyle
  }
})

defineExpose({ upperLabel: computed(() => metrics.value?.upperLabel) })
</script>

<template>
  <div
    v-if="metrics"
    class="pointer-events-none absolute z-[3] select-none"
    :style="metrics.containerStyle"
  >
    <div
      class="viewport-pseudocolor-bar rounded-[2px] shadow-[0_0_10px_rgba(0,0,0,0.4)]"
      :style="metrics.barStyle"
    ></div>
    <div
      v-if="metrics.topLabel"
      class="absolute top-[-7px] whitespace-nowrap text-[11px] font-semibold italic leading-none"
      :style="metrics.topLabelStyle"
    >
      {{ metrics.topLabel }}
    </div>
    <div
      v-if="metrics.bottomLabel"
      class="absolute bottom-[-7px] whitespace-nowrap text-[11px] font-semibold italic leading-none"
      :style="metrics.bottomLabelStyle"
    >
      {{ metrics.bottomLabel }}
    </div>
  </div>
</template>

<style scoped>
.viewport-pseudocolor-bar {
  background: var(--viewport-pseudocolor-gradient);
}
</style>
