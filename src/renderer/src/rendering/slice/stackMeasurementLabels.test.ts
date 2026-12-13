import { afterEach, expect, it, vi } from 'vitest'
import { api } from '../../services/api'
import { useUiPreferences } from '../../composables/ui/useUiPreferences'
import { captureNumericExport } from './export'
import { measurementSeriesKey } from './measurementStorage'
import type { SliceHeader } from './protocol'
import { acceptSlice, applyLocalSliceOperation, clearSliceViewports, editStackMeasurementGeometry, moveStackMeasurementLabel,
  resizeSliceViewport, slicePresentation, subscribeSlices } from './runtime'

function header(i=0, patient=true, viewType='Stack'): SliceHeader {
  const z=30+i
  return { protocol:'slice-v1',viewId:'v',frameId:'frame'+i,dataVersion:'upload',requestId:'',generation:1,byteOrder:'little',
    geometry:{width:8,height:4,spacing:[1,1],frameOfReferenceUid:patient?'1.4':null,
      pixelToPatient:patient?[[1,0,0,10],[0,1,0,20],[0,0,1,z],[0,0,0,1]]:null,
      patientToPixel:patient?[[1,0,0,-10],[0,1,0,-20],[0,0,1,-z],[0,0,0,1]]:null},
    layers:[{key:'image',dtype:'float32',channels:1,byteOffset:0,byteLength:128,unit:'HU',monochrome1:false}],
    metadata:{viewType,seriesId:'s',studyInstanceUid:'1.2',seriesInstanceUid:'1.3',sourceSopInstanceUid:'1.3.'+i,
      sourceFrameNumber:1,slice_info:{current:i,total:3}} }
}
function open(h=header()) {
  const v=acceptSlice(h,new Float32Array(32).fill(7).buffer)!
  resizeSliceViewport('v',80,80)
  return v
}
const points=[{x:.375,y:.375},{x:.625,y:.625}]
function draw(scope:'series'|'image'='image', p=points, tool:'rect'|'line'='line') {
  applyLocalSliceOperation({opType:'measurement',viewId:'v',actionType:'end',subOpType:tool,
    scope,measurementId:'a',points:p})
}
const overlay=(v:ReturnType<typeof open>)=>slicePresentation(v).measurements!.find(m=>m.measurementId==='a')!
const target={x:.25,y:0}
const move=(token:string, point=target)=>moveStackMeasurementLabel('v','a',token,point)
const saved=(h:SliceHeader)=>JSON.parse(localStorage.getItem(measurementSeriesKey(h)!)!).records[0]
const linking=useUiPreferences().linkMeasurementLabelToShape
afterEach(()=>{
  clearSliceViewports();vi.restoreAllMocks();vi.unstubAllGlobals()
  if(linking.value)linking.value=false
  localStorage.clear()
})

it.each([[true,'Stack'],[false,'PET']] as const)('persists only the independent letterbox anchor (patient=%s, %s)',(patient,type)=>{
  const post=vi.spyOn(api,'post'),h=header(0,patient,type),v=open(h)
  draw()
  const old=saved(h),before=overlay(v),paint=vi.fn(),stop=subscribeSlices(paint)
  try {
    expect(before.labelPosition).toBeUndefined()
    expect(typeof before.labelMoveToken).toBe('string')
    expect(move(before.labelMoveToken!)).toBe(true)
    expect(paint).toHaveBeenCalledTimes(1)
    expect(saved(h)).toEqual({...old,labelAnchor:patient?[11.5,17.5,30]:[1.5,-2.5,0]})
    expect(overlay(v)).toMatchObject({points:before.points,labelLines:before.labelLines,labelPosition:target})
    expect(move(before.labelMoveToken!,{x:1,y:1})).toBe(false)
    clearSliceViewports()
    const next=open(h)
    expect(overlay(next).labelPosition).toEqual(target)
    next.display.transform={zoom:1,pan:[0,0],rotation:90,flipX:false,flipY:false}
    expect(overlay(next).labelPosition).toEqual({x:expect.closeTo(1,12),y:expect.closeTo(.25,12)})
    expect(post).not.toHaveBeenCalled()
  } finally {stop()}
})

it('keeps a manually placed anchor when editing a handle',()=>{
  const h=header(),v=open(h)
  draw();expect(move(overlay(v).labelMoveToken!)).toBe(true)
  draw('image',[points[0],{x:.7,y:.6}])
  expect(overlay(v).labelPosition).toEqual(target)
  expect(saved(h).labelAnchor).toEqual([11.5,17.5,30])
})

it('keeps an independently dragged label fixed when translating the entire shape',()=>{
  const h=header(),v=open(h)
  draw();expect(move(overlay(v).labelMoveToken!)).toBe(true)
  draw('image',points.map(p=>({x:p.x+.1,y:p.y+.1})))
  expect(overlay(v).labelPosition).toEqual(target)
})

it('maps series label moves to the original patient plane without changing the record plane',()=>{
  const h=header(),v=open(h)
  draw('series')
  const old=overlay(v),before=saved(h),other=header(2)
  other.geometry.pixelToPatient=[[1,0,0,12],[0,1,0,20],[0,0,1,32],[0,0,0,1]]
  other.geometry.patientToPixel=[[1,0,0,-12],[0,1,0,-20],[0,0,1,-32],[0,0,0,1]]
  const next=open(other)
  expect(move(old.labelMoveToken!)).toBe(false)
  expect(move(overlay(next).labelMoveToken!)).toBe(true)
  expect(saved(h)).toEqual({...before,labelAnchor:[13.5,17.5,30]})
  expect(overlay(next).labelPosition).toEqual(target)
  expect(overlay(open(h)).labelPosition).toEqual({x:.5,y:0})
})

it.each(['nonparallel','mixed'])('does not offer a series label move on a %s plane',reason=>{
  const h=header(0,reason!=='mixed'),v=open(h)
  draw('series')
  expect(move(overlay(v).labelMoveToken!)).toBe(true)
  const old=overlay(v).labelMoveToken!, before=saved(h)
  const next=header(1,true)
  if(reason==='mixed') next.geometry.frameOfReferenceUid=null
  else {
    next.geometry.pixelToPatient=[[1,0,0,10],[0,0,-1,20],[0,1,0,31],[0,0,0,1]]
    next.geometry.patientToPixel=[[1,0,0,-10],[0,0,1,-31],[0,-1,0,20],[0,0,0,1]]
  }
  const incompatible=overlay(open(next))
  expect(incompatible.labelMoveToken).toBeUndefined()
  expect(incompatible.labelPosition).toBeUndefined()
  expect(move(old)).toBe(false)
  expect(saved(h)).toEqual(before)
})

it.each(['pending','other frame','resize','transform','superseded','wrong source','wrong id','invalid target','outside viewport'])(
  'rejects a %s edit without writing',reason=>{
    const h=header(),v=open(h)
    draw();const token=overlay(v).labelMoveToken!
    if(reason==='pending')v.requestedIndex=1
    if(reason==='other frame')open(header(1))
    if(reason==='resize')resizeSliceViewport('v',160,80)
    if(reason==='transform')v.display.transform.pan=[12,10]
    if(reason==='superseded')draw('image',[points[0],{x:.6,y:.5}])
    if(reason==='wrong source')v.source='stale'
    const write=vi.spyOn(Storage.prototype,'setItem')
    expect(moveStackMeasurementLabel('v',reason==='wrong id'?'missing':'a',token,
      reason==='invalid target'?{x:NaN,y:.2}:reason==='outside viewport'?{x:0,y:1.1}:target)).toBe(false)
    expect(write).not.toHaveBeenCalled()
  })

it('does not enable labels on imported polylines or local MPR geometry',()=>{
  const h=header(0,true,'MPR')
  h.metadata.presentationPolylines=[{measurementId:'pr',pixelPoints:[[0,0],[1,1]],labelLines:['PR']}]
  const v=open(h);draw()
  expect(slicePresentation(v).measurements!.every(m=>m.labelMoveToken===undefined)).toBe(true)
  expect(moveStackMeasurementLabel('v','pr','unknown',target)).toBe(false)
})

it('re-exports imported GSPS text in native pixels after display changes', () => {
  const h = header()
  const note = { annotationId: 'gsps-note', toolType: 'arrow', pixelPoints: [[1, 2], [4, 3]],
    text: 'Original GSPS note', color: '#ffd166', size: 'md' } satisfies NonNullable<SliceHeader['metadata']['presentationAnnotations']>[number]
  h.metadata.presentationAnnotations = [note]
  open(h)
  applyLocalSliceOperation({ viewId: 'v', opType: 'transform2d', rotationDegrees: 90, zoom: 2 })
  expect(captureNumericExport('v', 'dicom-gsps')?.annotations).toEqual([note])
  open(header(1))
  expect(captureNumericExport('v', 'dicom-gsps')?.annotations).toEqual([])
})

it.each(['missing','out of range'])('refuses an unconfirmed %s Stack index',kind=>{
  const h=header()
  if(kind==='missing')delete h.metadata.slice_info
  else h.metadata.slice_info!.current=h.metadata.slice_info!.total
  const v=open(h);draw()
  expect(overlay(v).labelMoveToken).toBeUndefined()
})

it.each(['quota','external write'])('leaves label unchanged on %s',reason=>{
  const h=header(),v=open(h)
  draw();const token=overlay(v).labelMoveToken!
  if(reason==='quota')vi.spyOn(Storage.prototype,'setItem').mockImplementation(()=>{throw Error('full')})
  else localStorage.setItem(measurementSeriesKey(h)!,JSON.stringify({version:1,records:[{...saved(h),labelAnchor:[11,21,30]}]}))
  const raw=localStorage.getItem(measurementSeriesKey(h)!)
  expect(move(token)).toBe(false)
  expect(localStorage.getItem(measurementSeriesKey(h)!)).toBe(raw)
  expect(overlay(v).labelPosition).not.toEqual(target)
})

it.each([[true,[11,21,999]],[true,[1e8,21,30]],[false,[0,0,1]],[false,[1e8,0,0]]] as const)(
  'refuses corrupt persisted label geometry (patient=%s, anchor=%j)',(patient,labelAnchor)=>{
    const h=header(0,patient)
    open(h);draw()
    const k=measurementSeriesKey(h)!,raw=JSON.stringify({version:1,records:[{...saved(h),labelAnchor}]})
    localStorage.setItem(k,raw);clearSliceViewports()
    const v=open(h)
    expect(slicePresentation(v).measurements).toEqual([])
    draw()
    expect(localStorage.getItem(k)).toBe(raw)
  })

it('preserves an in-flight ROI statistics result without dispatching another job',()=>{
  const jobs=vi.fn()
  let finish!: (event:unknown)=>void
  vi.stubGlobal('Worker',class {
    set onmessage(callback:(event:unknown)=>void){finish=callback}
    postMessage=jobs
    terminate(){}
  })
  const v=open()
  draw('image',points,'rect')
  expect(move(overlay(v).labelMoveToken!)).toBe(true)
  expect(jobs).toHaveBeenCalledTimes(1)
  finish({data:{id:jobs.mock.calls[0][0].id,metrics:{labels:['measured']}}})
  expect(overlay(v).labelLines).toEqual(['measured'])
  expect(overlay(v).labelPosition).toEqual(target)
})

it.each([[true,'Stack'],[false,'PET']] as const)('linked drop uses the displayed delta, preserves the drawn ROI, and resamples (%s,%s)',(patient,type)=>{
  const h=header(0,patient,type),post=vi.spyOn(api,'post')
  const v=acceptSlice(h,Float32Array.from({length:32},(_,i)=>i%8).buffer)!
  resizeSliceViewport('v',80,80);draw('image',points,'rect')
  expect(overlay(v).labelLines).toContain('Mean 3.5 HU')
  expect(move(overlay(v).labelMoveToken!,{x:1,y:0})).toBe(true)
  const old=saved(h)
  linking.value=true
  const start={x:.625,y:.25},end={x:.75,y:.25} // +1 image column, despite the clamped start
  expect(moveStackMeasurementLabel('v','a',overlay(v).labelMoveToken!,end,start)).toBe(true)
  const next=saved(h)
  for(const field of ['points','roiCorners'])expect(next[field]).toEqual(old[field].map(([x,y,z]:number[])=>[x+1,y,z]))
  expect(overlay(v)).toMatchObject({labelPosition:end})
  expect(overlay(v).labelLines).toContain('Mean 4.5 HU')
  expect(post).not.toHaveBeenCalled()
})

it.each([false,true])('linked handle edit uses control center displacement (explicit=%s)',explicit=>{
  const h=header(),v=open(h)
  draw()
  if(explicit)expect(move(overlay(v).labelMoveToken!,{x:.25,y:0})).toBe(true)
  linking.value=true
  const next=[points[0],{x:.875,y:.625}],start={x:.5,y:.125}
  expect(editStackMeasurementGeometry('v','a',overlay(v).labelMoveToken!,next,start)).toBe(true)
  // Even a manual anchor can be displaced by CSS edge clamping.
  expect(overlay(v).labelPosition).toEqual({x:.625,y:.125})
  expect(saved(h).points).toEqual([[12.5,20.5,30],[16.5,22.5,30]])
  expect(overlay(v).labelLines).toEqual(['4.5 mm'])
})

it('moves a rotated series ROI and automatic card on its original plane from a parallel slice',()=>{
  const h=header(),v=open(h)
  v.display.transform.rotation=90
  draw('series',points,'rect')
  const original=saved(h), next=open(header(2))
  linking.value=true
  const start={x:.5,y:.5},end={x:.5,y:.625}
  expect(moveStackMeasurementLabel('v','a',overlay(next).labelMoveToken!,end,start)).toBe(true)
  const row=saved(h)
  expect(row.frameKey).toBe(original.frameKey)
  for(const field of ['points','roiCorners'])row[field].forEach((p:number[],i:number)=>{
    expect(p).toEqual([expect.closeTo(original[field][i][0]+1,10),expect.closeTo(original[field][i][1],10),30])
  })
  expect(row.labelAnchor).toEqual([14.5,21.5,30])
})

it.each(['missing start','target outside grid','handle outside grid','invalid shape','stale token','preference round trip','pending','quota'])(
  'refuses linked edit atomically: %s',reason=>{
    const h=header(),v=open(h);draw('image',points,'rect');linking.value=true
    const shown=overlay(v),token=shown.labelMoveToken!,raw=localStorage.getItem(measurementSeriesKey(h)!)
    const start={x:.1,y:.1}
    if(reason==='preference round trip'){linking.value=false;linking.value=true}
    if(reason==='pending')v.requestedIndex=1
    if(reason==='quota')vi.spyOn(Storage.prototype,'setItem').mockImplementation(()=>{throw Error('full')})
    const end=reason==='target outside grid'?{x:.99,y:.1}:{x:.2,y:.1}
    const success=reason==='handle outside grid' || reason==='invalid shape'
      ? editStackMeasurementGeometry('v','a',token,shown.points.map((p,i)=>i===1?{...p,y:reason==='invalid shape'?.5:0}:p),start)
      : moveStackMeasurementLabel('v','a',reason==='stale token'?'bad':token,end,reason==='missing start'?undefined:start)
    expect(success).toBe(false)
    expect(localStorage.getItem(measurementSeriesKey(h)!)).toBe(raw)
    expect(overlay(v).points).toEqual(shown.points)
    expect(overlay(v).labelPosition).toBeUndefined()
  })

it('does not allow a linked shape transaction while linking is off',()=>{
  const h=header(),v=open(h);draw()
  const raw=localStorage.getItem(measurementSeriesKey(h)!)
  expect(editStackMeasurementGeometry('v','a',overlay(v).labelMoveToken!,points,{x:.25,y:.25})).toBe(false)
  expect(localStorage.getItem(measurementSeriesKey(h)!)).toBe(raw)
})

it('rejects a translation that fits the displayed series slice but leaves the original grid',()=>{
  const h=header();open(h);draw('series',points,'rect')
  const other=header(1)
  other.geometry.width=16;other.layers[0].byteLength=16*4*4
  const next=acceptSlice(other,new Float32Array(16*4).buffer)!
  linking.value=true
  const before=saved(h),start={x:.1,y:.5},end={x:.6,y:.5}
  expect(moveStackMeasurementLabel('v','a',overlay(next).labelMoveToken!,end,start)).toBe(false)
  expect(saved(h)).toEqual(before)
})

it('accepts only the latest linked ROI statistics when worker results arrive out of order',()=>{
  const jobs=vi.fn()
  let finish!: (event:unknown)=>void
  vi.stubGlobal('Worker',class {
    set onmessage(callback:(event:unknown)=>void){finish=callback}
    postMessage=jobs
    terminate(){}
  })
  const h=header(),v=open(h);draw('image',points,'rect');linking.value=true
  const start={x:.25,y:.25},end={x:.375,y:.25}
  expect(moveStackMeasurementLabel('v','a',overlay(v).labelMoveToken!,end,start)).toBe(true)
  expect(jobs).toHaveBeenCalledTimes(2)
  for (const i of [1,0]) finish({data:{id:jobs.mock.calls[i][0].id,metrics:{labels:['result '+i]}}})
  expect(overlay(v).labelLines).toEqual(['result 1'])
  expect(overlay(v).labelPosition).toEqual(end)
})

it.each(['label','shape'])('does not reanchor a clamped %s for a zero effective drag',kind=>{
  const h=header(),v=open(h);draw()
  expect(move(overlay(v).labelMoveToken!,{x:1,y:0})).toBe(true)
  linking.value=true
  const shown=overlay(v),start={x:.625,y:.25},before=saved(h)
  const write=vi.spyOn(Storage.prototype,'setItem')
  const ok=kind==='label'?moveStackMeasurementLabel('v','a',shown.labelMoveToken!,start,start)
    :editStackMeasurementGeometry('v','a',shown.labelMoveToken!,shown.points,start)
  expect(ok).toBe(false)
  expect(write).not.toHaveBeenCalled()
  expect(saved(h)).toEqual(before)
  expect(overlay(v).labelMoveToken).toBe(shown.labelMoveToken)
})
