import type {RampResponse} from '@shared/generated/backendApi'
import {csvCell} from '../../rendering/slice/measurementCsv'

export const rampWarnings = {
  'low-signal':['信号较弱','Low signal'],
  'truncated':['端点残余信号较高，请检查选框','High signal at a profile end; check the selection'],
  'multiple-lobes':['多个峰穿过半高，宽度取主峰附近交点','Multiple lobes above half height; crossings surround the main peak'],
  'missing-crossing':['半高交点不完整，无法换算层厚','Incomplete half-height crossings; thickness unavailable'],
  'poor-fit':['高斯拟合度低','Poor Gaussian fit'],
  'negative-lobe':['存在明显负旁瓣，高斯模型可能不适用','Negative lobe; Gaussian model may not apply']
} as const

export function rampReportRow(id:number,r:RampResponse,historical:boolean,retained:boolean) {
  return {slice:r.sourceSlice.index+1,roi:id,profile_direction:r.direction.toUpperCase(),angle_deg:r.angleDegrees,
    requested_method:r.requestedMethod,actual_method:r.method,fwhm_mm:r.fwhmMm,slice_thickness_mm:r.thicknessMm,
    spacing_mm:r.spacingMm,sample_count:r.sampleCount,warnings:[...r.warnings],
    origin:historical?'restored':'calculated',retained,algorithm:r.algorithmVersion??null,computed_at:r.computedAt??null}
}
export type RampReportRow=ReturnType<typeof rampReportRow>
const columns=['slice','roi','profile_direction','angle_deg','requested_method','actual_method',
  'fwhm_mm','slice_thickness_mm','spacing_mm','sample_count','warnings','origin','retained',
  'algorithm','computed_at'] as const satisfies readonly (keyof RampReportRow)[]
export function rampCsv(rows:RampReportRow[]) {
  if (!rows.length) throw Error('No completed wire-ramp results.')
  const lines=rows.map(row=>columns.map(k=>{
    const v=row[k]
    return csvCell(Array.isArray(v)?v.join(' | '):typeof v==='boolean'?String(v):v)
  }).join(','))
  return new TextEncoder().encode('\uFEFF'+[columns.join(','),...lines].join('\r\n')+'\r\n')
}

export type RampReference = {slice:number; unavailable?:'source'|'limit'; image?:{
  png:string; width:number; height:number; aspect:number;
  regions:{id:number;corners:[[number,number],[number,number]]}[]}}

export function rampPrintDocument(rows:RampReportRow[],zh:boolean,references:RampReference[]=[],
  formatNumber:(n:number, legacyPlaces:number)=>string = (n,p)=>n.toFixed(p)):string {
  if (!rows.length) throw Error('No completed wire-ramp results.')
  const doc=document.implementation.createHTMLDocument()
  doc.documentElement.lang=zh?'zh-CN':'en'
  doc.title=zh?'线斜坡层厚报告':'Wire-ramp slice thickness report'
  function add(parent:HTMLElement,tag:string,text?:string) {
    const el=doc.createElement(tag)
    if(text!==undefined) el.textContent=text
    parent.append(el)
    return el
  }
  add(doc.head,'style',`
    @page {size:A4; margin:15mm} * {box-sizing:border-box}
    body {margin:0 auto;max-width:180mm;padding:14px;background:white;color:#20252a;
      font:10pt/1.5 system-ui,sans-serif;font-variant-numeric:tabular-nums;overflow-wrap:anywhere}
    h1 {margin:0;border-bottom:2px solid #346d75;padding-bottom:2mm;font-size:18pt}
    h2 {margin:0 0 2mm;font-size:12pt;color:#224c54}
    article {border-top:1px solid #bac8cb;padding:3mm 0;break-inside:avoid}
    dl {display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:1mm 4mm;margin:0}
    dl div {display:flex;gap:.5em;justify-content:space-between;border-bottom:1px solid #e5e9ea}
    dd {margin:0;text-align:right;font-weight:600} p {margin:1.5mm 0} small {display:block;color:#4b5459}
    @media print {body{padding:0}} @media screen and (max-width:420px){dl{grid-template-columns:1fr}}
    figure {display:inline-block;vertical-align:top;width:48%;margin:4mm 2% 0 0;break-inside:avoid}
    @media screen and (max-width:420px){figure{width:100%}} figcaption {font-weight:600;margin-bottom:1mm}
    .plane {position:relative;max-width:100%} .plane img {position:absolute;inset:0;display:block;width:100%;height:100%}
    .box {position:absolute;border:1.5px solid #ffdd40;color:#ffdd40;print-color-adjust:exact;-webkit-print-color-adjust:exact}
    .box span {position:absolute;bottom:100%;white-space:nowrap;font:11px/1.2 system-ui;background:#151515;padding:1px 2px}
  `)
  add(doc.body,'h1',doc.title)
  add(doc.body,'p',`DicomVision · ${new Set(rows.map(r=>r.slice)).size} ${zh?'层':'slice(s)'} · ${rows.length} ROI`)
  const method=(m:RampResponse['method'])=>m==='gaussian'?(zh?'高斯拟合':'Gaussian fit'):(zh?'半高交点':'Half-height crossings')
  const width=(n:number|null)=>n==null?(zh?'不可测':'Unavailable'):`${formatNumber(n, 3)} mm`
  for(const r of rows){
    const section=add(doc.body,'article')
    add(section,'h2',`${zh?'层':'Slice'} ${r.slice} · ROI ${r.roi}`)
    const metrics=add(section,'dl')
    function pair(label:string,value:string){const cell=add(metrics,'div');add(cell,'dt',label);add(cell,'dd',value)}
    pair(zh?'剖面半高宽':'Profile FWHM',width(r.fwhm_mm))
    pair(zh?'换算层厚':'Derived thickness',width(r.slice_thickness_mm))
    pair(zh?'剖面方向':'Profile direction',r.profile_direction)
    pair(zh?'斜坡角度':'Wire angle',r.angle_deg+'°')
    pair(zh?'请求方法':'Requested method',method(r.requested_method))
    pair(zh?'实际方法':'Actual method',method(r.actual_method))
    pair(zh?'沿剖面间距':'Profile spacing',r.spacing_mm+' mm')
    pair(zh?'像素数':'Pixel count',String(r.sample_count))
    for(const w of r.warnings) add(section,'p',rampWarnings[w][zh?0:1])
    add(section,'small',[r.origin==='restored'?(zh?'历史结果':'Saved result'):(zh?'本次计算':'Calculated'),
      r.retained?(zh?'上次有效结果':'Last valid result'):null,r.algorithm,r.computed_at].filter(Boolean).join(' · '))
  }
  for(const ref of references){
    const figure=add(doc.body,'figure')
    add(figure,'figcaption',zh?'源切片参考图 · 层 '+ref.slice:'Source reference · Slice '+ref.slice)
    const r=ref.image
    if(!r){
      add(figure,'p',ref.unavailable==='limit'?(zh?'超过报告图像大小上限':'Report image size limit reached')
        :(zh?'无法核实或读取源图，未附图。':'Source unavailable or could not be verified; no image attached.'))
      continue
    }
    const plane=add(figure,'div')
    plane.className='plane'
    plane.style.width=Math.min(280,280*r.aspect)+'px'
    plane.style.aspectRatio=String(r.aspect)
    const img=add(plane,'img') as HTMLImageElement
    img.src='data:image/png;base64,'+r.png
    img.alt=(zh?'源层 ':'Source slice ')+ref.slice
    for(const region of r.regions){
      const [[x,y],[u,v]]=region.corners
      const box=add(plane,'div');box.className='box'
      Object.assign(box.style,{left:100*(Math.min(x,u)+.5)/r.width+'%',top:100*(Math.min(y,v)+.5)/r.height+'%',
        width:100*Math.abs(u-x)/r.width+'%',height:100*Math.abs(v-y)/r.height+'%'})
      add(box,'span','ROI '+region.id)
    }
  }
  return '<!DOCTYPE html>'+doc.documentElement.outerHTML
}
