<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import { mdiBrush, mdiCheck, mdiEraser, mdiUndo, mdiRedo, mdiTuneVariant } from '@mdi/js'
import { useUiLocale } from '../../../composables/ui/useUiLocale'
import type { OrganMasks } from '../../../composables/segmentation/useOrganMasks'
import type { MaskFrame } from '../../../rendering/segmentation/maskFrames'
import { invertDisplay, project2, type Affine2, type Point2 } from '../../../rendering/slice/geometry'

type OrganBrushState = Pick<OrganMasks, 'brushMaskId'|'brushOperation'|'brushDiameter'|'brushRelative'|'brushShape'|
  'brushPercent'|'canUndo'|'canRedo'|'moveHistory'|'working'|'stroke'|'stopBrush'>
const props = defineProps<{ state: OrganBrushState; viewId: string; frame: MaskFrame
  matrix: Affine2; width: number; height: number; frameReady?: () => boolean }>()
const { locale } = useUiLocale()
const labels = computed(() => locale.value === 'zh-CN'
  ? { paint: '绘制', erase: '擦除', diameter: '直径', done: '完成编辑', options: '画笔选项', shape: '形状',
    slice: '切片（2D）', sphere: '球形（3D）', relative: '按视口百分比', invalid: '无效直径（最大 200 mm）',
    undo: '撤销此影像源的蒙版更改', redo: '重做此影像源的蒙版更改' }
  : { paint: 'Paint', erase: 'Erase', diameter: 'Diameter', done: 'Finish editing', options: 'Brush options', shape: 'Shape',
    slice: 'Slice (2D)', sphere: 'Sphere (3D)', relative: 'Relative to viewport', invalid: 'Invalid diameter (max 200 mm)',
    undo: 'Undo source mask change', redo: 'Redo source mask change' })
const operations = { paint: mdiBrush, erase: mdiEraser }
const history = { undo: mdiUndo, redo: mdiRedo }
const optionsOpen = ref(false)
const optionsButton = ref<HTMLButtonElement>()
const surfaceEl = ref<HTMLElement>()
const extent = shallowRef({ width: 0, height: 0 })
let observer: ResizeObserver | undefined
function measure(rect: DOMRectReadOnly) {
  if (rect.width !== extent.value.width || rect.height !== extent.value.height) {
    cancel()
    extent.value = { width: rect.width, height: rect.height }
  }
}
onMounted(() => {
  measure(surfaceEl.value!.getBoundingClientRect())
  if (typeof ResizeObserver !== 'undefined') {
    observer = new ResizeObserver(() => { if (surfaceEl.value) measure(surfaceEl.value.getBoundingClientRect()) })
    observer.observe(surfaceEl.value!)
  }
})

// Express pixel centers in an orthonormal in-plane mm basis. Its inverse
// composed with the display transform draws a physical circle, even under shear.
const geometry = computed(() => {
  const m = props.frame.pixelToLps
  if (m?.length !== 4 || !m.every(r => r.length === 4 && r.every(Number.isFinite))) return null
  const col = [m[0][0], m[1][0], m[2][0]], row = [m[0][1], m[1][1], m[2][1]]
  const sx = Math.hypot(...col)
  if (sx < 1e-10) return null
  const shear = row.reduce((sum, v, i) => sum + v * col[i] / sx, 0)
  const sy = Math.hypot(...row.map((v,i) => v - shear * col[i] / sx))
  if (sy < 1e-10 || !props.matrix.every(Number.isFinite)) return null
  const [a,b,c,d,e,f] = props.matrix
  try {
    return { sx, shear, sy, inverse: invertDisplay(props.matrix), areaScale: Math.abs(a*d-b*c)/(sx*sy),
      transform: `matrix(${[a/sx, b/sx, (c-a*shear/sx)/sy, (d-b*shear/sx)/sy, e, f].join(' ')})` }
  } catch { return null }
})

const invalidInput = ref<string | null>(null)
const diameter = computed(() => {
  const { brushDiameter, brushRelative, brushPercent } = props.state
  let mm = brushDiameter.value
  if (brushRelative.value) {
    if (!(brushPercent.value >= 1 && brushPercent.value <= 25) || !geometry.value) return null
    const { width, height } = extent.value
    // Under shear or anisotropic zoom, use the geometric mean of the two
    // singular scales (sqrt of display px² per physical mm²), preserving area.
    const pxPerMm = Math.sqrt(geometry.value.areaScale * width / props.width * height / props.height)
    mm = Math.min(width, height) * brushPercent.value / 100 / pxPerMm
  }
  return invalidInput.value === null && mm > 0 && mm <= 200 ? mm : null
})
watch(() => props.state.brushRelative.value, () => { invalidInput.value = null }, { flush: 'sync' })

interface Draft {
  id: number; surface: HTMLElement; frame: MaskFrame; viewId: string
  rect: DOMRect; points: number[][]; preview: string[]
}
let draft: Draft | null = null
const cursor = shallowRef<Point2 | null>(null)
const previewPath = ref('')
let previewRaf: number | null = null

function cancel() {
  const current = draft
  draft = null
  cursor.value = null
  previewPath.value = ''
  if (previewRaf !== null) cancelAnimationFrame(previewRaf)
  previewRaf = null
  if (current && current.surface.hasPointerCapture?.(current.id))
    current.surface.releasePointerCapture(current.id)
}
watch(() => [props.frame, props.matrix, props.width, props.height, props.viewId, props.state,
  props.state.brushMaskId.value, props.state.brushOperation.value, props.state.brushDiameter.value,
  props.state.brushShape.value, props.state.brushRelative.value, props.state.brushPercent.value,
  diameter.value, props.frameReady?.(), props.state.working.value], cancel, { flush: 'sync' })
onBeforeUnmount(() => { observer?.disconnect(); cancel() })

function append(event: PointerEvent) {
  if ((draft && event.pointerId !== draft.id) || event.isPrimary === false) return
  const g = geometry.value
  const rect = draft?.rect ?? (event.currentTarget as HTMLElement).getBoundingClientRect()
  measure(rect)
  if (!g || !diameter.value || props.frameReady?.() === false || props.state.working.value) return cancel()
  const [col, row] = project2(g.inverse, [(event.clientX - rect.left) * props.width / rect.width,
    (event.clientY - rect.top) * props.height / rect.height])
  const frame = props.frame
  if (!(col >= -.5 && row >= -.5 && col < frame.width - .5 && row < frame.height - .5)) return cancel()
  cursor.value = [g.sx * col + g.shear * row, g.sy * row]
  if (!draft) return
  const { points } = draft
  const point = frame.pixelToLps!.slice(0, 3).map(r => r[0] * col + r[1] * row + r[3])
  if (!point.every(Number.isFinite)) return cancel()
  if (points.length && point.every((v, i) => v === points[points.length - 1][i])) return
  if (points.length >= 2048) return cancel()
  points.push(point)
  draft.preview.push(cursor.value.join(','))
  if (previewRaf === null) previewRaf = requestAnimationFrame(() => {
    previewRaf = null
    previewPath.value = draft?.preview.join(' ') ?? ''
  })
}
function start(event: PointerEvent) {
  const { frame, state, viewId } = props
  if (draft || event.button !== 0 || event.isPrimary === false || !state.brushMaskId.value || state.working.value ||
      props.frameReady?.() === false) return
  const surface = event.currentTarget as HTMLElement
  const rect = surface.getBoundingClientRect()
  measure(rect)
  if (!rect.width || !rect.height || props.width <= 0 || props.height <= 0 || !geometry.value || !diameter.value) return
  try {
    surface.setPointerCapture(event.pointerId)
    draft = { id: event.pointerId, surface, viewId, frame, rect, points: [], preview: [] }
    append(event)
  } catch { cancel() }
}
function finish(event: PointerEvent) {
  if (!draft || event.pointerId !== draft.id) return
  append(event)
  const stroke = draft
  cancel()
  if (stroke?.points.length && diameter.value) void props.state.stroke(stroke.viewId, stroke.frame, stroke.points, diameter.value)
}
function interrupt(event: PointerEvent) {
  if (draft?.id === event.pointerId) cancel()
}
function setDiameter(event: Event) {
  const input = event.target as HTMLInputElement
  invalidInput.value = input.validity.valid && Number.isFinite(input.valueAsNumber) ? null : input.value
  if (invalidInput.value === null) {
    const size = props.state.brushRelative.value ? props.state.brushPercent : props.state.brushDiameter
    size.value = input.valueAsNumber
  }
}
</script>

<template>
  <div class="organ-brush" @pointerdown.stop @pointermove.stop @pointerup.stop @pointercancel.stop
    @click.stop @dblclick.stop @contextmenu.stop.prevent>
    <div ref="surfaceEl" data-testid="organ-brush-surface" class="organ-brush-surface"
      :aria-disabled="!diameter || state.working.value || frameReady?.() === false" @wheel="cancel"
      @pointerdown.stop.prevent="start" @pointermove.stop="append" @pointerup.stop="finish"
      @pointerleave="!draft && (cursor = null)" @lostpointercapture="interrupt" @pointercancel.stop="interrupt" />
    <svg v-if="cursor && geometry && diameter" class="brush-preview absolute inset-0 h-full w-full"
      :viewBox="`0 0 ${width} ${height}`" preserveAspectRatio="none" pointer-events="none" aria-hidden="true">
      <g :transform="geometry.transform" :stroke="state.brushOperation.value === 'paint' ? '#69e8d6' : '#ff9e99'">
        <polyline v-if="previewPath" :points="previewPath" fill="none" stroke-linejoin="round"
          stroke-linecap="round" stroke-opacity=".35" :stroke-width="diameter" />
        <circle :cx="cursor[0]" :cy="cursor[1]" :r="diameter / 2" fill="none"
          vector-effect="non-scaling-stroke" stroke-width="1.5" />
      </g>
    </svg>
    <div class="brush-tools absolute left-2 top-1/2 grid -translate-y-1/2 grid-cols-2 gap-1 rounded bg-black/85 p-1 text-xs text-white"
      @wheel.stop.prevent @keydown.esc.stop="optionsOpen = false; optionsButton?.focus()">
      <button v-for="(icon, op) in operations" :key="op" type="button" :aria-pressed="state.brushOperation.value === op"
        :aria-label="labels[op]" :title="labels[op]" :disabled="state.working.value" @click="state.brushOperation.value = op">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path :d="icon" /></svg>
      </button>
      <button v-for="(icon, direction) in history" :key="direction" type="button" :data-testid="`organ-brush-${direction}`"
        :title="labels[direction]" :aria-label="labels[direction]" :disabled="!(direction === 'undo' ? state.canUndo : state.canRedo).value"
        @click="cancel(); state.moveHistory(direction)">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path :d="icon" /></svg>
      </button>
      <button ref="optionsButton" type="button" data-testid="organ-brush-options" :title="labels.options" :aria-label="labels.options"
        :aria-expanded="optionsOpen" @click="optionsOpen = !optionsOpen">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path :d="mdiTuneVariant" /></svg>
      </button>
      <button type="button" data-testid="organ-brush-done" :title="labels.done" :aria-label="labels.done" @click="state.stopBrush()">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path :d="mdiCheck" /></svg>
      </button>
      <div v-show="optionsOpen" class="brush-options" role="group" :aria-label="labels.options">
        <label>{{ labels.shape }}
          <select v-model="state.brushShape.value" data-testid="organ-brush-shape" :disabled="state.working.value">
            <option value="slice">{{ labels.slice }}</option><option value="sphere">{{ labels.sphere }}</option>
          </select>
        </label>
        <label><input v-model="state.brushRelative.value" type="checkbox" :disabled="state.working.value"> {{ labels.relative }}</label>
        <label>{{ labels.diameter }}
          <input :key="String(state.brushRelative.value)" type="number" :min="state.brushRelative.value ? 1 : 0.1"
            :max="state.brushRelative.value ? 25 : 200" step="0.1" required :aria-invalid="!diameter"
            :value="invalidInput ?? (state.brushRelative.value ? state.brushPercent.value : state.brushDiameter.value)"
            :disabled="state.working.value" @input="setDiameter"> {{ state.brushRelative.value ? '%' : 'mm' }}
        </label>
      </div>
      <span v-if="!diameter" class="brush-invalid" role="status">{{ labels.invalid }}</span>
    </div>
  </div>
</template>

<style scoped>
.organ-brush, .organ-brush-surface { position: absolute; inset: 0; background: transparent; }
.organ-brush { z-index: 30; }
.organ-brush-surface { touch-action: none; cursor: crosshair; }
.organ-brush-surface[aria-disabled=true] { cursor: not-allowed; }
.brush-options, .brush-invalid { position: absolute; left: calc(100% + 4px); width: max-content; border-radius: 4px; background: #151515; padding: 8px; }
.brush-options { top: 50%; transform: translateY(-50%); display: grid; gap: 6px; }
.brush-options label { display: flex; align-items: center; gap: 6px; }
.brush-options select, .brush-options input[type=number] { color-scheme: dark; background: #303030; border-radius: 3px; padding: 3px; }
.brush-options input[type=number] { width: 56px; }
.brush-invalid { top: calc(100% + 4px); color: #ffb0a9; }
.brush-tools :focus-visible { outline: 2px solid var(--theme-accent, #7dd3fc); outline-offset: 1px; }
.brush-tools button { display: grid; place-items: center; width: 28px; height: 28px; border-radius: 4px; }
.brush-tools button[aria-pressed="true"] { background: var(--theme-accent, #7dd3fc); color: #101820; }
.brush-tools button:disabled { opacity: .55; }
.brush-tools svg { width: 18px; height: 18px; fill: currentColor; }
</style>
