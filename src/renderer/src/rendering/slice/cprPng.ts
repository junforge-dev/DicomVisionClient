export type CprPngScope='strip'|'section'|'combined'
type Role='source'|'secondary'|'strip'|'section'

function layout(root:HTMLElement,scope:CprPngScope) {
  const roles:Role[]=scope!=='combined'?[scope]:root.dataset.cprFocus==='strip'?['strip']:
    root.dataset.cprFocus==='section'?['section']:root.dataset.cprResults==='true'?['strip','section']:['source','secondary','strip','section']
  const panes=roles.map(role=>{
    const canvas=root.querySelector<HTMLCanvasElement>('canvas[data-cpr-pane="'+role+'"]')
    const overlay=canvas?.nextElementSibling
    if(!canvas || !(overlay instanceof SVGSVGElement)) throw new Error('CPR pane unavailable')
    const box=canvas.getBoundingClientRect()
    if(box.width<1 || box.height<1) throw new Error('CPR pane not visible')
    return {role,canvas,overlay,box}
  })
  return {panes,box:scope==='combined'?root.getBoundingClientRect():panes[0].box}
}

export function layoutIdentity(root:HTMLElement,scope:CprPngScope) {
  const {panes,box}=layout(root,scope)
  return JSON.stringify([window.devicePixelRatio,box.left,box.top,box.width,box.height,...panes.map(p=>[
    p.box.x-box.x,p.box.y-box.y,p.box.width,p.box.height,p.canvas.width,p.canvas.height])])
}

export async function captureCprPng(root:HTMLElement,scope:CprPngScope,zh:boolean):Promise<Uint8Array> {
  const {panes,box}=layout(root,scope),ratio=window.devicePixelRatio || 1
  const width=Math.round(box.width*ratio),height=Math.round(box.height*ratio)
  if(width<1 || height<1 || width*height>16777216) throw new Error(zh?'导出尺寸超限':'Export dimensions out of range')
  const out=document.createElement('canvas');out.width=width;out.height=height
  const ctx=out.getContext('2d',{alpha:false})
  if(!ctx) throw new Error('Canvas unavailable')
  ctx.fillStyle='black';ctx.fillRect(0,0,width,height)
  ctx.scale(ratio,ratio)
  // Snapshot every pane in one JS turn. Never serialize the surrounding workspace or its text fields.
  const overlays=panes.map(p=>{
    const x=p.box.left-box.left,y=p.box.top-box.top,w=p.box.width,h=p.box.height
    // Replaced elements paint into pixel-snapped CSS bounds. SVG overlay
    // geometry still uses fractional CSS coordinates.
    const left=Math.round(p.box.left),top=Math.round(p.box.top)
    ctx.drawImage(p.canvas,left-box.left,top-box.top,Math.round(p.box.right)-left,Math.round(p.box.bottom)-top)
    const svg=p.overlay.cloneNode(true) as SVGSVGElement
    svg.querySelectorAll('[data-cpr-edit-handles], [tabindex]').forEach(el=>el.remove())
    svg.removeAttribute('class')
    const style=getComputedStyle(p.overlay)
    svg.setAttribute('font-family',style.fontFamily)
    svg.setAttribute('font-weight',style.fontWeight)
    svg.setAttribute('letter-spacing',style.letterSpacing)
    svg.style.textRendering=style.textRendering
    svg.setAttribute('width',String(Math.round(w*ratio)));svg.setAttribute('height',String(Math.round(h*ratio)))
    svg.setAttribute('viewBox',[0,0,w,h].join(' '));svg.setAttribute('preserveAspectRatio','none')
    const xml=new XMLSerializer().serializeToString(svg)
    return {x,y,w,h,xml}
  })
  for(const {x,y,w,h,xml} of overlays){
    const url=URL.createObjectURL(new Blob([xml],{type:'image/svg+xml;charset=utf-8'}))
    try {
      const image=new Image();image.src=url;await image.decode();ctx.drawImage(image,x,y,w,h)
    } finally {URL.revokeObjectURL(url)}
  }
  const blob=await new Promise<Blob>((resolve,reject)=>out.toBlob(b=>b?resolve(b):reject(new Error('PNG encoding failed')),'image/png'))
  return new Uint8Array(await blob.arrayBuffer())
}
