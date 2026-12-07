import type { QaNamedAirPlacementPayload } from '@shared/generated/backendApi'

type Layout = QaNamedAirPlacementPayload[]
type Snapshot = { state:'ready'; placements:Layout; selected:string } | { state:'absent'|'invalid'|'unavailable' }

export function airSnapshotKey(fp:string) {
  if (!/^[a-f0-9]{64}$/.test(fp)) throw new Error('Invalid source fingerprint')
  return 'dicomvision:qa-air:v1:'+fp
}

function parse(raw:string, fingerprint:string): Snapshot {
  if (raw.length > 16384) return {state:'invalid'}
  const doc = JSON.parse(raw)
  if (doc?.version !== 1 || doc.fingerprint !== fingerprint || !Array.isArray(doc.placements) ||
      doc.placements.length > 32 || typeof doc.selected !== 'string') return {state:'invalid'}
  const ids = new Set<string>(), placements:Layout = []
  for (const p of doc.placements) {
    if (!p || typeof p.id !== 'string' || !/^air(?:-(?:[2-9]|[1-9][0-9]{1,8}))?$/.test(p.id) || ids.has(p.id) ||
        !Number.isFinite(p.diameterMm) || p.diameterMm < 2 || !Array.isArray(p.center) ||
        p.center.length !== 2 || !p.center.every(Number.isFinite)) return {state:'invalid'}
    ids.add(p.id)
    placements.push({id:p.id,center:[p.center[0],p.center[1]],diameterMm:p.diameterMm})
  }
  if (ids.size ? !ids.has(doc.selected) : doc.selected !== '') return {state:'invalid'}
  return {state:'ready',placements,selected:doc.selected}
}

export function readAirSnapshot(fp:string): Snapshot {
  let raw:string|null
  try { raw = localStorage.getItem(airSnapshotKey(fp)) } catch { return {state:'unavailable'} }
  if (raw === null) return {state:'absent'}
  try { return parse(raw,fp) } catch { return {state:'invalid'} }
}

export function writeAirSnapshot(fp:string, placements:Layout, selected:string) {
  const raw = JSON.stringify({version:1,fingerprint:fp,selected,placements:placements.map(({id,center,diameterMm})=>({id,center,diameterMm}))})
  if (parse(raw,fp).state !== 'ready') throw new Error('Invalid air layout')
  localStorage.setItem(airSnapshotKey(fp),raw)
}

export function forgetAirSnapshot(fp:string) { localStorage.removeItem(airSnapshotKey(fp)) }
