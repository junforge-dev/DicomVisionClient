import { afterEach, expect, it, vi } from 'vitest'
import { captureStackMeasurements as capture, prepareStackMeasurementMerge as prepare } from './stackWorkspaceMeasurements'
import { measurementFrameKey, measurementSeriesKey } from './measurementStorage'
import { applyNumericMeasurement, clearNumericMeasurements, hasStackWorkspaceMeasurements, numericMeasurementOverlays } from './measurements'
import { acceptSlice, clearSliceViewports } from './runtime'
import type { Point3, SliceHeader } from './protocol'
import type { StackWorkspaceMeasurement } from '../workspace/workspaceDocument'

function frame(i = 0, patient = false): SliceHeader {
  return { protocol:'slice-v1', viewId:'view', frameId:'volatile'+i, dataVersion:'upload', byteOrder:'little',
    requestId:'', generation:1, layers:[{key:'image',dtype:'float32',channels:1,byteOffset:0,byteLength:8192,monochrome1:false,unit:'HU'}],
    geometry:{width:64,height:32,spacing:[1,2],frameOfReferenceUid:patient?'1.9':null,
      pixelToPatient:patient?[[1,0,0,0],[0,2,0,0],[0,0,1,i],[0,0,0,1]]:null,
      patientToPixel:patient?[[1,0,0,0],[0,.5,0,0],[0,0,1,-i],[0,0,0,1]]:null},
    metadata:{viewType:'Stack',studyInstanceUid:'2.456',seriesInstanceUid:'2.456.7',seriesId:'upload-series',
      sourceSopInstanceUid:'2.456.7.'+(i+1),sourceFrameNumber:1,slice_info:{current:i,total:3}} }
}
const hash = async (s:string) => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(s))),
  n=>n.toString(16).padStart(2,'0')).join('')
function line(h=frame(),id='private label') {
  const z=h.geometry.pixelToPatient?h.metadata.slice_info!.current:0
  return { id, seriesId:measurementSeriesKey(h)!, frameId:h.frameId, frameKey:measurementFrameKey(h),
    frameOfReferenceUid:h.geometry.frameOfReferenceUid,patient:!!h.geometry.pixelToPatient,layer:'image',
    tool:'line' as const,scope:'image' as const,points:[[2,4,z],[8,4,z]] as Point3[] }
}
async function vector(h=frame()):Promise<StackWorkspaceMeasurement> {
  const {points,scope,tool,patient} = line(h)
  return {id:await hash('portable'),index:h.metadata.slice_info!.current,plane:await hash(measurementFrameKey(h)),points,scope,tool,patient}
}
const key=measurementSeriesKey(frame())!
function seed(records:unknown[],k=key) {localStorage.setItem(k,JSON.stringify({version:1,records}))}
const current=async()=>frame()

it('round trips a manual label separately from the measurement, including anchors in image margins', async()=>{
  const h=frame(1,true), k=measurementSeriesKey(h)!
  const labelAnchor:Point3=[-4,8,1]
  const saved={...line(h),labelAnchor}
  seed([saved],k)
  const [v]=await capture(h,resolve)
  expect(v.labelAnchor).toEqual(labelAnchor)
  localStorage.clear()
  const mutable:[number,number,number]=[...labelAnchor]
  v.labelAnchor=mutable
  const tx=await prepare(h,[v],current)
  mutable[1]=0
  tx.commit()
  const [restored]=JSON.parse(localStorage.getItem(k)!).records
  expect(restored.labelAnchor).toEqual(labelAnchor)
  expect(restored.points).toEqual(saved.points)
  await expect(prepare(h,[v],current)).rejects.toThrow('workspace-measurement-conflict')
})

it.each([[3,4,1],[1e30,4,0]])('refuses invalid portable label anchors (%j)',async(x,y,z)=>{
  const h=frame()
  await expect(prepare(h,[{...await vector(h),labelAnchor:[x,y,z]}],current)).rejects.toThrow('workspace-measurement-plane')
  expect(localStorage.length).toBe(0)
})
const resolve=vi.fn(async(sops:string[])=>sops.map(s=>Number(s.split('.').at(-1))-1))
afterEach(()=>{vi.restoreAllMocks();resolve.mockClear();clearSliceViewports();localStorage.clear()})

it('binds restored vectors to the verified file and refuses to republish them on a replacement',async()=>{
  const h=frame()
  h.metadata.sourceInstanceContentKey='original'
  const record=await vector(h)
  const tx=await prepare(h,[record],current)
  tx.commit()
  expect(await capture(h,resolve)).toEqual([record])
  const changed={...h,dataVersion:'other',metadata:{...h.metadata,sourceInstanceContentKey:'replacement'}}
  const view=acceptSlice(changed,new Float32Array(2048).buffer)!
  expect(numericMeasurementOverlays(view)).toEqual([])
  await expect(capture(changed,resolve)).rejects.toThrow('workspace-measurement-conflict')
  expect(await capture(h,resolve)).toEqual([record])
})

it('captures legacy vectors across slices, batches distinct SOPs, and exports only portable fields',async()=>{
  const a=line(), b={...line(frame(2),'secret uid'),scope:'series'}, c={...b,id:'another'}
  seed([a,b,c])
  const out=await capture(frame(),resolve)
  expect(resolve).toHaveBeenCalledTimes(1)
  expect(new Set(resolve.mock.calls[0][0]).size).toBe(resolve.mock.calls[0][0].length)
  expect(out).toEqual(await Promise.all([a,b,c].map(async(r,i)=>({id:expect.stringMatching(/^[0-9a-f]{64}$/),index:i?2:0,
    plane:await hash(r.frameKey),tool:r.tool,scope:r.scope,patient:false,points:r.points}))))
  expect(new Set(out.map(r=>r.id)).size).toBe(3)
  expect(out[0].id).not.toBe(await hash(a.id))
  expect(await capture(frame(),resolve)).toEqual(out)
})

it('merges without rewriting a matching local ID or unrelated record; verifies a repeated anchor once',async()=>{
  const old=line(), spare=line(frame(1),'unrelated')
  seed([old,spare])
  const [match]=await capture(frame(),resolve)
  const other=await vector(frame(2)), second=await hash('second'), frameFor=vi.fn(async(i:number)=>frame(i))
  const before=localStorage.getItem(key)
  const tx=await prepare(frame(),[match,other,{...other,id:second}],frameFor)
  expect(frameFor.mock.calls.filter(([i])=>i===2)).toHaveLength(1)
  expect(localStorage.getItem(key)).toBe(before)
  tx.commit()
  expect(JSON.parse(localStorage.getItem(key)!).records).toEqual([old,spare,
    expect.objectContaining({id:'ws3-'+other.id}),expect.objectContaining({id:'ws3-'+second})])
  expect((await capture(frame(),resolve)).slice(2)).toEqual([other,{...other,id:second}])
  tx.rollback()
  expect(localStorage.getItem(key)).toBe(before)
})

it.each([false,true])('restores editable rotated series ROI with target pixel statistics (patient=%s)',async patient=>{
  const h=frame(0,patient), anchor=frame(1,patient), z=patient?1:0
  const corners:Point3[]=[[8,4,z],[12,8,z],[10,10,z],[6,6,z]]
  if(!patient) corners.forEach((p,i)=>{corners[i]=[p[0],p[1]/2,0]})
  const v={...await vector(anchor),tool:'rect' as const,scope:'series' as const,points:[corners[0],corners[2]],roiCorners:corners}
  const view=acceptSlice(h,new Float32Array(2048).fill(42).buffer)!
  expect(numericMeasurementOverlays(view)).toEqual([])
  const tx=await prepare(h,[v],async()=>anchor)
  tx.commit()
  const [overlay]=numericMeasurementOverlays(view)
  expect(overlay.points).toHaveLength(4)
  expect(overlay.labelLines).toContain('Mean 42 HU')
  expect(overlay.measurementId).toBe('ws3-'+v.id)
  expect(applyNumericMeasurement(view,{viewId:h.viewId,opType:'measurement',actionType:'delete',
    measurementId:overlay.measurementId},()=>{})).toBe(true)
  expect(numericMeasurementOverlays(view)).toEqual([])
})

it('refuses stale live cache, corrupt storage, and a concurrent change during resolution',async()=>{
  const h=frame(),v=acceptSlice(h,new Float32Array(2048).buffer)!
  numericMeasurementOverlays(v)
  seed([line()])
  await expect(capture(h,resolve)).rejects.toThrow('workspace-measurement-storage')
  await expect(prepare(h,[await vector()],current)).rejects.toThrow('workspace-measurement-storage')
  clearNumericMeasurements()
  localStorage.setItem(key,'broken')
  await expect(capture(h,resolve)).rejects.toThrow('workspace-measurement-storage')
  seed([line(frame(2))])
  await expect(capture(h,async()=>{localStorage.removeItem(key);return [2]})).rejects.toThrow('workspace-measurement-storage')
})

it('refuses a live cache based on a different raw document even when coordinates are unchanged',async()=>{
  seed([line()])
  const h=frame(),view=acceptSlice(h,new Float32Array(2048).buffer)!
  numericMeasurementOverlays(view)
  const edited=localStorage.getItem(key)!+' '
  localStorage.setItem(key,edited)
  await expect(capture(h,resolve)).rejects.toThrow('workspace-measurement-storage')
  expect(localStorage.getItem(key)).toBe(edited)
})

it('refuses ambiguous resolution, duplicate canonical IDs, and conflicting local edits',async()=>{
  seed([line(frame(1)),line(frame(2),'different')])
  for(const result of [[1,1],[1],[-1,2],[0,1]]) await expect(capture(frame(),async()=>result)).rejects.toThrow()
  seed([line()])
  const [v]=await capture(frame(),resolve)
  seed([line(),line(frame(),'ws3-'+v.id)])
  await expect(capture(frame(),resolve)).rejects.toThrow('workspace-measurement-conflict')
  await expect(prepare(frame(),[v],current)).rejects.toThrow('workspace-measurement-conflict')
  seed([line()])
  const before=localStorage.getItem(key)
  await expect(prepare(frame(),[{...v,scope:'series'}],current)).rejects.toThrow('workspace-measurement-conflict')
  expect(localStorage.getItem(key)).toBe(before)
})

it('checks the raw store before commit and rollback, including failed commits',async()=>{
  const a=await prepare(frame(),[await vector()],current)
  seed([line()])
  const intervening=localStorage.getItem(key)
  expect(a.commit).toThrow('workspace-measurement-storage')
  expect(a.rollback).not.toThrow()
  expect(localStorage.getItem(key)).toBe(intervening)
  const b=await prepare(frame(),[await vector()],current)
  b.commit();localStorage.setItem(key,'next edit')
  expect(b.rollback).toThrow('workspace-measurement-storage')
  expect(localStorage.getItem(key)).toBe('next edit')
})

it('does not publish vectors or attempt rollback writes on quota failure',async()=>{
  const tx=await prepare(frame(),[await vector()],current)
  vi.spyOn(Storage.prototype,'setItem').mockImplementation(()=>{throw Error('quota')})
  expect(tx.commit).toThrow('workspace-measurement-storage')
  expect(tx.rollback).not.toThrow()
  expect(localStorage.getItem(key)).toBeNull()
  expect(await capture(frame(),resolve)).toEqual([])
})

it('rolls back only its own key when an independent frame-of-reference store appears later',async()=>{
  const tx=await prepare(frame(),[await vector()],current)
  tx.commit()
  const other=frame(1,true),otherKey=measurementSeriesKey(other)!
  seed([line(other)],otherKey)
  const kept=localStorage.getItem(otherKey)
  tx.rollback()
  expect(localStorage.getItem(key)).toBeNull()
  expect(localStorage.getItem(otherKey)).toBe(kept)
})

it.each(['scope','sop','index','digest','patient mode','off plane','far outside','collapsed line',
  'angle count','crossing polygon','corner diagonal','non parallelogram','flat ellipse'] as const)(
  'refuses invalid anchor or geometry: %s',async fault=>{
    const h=frame(0,true), anchor=frame(1,true), v=await vector(anchor)
    switch(fault){
      case 'scope':anchor.metadata.studyInstanceUid='different';break
      case 'sop':anchor.metadata.sourceSopInstanceUid=h.metadata.sourceSopInstanceUid;break
      case 'index':anchor.metadata.slice_info!.current=0;break
      case 'digest':v.plane=await hash('wrong');break
      case 'patient mode':v.patient=false;break
      case 'off plane':v.points[0]=[1,2,0];break
      case 'far outside':v.points[0]=[1e8,2,1];break
      case 'collapsed line':v.points[1]=v.points[0];break
      case 'angle count':v.tool='angle';break
      case 'crossing polygon':v.tool='freeform';v.points=[[1,1,1],[8,8,1],[1,8,1],[8,1,1]];break
      case 'corner diagonal':case 'non parallelogram':
        v.tool='rect';v.roiCorners=[[2,4,1],[8,4,1],[8,8,1],[fault==='corner diagonal'?2:3,8,1]]
        if(fault==='non parallelogram')v.points[1]=v.roiCorners[2];break
      case 'flat ellipse':v.tool='ellipse';break
    }
    await expect(prepare(h,[v],async()=>anchor)).rejects.toThrow('workspace-measurement-plane')
    expect(localStorage.length).toBe(0)
  })

it('restores an ordinary series ROI on a 512 by 512, 261-slice stack',async()=>{
  const h=frame()
  h.metadata.slice_info!.total=261
  h.geometry.width=h.geometry.height=512
  const v={...await vector(h),tool:'ellipse' as const,scope:'series' as const,points:[[1,1,0],[2,2,0]] as Point3[]}
  const tx=await prepare(h,[v],async()=>h)
  tx.commit()
  expect(await capture(h,resolve)).toEqual([v])
})

it('never omits another frame-of-reference store for this Stack, even when the current store is empty',async()=>{
  const h=frame(),other=frame(1,true),k=measurementSeriesKey(other)!
  seed([line(other)],k)
  const view=acceptSlice(h,new Float32Array(2048).buffer)!
  expect(hasStackWorkspaceMeasurements(view)).toBe(true)
  await expect(capture(h,resolve)).rejects.toThrow('workspace-measurement-conflict')
  await expect(prepare(h,[],current)).rejects.toThrow('workspace-measurement-conflict')
  seed([],k)
  expect(await capture(h,resolve)).toEqual([])
  const tx=await prepare(h,[await vector()],current)
  seed([line(other)],k)
  expect(tx.commit).toThrow('workspace-measurement-conflict')
  expect(localStorage.getItem(key)).toBeNull()
})

it('validates rectangles produced by drawing on a rotated and mirrored anisotropic frame',async()=>{
  const h=frame(1,true),view=acceptSlice(h,new Float32Array(2048).fill(17).buffer)!
  view.width=640;view.height=640
  view.display.transform={zoom:1,rotation:37,flipX:true,flipY:false,pan:[0,0]}
  applyNumericMeasurement(view,{viewId:h.viewId,opType:'measurement',actionType:'end',subOpType:'rect',
    measurementId:'original-id',points:[{x:.45,y:.42},{x:.55,y:.52}]},()=>{})
  const before=localStorage.getItem(measurementSeriesKey(h)!)!
  const [v]=await capture(h,resolve)
  expect(v.roiCorners).toHaveLength(4)
  const tx=await prepare(h,[v],async()=>h)
  tx.commit()
  expect(localStorage.getItem(measurementSeriesKey(h)!)).toBe(before)
})

it.each(['line','angle','curve','freeform','ellipse','alignment-horizontal','alignment-vertical'] as const)(
  'imports and recaptures valid %s vectors without trusting supplied statistics',async tool=>{
    const h=frame(),base=await vector(h)
    const points:Point3[]=[[1,2,0],[3,5,0]]
    if(['angle','curve','freeform'].includes(tool)) points.push([8,2,0])
    const v={...base,tool,points,...(tool==='freeform'?{freeformMode:'smooth' as const}:{})}
    const tx=await prepare(h,[{...v, ...{metrics:{labels:['fabricated']}}}],async()=>h)
    tx.commit()
    expect(await capture(h,resolve)).toEqual([v])
    expect(localStorage.getItem(key)).not.toContain('fabricated')
    tx.rollback()
    expect(localStorage.getItem(key)).toBeNull()
  })

it('never writes vectors mutated by a caller during anchor verification',async()=>{
  const a=await vector(), b={...await vector(frame(1)),id:await hash('b')}
  const points=structuredClone(a.points)
  const tx=await prepare(frame(),[a,b],async()=>{
    a.points[0]=[1e30,1e30,1e30]
    return frame(1)
  })
  tx.commit()
  expect(JSON.parse(localStorage.getItem(key)!).records[0].points).toEqual(points)
})

it('charges series work on the larger visible grid, not only on its small anchor',async()=>{
  const h=frame();h.geometry.width=8192;h.geometry.height=8192
  const v={...await vector(frame(1)),tool:'rect' as const,scope:'series' as const,points:[[1,1,0],[3,2,0]] as Point3[]}
  await expect(prepare(h,[v],async()=>frame(1))).rejects.toThrow('workspace-measurement-budget')
})

it('budgets only simultaneously visible ROIs: series vectors plus one plane of image vectors',async()=>{
  function large(i:number) {
    const h=frame(i)
    h.geometry.width=h.geometry.height=4096;h.layers[0].byteLength=4*4096**2
    return h
  }
  const shapes=await Promise.all([0,1,2].map(async i=>({...await vector(large(i)),id:await hash('roi'+i),
    tool:'rect' as const,scope:i===0?'series' as const:'image' as const,points:[[1,1,0],[2,2,0]] as Point3[]})))
  const frameFor=async(i:number)=>large(i)
  await expect(prepare(large(0),shapes,frameFor)).resolves.toBeDefined()
  await expect(prepare(large(0),[...shapes,{...shapes[1],id:await hash('extra')}],frameFor)).rejects.toThrow('workspace-measurement-budget')
})

it('refuses more distinct anchors than staging can sample',async()=>{
  const rows=Array.from({length:33},(_,i)=>line(frame(i),'local'+i))
  seed(rows)
  const h=frame();h.metadata.slice_info!.total=33
  await expect(capture(h,resolve)).rejects.toThrow('workspace-measurement-budget')
})
