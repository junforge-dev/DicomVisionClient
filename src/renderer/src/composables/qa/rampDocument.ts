import type {RampRequest,RampResponse,RampSourceResponse} from '@shared/generated/backendApi'

export type RampRecord=Omit<RampResponse,'sourceSlice'|'sourceFingerprint'> & {
  id:number; corners:RampRequest['pixelCorners']
}
export type RampPage={index:number; fingerprint:string; selected:number; entries:RampRecord[]}
export type RampDocument={format:'DicomVision.ramp';version:1;frames:RampPage[]}
export const MAX_RAMP_BYTES=4*1024*1024
const warnings=new Set(['low-signal','truncated','multiple-lobes','missing-crossing','poor-fit','negative-lobe'])
const finite=(v:unknown):v is number=>typeof v==='number' && Number.isFinite(v)
const integer=(v:number)=>Number.isSafeInteger(v) && v>=0 && v<=0x7fffffff
const series=(v:unknown,length:number)=>Array.isArray(v) && v.length===length && v.every(finite)
const method=(v:unknown)=>v==='gaussian' || v==='half_height'
const errors={
  format:['Invalid or unsupported wire-ramp results file.','结果文件无效或版本不受支持。'],
  size:['Wire-ramp results file exceeds 4 MiB.','结果文件超过 4 MiB。'],
  incomplete:['Incomplete or unidentified wire-ramp result.','结果尚未完成或缺少源图标识，无法保存。'],
  mismatch:['Saved results do not match this source frame.','结果与当前序列源图不匹配，未更改已有结果。'],
  changed:['The view or its results changed. Reopen the results file.','视图或结果已改变，请重新打开文件。']
} as const
export class RampFileError extends Error {
  constructor(readonly reason:keyof typeof errors) {super(errors[reason][0])}
  label(zh:boolean) {return errors[this.reason][zh?1:0]}
}
const formatError=()=>new RampFileError('format')
function requireValid(value:unknown):asserts value { if (!value) throw formatError() }

function validate(r:RampRecord) {
  const keys='id corners direction method requestedMethod spacingMm angleDegrees background profile fittedProfile pixelBounds sampleCount fwhmMm thicknessMm warnings algorithmVersion computedAt'.split(' ')
  requireValid(r && Object.keys(r).every(k=>keys.includes(k)))
  requireValid(r && integer(r.id) && r.id>0 && Array.isArray(r.corners) && r.corners.length===2 &&
    r.corners.every(p=>series(p,2)) && (r.direction==='x' || r.direction==='y') &&
    method(r.method) && method(r.requestedMethod) && finite(r.spacingMm) && r.spacingMm>0 &&
    finite(r.angleDegrees) && r.angleDegrees>0 && r.angleDegrees<90 && finite(r.background) &&
    r.algorithmVersion==='ramp-v1' && typeof r.computedAt==='string' && r.computedAt.length<=40 &&
    /^\d{4}-\d\d-\d\dT.*(?:Z|[+-]\d\d:\d\d)$/.test(r.computedAt) && Number.isFinite(Date.parse(r.computedAt)))
  const [[a,b],[c,d]]=r.corners, bounds=[Math.ceil(Math.min(a,c)),Math.ceil(Math.min(b,d)),
    Math.floor(Math.max(a,c)),Math.floor(Math.max(b,d))]
  requireValid(series(r.pixelBounds,4) && r.pixelBounds.every((v,i)=>integer(v) && v===bounds[i]))
  const width=bounds[2]-bounds[0]+1,height=bounds[3]-bounds[1]+1,n=r.direction==='x'?width:height
  requireValid(width>=1 && height>=1 && n>=8 && n<=65536 && r.sampleCount===width*height &&
    series(r.profile,n) && (r.method==='gaussian' ? r.requestedMethod==='gaussian' && series(r.fittedProfile,n) : r.fittedProfile===null) &&
    Array.isArray(r.warnings) && r.warnings.length<=warnings.size && r.warnings.every(w=>warnings.has(w)))
  requireValid(r.fwhmMm===null ? r.thicknessMm===null && r.warnings.includes('missing-crossing') :
    finite(r.fwhmMm) && r.fwhmMm>0 && finite(r.thicknessMm) && r.thicknessMm>0 &&
    Math.abs(r.thicknessMm-r.fwhmMm*Math.tan(r.angleDegrees*Math.PI/180))<=1e-10*Math.max(1,r.thicknessMm))
}

export function readRampDocument(text:string):RampDocument {
  requireValid(text.length<=MAX_RAMP_BYTES)
  let book:RampDocument
  try {book=JSON.parse(text)} catch {throw formatError()}
  requireValid(book?.format==='DicomVision.ramp' && book.version===1 && Array.isArray(book.frames) &&
    book.frames.length>0 && book.frames.length<=128)
  const ids=new Set<number>(), pages=new Set<number>()
  for (const page of book.frames) {
    requireValid(page && integer(page.index) && !pages.has(page.index) && typeof page.fingerprint==='string' &&
      /^[a-f0-9]{64}$/.test(page.fingerprint) && Array.isArray(page.entries) &&
      page.entries.length>0 && page.entries.length<=128)
    pages.add(page.index)
    for (const r of page.entries) {
      validate(r)
      requireValid(!ids.has(r.id))
      ids.add(r.id)
    }
    requireValid(page.entries.some(e=>e.id===page.selected))
  }
  return book
}

export function matchesRampSource(page:RampPage,source:RampSourceResponse) {
  return !!source.fingerprint && (source.fingerprint===page.fingerprint || source.legacyFingerprint===page.fingerprint)
    && source.sourceSlice.index===page.index && page.entries.every(r=>
    r.spacingMm===source.spacingXyMm[r.direction==='x'?0:1] && r.corners.every(([x,y])=>
      x>=-.5 && x<=source.width-.5 && y>=-.5 && y<=source.height-.5))
}
