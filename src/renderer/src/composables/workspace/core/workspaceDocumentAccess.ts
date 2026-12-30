import { computed, onScopeDispose, ref, watch, type InjectionKey, type Ref } from 'vue'
import type { DicomTagsResponse, SourceIdentity } from '@shared/generated/backendApi'
import type { CornerInfo, FolderSeriesItem, ViewerTabItem } from '../../../types/viewer'
import { bindWorkspaceSources, decodeWorkspaceDocument, encodeWorkspaceDocument, type StackWorkspaceEntry, type WorkspaceDocument } from '../../../rendering/workspace/workspaceDocument'
import { createTab } from '../views/viewerWorkspaceTabs'
import { isPetSeries } from '../views/seriesViewSupport'
import { retainWorkspaceReferences } from '../../../services/workspaceIdentity'
import { isVolumeDataVersion } from '../../../rendering/presentedExportFrame'

interface MeasurementCommit { commit():void; rollback():void }

interface Options {
  series:Ref<FolderSeriesItem[]>; tabs:Ref<ViewerTabItem[]>; active:Ref<string>; selected:Ref<string>
  seriesCornerInfoMap:Ref<Record<string,CornerInfo>>
  externalBusy:Readonly<Ref<boolean>>; scope:()=>string
  identify:(ids:string[], signal:AbortSignal)=>Promise<SourceIdentity[]>
  tags:(id:string,index:number,signal:AbortSignal,expectedDataVersion?:string)=>Promise<DicomTagsResponse>
  captureStack:(tab:ViewerTabItem,signal:AbortSignal)=>Promise<Omit<StackWorkspaceEntry,'source'|'type'>|null>
  stageStack:(series:FolderSeriesItem,entry:StackWorkspaceEntry,signal:AbortSignal)=>Promise<{
    tab:ViewerTabItem;seriesCornerInfo:CornerInfo;dispose:()=>void|Promise<void>;edits?:MeasurementCommit
  }>
  locate:(signal:AbortSignal)=>Promise<boolean>
  resetViewport:()=>void
}
export const WORKSPACE_DOCUMENT: InjectionKey<ReturnType<typeof useWorkspaceDocumentAccess>> = Symbol('workspace-document')
const fail=(code:string):never=>{throw new Error(code)}
const eligible=(s:FolderSeriesItem)=>s.isImageSeries!==false && s.instanceCount>0
const stack=(tab:ViewerTabItem)=>tab.viewType==='Stack' || tab.viewType==='PET'

function checkMeasurementSource(source: FolderSeriesItem, registered: FolderSeriesItem[]) {
  // File fingerprints separate registrations, but existing editable stores are keyed by DICOM identity.
  if (source.studyInstanceUid && source.seriesInstanceUid && registered.some(other =>
    other.seriesId !== source.seriesId && other.studyInstanceUid === source.studyInstanceUid &&
    other.seriesInstanceUid === source.seriesInstanceUid)) fail('workspace-measurement-source')
}

export function useWorkspaceDocumentAccess(o:Options) {
  const busy=ref(false)
  let controller:AbortController|null=null, disposed=false
  const cancel=()=>controller?.abort()
  onScopeDispose(()=>{disposed=true; cancel()})
  const supported=computed(()=>o.series.value.length>0 && o.series.value.length<=128 &&
    o.series.value.every(eligible) && o.tabs.value.length<=64 &&
    o.tabs.value.every(t=>stack(t) ? t.viewId && t.imageSrc?.startsWith(`slice:${t.viewId}:`) :
      t.viewType==='Tag' && !t.tagIsLoading && !t.tagLoadError && o.series.value.some(s=>
        s.seriesId===t.seriesId && t.tagTotal===s.instanceCount &&
        (s.dataVersion===undefined || (t.tagSourceStatus==='verified' && t.tagDataVersion===s.dataVersion)))))
  const canSave=computed(()=>supported.value && !o.externalBusy.value && !busy.value)
  async function operation<T>(run:(signal:AbortSignal,check:()=>void,finishWatching:()=>void)=>Promise<T>, trackView=true) {
    if (disposed || controller || o.externalBusy.value) fail('workspace-busy')
    const ctrl=new AbortController(), owner=o.scope()
    controller=ctrl; busy.value=true
    // Watch only during explicit file operations, not on the normal rendering path.
    // Rendering may replace tab objects just to refresh hover or ROI text.
    // Observe identities here; capture() independently compares all portable display/measurement state.
    const stop=watch([o.scope,o.externalBusy,()=>o.tabs.value.length,...(trackView ? [
      o.series,o.selected,o.active,
      ()=>JSON.stringify(o.series.value.map(s=>[s.seriesId,s.instanceCount,s.dataVersion])),
      ()=>JSON.stringify(o.tabs.value.map(t=>[t.key,t.seriesId,t.viewType,t.viewId,t.imageSrc,t.tagIndex,t.tagIsLoading,t.tagLoadError]))
    ] : [])],()=>ctrl.abort(),{flush:'sync'})
    const check=()=>{if (disposed || ctrl.signal.aborted || owner!==o.scope()) fail('workspace-changed')}
    try {return await run(ctrl.signal,check,stop)}
    catch(e){check(); throw e}
    finally {stop();controller=null;busy.value=false}
  }
  async function identities(items:FolderSeriesItem[],signal:AbortSignal) {
    // Both saving and restoring a project verify its sources on the server.
    // That request upgrades an anonymous workspace before any project depends on it.
    retainWorkspaceReferences()
    const result=await o.identify(items.map(s=>s.seriesId),signal)
    if (result.length!==items.length || result.some((r,i)=>r.seriesId!==items[i].seriesId ||
        r.instanceCount!==items[i].instanceCount || !/^[a-f0-9]{64}$/.test(r.fingerprint))) fail('workspace-changed')
    return result
  }
  async function save() {
    if (!canSave.value) fail('workspace-unavailable')
    return operation(async(signal,check)=>{
      const items=o.series.value
      const index=(id:string)=>items.findIndex(s=>s.seriesId===id)
      const capture=async(error:string)=>{
        const result:WorkspaceDocument['tabs']=[]
        for(const t of o.tabs.value) {
          check()
          const source=index(t.seriesId)
          if(t.viewType==='Tag') result.push({type:'TAG',source,index:t.tagIndex??0})
          else {
            const state=stack(t) && await o.captureStack(t,signal)
            check()
            if(!state) return fail(error)
            if(state.measurements?.length && items[source]) checkMeasurementSource(items[source],items)
            result.push({type:'Stack',source,...state})
          }
        }
        return result
      }
      const tabs=await capture('workspace-stack-unavailable'), snapshot=JSON.stringify(tabs)
      check()
      const ids=await identities(items,signal)
      check()
      if (snapshot!==JSON.stringify(await capture('workspace-changed'))) fail('workspace-changed')
      check()
      // Capture with the latest schema; the codec emits the oldest compatible version.
      return encodeWorkspaceDocument({format:'DicomVisionWorkspace',version:4,
        sources:ids.map(({fingerprint,instanceCount})=>({fingerprint,instanceCount})),
        selected:o.selected.value?index(o.selected.value):null,
        tabs,
        active:o.tabs.value.length?o.tabs.value.findIndex(t=>t.key===o.active.value):null})
    })
  }
  async function restore(text:string) {
    const doc=decodeWorkspaceDocument(text)
    if (o.tabs.value.length) fail('workspace-tabs-open')
    return operation(async(signal,check,finishWatching)=>{
      const counts=new Set(doc.sources.map(s=>s.instanceCount))
      const available=o.series.value.filter(s=>eligible(s) && counts.has(s.instanceCount))
      if (!available.length) fail('workspace-source-missing')
      const bound=bindWorkspaceSources(doc,await identities(available,signal))
      check()
      const items=bound.map(id=>available.find(s=>s.seriesId===id)!)
      const tabs:ViewerTabItem[]=[]
      const seriesCorners=new Map<string,CornerInfo>()
      const disposers:(()=>void|Promise<void>)[]=[]
      const edits:MeasurementCommit[]=[], attempted:MeasurementCommit[]=[]
      const before={series:o.series.value,tabs:o.tabs.value,selected:o.selected.value,active:o.active.value}
      let previousCorners:Record<string,CornerInfo>|undefined
      let publishing=false
      try {
        for (const entry of doc.tabs) {
          const s=items[entry.source]
          if (entry.type==='Stack') {
            if(entry.measurements?.length) checkMeasurementSource(s,o.series.value)
            const staged=await o.stageStack(s,entry,signal)
            disposers.push(staged.dispose)
            check()
            if (staged.tab.viewType!==(isPetSeries(s)?'PET':'Stack') || staged.tab.seriesId!==s.seriesId || !staged.tab.viewId)
              fail('workspace-changed')
            if (Boolean(entry.measurements?.length)!==Boolean(staged.edits)) fail('workspace-changed')
            if (staged.edits) edits.push(staged.edits)
            seriesCorners.set(s.seriesId,staged.seriesCornerInfo)
            tabs.push(staged.tab)
            continue
          }
          const data=await o.tags(s.seriesId,entry.index,signal,s.dataVersion)
          check()
          if (data.seriesId!==s.seriesId || data.index!==entry.index || data.total!==s.instanceCount || !Array.isArray(data.items) ||
              (s.dataVersion!==undefined && s.dataVersion!==data.dataVersion) ||
              (data.dataVersion!==undefined && !isVolumeDataVersion(data.dataVersion)))
            fail('workspace-changed')
          tabs.push({...createTab(s,'Tag'),tagIndex:data.index,tagTotal:data.total,
            tagSelectedIndex:data.index,tagDataVersion:data.dataVersion,tagVersionRequired:data.dataVersion!==undefined,
            tagSourceStatus:data.dataVersion?'verified':'unverified',
            tagItems:data.items!.map(t=>({...t,depth:t.depth??0})),tagFilePath:data.filePath??null,
            tagSopInstanceUid:data.sopInstanceUid??null,tagInstanceNumber:data.instanceNumber??null})
        }
        // Source files may change while views are being prepared.
        if (tabs.length) {
          const verified=await identities(items,signal)
          if (verified.some((source,i)=>source.fingerprint!==doc.sources[i].fingerprint)) fail('workspace-changed')
        }
        check()
        finishWatching()
        // No await between committing verified edits and publishing their tabs.
        for(const edit of edits) { attempted.push(edit); edit.commit() }
        o.resetViewport()
        publishing=true
        // Later frames merge against the same series labels as the first one.
        if (seriesCorners.size) {
          previousCorners=o.seriesCornerInfoMap.value
          o.seriesCornerInfoMap.value={...previousCorners,...Object.fromEntries(seriesCorners)}
        }
        o.series.value=[...items,...before.series.filter(s=>!bound.includes(s.seriesId))]
        o.tabs.value=tabs
        o.selected.value=doc.selected===null?'':items[doc.selected].seriesId
        o.active.value=doc.active===null?'':tabs[doc.active].key
      } catch (error) {
        try {
          if (publishing) {
            if (previousCorners) o.seriesCornerInfoMap.value=previousCorners
            o.tabs.value=before.tabs; o.series.value=before.series
            o.selected.value=before.selected; o.active.value=before.active
          }
        } finally {
          let restored=true
          for(const edit of attempted.reverse()) {
            try { edit.rollback() } catch { restored=false }
          }
          await Promise.allSettled(disposers.map(dispose=>Promise.resolve().then(dispose)))
          if(!restored) fail('workspace-measurement-rollback')
        }
        throw error
      }
    })
  }
  async function locate() {
    if(o.tabs.value.length) fail('workspace-tabs-open')
    await operation(async(signal,check)=>{
      const located=await o.locate(signal)
      check()
      if (!located) fail('workspace-cancelled')
    },false)
  }
  return {canSave,busy,save,restore,locate,cancel,scope:o.scope}
}
