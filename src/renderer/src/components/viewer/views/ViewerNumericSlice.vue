<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import { useUiLocale } from '../../../composables/ui/useUiLocale'
import { sameStack, useReportStackPaint } from '../../../composables/workspace/slices/usePaintedStack'
import { numericPetDisplay } from '../../../rendering/presentedExportFrame'
import { drawSlice } from '../../../rendering/slice/renderer'
import {
  getSliceViewport, resizeSliceViewport, subscribeSliceErrors, subscribeSlices, subscribeStackNavigation
} from '../../../rendering/slice/runtime'
import { displayMatrix } from '../../../rendering/slice/geometry'
import type { SliceHeader } from '../../../rendering/slice/protocol'
import { maskGeometryIdentity, type NumericMaskPresentation } from '../../../rendering/segmentation/maskFrames'

const props = defineProps<{
  source: string
  alt?: string
  cornerInsets?: { top: number; bottom: number }
  noticeHost?: HTMLElement | null
  colorBarLabel?: { top: number; inset: number }
}>()
const emit = defineEmits<{ presented: [source: string, presentation: NumericMaskPresentation] }>()
const { viewerCopy } = useUiLocale()
const canvas = ref<HTMLCanvasElement | null>(null)
let observer: ResizeObserver | null = null
let unsubscribe: (() => void) | null = null
let pending: number | null = null
// Layout and local display edits clear the current paint even when the
// wire frame id stays unchanged. Re-enable source-bound controls after paint.
const paintedHeader = shallowRef<SliceHeader | null>(null)
let paintedPet: ReturnType<typeof numericPetDisplay>
// A queued repaint makes the canvas ineligible for edits. The last drawn
// pixels can stay visible during navigation only within the same source.
const displayedFrame = shallowRef<SliceHeader | null>(null)
const displayedStack = computed(() => {
  const type = displayedFrame.value?.metadata.viewType
  return type === 'Stack' || type === 'PET' ? displayedFrame.value : null
})
const reportStackPaint = useReportStackPaint()
const paintPending = computed(() => paintedHeader.value == null)
const waitingForStackPaint = computed(() => !displayedFrame.value)
let noticeTimer: ReturnType<typeof setTimeout> | undefined
let failureTimer: ReturnType<typeof setTimeout> | undefined
const failureFrame = shallowRef<SliceHeader | null>(null)
const paneWidth = ref(0)
const paneHeight = ref(0)
const noticeTop = computed(() => Math.max(paneHeight.value < 320 ? 36 : 64, props.cornerInsets?.top ?? 0))
// In short mobile panes, place the notice beside the ramp's upper value.
const rampInset = computed(() => props.noticeHost && props.colorBarLabel && noticeTop.value + 42 > props.colorBarLabel.top
  ? props.colorBarLabel.inset : 0)
const noticeStyle = computed(() => ({
  top: noticeTop.value + 'px',
  left: rampInset.value ? rampInset.value + 'px' : undefined,
  maxWidth: rampInset.value ? `calc(100% - ${rampInset.value + 8}px)` : undefined
}))
// Keep clear of the probe point, direction marker, lower corners and scale.
// A narrow notice beside a precision label may need a third line.
const tight = computed(() => paneWidth.value < 260 || paneWidth.value - rampInset.value < 160 ||
  noticeTop.value + (rampInset.value ? 48 : 42) > Math.min(paneHeight.value / 2 - 12, paneHeight.value - (props.cornerInsets?.bottom ?? 0) - 34))
const downloadTimedOut = ref(false)
const sourceChanged = ref(false)
const failedAt = computed(() => {
  const shown = displayedStack.value
  const index = shown?.metadata.slice_info?.current
  return index != null && shown === failureFrame.value ? index + 1 : null
})
function clearFailureNotice(): void {
  if (failureTimer != null) clearTimeout(failureTimer)
  failureTimer = undefined
  failureFrame.value = null
}
const notice = shallowRef<{ target: number; total: number; current: number } | null>(null)
const noticeText = computed(() => {
  const pending = notice.value
  const shown = failedAt.value
  if (pending) return viewerCopy.value.loadingSlice(pending.target, pending.total, pending.current)
  if (shown == null) return ''
  if (sourceChanged.value) return viewerCopy.value.sliceSourceChanged(shown)
  return downloadTimedOut.value ? viewerCopy.value.sliceDownloadTimeout(shown) : viewerCopy.value.sliceLoadFailed(shown)
})
function hideNotice(): void {
  if (noticeTimer != null) clearTimeout(noticeTimer)
  noticeTimer = undefined
  notice.value = null
}
function retireFrame(): void {
  displayedFrame.value = null
  paintedHeader.value = null
  paintedPet = undefined
  reportStackPaint(null)
  hideNotice()
  clearFailureNotice()
}
function checkDisplayedSource(next: SliceHeader | undefined): void {
  const shown = displayedFrame.value
  if (!shown || shown === next) return
  if (!next || !sameStack(shown, next) ||
      shown.metadata.studyInstanceUid !== next.metadata.studyInstanceUid ||
      shown.metadata.seriesInstanceUid !== next.metadata.seriesInstanceUid ||
      shown.metadata.fusionSourceUids?.ct !== next.metadata.fusionSourceUids?.ct ||
      shown.metadata.fusionSourceUids?.pet !== next.metadata.fusionSourceUids?.pet) {
    retireFrame()
  }
}
function refreshNotice(reveal = false): void {
  const shown = displayedStack.value
  if (!shown) return hideNotice()
  const view = getSliceViewport(shown.viewId)
  if (!sameStack(shown, view?.frame.header)) return retireFrame()
  const info = shown.metadata.slice_info
  const target = view?.requestedIndex
  if (!info || target == null || target === info.current) {
    return hideNotice()
  }
  if (notice.value?.target === target + 1 && notice.value.current === info.current + 1 && notice.value.total === info.total) return
  if (notice.value || reveal) {
    notice.value = { target: target + 1, total: info.total, current: info.current + 1 }
  } else {
    // Start once per burst so a continuous drag cannot postpone feedback.
    noticeTimer ??= setTimeout(() => {
      noticeTimer = undefined
      refreshNotice(true)
    }, 150)
  }
}
const stopNavigation = subscribeStackNavigation(id => {
  if (displayedStack.value?.viewId !== id) return
  clearFailureNotice()
  refreshNotice()
  // Cancel and failure restore the last decoded position without publishing
  // another frame. It may have been skipped between two wheel events.
  const view = getSliceViewport(id)
  if (displayedStack.value && view && view.frame.header !== displayedStack.value &&
      view.requestedIndex === view.frame.header.metadata.slice_info?.current) schedule()
})
// A linked peer may have succeeded or the user may now be reading another
// study. Keep the failure attached to these pixels and this pane alone.
const stopErrors = subscribeSliceErrors(({ viewId, reason }) => {
  const shown = displayedStack.value
  if (!reason || shown?.viewId !== viewId) return
  const view = getSliceViewport(viewId)
  if (!view || !sameStack(shown, view.frame.header) || view.requestedIndex == null ||
      view.requestedIndex !== view.frame.header.metadata.slice_info?.current) return
  clearFailureNotice()
  sourceChanged.value = reason === 'source-changed'
  downloadTimedOut.value = reason === 'download-timeout'
  failureFrame.value = view.frame.header
  failureTimer = setTimeout(clearFailureNotice, 6000)
})
function isPresenting(viewId: string, frameId: string, dataVersion: string): boolean {
  return paintedHeader.value?.viewId === viewId && paintedHeader.value.frameId === frameId &&
    paintedHeader.value.dataVersion === dataVersion && getSliceViewport(viewId)?.frame.header === paintedHeader.value
}
function readPaintedPet() {
  return paintedHeader.value && paintedPet ? { ...paintedPet } : undefined
}
function hasDisplayedVolume(viewId: string, dataVersion: string): boolean {
  const shown = displayedFrame.value
  return !!shown && shown.viewId === viewId && shown.dataVersion === dataVersion &&
    ['MPR', 'AX', 'COR', 'SAG', 'PET'].includes(shown.metadata.viewType ?? '') &&
    sameStack(shown, getSliceViewport(viewId)?.frame.header)
}
function readPaintedStack() {
  const shown = displayedStack.value
  return shown && sameStack(shown, getSliceViewport(shown.viewId)?.frame.header) ? shown : null
}
defineExpose({ canvas, isPresenting, paintPending, waitingForStackPaint, readPaintedPet, readPaintedStack, hasDisplayedVolume })
function render(): void {
  pending = null
  const element = canvas.value
  const viewId = props.source.split(':')[1]
  const view = getSliceViewport(viewId)
  if (!element || !view || view.source !== props.source) return
  // Rotation must move a pending notice even when painting is deferred.
  const { width, height } = element.getBoundingClientRect()
  if (width <= 0 || height <= 0) return
  paneWidth.value = width
  paneHeight.value = height
  // A newer wheel event can arrive after decoding but before this animation
  // frame. Keep the visible plane and its overlays until the target arrives.
  const shown = displayedStack.value
  if (shown && shown !== view.frame.header && sameStack(shown, view.frame.header) &&
      view.requestedIndex != null && view.requestedIndex !== view.frame.header.metadata.slice_info?.current) return
  resizeSliceViewport(viewId, width, height, 'canvas')
  element.dataset.renderer = drawSlice(view.frame, view.display, element, width, height)
  paintedPet = numericPetDisplay(view.display)
  paintedHeader.value = view.frame.header
  displayedFrame.value = paintedHeader.value
  reportStackPaint(displayedStack.value)
  refreshNotice()
  emit('presented', props.source, {
    reference: view.frame.header.metadata.maskPlane ?? null,
    matrix: displayMatrix(view.frame.header.geometry, view.display.transform, width, height), width, height,
    geometryIdentity: maskGeometryIdentity(view.frame.header.metadata.mprPlane), renderer: element.dataset.renderer
  })
}
function schedule(): void {
  // Display operations can change the pixels without changing the wire frame ID.
  paintedHeader.value = null
  if (pending == null) pending = requestAnimationFrame(render)
}
onMounted(() => {
  observer = new ResizeObserver(schedule)
  if (canvas.value) observer.observe(canvas.value)
  // ROI labels and statistics are separate overlays. Repainting the same pixels
  // here would block the next click until another animation frame.
  unsubscribe = subscribeSlices(view => {
    if (props.source.split(':')[1] !== view.frame.header.viewId) return
    if (failureFrame.value && failureFrame.value !== view.frame.header) clearFailureNotice()
    // A refresh can retain the URL and viewport while replacing the data.
    checkDisplayedSource(view.frame.header)
    if (displayedStack.value && displayedStack.value !== view.frame.header) refreshNotice()
    schedule()
  }, 'display')
  window.addEventListener('slice-gpu-restored', schedule)
  schedule()
})
watch(() => props.source, source => {
  clearFailureNotice()
  checkDisplayedSource(getSliceViewport(source.split(':')[1])?.frame.header)
  schedule()
})
onBeforeUnmount(() => {
  stopNavigation()
  stopErrors()
  clearFailureNotice()
  hideNotice()
  if (pending != null) cancelAnimationFrame(pending)
  observer?.disconnect(); unsubscribe?.(); window.removeEventListener('slice-gpu-restored', schedule)
})
</script>

<template>
  <canvas ref="canvas" :data-view-id="source.split(':')[1]" :aria-label="alt"
    :style="{ visibility: waitingForStackPaint ? 'hidden' : undefined }"
    class="viewer-numeric-slice pointer-events-none absolute inset-0 block h-full w-full object-contain" />
  <Teleport v-if="noticeText && tight && noticeHost" :to="noticeHost">
    <span role="status" :aria-label="noticeText" :title="noticeText" class="pointer-events-none">{{ notice ? viewerCopy.loading
      : sourceChanged ? viewerCopy.sliceStatus.reload
      : downloadTimedOut ? viewerCopy.sliceStatus.timeout : viewerCopy.sliceStatus.failed }}</span>
  </Teleport>
  <span
    v-else-if="noticeText"
    role="status"
    :style="noticeStyle"
    :class="[rampInset ? 'right-2 mx-auto' : 'left-1/2 -translate-x-1/2 max-w-[calc(100%-1rem)]',
             tight || rampInset ? 'px-1 py-0.5 text-[11px] leading-[14px]' : 'px-3 py-1 text-xs',
             notice ? 'viewer-slice-position' : downloadTimedOut ? 'viewer-slice-timeout' : 'viewer-slice-failure']"
    class="pointer-events-none absolute z-[4] w-max rounded-lg border border-[var(--theme-border-soft)] bg-[var(--theme-surface-panel-solid)] text-center font-medium tabular-nums text-[var(--theme-text-primary)]"
  >{{ noticeText }}</span>
</template>
