import { afterEach, expect, it, vi } from 'vitest'
import { useUiPreferences } from '../../composables/ui/useUiPreferences'
import { api } from '../../services/api'
import { measurementCsv } from './measurementCsv'
import { measurementSeriesKey } from './measurementStorage'
import { measureNumericSlice, type NumericMeasurementInput, type NumericMeasurementMetrics } from './measurementMetrics'
import { numericExportMeasurements, onLocalMeasurementDraft, offLocalMeasurementDraft } from './measurements'
import { acceptSlice, applyLocalSliceOperation, clearSliceViewports, clearStackWorkspaceMeasurementDraft,
  getSliceViewport, moveStackMeasurementLabel, releaseSliceViewport, slicePresentation, subscribeSlices } from './runtime'
import type { SliceHeader } from './protocol'

const pref=useUiPreferences().measurementDecimalPlaces
function open(id='v',index=0,fill=2.125,type='Stack') {
  const h:SliceHeader={protocol:'slice-v1',viewId:id,frameId:'f'+index,requestId:'',generation:0,dataVersion:'v',byteOrder:'little',
    geometry:{width:8,height:8,spacing:null,frameOfReferenceUid:null,pixelToPatient:null,patientToPixel:null},
    layers:[{key:'image',dtype:'float32',channels:1,byteOffset:0,byteLength:256,unit:'HU',monochrome1:false}],
    metadata:{seriesId:'s',studyInstanceUid:'1',seriesInstanceUid:'1.2',sourceSopInstanceUid:'1.2.'+index,
      slice_info:{current:index,total:4},viewType:type}}
  return acceptSlice(h,new Float32Array(64).fill(fill).buffer)!
}
function draw(actionType:'end'|'move',tool:'rect'|'line'='rect') {
  applyLocalSliceOperation({viewId:'v',opType:'measurement',actionType,subOpType:tool,scope:'series',
    measurementId:'m',points:[{x:.125,y:.125},{x:.390625,y:.125+(tool==='rect'?.25:0)}]})
}
function workers() {
  const jobs:{id:number;input:NumericMeasurementInput}[]=[]
  let finish!:(msg:{data:{id:number;metrics:NumericMeasurementMetrics}})=>void
  vi.stubGlobal('Worker',class{
    set onmessage(cb:typeof finish){finish=cb}
    postMessage(job:typeof jobs[number]){jobs.push(job)}
    terminate(){}
  })
  return {jobs,complete(i:number){finish({data:{id:jobs[i].id,metrics:measureNumericSlice(jobs[i].input)}})}}
}
afterEach(()=>{clearSliceViewports();vi.restoreAllMocks();vi.unstubAllGlobals();pref.value='auto';localStorage.clear()})

it('republishes the raw statistics of each open plane without issuing requests, jobs or edits',async()=>{
  const {jobs,complete}=workers(),post=vi.spyOn(api,'post'),a=open()
  draw('end');complete(0)
  const b=open('peer',1,5.375)
  slicePresentation(b);complete(1)
  await Promise.resolve()
  expect(jobs).toHaveLength(2)
  const key=measurementSeriesKey(a.frame.header)!,stored=localStorage.getItem(key)
  const changes=new Map<string,string[]>()
  const stop=subscribeSlices(v=>changes.set(v.frame.header.viewId,slicePresentation(v).measurements![0].labelLines))
  try{
    pref.value=2
    expect(changes.get('v')).toEqual(['Size 2.12 * 2.00 px','Area 4.25 px2','Mean 2.12 HU','Min 2.12 HU','Max 2.12 HU','SD 0.00 HU','N 4'])
    expect(changes.get('peer')).toContain('Mean 5.38 HU')
    pref.value='auto'
    expect(changes.get('v')).toContain('Mean 2.13 HU')
    expect(jobs).toHaveLength(2)
    expect(localStorage.getItem(key)).toBe(stored)
    expect(post).not.toHaveBeenCalled()
    expect(slicePresentation(a).measurements![0].labelLines[0]).toBe('Size 2.1 * 2.0 px')
  } finally {stop()}
})

it.each(['Stack','PET','MPR','FusionOverlayAxial'])('updates %s active draft labels from the original calculation and forgets cancelled drafts',type=>{
  open('v',0,1,type)
  const notice=vi.fn()
  onLocalMeasurementDraft(notice)
  try{
    draw('move','line')
    expect(notice.mock.lastCall?.[0].labelLines).toEqual(['2.1 px'])
    pref.value=2
    expect(notice.mock.lastCall?.[0].labelLines).toEqual(['2.12 px'])
    clearStackWorkspaceMeasurementDraft('v')
    notice.mockClear();pref.value=3
    expect(notice).not.toHaveBeenCalled()
  } finally {offLocalMeasurementDraft(notice)}
})

it.each(['replace','release','cancel','pending navigation'])('never replays stale draft worker results after %s',transition=>{
  const {jobs,complete}=workers(),notice=vi.fn()
  onLocalMeasurementDraft(notice)
  try {
    open();draw('move')
    expect(jobs).toHaveLength(1)
    if(transition==='replace')open('v',1)
    if(transition==='release')releaseSliceViewport('v')
    if(transition==='cancel')clearStackWorkspaceMeasurementDraft('v')
    if(transition==='pending navigation'){
      vi.spyOn(api,'post').mockImplementation(()=>new Promise(()=>{}))
      applyLocalSliceOperation({viewId:'v',opType:'scroll',delta:1})
    }
    complete(0);pref.value=3
    expect(notice).not.toHaveBeenCalled()
  }finally{offLocalMeasurementDraft(notice)}
})

it('exports displayed text with current precision but preserves raw quantities, geometry and CSV',()=>{
  const {jobs,complete}=workers(),v=open()
  draw('end')
  const before=numericExportMeasurements(v)
  const context={view:'Stack',slice:0,sourceFrame:1,origin:null}
  const csv=measurementCsv(context,before)
  expect(new TextDecoder().decode(csv)).toContain('mean,2.125,HU,ok')
  pref.value=3;complete(0)
  expect(slicePresentation(v).measurements![0].labelLines).toContain('Mean 2.125 HU')
  const [{labelLines,...quantitative}]=numericExportMeasurements(v)
  const [{labelLines:legacy,...original}]=before
  expect(labelLines).toEqual(slicePresentation(v).measurements![0].labelLines)
  expect(labelLines).not.toEqual(legacy)
  expect(quantitative).toEqual(original)
  pref.value=0
  expect(measurementCsv(context,numericExportMeasurements(v))).toEqual(csv)
  expect(jobs).toHaveLength(1)
})

it('does not start an uncached peer-plane ROI job during a precision-only publication',()=>{
  const {jobs}=workers()
  open();draw('end');const peer=open('peer',2)
  const stop=subscribeSlices(view=>{slicePresentation(view)})
  try{
    pref.value=0
    expect(jobs).toHaveLength(1)
    slicePresentation(peer)
    expect(jobs).toHaveLength(2)
  }finally{stop()}
})

it.each(['commit','resample','linked edit'])('delivers the shared %s sample once even after its initiating view closes',async source=>{
  const {jobs,complete}=workers(),link=useUiPreferences().linkMeasurementLabelToShape
  let owner=open('v',source==='resample'?2:0)
  draw('end')
  try{
    if(source==='resample'){complete(0);owner=open();slicePresentation(owner)}
    if(source==='linked edit'){
      complete(0);link.value=true
      const token=slicePresentation(owner).measurements![0].labelMoveToken!
      expect(moveStackMeasurementLabel('v','m',token,{x:.5,y:.5},{x:.375,y:.5})).toBe(true)
    }
    open('peer',1)
    applyLocalSliceOperation({viewId:'peer',opType:'scroll',delta:-1})
    const peer=getSliceViewport('peer')!
    expect(peer.frame.layers).toBe(owner.frame.layers)
    const count=source==='commit'?1:2
    for(let i=0;i<3;i++) expect(slicePresentation(peer).measurements![0].labelLines).toEqual([])
    releaseSliceViewport('v')
    await Promise.resolve()
    const notices:string[][]=[]
    const stop=subscribeSlices(v=>notices.push(slicePresentation(v).measurements![0].labelLines))
    try{
      complete(count-1);await Promise.resolve()
      expect(notices).toHaveLength(1)
      expect(notices[0]).toContain('Mean 2.13 HU')
      expect(slicePresentation(peer).measurements![0].labelLines).toEqual(notices[0])
      expect(jobs).toHaveLength(count)
    }finally{stop()}
  }finally{link.value=false}
})

it('does not publish or enqueue work on a replacement plane when an old sample finishes',async()=>{
  const {jobs,complete}=workers()
  open();draw('end');open('v',1,9)
  const listener=vi.fn(v=>slicePresentation(v))
  const stop=subscribeSlices(listener)
  try{
    complete(0);await Promise.resolve()
    expect(listener).not.toHaveBeenCalled()
    expect(jobs).toHaveLength(1)
  }finally{stop()}
})

it('returns synchronous samples on the first paint without scheduling a second publication',async()=>{
  open();draw('end','line')
  const peer=open('peer',1)
  const listener=vi.fn()
  const stop=subscribeSlices(listener)
  try{
    expect(slicePresentation(peer).measurements![0].labelLines).toEqual(['2.1 px'])
    await Promise.resolve()
    expect(listener).not.toHaveBeenCalled()
  }finally{stop()}
})

it.each(['worker','precision'])('does not deliver a superseded %s publication after a listener reopens the view',source=>{
  const {complete,jobs}=workers()
  const old=open()
  draw('end')
  if(source==='precision')complete(0)
  const stopFirst=subscribeSlices(v=>{
    if(v===old){releaseSliceViewport('v');open('v',1)}
  })
  const seen:string[]=[]
  const stopSecond=subscribeSlices(v=>seen.push(v.frame.header.frameId))
  try{
    if(source==='precision')pref.value=3
    else complete(0)
    expect(seen).toEqual(['f1'])
    expect(jobs).toHaveLength(1)
  }finally{stopFirst();stopSecond()}
})

it('formats registered CT and PET independently after unit conversion; missing is not zero',()=>{
  const h=structuredClone(open().frame.header);clearSliceViewports()
  h.metadata.viewType='FusionOverlayAxial'
  h.layers=[{...h.layers[0],key:'ct'},{...h.layers[0],key:'pet',byteOffset:256,unit:'source'}]
  h.metadata.petInfo={seriesId:'s',petUnit:'SUVbw',unitOptions:[{unit:'SUVbw',label:'g/ml',available:true,scale:.5,offset:1}]}
  const pixels=new Float32Array(128).fill(NaN);pixels.fill(2.25,64)
  const v=acceptSlice(h,pixels.buffer)!
  draw('end')
  pref.value=2
  const labels=slicePresentation(v).measurements![0].labelLines
  expect(labels).toEqual(expect.arrayContaining(['CT Mean \u2014','CT SD \u2014','CT N 0','PET Mean 2.12 g/ml','PET SD 0.00 g/ml','PET N 4']))
})

it('keeps a 0.004 SUVbw ROI in the quantitative CSV at every display precision',()=>{
  const h=structuredClone(open().frame.header)
  clearSliceViewports()
  h.metadata.viewType='PET'
  h.layers=[{...h.layers[0],key:'pet',unit:'source'}]
  h.metadata.petInfo={seriesId:'s',petUnit:'SUVbw',unitOptions:[{unit:'SUVbw',label:'g/ml',available:true,scale:.001,offset:0}]}
  const v=acceptSlice(h,new Float32Array(64).fill(4).buffer)!
  draw('end')
  const labels=()=>slicePresentation(v).measurements![0].labelLines
  const csv=()=>measurementCsv({view:'PET',slice:0,sourceFrame:1,origin:null},numericExportMeasurements(v))
  const original=csv(), autoLabels=labels()
  expect(new TextDecoder().decode(original)).toContain('mean,0.004,g/ml,ok')
  for(const [places,display] of [[0,'0'],[1,'0.0'],[2,'0.00'],[3,'0.004']] as const){
    pref.value=places
    expect(labels()).toContain('Mean '+display+' g/ml')
    expect(csv()).toEqual(original)
  }
  pref.value='auto'
  expect(labels()).toEqual(autoLabels)
})
