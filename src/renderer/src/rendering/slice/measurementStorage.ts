import type { SliceHeader } from './protocol'
import type { MeasuredSection } from './cprSectionHistory'

const PREFIX = 'dicomVision.numericMeasurements.v1:'

// Source identities, not server view IDs or upload paths, survive reopening.
export function measurementSeriesKey(header: SliceHeader): string | null {
  const meta = header.metadata
  if (!meta.studyInstanceUid || !meta.seriesInstanceUid) return null
  const identity = [meta.studyInstanceUid, meta.seriesInstanceUid,
    header.geometry.frameOfReferenceUid, meta.viewType ?? 'Stack']
  if(meta.viewType?.startsWith('CPR:')) identity.push(header.dataVersion)
  if (meta.fusionInfo) {
    if (!meta.fusionSourceUids?.ct || !meta.fusionSourceUids.pet) return null
    identity.push(meta.fusionSourceUids.ct, meta.fusionSourceUids.pet)
  }
  return PREFIX + JSON.stringify(identity)
}

export function measurementFrameKey(header: SliceHeader): string {
  if (!measurementSeriesKey(header)) return header.frameId
  const m = header.geometry.pixelToPatient
  if(header.metadata.viewType?.startsWith('CPR:') && m){
    const c=header.metadata.cpr,g=header.geometry
    return JSON.stringify([header.metadata.cprPixelFingerprint,header.metadata.viewType,
      c?.pathId,c?.pathRevision,c?.sectionColumn,c?.sectionColumn!=null?c.distanceMm:null,
      g.width,g.height,m.flat().map(v=>Math.round(v*1e7)),header.layers.map(l=>[l.key,l.unit])])
  }
  if (header.metadata.fusionInfo?.paneRole === 'fusion-overlay-ax' && m && header.geometry.patientToPixel && header.geometry.frameOfReferenceUid) {
    // Registration can expand the sampling grid in-plane without changing the CT plane.
    const normal = [m[0][2], m[1][2], m[2][2]]
    const distance = normal.reduce((sum, n, axis) => sum + n * m[axis][3], 0)
    return JSON.stringify(['ct-plane', ...normal.concat(distance).map(n => Math.round(n * 1e6))])
  }
  return JSON.stringify([header.metadata.sourceSopInstanceUid ?? null,
    header.metadata.sourceFrameNumber ?? null, header.geometry,
    header.metadata.mprMipConfig, header.layers.map(layer => [layer.key, layer.channels])])
}

export function readMeasurementRecords(key: string): unknown[] {
  return parseMeasurementRecords(localStorage.getItem(key))
}

export function parseMeasurementRecords(raw: string | null): unknown[] {
  if (raw === null) return []
  const document = JSON.parse(raw)
  if (document.version !== 1 || !Array.isArray(document.records)) throw new Error('Invalid measurement storage')
  return document.records
}

export function readMeasuredSections(key:string):MeasuredSection[] {
  const raw=localStorage.getItem(key)
  if(!raw) return []
  const doc=JSON.parse(raw)
  if(doc.version!==1 || !Array.isArray(doc.records)) throw new Error('Invalid measurement storage')
  const keys=new Set(doc.records.map((r:{frameKey?:string})=>r.frameKey))
  return (doc.sections??[]).filter((s:MeasuredSection)=>s && keys.has(s.key) && Number.isFinite(s.distance) && s.sample)
}

export function writeMeasurementRecords(key: string, records: {frameKey?:string}[], capture?:MeasuredSection, section=false): string | null {
  if(!records.length) {localStorage.removeItem(key);return null}
  let sections:MeasuredSection[]|undefined
  if(section){
    const keys=new Set(records.map(r=>r.frameKey))
    sections=readMeasuredSections(key).filter(s=>keys.has(s.key) && s.key!==capture?.key)
    if(capture && keys.has(capture.key)) sections.push(capture)
  }
  const raw = JSON.stringify({version:1,records,sections})
  localStorage.setItem(key, raw)
  return raw
}
