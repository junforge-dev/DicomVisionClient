<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import type { SegInfo, SegSlice } from '../../../services/dicomSeg'
import { brushFootprint, brushLine, strokeRuns, type Pixel, type SegEdit } from '../../../composables/segmentation/dicomSegEdits'

const props = defineProps<{
  info: SegInfo; slice: SegSlice; sliceIndex: number; segment: number; paint: boolean
  edits: SegEdit[]; disabled: boolean; label: string; diameter: number; selectedOnly: boolean
}>()
const emit = defineEmits<{ stroke: [edits: SegEdit[]]; drawing: [value: boolean]; invalidImage: [] }>()
const host = ref<HTMLElement | null>(null)
const canvas = ref<HTMLCanvasElement | null>(null)
const imageReady = ref(false)
const size = ref({ width: 1, height: 1 })
const dimensions = computed(() => {
  const { rows, columns, rowSpacing, columnSpacing } = props.info
  const ratio = columns * columnSpacing / (rows * rowSpacing)
  const width = Math.min(size.value.width, size.value.height * ratio)
  return { width: width + 'px', height: width / ratio + 'px' }
})
// Allocate masks only for segments represented on this slice. The base overlay
// is composited once per edit; a drag updates only its newly touched pixels.
const plane = computed(() => {
  const { rows, columns } = props.info
  const activeMasks = new Map<number, Uint8Array>()
  function fill(number: number, row: number, start: number, end: number, value: boolean) {
    if (props.selectedOnly && number !== props.segment) return
    let mask = activeMasks.get(number)
    if (!mask && !value) return
    if (!mask) { mask = new Uint8Array(rows * columns); activeMasks.set(number, mask) }
    mask.fill(Number(value), row * columns + start, row * columns + end)
  }
  for (const { number, runs } of props.slice.segments) {
    for (const [row, start, end] of runs) fill(number, row, start, end, true)
  }
  for (const edit of props.edits) {
    if (edit.sliceIndex === props.sliceIndex) fill(edit.segmentNumber, edit.row, edit.start, edit.end, edit.value)
  }
  const layers = props.info.segments.filter(s => activeMasks.has(s.number) || s.number === props.segment).map(s => {
    const color = parseInt(s.color.slice(1), 16)
    return { number: s.number, rgb: [color >> 16, (color >> 8) & 255, color & 255], mask: activeMasks.get(s.number) }
  })
  return { activeMasks, layers }
})
let active: { pointer: number; last: Pixel; pixels: Map<number, Pixel> } | null = null
let observer: ResizeObserver | null = null
function blend(data: Uint8ClampedArray, offset: number, rgb: number[]) {
  const alpha = .48, oldAlpha = data[offset + 3] / 255
  const newAlpha = alpha + oldAlpha * (1 - alpha)
  for (let c = 0; c < 3; c++) data[offset + c] = (rgb[c] * alpha + data[offset + c] * oldAlpha * (1-alpha)) / newAlpha
  data[offset + 3] = 255 * newAlpha
}
function drawBase() {
  const ctx = canvas.value?.getContext('2d')
  if (!ctx) return
  const data = ctx.createImageData(props.info.columns, props.info.rows)
  for (const { mask, rgb } of plane.value.layers) {
    if (mask) for (let i = 0; i < mask.length; ++i) if (mask[i]) blend(data.data, 4*i, rgb)
  }
  ctx.putImageData(data, 0, 0)
}
function preview(column: number, row: number, index: number) {
  const ctx = canvas.value!.getContext('2d')!
  const data = ctx.createImageData(1, 1)
  for (const { number, mask, rgb } of plane.value.layers) {
    if (number === props.segment ? props.paint : mask?.[index]) blend(data.data, 0, rgb)
  }
  ctx.putImageData(data, column, row)
}
function pixel(event: PointerEvent): Pixel {
  const rect = canvas.value!.getBoundingClientRect()
  const { rows, columns } = props.info
  return [
    Math.max(0, Math.min(columns - 1, Math.floor((event.clientX - rect.left) * columns / rect.width))),
    Math.max(0, Math.min(rows - 1, Math.floor((event.clientY - rect.top) * rows / rect.height))),
  ]
}
function extend(event: PointerEvent) {
  if (!active || active.pointer !== event.pointerId) return
  const next = pixel(event)
  const mask = plane.value.activeMasks.get(props.segment)
  const centers = brushLine(active.last, next)
  for (const point of brushFootprint(centers, props.diameter, props.info.columns, props.info.rows)) {
    const index = point[1] * props.info.columns + point[0]
    if (Boolean(mask?.[index]) === props.paint || active.pixels.has(index)) continue
    active.pixels.set(index, point)
    preview(point[0], point[1], index)
  }
  active.last = next
}
function start(event: PointerEvent) {
  if (!imageReady.value || props.disabled || event.button !== 0 || active) return
  canvas.value!.setPointerCapture(event.pointerId)
  active = { pointer: event.pointerId, last: pixel(event), pixels: new Map() }
  emit('drawing', true)
  extend(event)
}
function finish(event: PointerEvent, commit: boolean) {
  if (!active || active.pointer !== event.pointerId) return
  if (commit) {
    extend(event)
    const edits = strokeRuns([...active.pixels.values()], props.segment, props.sliceIndex, props.paint)
    if (edits.length) emit('stroke', edits)
  }
  active = null
  emit('drawing', false)
  if (!commit) drawBase()
}
watch(plane, () => nextTick(drawBase), { immediate: true, flush: 'post' })
onMounted(() => {
  observer = new ResizeObserver(([entry]) => {
    size.value = { width: entry.contentRect.width, height: entry.contentRect.height }
  })
  observer.observe(host.value!)
})
onBeforeUnmount(() => { observer?.disconnect() })
</script>

<template>
  <div ref="host" class="seg-stage">
    <div class="seg-plane" :style="dimensions">
      <img :src="'data:image/png;base64,' + slice.imagePngBase64" alt="" draggable="false" @load="imageReady=true" @error="emit('invalidImage')" />
      <canvas ref="canvas" data-testid="seg-canvas" :data-slice-index="imageReady ? sliceIndex : undefined" :aria-disabled="!imageReady || disabled" :aria-label="label" :width="info.columns" :height="info.rows"
        @pointerdown.prevent="start" @pointermove="extend" @pointerup="finish($event, true)"
        @pointercancel="finish($event, false)" @lostpointercapture="finish($event, false)" />
    </div>
  </div>
</template>

<style scoped>
.seg-stage { height:100%; min-height:0; display:grid; place-items:center; background:#090c0e; overflow:hidden; }
.seg-plane { position:relative; }
.seg-plane img,.seg-plane canvas { position:absolute; inset:0; width:100%; height:100%; }
.seg-plane canvas { cursor:crosshair; touch-action:none; image-rendering:pixelated; }
</style>
