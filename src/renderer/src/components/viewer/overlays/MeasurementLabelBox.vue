<script setup lang="ts">
import { computed, onBeforeUnmount, shallowRef, watch, type CSSProperties } from 'vue'
import { moveStackMeasurementLabel } from '../../../rendering/slice/runtime'
import { useUiPreferences } from '../../../composables/ui/useUiPreferences'
import type { OverlayImageFrame, OverlayRectBounds } from './overlayGeometry'
import { roiLabelPosition } from './roiLabelPosition'

const props = defineProps<{
  viewId?: string
  measurementId: string | null
  token?: string
  placement: CSSProperties | null
  frame: OverlayImageFrame
  labelGuides?: readonly OverlayRectBounds[]
  automaticRoi?: OverlayRectBounds | null
  viewportSize?: { width: number; height: number }
}>()

// Follow actual text, font and column changes without measuring on pointer moves.
const card = shallowRef<HTMLElement>()
const size = shallowRef<{ width: number; height: number }>()
// Watch the node's identity only. A new projection must not reset its known size.
watch(() => props.automaticRoi ? card.value : undefined, (node, _, onCleanup) => {
  size.value = undefined
  if (!node || typeof ResizeObserver === 'undefined') return
  const observer = new ResizeObserver(([entry]) => {
    const box = entry.borderBoxSize?.[0]
    const width = box?.inlineSize ?? node.offsetWidth
    const height = box?.blockSize ?? node.offsetHeight
    if (width && height) size.value = { width, height }
  })
  observer.observe(node, { box: 'border-box' })
  onCleanup(() => observer.disconnect())
}, { flush: 'post' })

const automaticPlacement = computed(() => {
  if (!props.automaticRoi || !size.value) return
  // A remote bitmap can be letterboxed until its resized frame arrives. Use
  // the surrounding space too. Draggable labels stay in their anchor frame.
  const viewport = props.viewportSize
  const area = !movable.value && viewport?.width && viewport.height
    ? { left: 0, top: 0, width: viewport.width, height: viewport.height }
    : props.frame
  const point = roiLabelPosition(area, props.automaticRoi, size.value, props.labelGuides)
  return { left: point.x + 'px', top: point.y + 'px', translate: 'none' }
})

const movable = computed(() => Boolean(props.viewId && props.measurementId && props.token && props.placement))
const preferences = useUiPreferences()
const linked = computed(() => preferences.linkMeasurementLabelToShape?.value === true)
type Point = { x: number; y: number }
const emit = defineEmits<{ shapePreview: [delta: Point | null] }>()
const preview = shallowRef<{ left: string; top: string; translate: string }>()
let drag: { node: HTMLElement; pointer: number; bounds: DOMRect; box: DOMRect; start: Point; x: number; y: number } | undefined

function abort() {
  const active = drag
  drag = undefined
  preview.value = undefined
  emit('shapePreview', null)
  if (!active) return
  window.removeEventListener('keydown', escape, true)
  window.removeEventListener('blur', abort)
  if (active.node.hasPointerCapture(active.pointer)) active.node.releasePointerCapture(active.pointer)
}
function escape(e: KeyboardEvent) {
  if (e.key !== 'Escape') return
  e.preventDefault()
  e.stopImmediatePropagation()
  abort()
}
watch([() => props.viewId, () => props.measurementId, () => props.token, movable,
  () => props.frame.width, () => props.frame.height, () => props.frame.left, () => props.frame.top], abort)
onBeforeUnmount(abort)
watch(linked, abort, { flush: 'sync' })

function down(e: PointerEvent) {
  if (!movable.value || drag || !e.isPrimary || e.button !== 0) return
  e.stopPropagation()
  const node = e.currentTarget as HTMLElement
  const bounds = node.parentElement!.getBoundingClientRect(), box = node.getBoundingClientRect()
  if (!bounds.width || !bounds.height || !box.width || !box.height || !props.frame.width || !props.frame.height) return
  try { node.setPointerCapture(e.pointerId) } catch { return }
  e.preventDefault()
  const start = { x: box.left - bounds.left - props.frame.left, y: box.top - bounds.top - props.frame.top }
  drag = { node, pointer: e.pointerId, bounds, box, start, x: e.clientX, y: e.clientY }
  window.addEventListener('keydown', escape, true)
  window.addEventListener('blur', abort)
}

function position(e: PointerEvent) {
  if (!drag || drag.pointer !== e.pointerId) return
  const { node, bounds, box, x, y } = drag
  const now = node.parentElement!.getBoundingClientRect()
  if (now.width !== bounds.width || now.height !== bounds.height) { abort(); return }
  // Anchor the delta at the visible box, after CSS edge clamping, not its preferred position.
  const clamp = (n: number, max: number) => Math.max(8, Math.min(n, max - 8))
  const frame = props.frame
  return { x: clamp(box.left + e.clientX - x - now.left - frame.left, frame.width - box.width),
    y: clamp(box.top + e.clientY - y - now.top - frame.top, frame.height - box.height) }
}
function showPosition(p: Point, start: Point) {
  preview.value = { left: props.frame.left + p.x + 'px', top: props.frame.top + p.y + 'px', translate: 'none' }
  if (linked.value) emit('shapePreview', { x: p.x - start.x, y: p.y - start.y })
}
function update(e: PointerEvent) {
  const p = position(e)
  if (!p || !drag) return
  e.stopPropagation()
  showPosition(p, drag.start)
}
function finish(e: PointerEvent) {
  if (!drag || e.pointerId !== drag.pointer) return
  e.stopPropagation()
  const { x, y, start } = drag
  const p = position(e)
  abort()
  if (!p || (e.clientX === x && e.clientY === y) || !props.viewId || !props.measurementId || !props.token) return
  if (Math.hypot(p.x - start.x, p.y - start.y) < 1e-6) return
  const normalize = (a: Point) => ({ x: a.x / props.frame.width, y: a.y / props.frame.height })
  const saved = linked.value
    ? moveStackMeasurementLabel(props.viewId, props.measurementId, props.token, normalize(p), normalize(start))
    : moveStackMeasurementLabel(props.viewId, props.measurementId, props.token, normalize(p))
  // Publication follows the synchronous write. The new record token (or a stale
  // frame/view) clears this bridge so subsequent projections always win.
  if (saved) showPosition(p, start)
}
function cancel(e: PointerEvent) {
  if (e.pointerId !== drag?.pointer) return
  e.stopPropagation()
  abort()
}
</script>

<template>
  <div
    ref="card"
    :data-measurement-label="movable ? measurementId : undefined"
    :data-label-frame-token="movable ? token : undefined"
    :class="movable ? 'pointer-events-auto touch-none select-none cursor-grab active:cursor-grabbing' : 'pointer-events-none'"
    :style="[placement, automaticPlacement, preview]"
    @pointerdown="down" @pointermove="update" @pointerup="finish"
    @pointercancel="cancel" @lostpointercapture="cancel" @click.stop @dblclick.stop
  ><slot /></div>
</template>
