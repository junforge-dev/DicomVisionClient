<script setup lang="ts">
import { computed, onScopeDispose, shallowRef, watch } from 'vue'
import type { MtfPlane } from '@shared/generated/backendApi'
import { invertDisplay, project2 } from '../../../rendering/slice/geometry'
import { RECT_ROI_HANDLE_HIT_RADIUS_PX } from '../../../composables/measurements/rectRoiGeometry'
import { useRampQa } from '../../../composables/qa/useRampQa'
import { editRampRect, rampVertices, type RampCorners, type RampPoint } from '../../../composables/qa/rampRect'
import type { OverlayImageFrame } from './overlayGeometry'

const props = defineProps<{plane:MtfPlane; frame:OverlayImageFrame; pending:boolean}>()
const qa = useRampQa()
type Gesture = {
  pointer:number; roi:number | null; handle:number | null; press:RampPoint; screen:RampPoint
  original:RampCorners; preview:RampCorners
}
const drag = shallowRef<Gesture | null>(null)
watch(()=>!!drag.value, active=>{ if (qa) qa.dragging.value=active }, {flush:'sync'})
onScopeDispose(()=>{ if (drag.value && qa) qa.dragging.value=false })
const sourceMatches = computed(() => qa?.target.value?.sourceSlice.index === props.plane.sliceIndex &&
  qa.target.value.sourceSlice.sopInstanceUid === props.plane.sopInstanceUid)
watch(() => [qa?.target.value?.key, props.pending, props.plane.sliceIndex, props.plane.sopInstanceUid,
  props.plane.width,props.plane.height,...props.plane.matrix,props.frame.left,props.frame.top,props.frame.width,props.frame.height].join('|'),
  () => { drag.value=null }, {flush:'sync'})

function local(e:PointerEvent): RampPoint {
  const box=(e.currentTarget as SVGSVGElement).getBoundingClientRect()
  return [e.clientX-box.left,e.clientY-box.top]
}
function source(screen:RampPoint): RampPoint | null {
  const {frame,plane}=props
  if (!sourceMatches.value || props.pending || !qa?.available() || frame.width<=0 || frame.height<=0) return null
  const [a,b,c,d]=plane.matrix
  if (!Number.isFinite(a*d-b*c) || Math.abs(a*d-b*c)<1e-14) return null
  const [u,v]=project2(invertDisplay(plane.matrix),[(screen[0]-frame.left)/frame.width,(screen[1]-frame.top)/frame.height])
  return Number.isFinite(u) && Number.isFinite(v) ? [u*plane.width-.5,v*plane.height-.5] : null
}
function inside([x,y]:RampPoint) {
  return x>=-.5 && y>=-.5 && x<=props.plane.width-.5 && y<=props.plane.height-.5
}
function project([x,y]:RampPoint): RampPoint {
  const {frame,plane}=props
  const [u,v]=project2(plane.matrix,[(x+.5)/plane.width,(y+.5)/plane.height])
  return [frame.left+u*frame.width,frame.top+v*frame.height]
}
const polygon=(corners:RampCorners)=>rampVertices(corners).map(p=>project(p).join(',')).join(' ')
const selectedHandles=computed(()=>{
  const item=qa?.entry.value, g=drag.value
  if (!item || (g && g.roi!==item.id)) return []
  return rampVertices(g?.preview ?? item.request.pixelCorners).map(project)
})

function down(e:PointerEvent) {
  if (!qa || e.button!==0 || !e.isPrimary || drag.value) return
  const screen=local(e), p=source(screen)
  if (!p) return
  let handle:number|null=null, radius=RECT_ROI_HANDLE_HIT_RADIUS_PX
  for (const [i,[x,y]] of selectedHandles.value.entries()) {
    const distance=Math.hypot(screen[0]-x,screen[1]-y)
    if (distance<radius) {handle=i; radius=distance}
  }
  const region=(e.target as Element).closest('[data-ramp-region]')?.getAttribute('data-ramp-region')
  const item=handle!==null ? qa.entry.value : qa.frame.value?.entries.find(r=>r.id===Number(region))
  if (!item && !inside(p)) return
  if (item) qa.select(item.id)
  const original:RampCorners=item?.request.pixelCorners ?? [p,p]
  const svg=e.currentTarget as SVGSVGElement
  svg.focus({preventScroll:true})
  svg.setPointerCapture(e.pointerId)
  drag.value={pointer:e.pointerId,roi:item?.id ?? null,handle,press:p,screen,original,preview:original}
}
function nextCorners(g:Gesture,e:PointerEvent): RampCorners | null {
  const screen=local(e), p=source(screen)
  if (!p || Math.hypot(screen[0]-g.screen[0],screen[1]-g.screen[1])<2) return null
  if (g.roi===null) return inside(p) ? [g.press,p] : null
  return editRampRect(g.original,g.handle,[p[0]-g.press[0],p[1]-g.press[1]],props.plane.width,props.plane.height)
}
function move(e:PointerEvent) {
  const g=drag.value
  if (g?.pointer===e.pointerId) drag.value={...g,preview:nextCorners(g,e) ?? g.original}
}
function up(e:PointerEvent) {
  const g=drag.value
  if (g?.pointer!==e.pointerId) return
  const corners=nextCorners(g,e)
  drag.value=null
  if (corners || g.roi!==null) qa?.present?.()
  if (!corners) return
  if (g.roi===null) void qa?.draw(corners)
  else {
    const previous=rampVertices(g.original)
    if (rampVertices(corners).some(([x,y],i)=>Math.hypot(x-previous[i][0],y-previous[i][1])>1e-8))
      void qa?.edit(g.roi,corners)
  }
}
</script>
<template>
  <svg v-if="qa && sourceMatches" data-testid="ramp-draw" class="ramp-draw" tabindex="-1"
    @pointerdown.stop.prevent="down" @pointermove.stop="move" @pointerup.stop.prevent="up"
    @keydown.esc.stop.prevent="drag=null" @lostpointercapture="drag=null" @pointercancel.stop="drag=null">
    <polygon v-for="item in qa.frame.value?.entries" :key="item.id" :data-ramp-region="item.id"
      :points="polygon(drag?.roi===item.id ? drag.preview : item.request.pixelCorners)"
      :class="{selected:item.id===qa.frame.value?.selected}"/>
    <polygon v-if="drag && drag.roi===null" :points="polygon(drag.preview)" class="selected" stroke-dasharray="4 3"/>
    <circle v-for="([x,y],i) in selectedHandles" :key="i" :cx="x" :cy="y" r="4"/>
  </svg>
</template>
<style scoped>
.ramp-draw { position:absolute; inset:0; width:100%; height:100%; touch-action:none; cursor:crosshair; z-index:12; outline:none; }
polygon { stroke:#9ed9d2; fill:none; stroke-width:1.5; pointer-events:all; cursor:move; }
.selected { stroke:#ffcf65; fill:rgb(255 207 101 / 7%); stroke-width:2; }
circle { fill:#ffcf65; stroke:#20262b; stroke-width:1.5; cursor:crosshair; }
</style>
