import type { CprQuery } from './cpr'
import type { SliceHeader } from './protocol'
import { measurementFrameKey } from './measurementStorage'

type SectionSample = Omit<CprQuery, 'viewId'|'dataVersion'> & {sectionColumn:number}
export interface MeasuredSection {key:string; sample:SectionSample; distance:number}
// The measurement adapter replaces viewId and metadata but retains the confirmed geometry.
const samples = new WeakMap<SliceHeader['geometry'], SectionSample>()

export function rememberSection(query:CprQuery, h:SliceHeader) {
  if(query.sectionColumn==null || !h.metadata.cprPixelFingerprint) return
  const {viewId:_view,dataVersion:_version,...settings}=query
  samples.set(h.geometry,{...settings,sectionColumn:query.sectionColumn,
    points:query.points.map(([x,y,z])=>[x,y,z])})
}

export function measuredSection(h:SliceHeader):MeasuredSection|undefined {
  const sample=samples.get(h.geometry), c=h.metadata.cpr
  if(h.metadata.viewType!=='CPR:section' || !sample || c?.sectionColumn==null) return
  return {key:measurementFrameKey(h),sample,distance:c.distanceMm}
}

export function historyRequest(entry:MeasuredSection,h:SliceHeader):CprQuery {
  const {pathId,pathRevision,points,sectionColumn,widthMm,angleRadians,stepMm,projection,thicknessMm}=entry.sample
  if(typeof pathId!=='string' || !pathId || pathId.length>128 || !Number.isSafeInteger(pathRevision) || pathRevision<1 ||
    !Number.isSafeInteger(sectionColumn) || sectionColumn<0 || sectionColumn>4096 ||
    !Array.isArray(points) || points.length<2 || points.length>4096 ||
    !points.every(p=>Array.isArray(p) && p.length===3 && p.every(Number.isFinite)) ||
    [widthMm,angleRadians,stepMm,thicknessMm].some(v=>v!==undefined && !Number.isFinite(v)) ||
    projection!==undefined && !['thin','mean','mip'].includes(projection)) throw new Error('Invalid historical CPR sampling parameters')
  return {viewId:h.viewId,dataVersion:h.dataVersion,pathId,pathRevision,points,sectionColumn,widthMm,angleRadians,stepMm,projection,thicknessMm}
}

export function sectionHeader(h:SliceHeader):SliceHeader {
  return {...h,metadata:{...h.metadata,viewType:'CPR:section'}}
}
