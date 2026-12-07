<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { drawSlice } from '../../../rendering/slice/renderer'
import { getSliceViewport, resizeSliceViewport, subscribeSlices } from '../../../rendering/slice/runtime'
import { displayMatrix } from '../../../rendering/slice/geometry'
import type { SliceHeader } from '../../../rendering/slice/protocol'
import { maskGeometryIdentity, type NumericMaskPresentation } from '../../../rendering/segmentation/maskFrames'

const props = defineProps<{ source: string; alt?: string }>()
const emit = defineEmits<{ presented: [source: string, presentation: NumericMaskPresentation] }>()
const canvas = ref<HTMLCanvasElement | null>(null)
let observer: ResizeObserver | null = null
let unsubscribe: (() => void) | null = null
let pending: number | null = null
let paintedHeader: SliceHeader | null = null
function isPresenting(viewId: string, frameId: string, dataVersion: string): boolean {
  return paintedHeader?.viewId === viewId && paintedHeader.frameId === frameId &&
    paintedHeader.dataVersion === dataVersion && getSliceViewport(viewId)?.frame.header === paintedHeader
}
defineExpose({ isPresenting })
function render(): void {
  pending = null
  const element = canvas.value
  const viewId = props.source.split(':')[1]
  const view = getSliceViewport(viewId)
  if (!element || !view || view.source !== props.source) return
  const { width, height } = element.getBoundingClientRect()
  if (width <= 0 || height <= 0) return
  resizeSliceViewport(viewId, width, height)
  element.dataset.renderer = drawSlice(view.frame, view.display, element, width, height)
  paintedHeader = view.frame.header
  emit('presented', props.source, {
    reference: view.frame.header.metadata.maskPlane ?? null,
    matrix: displayMatrix(view.frame.header.geometry, view.display.transform, width, height), width, height,
    geometryIdentity: maskGeometryIdentity(view.frame.header.metadata.mprPlane), renderer: element.dataset.renderer
  })
}
function schedule(): void {
  // Display operations can change the pixels without changing the wire frame ID.
  paintedHeader = null
  if (pending == null) pending = requestAnimationFrame(render)
}
onMounted(() => {
  observer = new ResizeObserver(schedule)
  if (canvas.value) observer.observe(canvas.value)
  unsubscribe = subscribeSlices(view => { if (props.source.split(':')[1] === view.frame.header.viewId) schedule() })
  window.addEventListener('slice-gpu-restored', schedule)
  schedule()
})
watch(() => props.source, schedule)
onBeforeUnmount(() => {
  if (pending != null) cancelAnimationFrame(pending)
  observer?.disconnect(); unsubscribe?.(); window.removeEventListener('slice-gpu-restored', schedule)
})
</script>

<template>
  <canvas ref="canvas" :data-view-id="source.split(':')[1]" :aria-label="alt" class="viewer-numeric-slice pointer-events-none absolute inset-0 block h-full w-full" />
</template>
