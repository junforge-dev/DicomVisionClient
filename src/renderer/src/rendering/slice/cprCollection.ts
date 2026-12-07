import type { CprDraft } from './cpr'
import type { Point3 } from './protocol'
import { arcLength } from './cprInterval'
import { encodePath, readPath, type CprSourceIdentity } from './cprDocument'

export const MAX_PATHS = 64
export const MAX_COLLECTION_BYTES = 32 * 1024 * 1024
export interface NamedDraft { name: string; draft: CprDraft }
export interface SecondaryReference { plane:keyof NonNullable<CprDraft['referenceCenters']>; center:Point3 }
export interface CprLayout { results:boolean; ratio:number; focus?:'strip'|'section' }
export const defaultCprLayout:Readonly<CprLayout>={results:false,ratio:2/3}
export type HistorySelection=Partial<Record<'source'|'secondary'|'section',string>>
export interface PathEditState extends CprDraft { name:string; others:NamedDraft[]; order:string[]; crossWidthMm?:number; secondary?:SecondaryReference; layout?:CprLayout }
export type PathEdit={before:PathEditState;after:PathEditState}
export interface WorkspaceDraft extends PathEditState {
  history?:HistorySelection
  // In-memory only; imported files start their own editing history.
  edits?:{undo:PathEdit[];redo:PathEdit[];revisions:[string,number][]}
}
type SavedPath = ReturnType<typeof readPath> & {name:string}

function nameOf(value:unknown):string {
  if(typeof value!=='string' || !value.trim() || value.length>256) throw new Error('Invalid CPR path name')
  return value.trim()
}
export function savedColumn(path:SavedPath):number {
  const length=arcLength(path.points)
  return Math.min(Math.ceil(length/path.stepMm), Math.round(path.distanceMm/length*Math.ceil(length/path.stepMm)))
}
function checkedWidth(value:unknown):number {
  if(typeof value!=='number' || !Number.isFinite(value) || value<=0 || value>500) throw new Error('Invalid CPR cross-section width')
  return value
}

function checkedReference(value:unknown):SecondaryReference {
  const s=value as SecondaryReference|undefined
  if(!s || !['mpr-ax','mpr-cor','mpr-sag'].includes(s.plane) || !Array.isArray(s.center) ||
      s.center.length!==3 || !s.center.every(Number.isFinite)) throw new Error('Invalid CPR second reference')
  return {plane:s.plane,center:s.center}
}
function checkedLayout(value:unknown):CprLayout {
  if(value===undefined) return {...defaultCprLayout}
  const layout=value as CprLayout|null
  if(!layout || typeof layout.results!=='boolean' || !Number.isFinite(layout.ratio) ||
      layout.ratio<.05 || layout.ratio>.95) throw new Error('Invalid CPR result layout')
  if(layout.focus!==undefined && (!layout.results || !['strip','section'].includes(layout.focus))) throw new Error('Invalid CPR result focus')
  return {results:layout.results,ratio:layout.ratio,...(layout.focus?{focus:layout.focus}:{})}
}
function checkedHistory(value:unknown):HistorySelection {
  if(!value || typeof value!=='object' || Array.isArray(value) || !Object.keys(value).length)throw new Error('Invalid CPR history selection')
  const history:HistorySelection={}
  for(const [role,key] of Object.entries(value)){
    if(!['source','secondary','section'].includes(role) || typeof key!=='string' || key.length>4096)throw new Error('Invalid CPR history key')
    const fields=JSON.parse(key)
    if(!Array.isArray(fields) || fields.length!==10 || !/^[0-9a-f]{64}$/.test(fields[0]) || fields[1]!=='CPR:'+role)throw new Error('Invalid CPR history role or fingerprint')
    history[role as keyof HistorySelection]=key
  }
  return history
}
export function readCollection(text:string, source:CprSourceIdentity):{selected:string; paths:SavedPath[]; crossWidthMm:number; secondary?:SecondaryReference; layout:CprLayout; history?:HistorySelection} {
  if(text.length>MAX_COLLECTION_BYTES) throw new Error('CPR collection exceeds size limit')
  const doc=JSON.parse(text)
  if(doc?.history!==undefined && doc.version!==6)throw new Error('CPR history requires a version 6 collection')
  if(doc?.format==='DicomVision-CPR' && (doc.version===1 || doc.version===3 && !('paths' in doc))) {
    const p=readPath(text,source)
    return {selected:p.pathId,paths:[{...p,name:doc.name===undefined?'':nameOf(doc.name)}],crossWidthMm:p.widthMm,layout:{...defaultCprLayout}}
  }
  if(![2,3,4,5,6].includes(doc?.version) || doc.format!=='DicomVision-CPR' || !Array.isArray(doc.paths) ||
    !doc.paths.length || doc.paths.length>MAX_PATHS) throw new Error('Invalid CPR collection')
  const paths:SavedPath[]=doc.paths.map((p:SavedPath)=>({
    ...readPath(JSON.stringify({...p,format:doc.format,version:doc.version>=3?3:1,source:doc.source}),source),name:nameOf(p.name)
  }))
  const ids=new Set(paths.map(p=>p.pathId))
  if(ids.size!==paths.length || !ids.has(doc.selected)) throw new Error('Invalid CPR path selection')
  const selected=paths.find(p=>p.pathId===doc.selected)!
  return {selected:doc.selected,paths,crossWidthMm:doc.version>=4?checkedWidth(doc.crossWidthMm):selected.widthMm,
    secondary:doc.version===5 || doc.version===6 && doc.secondary!==undefined?checkedReference(doc.secondary):undefined,
    layout:checkedLayout(doc.version>=5?doc.layout:undefined),history:doc.version===6?checkedHistory(doc.history):undefined}
}

export function encodeCollection(source:CprSourceIdentity, items:NamedDraft[], selected:string,crossWidthMm?:number,secondary?:SecondaryReference,layout?:CprLayout,history?:HistorySelection):string {
  const ids=new Set(items.map(item=>item.draft.query.pathId))
  if(!items.length || items.length>MAX_PATHS || ids.size!==items.length || !ids.has(selected)) {
    throw new Error('Invalid CPR path selection')
  }
  const paths=items.map(({name,draft})=>{
    const length=arcLength(draft.query.points), intervals=Math.ceil(length/(draft.query.stepMm ?? .5))
    const distance=intervals>0 ? Math.min(intervals,draft.column)*length/intervals : 0
    const {format,version,source:identity,...fields}=readPath(encodePath(source,draft,distance),source)
    return {...fields,name:nameOf(name)}
  })
  const version=paths.some(p=>p.stepMm!==.5 || p.angleRadians!==0) ? 3 : paths.length===1 ? 1 : 2
  if(crossWidthMm!==undefined) checkedWidth(crossWidthMm)
  const independent=crossWidthMm!==undefined && paths.some(p=>p.widthMm!==crossWidthMm)
  const doc=secondary || history ? {format:'DicomVision-CPR',version:history?6:5,source,selected,paths,secondary:secondary && checkedReference(secondary),history:history && checkedHistory(history),layout:layout && checkedLayout(layout),
    crossWidthMm:crossWidthMm??paths.find(p=>p.pathId===selected)!.widthMm} :
    independent ? {format:'DicomVision-CPR',version:4,source,selected,paths,crossWidthMm} :
    paths.length===1 ? {format:'DicomVision-CPR',version,source,...paths[0]} :
    {format:'DicomVision-CPR',version,source,selected,paths}
  const text=JSON.stringify(doc)
  if (new TextEncoder().encode(text).length>MAX_COLLECTION_BYTES) throw new Error('CPR collection exceeds size limit')
  return text
}
