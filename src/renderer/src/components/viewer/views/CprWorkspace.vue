<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import CprPane from './CprPane.vue'
import CprIntervalBar from './CprIntervalBar.vue'
import CprNumberField from './CprNumberField.vue'
import CprPngExport from './CprPngExport.vue'
import {useCprResultLayout} from '../../../rendering/slice/useCprResultLayout'
import { arcLength, clampInterval, type CprInterval } from '../../../rendering/slice/cprInterval'
import AppIcon from '../../AppIcon.vue'
import { checkedCpr, createCprChannel, type confirmedCprPlanes, type CprDraft, type CprQuery } from '../../../rendering/slice/cpr'
import type { CprSourceIdentity } from '../../../rendering/slice/cprDocument'
import { encodeCollection, savedColumn, MAX_PATHS, MAX_COLLECTION_BYTES,
  type WorkspaceDraft, type NamedDraft, type SecondaryReference, type HistorySelection,type PathEditState } from '../../../rendering/slice/cprCollection'
import {useCprPathEdits} from '../../../rendering/slice/useCprPathEdits'
import { api } from '../../../services/api'
import { saveExportedFile } from '../../../platform/exporting'
import { useUiPreferences } from '../../../composables/ui/useUiPreferences'
import { defaultTransform } from '../../../rendering/slice/geometry'
import type { Point3, SliceFrame, SliceHeader } from '../../../rendering/slice/protocol'
import { SliceCache } from '../../../rendering/slice/cache'
import { referenceNavigator } from '../../../rendering/slice/cprReference'
import {useCprReferenceHistory} from '../../../rendering/slice/useCprReferenceHistory'
import { measurementFrameKey,measurementSeriesKey,readMeasuredSections } from '../../../rendering/slice/measurementStorage'
import { historyRequest,sectionHeader } from '../../../rendering/slice/cprSectionHistory'
import {exportCprWorkspace,openCprFile,verifyWorkspacePlane,mergeWorkspacePlanes} from '../../../rendering/slice/cprWorkspaceFile'
const props=defineProps<{planes:ReturnType<typeof confirmedCprPlanes>; zh:boolean; draft: WorkspaceDraft|null }>()
const emit=defineEmits<{close:[draft:WorkspaceDraft|null]}>()
// Anchor each independent navigator to the confirmed MPR orientation at entry.
const planes=props.planes.map((p,i)=>({...p,display:{...p.display,transform:defaultTransform()},
  label:(props.zh?['轴位','冠状位','矢状位']:['Axial','Coronal','Sagittal'])[i]}))
const restored = planes[0] && props.draft?.query.dataVersion===planes[0].frame.header.dataVersion ? props.draft : null
const panesRoot=ref<HTMLElement>(),editing=ref<string>()
const measureTool=ref<''|'line'|'rect'|'ellipse'>(''),measurementRevision=ref(0)
const measurementImport=ref(0)
const pendingMetrics=ref(new Set<string>())
function metricsPending(role:string,pending:boolean){
  if(pending) pendingMetrics.value.add(role);else pendingMetrics.value.delete(role)
}
const {layout,grid,stacked,shown,min,dragging,pointer,end,key}=useCprResultLayout(panesRoot,restored?.layout)
const planeIndex=ref(Math.max(0,planes.findIndex(p=>p.key===restored?.plane))), source=computed(()=>planes[planeIndex.value])
const referenceCache=new SliceCache(16*1024*1024)
const references=planes.map(p=>referenceNavigator(p.frame, referenceCache, restored?.referenceCenters?.[p.key]))
const nav=computed(()=>references[planeIndex.value])
const secondIndex=ref(Math.max(0,planes.findIndex(p=>p.key===(restored?.secondary?.plane??'mpr-cor'))))
const secondary=shallowRef<ReturnType<typeof referenceNavigator>>()
function setSecondary(index:number,center?:Point3){
  const plane=planes[index]
  if(!plane) return
  secondary.value?.dispose()
  secondIndex.value=index
  secondary.value=referenceNavigator(plane.frame,referenceCache,center)
  if(!layout.value.results) secondary.value.open()
}
setSecondary(secondIndex.value,restored?.secondary?.center??restored?.referenceCenters?.['mpr-cor'])
function secondSnapshot():SecondaryReference|undefined {
  const center=secondary.value?.location()
  return center && {plane:planes[secondIndex.value].key,center}
}
const refHist={
  source:useCprReferenceHistory('source',()=>nav.value?.state.frame,()=>measurementRevision.value),
  secondary:useCprReferenceHistory('secondary',()=>secondary.value?.state.frame,()=>measurementRevision.value)
}
const slots=computed(()=>(['source','secondary'] as const).map(role=>{
  const a=role==='source',n=a?nav.value:secondary.value,h=refHist[role]
  return {role,index:a?planeIndex.value:secondIndex.value,nav:n,info:n?.state.frame?.header.metadata.cprReference,
    frame:h.state.frame??n?.state.frame,history:h.state,catalog:h.catalog.value}
}))
function changePlane(slot:'source'|'secondary',index:number){
  refHist[slot].clear()
  if(slot==='secondary') setSecondary(index,secondary.value?.location())
  else {
    const center=nav.value?.location()
    planeIndex.value=index
    if(center) references[index].locate(center)
  }
}
watch([nav,()=>layout.value.results],([n,results])=>{
  if(!results){n?.open();secondary.value?.open()}
},{immediate:true})
function referenceCenters(): CprDraft['referenceCenters'] {
  return Object.fromEntries(planes.flatMap((p,i)=>{
    const center=i===planeIndex.value?references[i].location():references[i].center()
    return center ? [[p.key,center]] : []
  }))
}
const points=shallowRef<readonly Point3[]>(restored?.query.points ?? [])
const revision=ref(restored?.query.pathRevision ?? 0), column=ref(restored?.column ?? 0)
const interval=shallowRef<CprInterval|undefined>(restored?.intervalMm)
const strip=shallowRef<SliceFrame>(), section=shallowRef<SliceFrame>(), error=ref('')
const historyKey=ref(''), historyFrame=shallowRef<SliceFrame>()
const shownSection=computed(()=>historyFrame.value??section.value)
const historySource=computed(()=>{
  const h=(section.value??nav.value?.state.frame??planes[0]?.frame)?.header
  return h && measurementSeriesKey(sectionHeader(h))
})
const history=computed(()=>{
  void measurementRevision.value
  if(!historySource.value)return []
  try{return readMeasuredSections(historySource.value)}catch{return []}
})
let historyGeneration=0
function leaveHistory(){
  historyGeneration++;historyKey.value='';historyFrame.value=undefined
}
function missingHistory(){return new Error(props.zh?'本机找不到此历史面的测量记录':'Measurements for this historical plane were not found on this device')}
async function sampleSection(key:string,h:SliceHeader,gen:number){
  const scope=measurementSeriesKey(sectionHeader(h)),entry=scope && readMeasuredSections(scope).find(e=>e.key===key)
  if(!entry)throw missingHistory()
  const f=await checkedCpr(historyRequest(entry,h),gen), result=sectionHeader(f.header)
  if(measurementSeriesKey(result)!==scope || measurementFrameKey(result)!==key)
    throw new Error(props.zh?'历史横断面的像素或几何不匹配':'Historical section pixels or geometry do not match')
  return f
}
async function inspectHistory(key:string){
  leaveHistory()
  if(!key)return
  const gen=historyGeneration
  historyKey.value=key;error.value=''
  try{
    const f=await sampleSection(key,planes[0].frame.header,gen)
    if(!mounted || gen!==historyGeneration)return
    historyFrame.value=f
    if(layout.value.focus==='strip') layout.value.focus=undefined
  }catch(e){if(mounted && gen===historyGeneration){leaveHistory();failed(e)}}
}
function historySelection():HistorySelection|undefined{
  const out:HistorySelection={}
  for(const role of ['source','secondary'] as const)if(refHist[role].state.frame)out[role]=refHist[role].state.key
  if(historyFrame.value)out.section=historyKey.value
  return Object.keys(out).length?out:undefined
}
async function prepareHistory(selection:HistorySelection|undefined,h:SliceHeader,verified?:Map<string,SliceFrame>){
  const frames:Partial<Record<keyof HistorySelection,SliceFrame>>={}
  for(const role of ['source','secondary','section'] as const){
    const key=selection?.[role]
    if(!key)continue
    const f=verified?verified.get(key):role==='section'?await sampleSection(key,h,1):await refHist[role].sample(h,key,1)
    if(!f)throw missingHistory()
    frames[role]=f
  }
  return ()=>{
    for(const role of ['source','secondary'] as const){
      if(frames[role])refHist[role].present(selection![role]!,frames[role])
      else refHist[role].clear()
    }
    leaveHistory()
    if(frames.section){historyKey.value=selection!.section!;historyFrame.value=frames.section}
  }
}
const distances=computed(()=>{
  const cpr=strip.value?.header.metadata.cpr
  return cpr?.sectionColumn===null ? cpr.distancesMm : undefined
})
const projection=ref<CprQuery['projection']>(restored?.query.projection ?? 'thin')
const thickness=ref(restored?.query.thicknessMm ?? 2), width=ref(restored?.query.widthMm ?? 40)
const crossWidth=ref(restored?.crossWidthMm ?? restored?.query.widthMm ?? 40)
const step=ref(restored?.query.stepMm ?? .5), angle=ref(restored?.query.angleRadians ?? 0)
const degrees=computed(()=>Number((angle.value*180/Math.PI).toFixed(6)))
let stationBeforeResampling:number|undefined
function newId() { return globalThis.crypto?.randomUUID?.() ?? 'cpr-'+Date.now().toString(36)+'-'+Math.random().toString(36).slice(2) }
const pathId=ref(restored?.query.pathId ?? newId())
const defaultName=(n:number)=>(props.zh?'路径 ':'Path ')+n
const pathName=ref(restored?.name ?? defaultName(1))
const others=shallowRef<NamedDraft[]>(restored?.others ?? [])
const order=shallowRef<string[]>(restored?.order ?? [pathId.value])
const options=computed(()=>order.value.map(id=>({id,name:id===pathId.value?pathName.value:
  others.value.find(p=>p.draft.query.pathId===id)?.name})))
const picker=ref<HTMLInputElement>()
const busy=ref(false)
let mounted=true
const { exportPreference }=useUiPreferences()
function query(): CprQuery {
  const {viewId,dataVersion}=planes[0].frame.header
  return {viewId,dataVersion,pathId:pathId.value,pathRevision:revision.value,points:points.value,projection:projection.value,
    widthMm:width.value, thicknessMm:thickness.value, stepMm:step.value, angleRadians:angle.value}
}
function failed(e:unknown) { error.value=e instanceof Error ? e.message : String(e) }
function newSectionChannel() { return createCprChannel(f=>{
  const m=f.header.metadata.cpr
  if (m?.pathId===pathId.value && m.pathRevision===revision.value && m.sectionColumn===column.value) section.value=f
},failed) }
let sectionChannel=newSectionChannel()
function selectColumn(i:number) {
  leaveHistory()
  column.value=i; section.value=undefined
  sectionChannel.request({...query(), sectionColumn:i, widthMm:crossWidth.value})
}
function changeCrossWidth(mm:number) {
  crossWidth.value=mm
  if(strip.value) { error.value=''; selectColumn(column.value) }
}
function navigatePath(i:number) {
  const geometry=strip.value?.header.metadata.cpr
  if (geometry?.sectionColumn!==null || i===column.value) return
  selectColumn(i)
  locateStation(geometry.centers[i])
}
function locateStation(center:Point3){
  refHist.source.clear();refHist.secondary.clear()
  for (const n of references) n.locate(center,layout.value.results)
  secondary.value?.locate(center,layout.value.results)
}
function stepStation(e:WheelEvent|KeyboardEvent){
  if(!layout.value.results || !distances.value) return
  const step='deltaY' in e?Math.sign(e.deltaY):e.key==='ArrowRight'||e.key==='ArrowDown'?1:
    e.key==='ArrowLeft'||e.key==='ArrowUp'?-1:0
  if(!step)return
  e.preventDefault();e.stopPropagation()
  navigatePath(Math.max(0,Math.min(distances.value.length-1,column.value+step)))
}
const showGuides=ref(true)
function showResults(results:boolean){ layout.value={results,ratio:layout.value.ratio} }
function focusResult(role:'strip'|'section'){
  if(layout.value.results) layout.value.focus=layout.value.focus===role?undefined:role
}
const workspaceReady=computed(()=>!!(strip.value && section.value) && !pendingMetrics.value.size && !editing.value && !dragging.value && !busy.value &&
  (layout.value.results || slots.value.every(s=>s.nav?.state.frame && !s.nav.state.pending && !s.nav.state.error)))
const pngReady=computed(()=>workspaceReady.value && !historyKey.value && !slots.value.some(s=>s.history.key))
const saveReady=computed(()=>workspaceReady.value && (!historyKey.value || !!historyFrame.value) &&
  slots.value.every(s=>!s.history.key || !!s.history.frame) && !references.some(n=>n.state.pending || n.state.error))
const pngRevision=computed(()=>JSON.stringify([slots.value.map(s=>s.history.key),historyKey.value,measurementRevision.value,measureTool.value,layout.value,pathId.value,revision.value,column.value,interval.value,planeIndex.value,
  secondIndex.value,secondary.value?.state.frame?.header.frameId,nav.value?.state.frame?.header.frameId,strip.value?.header.frameId,section.value?.header.frameId,showGuides.value,props.zh]))
const station=computed(()=>{
  const grid=strip.value?.header.metadata.cpr, cross=section.value?.header.metadata.cpr
  if(!showGuides.value || grid?.sectionColumn!==null || !cross || cross.sectionColumn!==column.value ||
    cross.pathId!==grid.pathId || cross.pathRevision!==grid.pathRevision) return undefined
  return {center:grid.centers[column.value], lateral:grid.laterals[column.value],
    width:grid.offsetsMm[grid.offsetsMm.length-1]-grid.offsetsMm[0], slab:projection.value==='thin'?0:thickness.value}
})
function newStripChannel() { return createCprChannel(f=>{
  if (f.header.metadata.cpr?.pathId!==pathId.value || f.header.metadata.cpr.pathRevision!==revision.value) return
  strip.value=f
  const mm=stationBeforeResampling, grid=f.header.metadata.cpr
  stationBeforeResampling=undefined
  selectColumn(mm!==undefined && grid.sectionColumn===null ? nearestStation(grid.distancesMm,mm) :
    Math.min(column.value,f.header.geometry.width-1))
},failed) }
let stripChannel=newStripChannel()
function nearestStation(distances:readonly number[],mm:number) {
  return distances.reduce((best,d,i)=>Math.abs(d-mm)<Math.abs(distances[best]-mm)?i:best,0)
}
function changeSampling(key:'step'|'angle',value:number) {
  if(key==='step') {
    if(step.value===value) return
    // The same column number can lie far from the selected anatomy on a coarser grid.
    const length=arcLength(points.value)
    if(length>0) {
      stationBeforeResampling ??= distances.value?.[column.value] ?? column.value*length/Math.ceil(length/step.value)
      column.value=Math.min(Math.ceil(length/value),Math.round(stationBeforeResampling/length*Math.ceil(length/value)))
    }
    step.value=value
  } else {
    if(degrees.value===value) return
    angle.value=value*(Math.PI/180)
  }
  refresh()
}
function refresh() {
  leaveHistory()
  if (interval.value) interval.value=points.value.length>=2 ? clampInterval(interval.value,arcLength(points.value)) : undefined
  revision.value=edits.nextRevision(pathId.value,revision.value)
  error.value=''; strip.value=undefined; section.value=undefined
  if(points.value.length>=2) stripChannel.request(query())
}
function edit(n:typeof secondary.value,i:number,p:Point3) {
  if (!n?.state.frame || n.state.pending || n.state.error) return
  const old=points.value[i]
  if(old && Math.hypot(old[0]-p[0],old[1]-p[1],old[2]-p[2])<1e-6) return
  if (i>=4096) return
  edits.beginGesture()
  const next=points.value.slice(); next[i]=p; points.value=next; refresh()
}
function removePoint() { points.value=points.value.slice(0,-1); refresh() }
function draft(): CprDraft { return {query:query(),plane:source.value.key,column:column.value,referenceCenters:referenceCenters(),intervalMm:interval.value} }
const edits=useCprPathEdits(editState,restoreEdit,restored?.edits)
const {undoSteps,redoSteps,change}=edits
function editState():PathEditState {
  return {...draft(),name:pathName.value,others:others.value,order:order.value,crossWidthMm:crossWidth.value,
    secondary:secondSnapshot(),layout:{...layout.value}}
}
function referenceEditing(role:'source'|'secondary',active:boolean){
  editing.value=active?role:undefined
  if(!active)edits.endGesture()
}
function restoreEdit(state:PathEditState){
  const q=state.query,switched=pathId.value!==q.pathId
  const resample=switched || revision.value!==q.pathRevision, resize=crossWidth.value!==state.crossWidthMm
  if(resample)resetPathChannels()
  order.value=state.order;others.value=state.others;pathName.value=state.name;pathId.value=q.pathId
  interval.value=state.intervalMm;points.value=q.points;revision.value=q.pathRevision
  width.value=q.widthMm??40;crossWidth.value=state.crossWidthMm??width.value
  step.value=q.stepMm??.5;angle.value=q.angleRadians??0;projection.value=q.projection??'thin';thickness.value=q.thicknessMm??2
  if(switched){
    layout.value={...state.layout??{results:false,ratio:layout.value.ratio}}
    planeIndex.value=Math.max(0,planes.findIndex(p=>p.key===state.plane))
    for(const [i,p] of planes.entries())references[i].locate(state.referenceCenters?.[p.key],layout.value.results)
    setSecondary(Math.max(0,planes.findIndex(p=>p.key===(state.secondary?.plane??'mpr-cor'))),state.secondary?.center)
  }
  if(points.value.length<2)showResults(false)
  if(resample){column.value=state.column;if(points.value.length>=2)stripChannel.request(query())}
  else if(resize && strip.value)selectColumn(column.value)
}
function replay(forward:boolean){
  if(busy.value || editing.value || dragging.value)return
  edits.replay(forward)
}
function shortcut(e:KeyboardEvent){
  if(e.defaultPrevented || e.isComposing || e.altKey || !(e.ctrlKey || e.metaKey) ||
    (e.target instanceof Element && e.target.closest('input,textarea,[contenteditable=true]')))return
  const key=e.key.toLowerCase()
  if(key!=='z' && !(key==='y' && !e.shiftKey))return
  e.preventDefault();e.stopPropagation()
  if(measureTool.value && e.target instanceof Element && e.target.closest('.cpr-panes'))return
  if(!e.repeat)replay(key==='y' || e.shiftKey)
}
function close() {
  const history=historySelection()
  emit('close', source.value && (points.value.length || others.value.length || history || undoSteps.value.length || redoSteps.value.length) ?
    {...editState(),history,edits:edits.snapshot()} : null)
}
function resetPathChannels() {
  refHist.source.clear();refHist.secondary.clear()
  leaveHistory()
  stationBeforeResampling=undefined
  stripChannel.dispose(); sectionChannel.dispose()
  stripChannel=newStripChannel(); sectionChannel=newSectionChannel()
  strip.value=undefined; section.value=undefined; error.value=''
}
function activate(next:NamedDraft, keepCurrent:boolean) {
  const q=next.draft.query, old=pathId.value
  if(q.pathId===old) return
  const inactive=others.value.filter(item=>item.draft.query.pathId!==q.pathId)
  if(keepCurrent) inactive.push({name:pathName.value,draft:draft()})
  others.value=inactive
  order.value=order.value.filter(id=>keepCurrent || id!==old)
  if(!order.value.includes(q.pathId)) order.value=[...order.value,q.pathId]
  resetPathChannels()
  if(q.points.length<2) {showResults(false);measureTool.value=''}
  pathId.value=q.pathId; pathName.value=next.name; points.value=q.points; revision.value=q.pathRevision
  interval.value=next.draft.intervalMm
  step.value=q.stepMm ?? .5; angle.value=q.angleRadians ?? 0
  width.value=q.widthMm ?? 40; thickness.value=q.thicknessMm ?? 2; projection.value=q.projection ?? 'thin'; column.value=0
  if(q.points.length) locateStation(q.points[0])
  if(q.points.length>=2) stripChannel.request(query())
}
function emptyPath():NamedDraft {
  let n=1
  while(options.value.some(p=>p.name===defaultName(n))) n++
  return {name:defaultName(n),draft:{...draft(),column:0,intervalMm:undefined,query:{...query(),pathId:newId(),pathRevision:0,points:[]}}}
}
function switchPath(id:string) {
  const next=others.value.find(item=>item.draft.query.pathId===id)
  if(next) activate(next,true)
}
function deletePath() {
  if(!window.confirm(props.zh?'删除当前路径？':'Delete the current path?')) return
  const first=options.value.find(p=>p.id!==pathId.value)
  activate(others.value.find(p=>p.draft.query.pathId===first?.id) ?? emptyPath(),false)
}
function renamePath(event:Event) {
  const input=event.target as HTMLInputElement
  pathName.value=input.value.trim().slice(0,256) || pathName.value
  input.value=pathName.value
}
async function sourceIdentity() {
  const {viewId,dataVersion}=planes[0].frame.header
  return (await api.post<CprSourceIdentity>('/view/cpr/source',{viewId,dataVersion})).data
}
async function savePath(withMeasurements=false) {
  const geometry=strip.value?.header.metadata.cpr
  if(!saveReady.value || geometry?.sectionColumn!==null || !section.value) return
  if(withMeasurements && !window.confirm(props.zh?
    '文件将包含源影像标识、本工作区路径的横断面测量和当前序列参考窗 A/B 的测量，不含影像像素。继续保存？':
    'Include source identifiers, measurements on these paths and this series’ reference A/B measurements? Image pixels are not included.'))return
  busy.value=true
  try {
    const identity=await sourceIdentity()
    if(!mounted) return
    const active={name:pathName.value,draft:draft()}
    const items=order.value.map(id=>id===pathId.value ? active : others.value.find(p=>p.draft.query.pathId===id)!)
    if(items.some(p=>p.draft.query.points.length<2)) throw new Error(props.zh?'每条路径至少需要两个控制点':'Each path needs at least two points')
    const collection=encodeCollection(identity,items,pathId.value,crossWidth.value,secondSnapshot(),layout.value,historySelection())
    const text=withMeasurements?exportCprWorkspace(collection,section.value.header):collection
    await saveExportedFile({data:new TextEncoder().encode(text),fileName:withMeasurements?'workspace.cpr.json':'path.cpr.json',
      mimeType:'application/json',exportPreference:exportPreference.value})
    error.value=''
  } catch(e) { failed(e) } finally { busy.value=false }
}
async function importPath(event:Event) {
  const input=event.target as HTMLInputElement, file=input.files?.[0]
  input.value=''
  if(!file || busy.value) return
  busy.value=true
  try {
    if(file.size>MAX_COLLECTION_BYTES) throw new Error('CPR file exceeds size limit')
    const {book,planes:measured}=openCprFile(await file.text(),await sourceIdentity())
    const saved=book.paths.find(p=>p.pathId===book.selected)!
    if(!mounted) return
    const next={...query(),points:saved.points,pathId:saved.pathId,pathRevision:saved.pathRevision,
      projection:saved.projection,widthMm:saved.widthMm,thicknessMm:saved.thicknessMm,stepMm:saved.stepMm,angleRadians:saved.angleRadians}
    const frame=await checkedCpr(next,1)
    const geometry=frame.header.metadata.cpr
    if(!mounted || geometry?.sectionColumn!==null) return
    const distances=geometry.distancesMm
    const index=nearestStation(distances,saved.distanceMm)
    const cross=await checkedCpr({...next,sectionColumn:index,widthMm:book.crossWidthMm},2)
    const verified=measured?new Map<string,SliceFrame>():undefined
    for(const [i,p] of (measured??[]).entries()){
      if(!mounted)return
      const f=p.role==='section'?await checkedCpr(historyRequest(p.section!,cross.header),i+3):
        await refHist[p.role].sample(cross.header,p.key,i+3,p.pose)
      if(!f)throw missingHistory()
      verifyWorkspacePlane(p,f,cross.header)
      if(book.history?.[p.role]===p.key)verified!.set(p.key,f)
    }
    const presentHistory=await prepareHistory(book.history,cross.header,verified)
    if(!mounted) return
    if(measured){mergeWorkspacePlanes(measured,cross.header);measurementRevision.value++;measurementImport.value++}
    // Replace the live path only after both sampled images have been validated.
    resetPathChannels()
    edits.clear()
    order.value=book.paths.map(p=>p.pathId)
    others.value=book.paths.filter(p=>p!==saved).map(p=>({name:p.name,draft:{plane:p.plane,column:savedColumn(p),
      referenceCenters:p.referenceCenters,intervalMm:p.intervalMm,query:{...next,pathId:p.pathId,pathRevision:p.pathRevision,points:p.points,
        projection:p.projection,widthMm:p.widthMm,thicknessMm:p.thicknessMm,stepMm:p.stepMm,angleRadians:p.angleRadians}}}))
    pathId.value=saved.pathId; pathName.value=saved.name || defaultName(1)
    points.value=saved.points; revision.value=saved.pathRevision
    interval.value=saved.intervalMm
    crossWidth.value=book.crossWidthMm
    step.value=saved.stepMm; angle.value=saved.angleRadians
    width.value=saved.widthMm; thickness.value=saved.thicknessMm; projection.value=saved.projection
    planeIndex.value=Math.max(0,planes.findIndex(p=>p.key===saved.plane))
    layout.value=book.layout
    for(const [i,p] of planes.entries()) references[i].locate(saved.referenceCenters?.[p.key],layout.value.results)
    setSecondary(planes.findIndex(p=>p.key===(book.secondary?.plane??'mpr-cor')),book.secondary?.center??saved.referenceCenters?.['mpr-cor'])
    column.value=index; strip.value=frame; section.value=cross; error.value=''
    presentHistory()
  } catch(e) { failed(e) } finally { busy.value=false }
}
onMounted(async()=>{
  if(!restored?.history){if(points.value.length>=2)stripChannel.request(query());return}
  busy.value=true
  try{
    if(points.value.length>=2){
      const q=query(),frame=await checkedCpr(q,1)
      const cross=await checkedCpr({...q,sectionColumn:column.value,widthMm:crossWidth.value},2)
      if(!mounted)return
      strip.value=frame;section.value=cross
    }
    const present=await prepareHistory(restored.history,section.value?.header??planes[0].frame.header)
    if(mounted)present()
  }catch(e){if(mounted)failed(e)}finally{busy.value=false}
})
onBeforeUnmount(()=>{mounted=false;stripChannel.dispose();sectionChannel.dispose();references.forEach(n=>n.dispose());secondary.value?.dispose();referenceCache.clear()})
</script>
<template>
  <section class="cpr-workspace" aria-label="CPR" @keydown="shortcut">
    <fieldset class="cpr-tools" :disabled="busy">
      <button type="button" @click="close">{{ zh?'返回 MPR':'Back to MPR' }}</button>
      <strong>CPR</strong>
      <select v-model="measureTool" :aria-label="zh?'CPR 交互工具':'CPR interaction tool'" :disabled="!!editing">
        <option value="">{{layout.results?(zh?'浏览':'Navigate'):(zh?'路径编辑':'Edit path')}}</option>
        <option value="line">{{zh?'测距':'Distance'}}</option><option value="rect">{{zh?'矩形 ROI':'Rectangle ROI'}}</option>
        <option value="ellipse">{{zh?'椭圆 ROI':'Ellipse ROI'}}</option>
      </select>
      <select class="cpr-history" :value="historyKey" :disabled="!!editing || !history.length" :aria-label="zh?'横断面测量历史':'Measured section history'"
        @change="inspectHistory(($event.target as HTMLSelectElement).value)">
        <option value="">{{zh?'当前横断面':'Current section'}}</option>
        <option v-for="(s,i) in history" :key="s.key" :value="s.key">{{i+1}} · {{s.distance.toFixed(1)}} mm · {{zh?'修订':'rev'}} {{s.sample.pathRevision}}</option>
      </select>
      <button type="button" :title="layout.results?(zh?'返回路径编辑':'Return to path editing'):(zh?'完成编辑并查看结果':'Finish editing and view results')"
        :disabled="!layout.results && !pngReady" :aria-pressed="layout.results" @click="showResults(!layout.results)">
        <AppIcon :name="layout.results?'layout':'check'" :size="16"/>
      </button>
      <CprPngExport :root="panesRoot" :view-id="planes[0]?.frame.header.viewId" :version="planes[0]?.frame.header.dataVersion"
        :revision="pngRevision" :ready="pngReady" :zh="zh" :focus="layout.focus"/>
      <label><input v-model="showGuides" type="checkbox"> {{zh?'取样指示':'Sampling guides'}}</label>
      <button :title="zh?'保存 CPR 路径':'Save CPR path'" :disabled="!saveReady" @click="savePath()"><AppIcon name="save" :size="16"/></button>
      <button :title="zh?'保存含测量的 CPR 工作区':'Save CPR workspace with measurements'" :disabled="!saveReady" @click="savePath(true)"><AppIcon name="export" :size="16"/></button>
      <button :title="zh?'打开 CPR 路径':'Open CPR path'" :disabled="!source" @click="picker?.click()"><AppIcon name="import" :size="16"/></button>
      <input ref="picker" type="file" accept=".json" hidden @change="importPath">
      <select :aria-label="zh?'当前路径':'Active path'" :value="pathId" @change="switchPath(($event.target as HTMLSelectElement).value)">
        <option v-for="p in options" :key="p.id" :value="p.id">{{ p.name }}</option>
      </select>
      <button :title="zh?'新建路径':'New path'" :disabled="!source || !strip || order.length>=MAX_PATHS" @click="change(()=>activate(emptyPath(),true))"><AppIcon name="plus" :size="16"/></button>
      <button :title="zh?'删除路径':'Delete path'" :disabled="!source || (!points.length && !others.length)" @click="change(deletePath)"><AppIcon name="trash" :size="16"/></button>
      <input class="cpr-name" :aria-label="zh?'路径名称':'Path name'" maxlength="256" :value="pathName" @change="change(()=>renamePath($event))">
      <button :disabled="layout.results || !points.length" :title="zh?'移除末点':'Remove last point'" @click="change(removePoint)"><AppIcon name="minimize" :size="16"/></button>
      <button :disabled="!undoSteps.length || !!editing || dragging" :title="zh?'撤销路径编辑':'Undo path edit'" @click="replay(false)"><AppIcon name="undo" :size="16"/></button>
      <button :disabled="!redoSteps.length || !!editing || dragging" :title="zh?'重做路径编辑':'Redo path edit'" @click="replay(true)"><AppIcon name="redo" :size="16"/></button>
      <CprNumberField :key="'width:'+pathId" :label="zh?'展开宽度 (mm)':'Strip width (mm)'" :value="width" :min=".01" :max="500" @commit="v=>change(()=>{width=v;refresh()})"/>
      <CprNumberField :label="zh?'横断面视野 (mm)':'Cross-section field (mm)'" :value="crossWidth" :min=".01" :max="500" @commit="v=>change(()=>changeCrossWidth(v))"/>
      <CprNumberField :key="'angle:'+pathId" :label="zh?'绕中心线旋转 (°)':'Rotation about path (°)'" :value="degrees" :min="-360" :max="360" @commit="v=>change(()=>changeSampling('angle',v))"/>
      <CprNumberField :key="'step:'+pathId" :label="zh?'采样步长 (mm)':'Sampling step (mm)'" :value="step" :min=".05" :max="10" @commit="v=>change(()=>changeSampling('step',v))"/>
      <select :value="projection" :aria-label="zh?'投影':'Projection'" @change="change(()=>{projection=($event.target as HTMLSelectElement).value as CprQuery['projection'];refresh()})">
        <option value="thin">{{ zh?'薄层':'Thin' }}</option><option value="mip">MIP</option><option value="mean">{{ zh?'平均':'Mean' }}</option>
      </select>
      <CprNumberField v-if="projection!=='thin'" :key="'slab:'+pathId" :label="zh?'厚度 (mm)':'Slab (mm)'" :value="thickness" :min="0" :max="100" @commit="v=>change(()=>{thickness=v;refresh()})"/>
    </fieldset>
    <div v-if="error || nav?.state.error || secondary?.state.error || !source" role="alert">{{ error || nav?.state.error || secondary?.state.error || (zh?'源切面不可用':'Source plane unavailable') }}</div>
    <div v-if="source" ref="panesRoot" class="cpr-panes" :inert="busy" :style="grid" :data-cpr-results="layout.results" :data-cpr-focus="layout.focus">
      <div v-for="s in slots" v-show="!layout.results" :key="s.role" class="cpr-source" :data-reference-slot="s.role"
        @wheel.prevent="!editing && !s.history.key && s.nav?.go(s.nav.state.requested+Math.sign($event.deltaY))">
        <div class="min-h-0 flex-1 relative" :inert="!!s.history.key || s.nav?.state.pending || Boolean(s.nav?.state.error) || (!!editing && editing!==s.role)">
          <CprPane v-if="s.frame" :key="s.index+':'+measurementImport" :kind="s.role" :frame="s.frame" :display="planes[s.index].display" :points="s.history.key?undefined:points"
            :zh="zh" :station="s.history.key?undefined:station" :tool="s.history.key?undefined:measureTool||undefined" @measured="measurementRevision++" @pending="metricsPending(s.role,$event)" @error="error=$event"
            @edit="(i,p)=>edit(s.nav,i,p)" @cancel-path-edit="edits.endGesture(true)" @editing="referenceEditing(s.role,$event)"/>
        </div>
        <div class="cpr-navigation">
          <select v-if="!s.history.key" :aria-label="(zh?'参考方向 ':'Reference plane ')+(s.role==='source'?'A':'B')" :value="s.index" :disabled="!!editing"
            @change="changePlane(s.role,Number(($event.target as HTMLSelectElement).value))">
            <option v-for="(p,i) in planes" :key="p.key" :value="i">{{ p.label }}</option>
          </select>
          <template v-if="s.info && s.nav && !s.history.key">
            <input type="range" :aria-label="(zh?'参考层面 ':'Reference slice ')+(s.role==='source'?'A':'B')" :disabled="!!editing"
              :min="s.info.minOffset" :max="s.info.maxOffset" :value="s.nav.state.requested"
              @input="s.nav.go(Number(($event.target as HTMLInputElement).value))">
            <output>{{ s.info.offset-s.info.minOffset+1 }} / {{ s.info.maxOffset-s.info.minOffset+1 }}</output>
          </template>
          <output v-if="s.history.key" role="status">{{s.history.frame?(zh?'历史参考面 · 只读':'Historical reference · read-only'):(zh?'正在核对…':'Checking…')}}</output>
          <output v-if="s.history.error || s.catalog.error" role="alert">{{zh?'无法核对历史参考面':'Could not verify historical reference'}}</output>
          <select v-if="s.catalog.entries.size" class="ref-history" :aria-label="(zh?'参考测量历史 ':'Reference measurement history ')+(s.role==='source'?'A':'B')"
            :value="s.history.key" :disabled="!!editing || s.nav?.state.pending" @change="refHist[s.role].inspect(($event.target as HTMLSelectElement).value)">
            <option value="">{{zh?'当前层面':'Current plane'}}</option>
            <option v-for="([k,p],i) in s.catalog.entries" :key="k" :value="k">{{i+1}} · LPS {{p.center.map(x=>x.toFixed(1)).join(', ')}} mm</option>
          </select>
        </div>
      </div>
      <div v-show="layout.focus!=='section'" @dblclick="focusResult('strip')" :tabindex="layout.results?0:undefined" @wheel="stepStation" @keydown.self="stepStation" @keydown.enter.self.prevent="focusResult('strip')"><CprPane v-if="strip" kind="strip" :frame="strip" :display="source.display" :zh="zh" :column="station?column:undefined" :interval="interval" @column="navigatePath"/>
        <span v-else>{{ zh?'展开图':'Straightened' }}</span></div>
      <button v-if="layout.results && !layout.focus" class="cpr-divider" type="button" role="separator"
        :aria-label="zh?'结果视图分隔条':'Result view divider'" :aria-orientation="stacked?'horizontal':'vertical'"
        :aria-valuemin="Math.round(min*100)" :aria-valuemax="Math.round((1-min)*100)" :aria-valuenow="Math.round(shown*100)"
        @pointerdown.prevent="pointer($event,true)" @pointermove="pointer($event,false)" @pointerup="pointer($event,false);end()" @lostpointercapture="end"
        @pointercancel="end" @keydown="key"/>
      <div v-show="layout.focus!=='strip'" @dblclick="focusResult('section')" :tabindex="layout.results?0:undefined" @wheel="stepStation" @keydown.self="stepStation" @keydown.enter.self.prevent="focusResult('section')"><CprPane v-if="shownSection" kind="section" :frame="shownSection" :display="source.display" :zh="zh" :station="historyKey?undefined:station"
        :tool="historyKey?undefined:measureTool||undefined" @measured="measurementRevision++" @pending="metricsPending('section',$event)" @error="error=$event" @editing="editing=$event?'section':undefined"/>
        <span v-if="historyKey" role="status">{{historyFrame?(zh?'历史横断面 · 只读':'Historical section · read-only'):(zh?'正在核对历史横断面…':'Checking historical section…')}}</span>
        <span v-else-if="!shownSection">{{ zh?'横断面':'Cross-section' }}</span></div>
    </div>
    <CprIntervalBar :zh="zh" :interval="interval" :length="distances?.at(-1)" :position="distances?.[column]"
      :disabled="busy || !section" @change="v=>change(()=>{interval=v})"/>
  </section>
</template>
<style scoped>
.cpr-workspace{position:absolute;inset:0;z-index:10;display:flex;flex-direction:column;min-width:0;background:var(--bg-primary,#171d21);color:var(--text-primary,#dae2e5)}
.cpr-tools{display:flex;flex-wrap:wrap;align-items:center;gap:.5rem;padding:.4rem}
.cpr-tools button,.cpr-tools select,.cpr-tools input{border:1px solid currentColor;border-radius:4px;padding:.15rem .4rem}
.cpr-tools input{width:4rem}.cpr-tools button[aria-pressed=true]{color:var(--accent,#59c9cb)}.cpr-tools button:disabled{opacity:.4}
.cpr-tools select{max-width:min(12rem,100%)}.cpr-tools input.cpr-name{width:7rem}
.cpr-tools .cpr-history{width:9rem}
.cpr-panes span[role=status]{top:auto;bottom:.5rem;background:#15191d;padding:.15rem .4rem}
.cpr-tools input[type=checkbox]{width:auto}
.cpr-panes{flex:1;min-height:0;display:grid;grid-template:repeat(2,minmax(0,1fr))/repeat(2,minmax(0,1fr));gap:2px}
.cpr-panes>div{position:relative;min-width:0;min-height:0;background:black}
.cpr-divider{position:relative;z-index:1;min-width:0;min-height:0;padding:0;border:0;background:var(--theme-control-border,#43505a);touch-action:none;cursor:col-resize}
.cpr-divider[aria-orientation=horizontal]{cursor:row-resize}
.cpr-divider::before{content:'';position:absolute;inset:0 -7px}
.cpr-divider[aria-orientation=horizontal]::before{inset:-7px 0}
.cpr-divider:hover,.cpr-divider:focus-visible{background:var(--theme-accent,#59c9cb)}
.cpr-panes span{pointer-events:none;position:absolute;top:.35rem;left:.5rem;color:white;text-shadow:0 1px 2px black}
.cpr-source{display:flex;flex-direction:column}.cpr-navigation{display:flex;align-items:center;gap:.5rem;padding:.25rem .5rem;color:white;font-variant-numeric:tabular-nums}.cpr-navigation input{flex:1;min-width:1rem}
.cpr-navigation select{color:var(--text-primary,#dae2e5);background:var(--bg-primary,#171d21)}
.cpr-navigation .ref-history{width:7rem;max-width:38%}
</style>
