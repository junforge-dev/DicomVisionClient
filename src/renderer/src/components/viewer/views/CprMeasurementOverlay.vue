<script setup lang="ts">
import {computed,onBeforeUnmount,ref,shallowRef,watch} from 'vue'
import type {MeasurementDraftPoint as Point,MeasurementOverlay} from '../../../types/viewer'
import type {SliceDisplay} from '../../../rendering/slice/display'
import type {SliceFrame} from '../../../rendering/slice/protocol'
import {displayMatrix,invertDisplay,project2} from '../../../rendering/slice/geometry'
import {numericMeasurementOverlays,applyNumericMeasurement,releaseEphemeralMeasurements} from '../../../rendering/slice/measurements'
import {isMeasurementHit,isValidMeasurement} from '../../../composables/measurements/measurementGeometry'
import {editRectRoiDraftPoints,moveRectRoiDraftPoints} from '../../../composables/measurements/rectRoiPointerController'

type Tool='line'|'rect'|'ellipse'
const props=defineProps<{frame:SliceFrame;display:SliceDisplay;role:'source'|'secondary'|'section';width:number;height:number;tool?:Tool;zh:boolean}>()
const emit=defineEmits<{changed:[];editing:[active:boolean];pending:[active:boolean];selection:[remove:(()=>void)|undefined];error:[message:string]}>()
function uniqueId(){return globalThis.crypto?.randomUUID?.()??'m-'+Date.now().toString(36)+'-'+Math.random().toString(36).slice(2)}
const id='cpr-measure:'+uniqueId(),tick=ref(0),selected=ref('')
const view=computed(()=>{
  const f=props.frame,h=f.header
  if(!h.geometry.patientToPixel || !h.geometry.pixelToPatient || !h.geometry.spacing || !h.geometry.frameOfReferenceUid ||
    !h.metadata.studyInstanceUid || !h.metadata.seriesInstanceUid || !/^[a-f0-9]{64}$/.test(h.metadata.cprPixelFingerprint??'') ||
    !(props.width>0 && props.height>0)) return
  return {source:id,width:props.width,height:props.height,display:props.display,frame:{...f,header:{...h,viewId:id,
    metadata:{...h.metadata,viewType:'CPR:'+props.role}}}}
})
let live=true
function changed(){if(live){tick.value++;emit('changed')}}
const items=computed(()=>{void tick.value;return view.value?numericMeasurementOverlays(view.value,changed):[]})
watch(()=>items.value.some(m=>!m.labelLines.length),v=>emit('pending',v))
watch(selected,v=>emit('selection',v?remove:undefined))
type Drag={pointer:number;start:Point;id:string;tool:Tool;handle:number|null;original:Point[];points:Point[]}
const drag=shallowRef<Drag>()
function cancel(){if(drag.value){drag.value=undefined;emit('editing',false)}}
watch(()=>[props.frame.header.frameId,props.width,props.height,props.tool],()=>{cancel();selected.value=''})
onBeforeUnmount(()=>{live=false;cancel();emit('pending',false);emit('selection',undefined);releaseEphemeralMeasurements(id)})
function coords(e:PointerEvent){
  const box=(e.currentTarget as SVGRectElement).getBoundingClientRect()
  return {box,p:{x:(e.clientX-box.left)/box.width,y:(e.clientY-box.top)/box.height}}
}
function inside(p:Point){
  const v=view.value!
  const g=v.frame.header.geometry
  const [x,y]=project2(invertDisplay(displayMatrix(g,v.display.transform,v.width,v.height)),[p.x*v.width,p.y*v.height])
  return x>=0 && y>=0 && x<=g.width-1 && y<=g.height-1
}
function start(e:PointerEvent){
  if(!e.isPrimary || e.button!==0 || !props.tool || !view.value)return
  const {box,p}=coords(e)
  if(!inside(p))return
  const hit=items.value.map(m=>({m,h:isMeasurementHit(m,p,box)})).filter(x=>x.h.hit).sort((a,b)=>a.h.score-b.h.score)[0]
  selected.value=hit?.m.measurementId??''
  const el=e.currentTarget as SVGRectElement
  el.focus();el.setPointerCapture(e.pointerId)
  drag.value={pointer:e.pointerId,id:selected.value||uniqueId(),tool:(hit?.m.toolType as Tool|undefined)??props.tool,
    handle:hit?.h.handleIndex??null,start:p,original:hit?.m.points??[],points:hit?.m.points??[p,p]}
  emit('editing',true)
}
function move(e:PointerEvent){
  const d=drag.value
  if(!d || e.pointerId!==d.pointer || !view.value)return
  const {p}=coords(e)
  const points=!d.original.length?[d.start,p]:d.handle==null?moveRectRoiDraftPoints(d.original,d.start,p):
    d.tool==='line'?d.original.map((pt,i)=>i===d.handle?{x:pt.x+p.x-d.start.x,y:pt.y+p.y-d.start.y}:pt):
    editRectRoiDraftPoints(d.original,d.handle,{x:d.original[d.handle].x+p.x-d.start.x,y:d.original[d.handle].y+p.y-d.start.y})
  if(points.every(inside)) drag.value={...d,points}
}
function finish(e:PointerEvent){
  if(drag.value?.pointer!==e.pointerId || !view.value)return
  move(e)
  const d=drag.value!
  try {
    const a=d.points[0],b=d.points.at(-1)!
    if(!d.original.length && (Math.hypot((b.x-a.x)*props.width,(b.y-a.y)*props.height)<2 ||
      (d.tool!=='line' && (a.x===b.x || a.y===b.y))))return
    if(!isValidMeasurement(d.tool,d.points) || d.original.length && d.points.every((p,i)=>
      Math.abs(p.x-d.original[i].x)+Math.abs(p.y-d.original[i].y)<1e-9))return
    applyNumericMeasurement(view.value,{viewId:id,opType:'measurement',subOpType:d.tool,actionType:'end',
      measurementId:d.id,points:d.points,scope:'image'},changed)
    selected.value=d.id
  }catch{emit('error',props.zh?'无法保存此测量。':'Could not save this measurement.')}finally{cancel()}
}
function remove(){
  if(!view.value || !selected.value || drag.value)return
  try{
    applyNumericMeasurement(view.value,{viewId:id,opType:'measurement',actionType:'delete',measurementId:selected.value},changed)
    selected.value=''
  }catch{emit('error',props.zh?'无法删除此测量。':'Could not delete this measurement.')}
}
const marks=computed(()=>{
  const d=drag.value
  const rows:MeasurementOverlay[]=d?[...items.value.filter(m=>m.measurementId!==d.id),
    {measurementId:d.id,toolType:d.tool,points:d.points,labelLines:[]}]:items.value
  return rows.map(m=>{
    const p=m.points.map(v=>({x:v.x*props.width,y:v.y*props.height})),a=p[0],b=p.length===4?p[2]:p[1]
    const left=Math.min(a.x,b.x),top=Math.min(a.y,b.y),w=Math.abs(b.x-a.x),h=Math.abs(b.y-a.y)
    const handles=p.length===2 && m.toolType!=='line'?[a,{x:b.x,y:a.y},b,{x:a.x,y:b.y}]:p
    const right=left+w,needed=Math.max(0,...m.labelLines.map(text=>text.length*7))+10
    const after=props.width-right>=needed,before=!after && left>=needed
    const labelX=after?right+6:before?left-6:Math.max(4,Math.min(left,props.width-needed))
    const labelY=Math.max(12,Math.min(props.height-4-13*(m.labelLines.length-1),top+(after||before?10:-5)))
    return {...m,a,b,left,top,w,h,handles,labelX,labelY,anchor:before?'end':'start'}
  })
})
</script>
<template>
  <g v-if="view" stroke="#9cffa2" fill="none">
    <g v-for="m in marks" :key="m.measurementId" :data-cpr-measurement="m.toolType">
      <line v-if="m.toolType==='line'" :x1="m.a.x" :y1="m.a.y" :x2="m.b.x" :y2="m.b.y"/>
      <ellipse v-else-if="m.toolType==='ellipse'" :cx="m.left+m.w/2" :cy="m.top+m.h/2" :rx="m.w/2" :ry="m.h/2"/>
      <rect v-else :x="m.left" :y="m.top" :width="m.w" :height="m.h"/>
      <g v-if="tool && selected===m.measurementId" data-cpr-edit-handles>
        <circle v-for="(p,i) in m.handles" :key="i" :cx="p.x" :cy="p.y" r="3" fill="#9cffa2"/>
      </g>
      <text :x="m.labelX" :y="m.labelY" :text-anchor="m.anchor" font-size="11" font-family="sans-serif"
        stroke="black" stroke-width="2" paint-order="stroke" fill="#9cffa2">
        <tspan v-for="(line,i) in m.labelLines" :key="i" :x="m.labelX" :dy="i?13:0">{{line}}</tspan>
      </text>
    </g>
    <rect v-if="tool" width="100%" height="100%" fill="transparent" stroke="none" tabindex="0" pointer-events="all"
      style="touch-action:none;cursor:crosshair;outline:none" :aria-label="zh?'绘制和编辑测量':'Draw and edit measurements'"
      @pointerdown.stop="start" @pointermove.stop="move" @pointerup.stop="finish" @dblclick.stop
      @pointercancel="cancel" @lostpointercapture="cancel" @keydown.delete.stop.prevent="remove" @keydown.esc.stop="cancel"/>
  </g>
  <text v-else-if="tool" x="8" y="36" fill="white" stroke="black" paint-order="stroke" font-size="12">{{zh?'当前帧缺少可验证的测量几何或来源':'Measurement geometry or source identity unavailable'}}</text>
</template>
