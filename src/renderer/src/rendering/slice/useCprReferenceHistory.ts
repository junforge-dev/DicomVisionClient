import {computed,onScopeDispose,shallowReactive,watch} from 'vue'
import {api} from '../../services/api'
import type {CprHistoricalReferenceRequest} from '@shared/generated/backendApi'
import {decodeHttpSlice,type CprPatientPlane,type SliceFrame,type SliceHeader} from './protocol'
import {measurementSeriesKey,measurementFrameKey,readMeasurementRecords} from './measurementStorage'

type Role='source'|'secondary'
function forRole(h:SliceHeader,role:Role):SliceHeader{
  return {...h,metadata:{...h.metadata,viewType:'CPR:'+role}}
}

export function useCprReferenceHistory(role:Role,live:()=>SliceFrame|undefined, revision:()=>number){
  const state=shallowReactive({key:'',frame:undefined as SliceFrame|undefined,error:''})
  function readCatalog(h?:SliceHeader){
    const scope=h && measurementSeriesKey(forRole(h,role))
    const entries=new Map<string,CprPatientPlane>()
    if(!scope)return {entries,error:false}
    try{
      for(const r of readMeasurementRecords(scope) as {frameKey?:string;referencePose?:CprPatientPlane}[]){
        if(!r.referencePose || !r.frameKey)continue
        const p=r.referencePose
        if(!Array.isArray(p.center) || p.center.length!==3 || !p.center.every(Number.isFinite))throw new Error()
        entries.set(r.frameKey,p)
      }
      return {entries,error:false}
    }catch{return {entries:new Map<string,CprPatientPlane>(),error:true}}
  }
  const catalog=computed(()=>{revision();return readCatalog(live()?.header)})
  let generation=0
  let restoredScope:string|null=null
  function clear(){
    generation++;restoredScope=null;Object.assign(state,{key:'',frame:undefined,error:''})
  }
  watch(live,f=>{
    // Opening a workspace can confirm the new live reference after its independent history.
    if(!restoredScope || f && measurementSeriesKey(forRole(f.header,role))!==restoredScope)clear()
  },{flush:'sync'})
  onScopeDispose(clear)
  async function sample(h:SliceHeader,key:string,gen:number,pose=readCatalog(h).entries.get(key)){
    if(!pose || !h.geometry.frameOfReferenceUid)return
    const requestId='cpr-history:'+role+':'+gen
    const response=await api.post<ArrayBuffer>('/view/cpr/reference/history',{
      viewId:h.viewId,dataVersion:h.dataVersion,requestId,generation:gen,pose,
      frameOfReferenceUid:h.geometry.frameOfReferenceUid,pixelFingerprint:JSON.parse(key)[0]
    } satisfies CprHistoricalReferenceRequest,{responseType:'arraybuffer'})
    const f=decodeHttpSlice(response.data), historical=forRole(f.header,role)
    if(historical.viewId!==h.viewId || historical.requestId!==requestId || historical.generation!==gen ||
      measurementSeriesKey(historical)!==measurementSeriesKey(forRole(h,role)) || measurementFrameKey(historical)!==key)
      throw new Error('Historical CPR reference pixels or geometry do not match')
    return f
  }
  function present(key:string,f:SliceFrame){
    clear()
    restoredScope=measurementSeriesKey(forRole(f.header,role))
    Object.assign(state,{key,frame:f})
  }
  async function inspect(key:string){
    clear()
    const h=live()?.header,gen=generation
    if(!key || !h)return
    state.key=key
    try{
      const f=await sample(h,key,gen)
      if(!f)throw new Error()
      if(gen===generation)state.frame=f
    }catch{if(gen===generation){clear();state.error='mismatch'}}
  }
  return {state,catalog,inspect,clear,sample,present}
}
