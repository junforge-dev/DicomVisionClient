<script setup lang="ts">
import {computed} from 'vue'
import {project2,type Affine2} from '../../../rendering/slice/geometry'
import {guideLabelAnchor,referenceGuide,sectionGuide,type SamplingStation} from '../../../rendering/slice/cprGuides'
import type {SliceGeometry} from '../../../rendering/slice/protocol'

const props=defineProps<{plane:SliceGeometry; matrix:Affine2; station:SamplingStation; navSpacing?:number; zh:boolean; width:number; height:number}>()
const reference=computed(()=>{
  if(props.navSpacing===undefined) return null
  const s=props.station,g=referenceGuide(props.plane,props.navSpacing,s.center,s.lateral,s.width)
  if(!g) return null
  const a=project2(props.matrix,g.a), b=project2(props.matrix,g.b), center=project2(props.matrix,g.center)
  const dx=b[0]-a[0],dy=b[1]-a[1],length=Math.hypot(dx,dy)
  const caps=length<=4 ? [] : [a,b].map(([x,y])=>[x-3*dy/length,y+3*dx/length,x+3*dy/length,y-3*dx/length])
  const label=props.zh ? {line:'取样线',point:'取样点',projection:'取样线投影'} : {line:'Sample line',point:'Sample point',projection:'Projected sample'}
  const anchor=guideLabelAnchor(a,b,props.width,props.height)
  const left=anchor && anchor[0]>props.width/2
  return {...g,a,b,center,caps,label:label[g.kind],left,anchor:anchor && [
    Math.max(2,Math.min(props.width-2,anchor[0]+(left?-8:8))),Math.max(13,Math.min(props.height-2,anchor[1]-6))]}
})
const section=computed(()=>{
  if(props.navSpacing!==undefined) return []
  const g=sectionGuide(props.plane,props.station.width,props.station.slab)
  return !g ? [] : [g.center,...g.bounds].map(y=>({
    a:project2(props.matrix,[g.left,y]), b:project2(props.matrix,[g.right,y]), clipped:g.clipped
  }))
})
const ends=computed(()=>{
  const line=section.value[0]
  if(!line) return []
  const [ax,ay]=line.a,[bx,by]=line.b, length=Math.hypot(bx-ax,by-ay)
  if(length<1) return []
  return [line.a,line.b].map(([x,y],i)=>{
    const dx=(bx-ax)/length*(i?1:-1),dy=(by-ay)/length*(i?1:-1)
    const size=line.clipped?Math.min(5,length/4):0
    return [[x-size*dx-3*dy,y-size*dy+3*dx],[x,y],[x-size*dx+3*dy,y-size*dy-3*dx]].map(p=>p.join(',')).join(' ')
  })
})
</script>
<template>
  <g stroke="#ffcf67" stroke-width="1.5">
    <g v-if="reference" data-testid="cpr-reference-guide" :data-kind="reference.kind">
      <line v-if="reference.caps.length" :x1="reference.a[0]" :y1="reference.a[1]" :x2="reference.b[0]" :y2="reference.b[1]"
        :stroke-dasharray="reference.kind==='projection'?'5 4':undefined"/>
      <line v-for="(cap,i) in reference.caps" :key="i" :x1="cap[0]" :y1="cap[1]" :x2="cap[2]" :y2="cap[3]"/>
      <circle :cx="reference.center[0]" :cy="reference.center[1]" r="5"
        :stroke-dasharray="!reference.onPlane || !reference.caps.length && reference.kind==='projection'?'3 2':undefined"/>
      <circle v-if="reference.onPlane" :cx="reference.center[0]" :cy="reference.center[1]" r="1.5" fill="#ffcf67"/>
      <text v-if="reference.anchor" :x="reference.anchor[0]" :y="reference.anchor[1]" :text-anchor="reference.left?'end':'start'"
        fill="#ffcf67" stroke="black" stroke-width="2.5" paint-order="stroke" font-family="sans-serif" letter-spacing="0" font-size="11">{{reference.label}}</text>
    </g>
    <line v-for="(line,i) in section" :key="i" data-testid="cpr-section-guide" :x1="line.a[0]" :y1="line.a[1]"
      :x2="line.b[0]" :y2="line.b[1]" :stroke-dasharray="i?'4 3':undefined"/>
    <polyline v-for="(end,i) in ends" :key="'end'+i" :data-cpr-guide-end="section[0].clipped?'clipped':'full'" :points="end"/>
  </g>
</template>
