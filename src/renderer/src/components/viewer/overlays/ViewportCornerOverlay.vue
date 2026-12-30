<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { isPseudocolorBackgroundLight } from '../../../constants/pseudocolor'
import { applyViewportCornerInfoPreference } from '../../../composables/ui/viewportCornerInfo'
import { coordinateGroups, isCoordinateLine, isEmptyCoordinateLine } from '../../../composables/ui/viewportCoordinates'
import { useUiPreferences } from '../../../composables/ui/useUiPreferences'
import { windowLabelParts } from '../../../utils/windowValue'
import type { CornerInfo, CornerPosition } from '../../../types/viewer'

const props = defineProps<{
  cornerInfo: CornerInfo
  pet?: boolean
  pseudocolorPreset?: string | null
  viewportKey: string
}>()

const { viewportCornerInfoPreference } = useUiPreferences()
const cornerPositions: CornerPosition[] = ['topLeft', 'topRight', 'bottomLeft', 'bottomRight']
const overlayRef = ref<HTMLDivElement | null>(null)
const hoveredLineKey = ref<string | null>(null)
const pinnedLineKey = ref<string | null>(null)
const truncatedLineKeys = ref<Set<string>>(new Set())
const wrappedWindows = ref(new Set<string>())
let resizeObserver: ResizeObserver | null = null
const displayCornerInfo = computed(() =>
  applyViewportCornerInfoPreference(props.cornerInfo, viewportCornerInfoPreference.value)
)
const cornerInsets = ref({ top: 0, bottom: 0, topRight: 0 })
defineExpose({ displayCornerInfo, cornerInsets })
const cornerOverlayClass = computed(() => [
  `viewer-corner-overlay--${viewportCornerInfoPreference.value.typographyPreset}`,
  {
    'viewer-corner-overlay--pet': props.pet,
    // PET overlays use a modality-specific adaptive red treatment. A generic
    // custom overlay color can become unreadable on PET LUT backgrounds.
    'viewer-corner-overlay--custom-color': !props.pet && viewportCornerInfoPreference.value.colorMode === 'custom',
    'viewer-corner-overlay--light-background':
      viewportCornerInfoPreference.value.colorMode === 'auto' && isPseudocolorBackgroundLight(props.pseudocolorPreset)
  }
])
const cornerOverlayStyle = computed(() =>
  !props.pet && viewportCornerInfoPreference.value.colorMode === 'custom'
    ? {
      '--viewer-corner-custom-dark-color': viewportCornerInfoPreference.value.customDarkColor,
      '--viewer-corner-custom-light-color': viewportCornerInfoPreference.value.customLightColor
    }
    : undefined
)

function getCornerLines(cornerInfo: CornerInfo, position: CornerPosition): string[] {
  return cornerInfo[position] ?? []
}

function getCornerRows(position: CornerPosition) {
  return getCornerLines(displayCornerInfo.value, position).map(line => ({ line, parts: windowLabelParts(line) }))
}

const oppositeCorner = { topLeft: 'topRight', topRight: 'topLeft', bottomLeft: 'bottomRight', bottomRight: 'bottomLeft' } as const

function coordinateSpacing(position: CornerPosition) {
  const info = displayCornerInfo.value
  // A mobile reading can span both columns. Clear the longer metadata
  // column and at least two rows for the direction letter in the middle.
  const rows = (side: CornerPosition) => getCornerLines(info, side)
    .reduce((count, line) => count + (wrappedWindows.value.has(line) ? 2 : 1), 0)
  const adjacent = rows(oppositeCorner[position])
  const own = rows(position) - 1
  return { '--viewer-coordinate-spacer': Math.max(0, Math.max(2, adjacent) - own) }
}

function getLineKey(position: CornerPosition, lineIndex: number): string {
  return `${position}:${lineIndex}`
}

function isLineExpanded(position: CornerPosition, lineIndex: number): boolean {
  const key = getLineKey(position, lineIndex)
  return hoveredLineKey.value === key || pinnedLineKey.value === key
}

function getExpandedLine(position: CornerPosition): string | null {
  const lines = getCornerLines(displayCornerInfo.value, position)
  for (let lineIndex = 0; lineIndex < lines.length; lineIndex += 1) {
    if (isLineExpanded(position, lineIndex)) {
      return lines[lineIndex] ?? null
    }
  }
  return null
}

function isLineTruncated(position: CornerPosition, lineIndex: number): boolean {
  return truncatedLineKeys.value.has(getLineKey(position, lineIndex))
}

function clipsText(element: HTMLElement): boolean {
  if (!element.classList.contains('viewer-corner-line--window')) {
    return element.scrollWidth > element.clientWidth + 1
  }
  // Fractional overflow can hide several digits behind an ellipsis even
  // when scrollWidth and clientWidth round to the same integer.
  const width = element.getBoundingClientRect().width
  return element.scrollWidth > element.clientWidth ||
    [...element.children].some(part => part.getBoundingClientRect().width > width)
}

function updateLineTruncation(element: HTMLElement, key: string): boolean {
  const truncated = clipsText(element)
  const next = new Set(truncatedLineKeys.value)
  if (truncated) {
    next.add(key)
  } else {
    next.delete(key)
    if (hoveredLineKey.value === key) {
      hoveredLineKey.value = null
    }
    if (pinnedLineKey.value === key) {
      pinnedLineKey.value = null
    }
  }
  truncatedLineKeys.value = next
  return truncated
}

function measureAllLines(): void {
  const wrapped = new Set<string>()
  for (const element of overlayRef.value?.querySelectorAll<HTMLElement>('[data-corner-line-key]') ?? []) {
    const key = element.dataset.cornerLineKey
    if (key) {
      updateLineTruncation(element, key)
    }
    if (element.classList.contains('viewer-corner-line--window')) {
      const [width, level] = element.children
      if (width instanceof HTMLElement && level instanceof HTMLElement && width.offsetTop !== level.offsetTop) {
        wrapped.add(element.textContent ?? '')
      }
    }
  }
  if (wrapped.size !== wrappedWindows.value.size || [...wrapped].some(line => !wrappedWindows.value.has(line))) {
    wrappedWindows.value = wrapped
  }
}

function handleLinePointerEnter(event: PointerEvent, position: CornerPosition, lineIndex: number): void {
  const key = getLineKey(position, lineIndex)
  if (updateLineTruncation(event.currentTarget as HTMLElement, key)) {
    hoveredLineKey.value = key
  }
}

function handleLinePointerLeave(position: CornerPosition, lineIndex: number): void {
  const key = getLineKey(position, lineIndex)
  if (hoveredLineKey.value === key) {
    hoveredLineKey.value = null
  }
}

function handleLineClick(event: MouseEvent, position: CornerPosition, lineIndex: number): void {
  const key = getLineKey(position, lineIndex)
  if (!updateLineTruncation(event.currentTarget as HTMLElement, key)) {
    return
  }
  pinnedLineKey.value = pinnedLineKey.value === key ? null : key
}

function handleLineFocus(event: FocusEvent, position: CornerPosition, lineIndex: number): void {
  const key = getLineKey(position, lineIndex)
  if (updateLineTruncation(event.currentTarget as HTMLElement, key)) {
    hoveredLineKey.value = key
  }
}

function handleLineBlur(position: CornerPosition, lineIndex: number): void {
  handleLinePointerLeave(position, lineIndex)
}

function handleLineKeydown(event: KeyboardEvent, position: CornerPosition, lineIndex: number): void {
  if (!['Enter', ' '].includes(event.key)) {
    return
  }
  event.preventDefault()
  const element = event.currentTarget as HTMLElement
  const key = getLineKey(position, lineIndex)
  if (updateLineTruncation(element, key)) {
    pinnedLineKey.value = pinnedLineKey.value === key ? null : key
  }
}

function handleDocumentPointerDown(): void {
  pinnedLineKey.value = null
}

// Observe actual block size changes instead of measuring on each pointer move.
function measureCornerInsets(): void {
  const root = overlayRef.value
  if (!root) return
  const height = (side: CornerPosition) =>
    root.querySelector<HTMLElement>(`.viewer-corner-block--${side}`)?.offsetHeight ?? 0
  const topRight = height('topRight')
  const top = Math.max(height('topLeft'), topRight)
  const bottom = Math.max(height('bottomLeft'), height('bottomRight'))
  if (cornerInsets.value.top !== top || cornerInsets.value.bottom !== bottom || cornerInsets.value.topRight !== topRight) {
    cornerInsets.value = { top, bottom, topRight }
  }
}

function onResize(): void {
  measureCornerInsets()
  measureAllLines()
}

onMounted(() => {
  document.addEventListener('pointerdown', handleDocumentPointerDown)
  window.addEventListener('resize', onResize)
  if (typeof ResizeObserver !== 'undefined' && overlayRef.value) {
    resizeObserver = new ResizeObserver(onResize)
    resizeObserver.observe(overlayRef.value)
    if (overlayRef.value.closest('.mobile-shell')) {
      for (const block of overlayRef.value.querySelectorAll('.viewer-corner-block')) resizeObserver.observe(block)
    }
  }
  void nextTick(onResize)
})

onBeforeUnmount(() => {
  document.removeEventListener('pointerdown', handleDocumentPointerDown)
  window.removeEventListener('resize', onResize)
  resizeObserver?.disconnect()
})

watch([
  () => viewportCornerInfoPreference.value.typographyPreset,
  () => props.pet,
  ...cornerPositions.map(position => () => getCornerLines(displayCornerInfo.value, position).length)
], measureCornerInsets, { flush: 'post' })

watch(displayCornerInfo, () => {
  hoveredLineKey.value = null
  pinnedLineKey.value = null
  void nextTick(measureAllLines)
}, { deep: true })
</script>

<template>
  <div ref="overlayRef" class="viewer-corner-overlay pointer-events-none absolute inset-0 z-[6]" :class="cornerOverlayClass" :style="cornerOverlayStyle">
    <div
      v-for="position in cornerPositions"
      :key="`${viewportKey}-${position}`"
      class="viewer-corner-block"
      :class="[
        `viewer-corner-block--${position}`,
        {
          'viewer-corner-block--empty': !getCornerLines(displayCornerInfo, position).length
        }
      ]"
    >
      <span
        v-for="({ line, parts }, lineIndex) in getCornerRows(position)"
        :key="`${viewportKey}-${position}-${lineIndex}`"
        class="viewer-corner-line"
        :aria-hidden="isEmptyCoordinateLine(line) || undefined"
        :style="isCoordinateLine(line) ? coordinateSpacing(position) : undefined"
        :class="{
          invisible: isEmptyCoordinateLine(line),
          'viewer-corner-line--coordinates': isCoordinateLine(line),
          'viewer-corner-line--window': !!parts,
          'viewer-corner-line--truncated': isLineTruncated(position, lineIndex)
        }"
        :data-corner-line-key="getLineKey(position, lineIndex)"
        :role="isLineTruncated(position, lineIndex) ? 'button' : undefined"
        :tabindex="isLineTruncated(position, lineIndex) ? 0 : undefined"
        :aria-expanded="isLineTruncated(position, lineIndex) ? isLineExpanded(position, lineIndex) : undefined"
        @pointerenter="handleLinePointerEnter($event, position, lineIndex)"
        @pointerleave="handleLinePointerLeave(position, lineIndex)"
        @pointerdown.stop
        @click.stop="handleLineClick($event, position, lineIndex)"
        @focus="handleLineFocus($event, position, lineIndex)"
        @blur="handleLineBlur(position, lineIndex)"
        @keydown="handleLineKeydown($event, position, lineIndex)"
      >
        <template v-if="isCoordinateLine(line)">
          <span v-for="(group, index) in coordinateGroups(line)" :key="index">{{ group }}</span>
        </template>
        <template v-else-if="parts">
          <span>{{ parts[0] }}</span>{{ parts[1] }}<span>{{ parts[2] }}</span>
        </template>
        <template v-else>{{ line }}</template>
      </span>
      <div v-if="getExpandedLine(position)" class="viewer-corner-detail" role="tooltip">
        <span class="viewer-corner-detail-line">{{ getExpandedLine(position) }}</span>
      </div>
    </div>
  </div>
</template>
