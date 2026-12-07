import type { Point3 } from './protocol'
import type { CprDraft } from './cpr'
import { clampInterval, type CprInterval } from './cprInterval'

export const MAX_CPR_FILE_BYTES = 1024 * 1024
export interface CprSourceIdentity {
  seriesUid: string
  frameOfReferenceUid: string | null
  fingerprint: string
}
interface PathDocument {
  format: 'DicomVision-CPR'
  version: 1 | 3
  source: CprSourceIdentity
  pathId: string
  pathRevision: number
  points: readonly Point3[]
  plane: string
  referenceCenters?: CprDraft['referenceCenters']
  distanceMm: number
  intervalMm?: CprInterval
  widthMm: number
  stepMm: number
  angleRadians: number
  thicknessMm: number
  projection: 'thin' | 'mean' | 'mip'
}

export function encodePath(source: CprSourceIdentity, draft: CprDraft, distanceMm: number): string {
  const {pathId, pathRevision, points, widthMm=40, thicknessMm=0, projection='thin'} = draft.query
  const {stepMm=.5, angleRadians=0}=draft.query
  return JSON.stringify({format:'DicomVision-CPR', version:stepMm===.5 && angleRadians===0 ? 1 : 3, source, pathId, pathRevision, points,
    plane:draft.plane, referenceCenters:draft.referenceCenters, intervalMm:draft.intervalMm,
    distanceMm, widthMm, thicknessMm, projection, stepMm, angleRadians} satisfies PathDocument)
}

export function readPath(text: string, source: CprSourceIdentity): PathDocument {
  if (text.length > MAX_CPR_FILE_BYTES) throw new Error('CPR file exceeds size limit')
  const d = JSON.parse(text)
  if (d?.format !== 'DicomVision-CPR' || ![1,3].includes(d.version)) throw new Error('Unsupported CPR file')
  if (d.version===1) {
    if (d.stepMm!==undefined && d.stepMm!==.5 || d.angleRadians!==undefined && d.angleRadians!==0) throw new Error('Invalid legacy CPR grid')
    d.stepMm=.5; d.angleRadians=0
  }
  if(!Number.isFinite(d.stepMm) || d.stepMm<.05 || d.stepMm>10 ||
     !Number.isFinite(d.angleRadians) || Math.abs(d.angleRadians)>2*Math.PI) throw new Error('Invalid CPR sampling grid')
  if (!source.seriesUid || !/^[0-9a-f]{64}$/.test(source.fingerprint) || d.source?.seriesUid !== source.seriesUid ||
      d.source.frameOfReferenceUid !== source.frameOfReferenceUid || d.source.fingerprint !== source.fingerprint) {
    throw new Error('CPR source mismatch')
  }
  if (typeof d.pathId !== 'string' || !d.pathId.trim() || d.pathId.length>128 ||
      !Number.isSafeInteger(d.pathRevision) || d.pathRevision<1 || d.pathRevision>=Number.MAX_SAFE_INTEGER ||
      !['mpr-cor','mpr-ax','mpr-sag'].includes(d.plane) || !['thin','mean','mip'].includes(d.projection) ||
      !Number.isFinite(d.widthMm) || d.widthMm<=0 || d.widthMm>500 ||
      !Number.isFinite(d.thicknessMm) || d.thicknessMm<0 || d.thicknessMm>100 ||
      !Number.isFinite(d.distanceMm) || d.distanceMm<0 || !Array.isArray(d.points) ||
      d.points.length<2 || d.points.length>4096 || !d.points.every((p:unknown) =>
        Array.isArray(p) && p.length===3 && p.every(Number.isFinite))) throw new Error('Invalid CPR settings or points')
  let total=0, previous: number[] | undefined
  if (d.referenceCenters !== undefined && (!d.referenceCenters || typeof d.referenceCenters !== 'object' ||
      Array.isArray(d.referenceCenters) || Object.entries(d.referenceCenters).some(([k,p]) =>
        !['mpr-ax','mpr-cor','mpr-sag'].includes(k) || !Array.isArray(p) || p.length!==3 || !p.every(Number.isFinite)))) {
    throw new Error('Invalid CPR reference centers')
  }
  for(let i=1;i<d.points.length;i++) {
    const delta=(d.points[i] as Point3).map((value,j)=>value-d.points[i-1][j])
    const length=Math.hypot(...delta)
    if(length<1e-4 || !Number.isFinite(length)) throw new Error('Invalid CPR path segment')
    const direction=delta.map(v=>v/length)
    if(previous && previous.reduce((sum,v,j)=>sum+v*direction[j],0)<=-1+1e-6) throw new Error('CPR path reverses')
    total+=length
    previous=direction
  }
  if(total<.1 || total>Math.min(10000,4096*d.stepMm) || d.distanceMm>total+1e-6) throw new Error('CPR distance outside path')
  if(d.intervalMm !== undefined) {
    const r=d.intervalMm
    if(!Array.isArray(r) || r.length!==2 || !r.every(Number.isFinite) ||
        r[0]<0 || r[0]>r[1] || r[1]>total+1e-8) throw new Error('Invalid CPR interval')
    d.intervalMm=clampInterval([r[0],r[1]],total)
  }
  return d
}
