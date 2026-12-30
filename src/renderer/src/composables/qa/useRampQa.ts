import { computed, inject, onScopeDispose, provide, ref, shallowReactive, watch, type InjectionKey, type Ref } from 'vue'
import type { RampRequest, RampResponse } from '@shared/generated/backendApi'
import type { ViewerTabItem } from '../../types/viewer'
import { getSliceViewport } from '../../rendering/slice/runtime'
import { postApi } from '../../services/typedApi'
import {rampReportRow,type RampReference} from './rampReport'
import {MAX_RAMP_BYTES, matchesRampSource, RampFileError, readRampDocument, type RampDocument, type RampPage} from './rampDocument'

export const RAMP_OPERATION = 'qa:ramp'
type Settings = Required<Pick<RampRequest, 'direction' | 'method' | 'angleDegrees'>>
type Confirmed = { request: RampRequest; result: RampResponse; historical?:boolean }
type Entry = { id: number; revision: number; request: RampRequest; result?: RampResponse; error?: string; fallback?: Confirmed; historical?:boolean }
type Frame = { entries: Entry[]; selected: number | null }
const defaults: Settings = {direction:'x', method:'half_height', angleDegrees:23}

function withAngle(result: RampResponse, angleDegrees: number): RampResponse {
  if (angleDegrees === result.angleDegrees) return result
  return {...result, angleDegrees, thicknessMm: result.fwhmMm == null
    ? null : result.fwhmMm * Math.tan(angleDegrees * Math.PI / 180)}
}

function createRampQa(tab: Ref<ViewerTabItem | null>, tabs: () => ViewerTabItem[], present?: () => void) {
  const frames = shallowReactive(new Map<string, Frame>())
  let sequence = 0
  let revision = 0
  const target = computed(() => {
    const t = tab.value, p = t?.mtfPlane
    if (!t || t.viewType !== 'Stack' || !t.viewId || !t.seriesId || !p) return null
    const sourceSlice = {seriesId:t.seriesId, index:p.sliceIndex, sopInstanceUid:p.sopInstanceUid}
    return { viewId:t.viewId, sourceSlice, key:JSON.stringify([t.viewId,t.seriesId,p.sliceIndex,p.sopInstanceUid]) }
  })
  const plane = computed(()=>target.value ? tab.value?.mtfPlane : null)
  const dragging = ref(false)
  const frame = computed(() => frames.get(target.value?.key ?? ''))
  const entry = computed(() => frame.value?.entries.find(e=>e.id === frame.value?.selected))
  const pendingSettings = shallowReactive({...defaults})
  const settings = computed<Settings>(() => {
    const req = entry.value?.request
    return req ? {direction:req.direction, method:req.method ?? 'half_height', angleDegrees:req.angleDegrees} : pendingSettings
  })
  function available() {
    const t = target.value
    if (!t) return false
    const pending = getSliceViewport(t.viewId)?.requestedIndex
    return pending == null || pending === t.sourceSlice.index
  }
  function replace(key: string, item: Entry, select: boolean) {
    const current = frames.get(key)
    const existing = current?.entries.some(e=>e.id === item.id)
    frames.set(key,{entries:existing ? current!.entries.map(e=>e.id===item.id ? item : e) : [...(current?.entries ?? []),item],
      selected:select ? item.id : current?.selected ?? null})
  }
  async function calculate(corners: RampRequest['pixelCorners'], config: Settings, id?: number) {
    const t = target.value
    if (!t || !available()) return
    const request: RampRequest = {viewId:t.viewId, sourceSlice:t.sourceSlice, pixelCorners:corners, ...config}
    const previous = id == null ? undefined : frames.get(t.key)?.entries.find(e=>e.id===id)
    const fallback = previous?.result ? {request:previous.request,result:previous.result,historical:previous.historical} : previous?.fallback
    const item: Entry = {id:id ?? ++sequence, revision:++revision, request, fallback}
    replace(t.key,item,true)
    const current = () => frames.get(t.key)?.entries.find(e=>e.revision===item.revision)
    try {
      const r = await postApi('AnalyzeQaRampApiV1ViewQaRampAnalyzePost',request)
      const latest = current()
      if (!latest) return
      if (r.sourceSlice.index !== t.sourceSlice.index || r.sourceSlice.seriesId !== t.sourceSlice.seriesId ||
          r.sourceSlice.sopInstanceUid !== t.sourceSlice.sopInstanceUid || r.requestedMethod !== config.method ||
          r.angleDegrees !== config.angleDegrees || r.direction !== config.direction) throw Error('Ramp result does not match the request.')
      replace(t.key,{...latest,fallback:undefined,result:withAngle(r, latest.request.angleDegrees)},false)
    } catch (cause) {
      const latest = current()
      if (!latest) return
      const e = cause as {response?:{data?:{detail?:unknown}}; message?:string}
      const restored = fallback ? {...latest, fallback:undefined,historical:fallback.historical, request:{...fallback.request,angleDegrees:latest.request.angleDegrees},
        result:withAngle(fallback.result, latest.request.angleDegrees)} : latest
      replace(t.key,{...restored,error:typeof e.response?.data?.detail === 'string' ? e.response.data.detail : e.message || 'Analysis failed'},false)
    }
  }
  function change(patch: Partial<Settings>) {
    const next = {...settings.value,...patch}
    if (!(next.angleDegrees > 0 && next.angleDegrees < 90)) return
    Object.assign(pendingSettings,next)
    const item = entry.value, key = target.value?.key
    if (!item || !key) return
    if (next.method === settings.value.method && next.direction === settings.value.direction) {
      replace(key, {...item, request:{...item.request, angleDegrees:next.angleDegrees},
        result:item.result && withAngle(item.result,next.angleDegrees)},false)
    } else void calculate(item.request.pixelCorners,next,item.id)
  }
  function select(id: number) {
    const f = frame.value, t = target.value
    if (f && t && f.entries.some(e=>e.id===id)) frames.set(t.key,{...f, selected:id})
  }
  function edit(id:number, corners:RampRequest['pixelCorners']) {
    const item = entry.value
    if (item?.id === id) return calculate(corners,{...settings.value},id)
  }
  function remove() {
    if (!target.value || !frame.value) return
    const remaining = frame.value.entries.filter(e=>e.id!==frame.value!.selected)
    frames.set(target.value.key,{entries:remaining, selected:remaining.at(-1)?.id ?? null})
  }
  const viewFrames=computed(()=>[...frames].filter(([,f])=>f.entries.length && f.entries[0].request.viewId===target.value?.viewId))
  const canReport=computed(()=>!dragging.value && !!viewFrames.value.length && viewFrames.value.every(([,f])=>f.entries.every(e=>e.result)))
  function reportRows() {
    if (!canReport.value || !available()) throw new RampFileError('incomplete')
    return viewFrames.value.flatMap(([,f])=>{
      if (new Set(f.entries.map(e=>e.result!.sourceFingerprint)).size!==1) throw new RampFileError('mismatch')
      return f.entries.map(e=>rampReportRow(e.id,e.result!,!!e.historical,!!e.error))
    }).sort((a,b)=>a.slice-b.slice || a.roi-b.roi)
  }
  const canSave=computed(()=>!dragging.value && viewFrames.value.length>0 && viewFrames.value.every(([,f])=>
    f.entries.every(e=>e.result?.sourceFingerprint && e.result.algorithmVersion && e.result.computedAt)))
  function documentText() {
    if (!canSave.value) throw new RampFileError('incomplete')
    const pages:RampPage[]=viewFrames.value.map(([,f])=>{
      const first=f.entries[0].result!
      return {index:first.sourceSlice.index,fingerprint:first.sourceFingerprint!,selected:f.selected!,
        entries:f.entries.map(e=>{
          const {sourceSlice,sourceFingerprint,...metrics}=e.result!
          if(sourceFingerprint!==first.sourceFingerprint || sourceSlice.index!==first.sourceSlice.index)
            throw new RampFileError('mismatch')
          return {...metrics,id:e.id,corners:e.request.pixelCorners}
        })}
    }).sort((a,b)=>a.index-b.index)
    const book:RampDocument={format:'DicomVision.ramp',version:1,frames:pages}
    const text=JSON.stringify(book)
    readRampDocument(text)
    return text
  }
  let contextRevision=0
  async function reportReferences():Promise<RampReference[]> {
    const t=target.value,active=viewFrames.value, revision=contextRevision
    if(!t || !canReport.value || !available()) throw new RampFileError('incomplete')
    const layer=getSliceViewport(t.viewId)?.display.layers.image
    const window=layer && layer.scale>0 ? {ww:layer.width/layer.scale,wl:(layer.center-layer.offset)/layer.scale}
      : tab.value?.currentWindowInfo ?? null
    const preset=layer?.preset ?? tab.value?.pseudocolorPreset ?? 'bw'
    const check=()=>{
      if(contextRevision!==revision || viewFrames.value!==active || !available()) throw new RampFileError('changed')
    }
    const refs:RampReference[]=[]
    let total=0
    for(const [,f] of active){
      check()
      const {sourceSlice,sourceFingerprint:fingerprint}=f.entries[0].result!
      const ref:RampReference={slice:sourceSlice.index+1}
      refs.push(ref)
      if(total>=24*1024*1024){ref.unavailable='limit';continue}
      if(!fingerprint){ref.unavailable='source';continue}
      try{
        const r=await postApi('RenderQaRampReferenceApiV1ViewQaRampReferencePost',{viewId:t.viewId,sourceSlice,fingerprint,window,preset})
        if(r.fingerprint!==fingerprint || r.sourceSlice.index!==sourceSlice.index || r.sourceSlice.seriesId!==sourceSlice.seriesId ||
          r.sourceSlice.sopInstanceUid!==sourceSlice.sopInstanceUid || !r.png) throw new Error('Source mismatch')
        total+=r.png.length
        if(total>24*1024*1024){ref.unavailable='limit';continue}
        ref.image={png:r.png,width:r.width,height:r.height,aspect:r.width*r.spacingXyMm[0]/(r.height*r.spacingXyMm[1]),
          regions:f.entries.map(e=>({id:e.id,corners:e.request.pixelCorners}))}
      }catch{ref.unavailable='source'}
    }
    check()
    return refs.sort((a,b)=>a.slice-b.slice)
  }
  watch([()=>target.value?.key,dragging],()=>{contextRevision++},{flush:'sync'})
  function prepareRestore(confirmImport?:(legacy:boolean, replacing:boolean)=>boolean) {
    const t=target.value, context=++contextRevision, previous=viewFrames.value
    const check=()=>{
      const active=viewFrames.value
      if (!t || context!==contextRevision || previous.length!==active.length ||
          previous.some(([k,f],i)=>k!==active[i][0] || f!==active[i][1]) || dragging.value || !available())
        throw new RampFileError('changed')
    }
    return async(file:File)=>{
      check()
      if(file.size>MAX_RAMP_BYTES) throw new RampFileError('size')
      const book=readRampDocument(await file.text())
      const restored=new Map<string,Frame>()
      let legacy=false
      for(const page of book.frames) {
        check()
        const source=await postApi('IdentifyQaRampApiV1ViewQaRampSourcePost',{viewId:t!.viewId,index:page.index})
        if(source.sourceSlice.seriesId!==t!.sourceSlice.seriesId || !matchesRampSource(page,source))
          throw new RampFileError('mismatch')
        if (source.fingerprint!==page.fingerprint) legacy=true
        const sourceSlice=source.sourceSlice
        const key=JSON.stringify([t!.viewId,sourceSlice.seriesId,page.index,sourceSlice.sopInstanceUid])
        restored.set(key,{selected:page.selected,entries:page.entries.map(r=>{
          const {id,corners,...metrics}=r
          return {id,revision:++revision,historical:true,request:{viewId:t!.viewId,sourceSlice,pixelCorners:corners,
            method:r.requestedMethod,angleDegrees:r.angleDegrees,direction:r.direction},
            result:{...metrics,sourceSlice,sourceFingerprint:source.fingerprint}}
        })})
      }
      check()
      // Ask once, after all pages match. Keep the current records on cancel.
      const replacing=previous.length>0
      if(legacy && !confirmImport) throw new RampFileError('mismatch')
      if(confirmImport && (legacy || replacing)) {
        if(!confirmImport(legacy, replacing)) return
        check()
      }
      for(const [key] of previous) frames.delete(key)
      for(const [key,f] of restored) {
        for(const e of f.entries) sequence=Math.max(sequence,e.id)
        frames.set(key,f)
      }
    }
  }
  watch(() => tabs().map(t=>t.viewId), ids => {
    for (const [key, f] of frames) if (!ids.includes(f.entries[0]?.request.viewId)) frames.delete(key)
  })
  onScopeDispose(() => {contextRevision++; frames.clear()})
  return {target, plane, dragging, entry, frame, settings, available, change, select, remove, edit, present,
    canSave, documentText, prepareRestore, canReport, reportRows, reportReferences,hasRecords:computed(()=>viewFrames.value.length>0),
    draw:(corners:RampRequest['pixelCorners'])=>calculate(corners,{...settings.value})}
}
const key: InjectionKey<ReturnType<typeof createRampQa>> = Symbol('ramp-qa')
export function provideRampQa(tab: Ref<ViewerTabItem | null>, tabs: () => ViewerTabItem[], present?: () => void) {
  const qa = createRampQa(tab,tabs,present)
  provide(key,qa)
  return qa
}
export function useRampQa() { return inject(key,null) }
