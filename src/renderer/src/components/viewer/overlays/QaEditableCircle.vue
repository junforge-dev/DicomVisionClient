<script setup lang="ts">
import { computed, inject, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import { AIR_PLACEMENT } from '../../../composables/qa/airPlacement'
import { WATER_CIRCLE } from '../../../composables/qa/waterCircle'
import { airDragGeometry, airHandles, type AirCircle, type AirDragBasis } from '../../../composables/qa/airDragGeometry'
import { project2, type Affine2, type Point2 } from '../../../rendering/slice/geometry'

const props = defineProps<{ basis: AirDragBasis; source: string; label: string; roiId: string; multiple: boolean; water?:boolean }>()
const editor = props.water ? inject(WATER_CIRCLE)! : inject(AIR_PLACEMENT)!
const group = ref<SVGGElement>()
const selected = ref(false)
const draft = shallowRef<AirCircle | null>(null)
let gesture: { id:number; start:Point2; basis:AirDragBasis; handle:number|null; element:SVGElement } | null = null
const projected = computed<Affine2>(() => {
  const { matrix, center, radii, diameter } = props.basis
  if (!draft.value) return matrix
  const next = draft.value, k = next.diameter/diameter
  const [x,y] = project2(matrix,[(next.center[0]-center[0])/radii[0], (next.center[1]-center[1])/radii[1]])
  return [matrix[0]*k,matrix[1]*k,matrix[2]*k,matrix[3]*k,x,y]
})
const handles = computed(() => airHandles.map(point => project2(projected.value, point)))

function start(e: PointerEvent, handle: number | null) {
  if (e.button !== 0 || !e.isPrimary || gesture || editor.dragging.value || editor.busy.value || !editor.available.value) return
  const element = e.currentTarget as SVGElement
  element.setPointerCapture(e.pointerId)
  selected.value = true
  editor.selectedId.value = props.roiId
  editor.diameter.value = props.basis.diameter
  editor.dragging.value = true
  gesture = { id:e.pointerId, start:[e.clientX,e.clientY], basis:props.basis, handle, element }
}
function move(e: PointerEvent) {
  if (gesture?.id !== e.pointerId) return
  const {start,basis,handle} = gesture
  draft.value = airDragGeometry(basis,[e.clientX-start[0], e.clientY-start[1]],handle)
}
function release() {
  const g = gesture
  gesture = null
  if (g?.element.hasPointerCapture(g.id)) g.element.releasePointerCapture(g.id)
}
function cancel() {
  if (!gesture) return
  release()
  draft.value = null
  editor.dragging.value = false
}
async function end(e: PointerEvent) {
  if (!gesture || gesture.id !== e.pointerId) return
  move(e)
  const basis = gesture.basis, next = draft.value
  release()
  try {
    if (next && (next.diameter !== basis.diameter || next.center.some((v,i) => v !== basis.center[i]))) {
      const pending = editor.place(props.source, next.center, next.diameter, props.roiId)
      editor.dragging.value = false
      await pending
    } else {
      editor.dragging.value = false
    }
  } finally {
    draft.value = null
  }
}
function key(e: KeyboardEvent) {
  if (gesture && e.key === 'Escape') { e.preventDefault(); cancel() }
}
function outside(e: PointerEvent) {
  if (!gesture && e.target instanceof Node && !group.value?.contains(e.target)) selected.value = false
}
watch(() => [props.source,...props.basis.matrix,...props.basis.center,...props.basis.radii,...props.basis.size].join('|'), cancel)
onMounted(() => { window.addEventListener('keydown',key); window.addEventListener('pointerdown',outside,true) })
onBeforeUnmount(() => { cancel(); window.removeEventListener('keydown',key); window.removeEventListener('pointerdown',outside,true) })
</script>
<template>
  <g ref="group" @pointermove.stop="move" @pointerup.stop="end" @pointercancel.stop="cancel"
    @lostpointercapture="cancel" @click.stop @dblclick.stop>
    <circle :data-qa-air-body="water ? undefined : ''" r="1" :transform="`matrix(${projected.join(' ')})`"
      :class="{'qa-water-body':water}"
      class="qa-air-body" stroke-width="2.5" vector-effect="non-scaling-stroke"
      :stroke-dasharray="draft || roiId === 'noise' ? '4 3' : undefined"
      @pointerdown.stop.prevent="start($event,null)" />
    <text :x="projected[4]" :y="projected[5]-Math.hypot(projected[1], projected[3])-7"
      fill="rgba(248,250,252,.94)" font-size="11" font-weight="700" text-anchor="middle">{{ label }}</text>
    <g v-if="multiple ? editor.selectedId.value === roiId : selected">
      <rect v-for="([x,y],index) in handles" :key="index" :data-qa-air-handle="water ? undefined : index"
        :data-qa-water-handle="water ? index : undefined" :class="{'qa-water-handle':water}"
        :x="x-5" :y="y-5" width="10" height="10" rx="2" class="qa-air-handle"
        @pointerdown.stop.prevent="start($event,index)" />
    </g>
  </g>
</template>
<style scoped>
.qa-air-body, .qa-air-handle { pointer-events:all; touch-action:none }
.qa-air-body { cursor:grab; fill:rgba(251,191,36,.09); stroke:rgba(251,191,36,.95) }
.qa-air-body:active { cursor:grabbing }
.qa-air-handle { cursor:crosshair; stroke:#17191a; fill:#fbbf24 }
.qa-water-body { fill:rgba(56,189,248,.09); stroke:rgba(125,211,252,.95) }
.qa-water-handle { fill:#7dd3fc }
</style>
