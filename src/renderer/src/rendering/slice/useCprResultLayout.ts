import { computed, ref, watch, type Ref } from 'vue'
import { defaultCprLayout, type CprLayout } from './cprCollection'

export function useCprResultLayout(root:Ref<HTMLElement|undefined>, restored?:CprLayout) {
  const layout=ref<CprLayout>({...(restored ?? defaultCprLayout)}),width=ref(0),height=ref(0)
  const stacked=computed(()=>width.value<720)
  const extent=computed(()=>Math.max(0,(stacked.value?height.value:width.value)-6))
  const min=computed(()=>Math.max(.05,extent.value===0?.5:stacked.value?
    Math.min(.5,100/extent.value):Math.min(280,Math.floor(extent.value/5))/extent.value))
  const clamp=(v:number)=>Math.max(min.value,Math.min(1-min.value,v))
  const shown=computed(()=>clamp(layout.value.ratio))
  const grid=computed(()=>{
    if(!layout.value.results) return undefined
    if(layout.value.focus) return {gridTemplateRows:'minmax(0,1fr)',gridTemplateColumns:'minmax(0,1fr)',gap:'0'}
    const tracks=Math.round(extent.value*shown.value)+'px 6px minmax(0,1fr)'
    return {gridTemplateRows:stacked.value?tracks:'minmax(0,1fr)',gridTemplateColumns:stacked.value?'minmax(0,1fr)':tracks,gap:'0'}
  })
  let drag:{id:number; pos:number; start:number; original:number; element:HTMLElement}|undefined
  const dragging=ref(false)
  function end(){
    if(drag?.element.hasPointerCapture(drag.id)) drag.element.releasePointerCapture(drag.id)
    drag=undefined; dragging.value=false
  }
  watch(root,(el,_,cleanup)=>{
    if(!el) return
    function resize(){
      const box=el!.getBoundingClientRect()
      if(width.value!==box.width || height.value!==box.height) end()
      width.value=box.width;height.value=box.height
    }
    resize()
    const observer=new ResizeObserver(resize);observer.observe(el)
    cleanup(()=>{observer.disconnect();end()})
  },{flush:'post'})
  watch(()=>layout.value.results,end)
  function pointer(e:PointerEvent,start:boolean){
    if(!e.isPrimary || !extent.value) return
    const pos=stacked.value?e.clientY:e.clientX
    if(start){
      if(e.button!==0) return
      const element=e.currentTarget as HTMLElement
      element.setPointerCapture(e.pointerId)
      element.focus({preventScroll:true})
      drag={id:e.pointerId,pos,start:shown.value,original:layout.value.ratio,element};dragging.value=true
    }else if(drag?.id===e.pointerId && pos!==drag.pos){
      layout.value.ratio=clamp(drag.start+(pos-drag.pos)/extent.value)
    }else if(drag?.id===e.pointerId){
      layout.value.ratio=drag.original
    }
  }
  function key(e:KeyboardEvent){
    const step=e.shiftKey ? .1 : .02,k=e.key
    const value=k==='Home'?min.value:k==='End'?1-min.value:k===(stacked.value?'ArrowDown':'ArrowRight')?
      shown.value+step:k===(stacked.value?'ArrowUp':'ArrowLeft')?shown.value-step:undefined
    if(value!==undefined){e.preventDefault();e.stopPropagation();layout.value.ratio=clamp(value)}
  }
  return {layout,grid,stacked,shown,min,dragging,pointer,end,key}
}
