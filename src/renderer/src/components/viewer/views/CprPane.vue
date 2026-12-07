<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watchEffect } from 'vue'
import AppIcon from '../../AppIcon.vue'
import type { Point3, SliceFrame } from '../../../rendering/slice/protocol'
import type { SliceDisplay } from '../../../rendering/slice/display'
import { displayMatrix, invertDisplay, project2, project3 } from '../../../rendering/slice/geometry'
import { drawSlice } from '../../../rendering/slice/renderer'
import type { CprInterval } from '../../../rendering/slice/cprInterval'
import type { SamplingStation } from '../../../rendering/slice/cprGuides'
import CprSamplingOverlay from './CprSamplingOverlay.vue'
import CprMeasurementOverlay from './CprMeasurementOverlay.vue'

const props = defineProps<{ frame: SliceFrame; display: SliceDisplay; kind: 'source'|'secondary'|'strip'|'section'
  points?: readonly Point3[]; column?: number; station?:SamplingStation; interval?:CprInterval; zh:boolean; tool?:'line'|'rect'|'ellipse' }>()
const emit = defineEmits<{ edit: [index: number, patient: Point3]; cancelPathEdit:[]; column: [column: number]; editing:[active:boolean]; measured:[]; pending:[active:boolean]; error:[message:string] }>()
const removeSelected=shallowRef<()=>void>()
const canvas = ref<HTMLCanvasElement>()
const size = ref([0,0])
let observer: ResizeObserver | undefined
let drag: { id: number; index: number; depth: number; dx:number;dy:number;frameId: string } | null = null
const image = computed(() => {
  const f = props.frame, cpr = f.header.metadata.cpr
  if (cpr?.sectionColumn !== null) return f
  // Strip spacing controls its aspect ratio only. It does not define a patient affine.
  const spacing = [cpr.distancesMm[1]-cpr.distancesMm[0], cpr.offsetsMm[1]-cpr.offsetsMm[0]] as const
  return {...f, header:{...f.header, geometry:{...f.header.geometry, spacing}}}
})
const matrix = computed(() => displayMatrix(image.value.header.geometry, props.display.transform,size.value[0],size.value[1]))
const handles = computed(() => {
  const inverse = props.frame.header.geometry.patientToPixel
  if (!inverse) return []
  return (props.points ?? []).map(p => {
    const [x,y,depth] = project3(inverse,p)
    const [cx,cy] = project2(matrix.value,[x,y])
    return {cx,cy,depth}
  })
})
const selector = computed(() => {
  const col = props.column
  if (col == null) return null
  return [project2(matrix.value,[col,-.5]),project2(matrix.value,[col,image.value.header.geometry.height-.5])]
})
const intervalCorners = computed(() => {
  const g=props.frame.header.metadata.cpr, range=props.interval
  if(!range || g?.sectionColumn!==null) return null
  const last=g.distancesMm.length-1, pixelsPerMm=last/g.distancesMm[last]
  const [a,b]=range.map(mm=>mm*pixelsPerMm)
  const bottom=image.value.header.geometry.height-.5
  return [[a,-.5],[b,-.5],[b,bottom],[a,bottom]].map(([x,y])=>project2(matrix.value,[x,y]).join(',')).join(' ')
})
function pointer(event: PointerEvent, start: boolean) {
  if(props.tool && props.kind!=='strip')return
  if (!event.isPrimary || event.button !== 0 && start || !start && drag?.id !== event.pointerId) return
  const el = canvas.value!
  const box = el.getBoundingClientRect(), sx = event.clientX-box.left, sy = event.clientY-box.top
  const [x,y] = project2(invertDisplay(matrix.value),[sx,sy])
  const g = image.value.header.geometry
  if (x < 0 || y < 0 || x > g.width-1 || y > g.height-1) return
  if (props.kind === 'strip' && start) { emit('column', Math.round(x)); return }
  if (!['source','secondary'].includes(props.kind) || !g.pixelToPatient) return
  if (start) {
    let nearest = -1, distance = 9
    handles.value.forEach((h,i) => {
      const d = Math.hypot(sx-h.cx,sy-h.cy)
      if (d < distance) { nearest=i; distance=d }
    })
    const index = nearest === -1 ? handles.value.length : nearest
    const handle=nearest===-1?undefined:project3(g.patientToPixel!,props.points![nearest])
    drag = {id:event.pointerId,index,depth:handle?.[2]??0,dx:handle?handle[0]-x:0,dy:handle?handle[1]-y:0,frameId:props.frame.header.frameId}
    el.focus({preventScroll:true})
    el.setPointerCapture(event.pointerId)
    emit('editing',true)
    if (nearest !== -1) return
  }
  if (drag?.frameId === props.frame.header.frameId){
    const px=x+drag.dx,py=y+drag.dy
    if(px>=-1e-7 && py>=-1e-7 && px<=g.width-1+1e-7 && py<=g.height-1+1e-7)
      emit('edit',drag.index,project3(g.pixelToPatient,[px,py,drag.depth]))
  }
}
function endEdit(){if(drag){drag=null;emit('editing',false)}}
function cancelEdit(e?:Event){
  if(!drag)return
  e?.preventDefault();e?.stopPropagation()
  const id=drag.id
  emit('cancelPathEdit');endEdit()
  if(canvas.value?.hasPointerCapture(id))canvas.value.releasePointerCapture(id)
}
function finishPointer(e:PointerEvent){if(drag?.id===e.pointerId){pointer(e,false);endEdit()}}
function resize() {
  const rect = canvas.value?.getBoundingClientRect()
  if (rect) size.value = [rect.width,rect.height]
}
const restored = ref(0)
function redraw() { restored.value++ }
onMounted(() => { resize(); observer=new ResizeObserver(resize); observer.observe(canvas.value!); window.addEventListener('slice-gpu-restored',redraw) })
onBeforeUnmount(() => { endEdit();observer?.disconnect(); window.removeEventListener('slice-gpu-restored',redraw) })
watchEffect(() => {
  void restored.value
  const el=canvas.value, [w,h]=size.value
  if (el && w>0 && h>0) drawSlice(image.value,props.display,el,w,h)
},{flush:'post'})
</script>
<template>
  <div class="relative h-full min-h-0 bg-black">
    <canvas ref="canvas" :data-cpr-pane="kind" :data-testid="'cpr-'+kind" :data-path-id="frame.header.metadata.cpr?.pathId" :data-revision="frame.header.metadata.cpr?.pathRevision"
      :data-column="frame.header.metadata.cpr?.sectionColumn" class="absolute inset-0 h-full w-full touch-none"
      :tabindex="kind==='source'||kind==='secondary'?-1:undefined" @pointerdown="pointer($event,true)" @pointermove="pointer($event,false)"
      @pointerup="finishPointer" @pointercancel="cancelEdit" @lostpointercapture="cancelEdit" @keydown.esc="cancelEdit"/>
    <svg aria-hidden="true" class="pointer-events-none absolute inset-0 h-full w-full" fill="none" stroke="#54e7df">
      <polygon v-if="intervalCorners" data-testid="cpr-interval-overlay" :points="intervalCorners" fill="#ffcf67" fill-opacity=".10" stroke="#ffcf67" stroke-dasharray="4 3"/>
      <polyline v-if="handles.length" :points="handles.map(p=>p.cx+','+p.cy).join(' ')" stroke-width="2"/>
      <circle v-for="(p,i) in handles" :key="i" :cx="p.cx" :cy="p.cy" r="4" :fill="Math.abs(p.depth)<0.5?'#54e7df':'#162c31'"/>
      <CprSamplingOverlay v-if="station && (kind==='section' || frame.header.metadata.cprReference)" :station="station" :matrix="matrix"
        :plane="frame.header.geometry" :nav-spacing="frame.header.metadata.cprReference?.spacingMm" :zh="zh" :width="size[0]" :height="size[1]"/>
      <line v-if="selector" :x1="selector[0][0]" :y1="selector[0][1]" :x2="selector[1][0]" :y2="selector[1][1]"/>
      <text v-if="kind==='strip'||kind==='section'" x="8" y="18" fill="white" stroke="black" stroke-width="2" paint-order="stroke" font-family="sans-serif" font-size="14">{{ kind==='strip' ? (zh?'展开图':'Straightened') : (zh?'横断面':'Cross-section') }}</text>
      <CprMeasurementOverlay v-if="kind!=='strip'" :role="kind" :frame="frame" :display="display" :width="size[0]" :height="size[1]"
        :zh="zh" :tool="tool" @changed="emit('measured')" @editing="emit('editing',$event)" @pending="emit('pending',$event)"
        @selection="removeSelected=$event" @error="emit('error',$event)"/>
    </svg>
    <button v-if="tool && removeSelected" type="button" class="absolute right-1 top-1 p-1 bg-black text-white"
      :title="zh?'删除选中测量':'Delete selected measurement'" @click.stop="removeSelected()" @dblclick.stop><AppIcon name="trash" :size="16"/></button>
  </div>
</template>
