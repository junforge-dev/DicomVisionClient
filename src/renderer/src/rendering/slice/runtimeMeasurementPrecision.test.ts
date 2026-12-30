import { afterEach, expect, it, vi } from 'vitest'
import { useUiPreferences } from '../../composables/ui/useUiPreferences'
import { api } from '../../services/api'
import { measurementCsv } from './measurementCsv'
import { measurementSeriesKey } from './measurementStorage'
import * as sampling from './measurementMetrics'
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
  const terminate = vi.fn()
  let finish!:(msg:{data:{id:number;metrics:NumericMeasurementMetrics}})=>void
  let fail!: (event: Event) => void
  vi.stubGlobal('Worker',class{
    set onmessage(cb:typeof finish){finish=cb}
    set onerror(cb: typeof fail) { fail = cb }
    postMessage(job:typeof jobs[number]){jobs.push(job)}
    terminate = terminate
  })
  return {
    jobs, terminate,
    complete(i: number, source = i) { finish({ data: { id: jobs[i].id, metrics: measureNumericSlice(jobs[source].input) } }) },
    fail() { fail(new Event('error')) }
  }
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

it('publishes a stalled ROI only after the PNG snapshot, ignoring late callbacks',async()=>{
  const old=workers(),view=open()
  draw('end')
  const labels=()=>slicePresentation(view).measurements![0].labelLines
  expect(labels()).toEqual([])
  const [expected]=numericExportMeasurements(view)
  await Promise.resolve()
  expect(labels()).toEqual([])
  const before=numericExportMeasurements(view,{settlePendingRois:true})
  expect(before).toEqual([expected])
  expect(labels()).toEqual([])
  await Promise.resolve()
  expect(labels()).toEqual(expected.labelLines)
  expect(old.terminate).toHaveBeenCalledOnce()
  // A replacement worker can immediately process new measurements.
  const fresh=workers()
  draw('end')
  old.complete(0)
  old.fail()
  expect(labels()).toEqual([])
  fresh.complete(0)
  expect(labels()).toEqual(expected.labelLines)
})

it('settles only the exported plane when another ROI on the same series is still pending',async()=>{
  const {terminate,complete}=workers()
  const first=open()
  draw('end')
  const peer=open('peer',1,17)
  const labels=(view:typeof first)=>slicePresentation(view).measurements![0].labelLines
  expect(labels(peer)).toEqual([])
  numericExportMeasurements(peer,{settlePendingRois:true})
  await Promise.resolve()
  expect(labels(peer)).toContain('Mean 17 HU')
  expect(labels(first)).toEqual([])
  expect(terminate).not.toHaveBeenCalled()
  complete(1,0)
  expect(labels(peer)).toContain('Mean 17 HU')
  complete(0)
  expect(labels(first)).toContain('Mean 2.13 HU')
})

it.each(['replaced','reopened','deleted','worker first'])('drops a queued PNG recovery after %s',async reason=>{
  const old=workers()
  let view=open()
  draw('end')
  const notify=vi.fn()
  onLocalMeasurementDraft(notify)
  try {
    const labels=()=>slicePresentation(view).measurements?.[0]?.labelLines
    numericExportMeasurements(view,{settlePendingRois:true})
    if(reason==='replaced') draw('end')
    if(reason==='reopened') {
      releaseSliceViewport('v')
      workers()
      view=open('v',0,54)
    }
    if(reason==='deleted') applyLocalSliceOperation({viewId:'v',opType:'measurement',actionType:'delete',measurementId:'m'})
    if(reason==='worker first') old.complete(0)
    const before=labels()
    notify.mockClear()
    await Promise.resolve()
    expect(labels()).toEqual(before)
    expect(notify).not.toHaveBeenCalled()
    if(reason==='worker first') expect(old.terminate).not.toHaveBeenCalled()
    else expect(labels() ?? []).toEqual([])
  } finally { offLocalMeasurementDraft(notify) }
})

it('retires a closed view’s stalled worker and rejects stale callbacks after the same id reopens', () => {
  const old = workers()
  open()
  draw('end')
  releaseSliceViewport('v')
  expect(old.terminate).toHaveBeenCalledOnce()
  const current = workers()
  const next = open('v', 1, 17)
  const labels = () => slicePresentation(next).measurements![0].labelLines
  expect(labels()).toEqual([])
  expect(current.jobs).toHaveLength(1)
  old.complete(0)
  old.fail()
  expect(labels()).toEqual([])
  current.complete(0)
  expect(labels()).toContain('Mean 17 HU')
})

it('discards an unshared pending plane without interrupting another view or poisoning a cached revisit', () => {
  const { jobs, terminate, complete, fail } = workers()
  const first = open()
  draw('end')
  const peer = open('peer', 1, 17)
  expect(slicePresentation(peer).measurements![0].labelLines).toEqual([])
  releaseSliceViewport('v')
  expect(terminate).not.toHaveBeenCalled()
  complete(0)
  complete(1)
  expect(slicePresentation(peer).measurements![0].labelLines).toContain('Mean 17 HU')
  applyLocalSliceOperation({viewId:'peer',opType:'scroll',delta:-1})
  const revisited = getSliceViewport('peer')!
  expect(revisited.frame.layers).toBe(first.frame.layers)
  expect(slicePresentation(revisited).measurements![0].labelLines).toEqual([])
  expect(jobs).toHaveLength(3)
  fail()
  expect(slicePresentation(revisited).measurements![0].labelLines).toContain('Mean 2.13 HU')
})

it('recomputes only the current geometry on fallback after successive edits', () => {
  const { jobs, terminate, fail } = workers()
  const view = open()
  draw('move')
  draw('move')
  draw('end')
  draw('move')
  draw('end')
  expect(terminate).not.toHaveBeenCalled()
  const calculate = vi.spyOn(sampling, 'measureNumericSlice')
  fail()
  expect(calculate).toHaveBeenCalledTimes(1)
  expect(calculate.mock.calls[0][0]).toBe(jobs.at(-1)!.input)
  expect(slicePresentation(view).measurements![0].labelLines).toContain('Mean 2.13 HU')
})

it.each(['cancel', 'reset', 'delete'] as const)('releases a sole pending measurement on %s', action => {
  const { terminate, complete } = workers()
  const view = open()
  draw(action === 'cancel' ? 'move' : 'end')
  if (action === 'cancel') clearStackWorkspaceMeasurementDraft('v')
  if (action === 'reset') applyLocalSliceOperation({viewId:'v', opType:'reset', subOpType:'measurements'})
  if (action === 'delete') applyLocalSliceOperation({viewId:'v', opType:'measurement', actionType:'delete', measurementId:'m'})
  expect(terminate).toHaveBeenCalledOnce()
  complete(0)
  expect(slicePresentation(view).measurements).toEqual([])
})

it('consumes each sample once when a worker replies before failing with another plane queued', () => {
  const { jobs, complete, fail } = workers()
  const first = open('v', 0, 11)
  draw('end')
  const second = open('peer', 1, 22)
  const labels = (view: typeof first) => slicePresentation(view).measurements![0].labelLines
  expect(labels(second)).toEqual([])
  expect(jobs).toHaveLength(2)
  complete(0)
  expect(labels(first)).toContain('Mean 11 HU')
  complete(0, 1) // duplicate reply for the completed job
  fail()
  complete(1, 0) // late reply after the second job finished locally
  expect(labels(first)).toContain('Mean 11 HU')
  expect(labels(second)).toContain('Mean 22 HU')
  expect(jobs).toHaveLength(2)
})

it.each(['error', 'messageerror'] as const)('recovers in-flight ROI samples locally after a worker %s without reviving drafts or old planes', failure => {
  const sent: { id: number; input: NumericMeasurementInput }[] = []
  const terminate = vi.fn()
  class FailedWorker {
    onerror?: (event: Event) => void
    onmessageerror?: (event: Event) => void
    onmessage?: (event: { data: { id: number; metrics: NumericMeasurementMetrics } }) => void
    postMessage(job: typeof sent[number]) { sent.push(job) }
    terminate = terminate
  }
  const worker = new FailedWorker()
  vi.stubGlobal('Worker', class { constructor() { return worker } })
  const draft = vi.fn()
  onLocalMeasurementDraft(draft)
  try {
    const first = open()
    draw('end')
    expect(slicePresentation(first).measurements![0].labelLines).toEqual([])
    const second = open('v', 1, 8)
    expect(slicePresentation(second).measurements![0].labelLines).toEqual([])
    draw('move')
    clearStackWorkspaceMeasurementDraft('v')
    expect(sent).toHaveLength(3)
    const notices: string[][] = []
    const stop = subscribeSlices(view => notices.push(slicePresentation(view).measurements![0].labelLines))
    try {
      worker[`on${failure}`]?.(new Event(failure))
      expect(slicePresentation(second).measurements![0].labelLines).toContain('Mean 8 HU')
      expect(notices.flat()).not.toContain('Mean 2.13 HU')
      expect(terminate).toHaveBeenCalledOnce()
      worker.onmessage?.({ data: { id: sent[1].id, metrics: measureNumericSlice(sent[0].input) } })
      expect(slicePresentation(second).measurements![0].labelLines).toContain('Mean 8 HU')
      expect(draft).not.toHaveBeenCalled()
      const third = open('v', 2, 13)
      expect(slicePresentation(third).measurements![0].labelLines).toContain('Mean 13 HU')
      expect(sent).toHaveLength(3)
    } finally { stop() }
  } finally { offLocalMeasurementDraft(draft) }
})

it.each(['constructor', 'post'])('falls back after a synchronous worker %s failure and retries after workspace reset', failure => {
  vi.stubGlobal('Worker', class {
    constructor() {
      if (failure === 'constructor') throw new Error('Worker unavailable')
    }
    postMessage() { throw new Error('Cannot send to worker') }
    terminate() {}
  })
  const view = open()
  draw('end')
  expect(slicePresentation(view).measurements![0].labelLines).toContain('Mean 2.13 HU')
  clearSliceViewports()
  const {jobs, complete} = workers()
  const next = open('v', 1, 4)
  expect(slicePresentation(next).measurements![0].labelLines).toEqual([])
  expect(jobs).toHaveLength(1)
  complete(0)
  expect(slicePresentation(next).measurements![0].labelLines).toContain('Mean 4 HU')
})
