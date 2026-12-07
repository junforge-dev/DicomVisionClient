import type { QaWaterGeometryPayload } from '@shared/generated/backendApi'
import type { WaterCircle } from './waterCircle'
import type { QaWaterAnalysis } from '../../types/viewer'

export interface WaterSnapshot {
  geometry: QaWaterGeometryPayload | null
  placements: WaterCircle[]
  selected: string
}
type Saved = {state:'ready'; layout:WaterSnapshot} | {state:'absent'|'invalid'|'unavailable'}
const ids = new Set(['center','left','right','top','bottom','noise'])
const diameter = (n:unknown) => typeof n === 'number' && Number.isFinite(n) && n >= 2

export function waterSnapshotKey(fp:string) {
  if (!/^[a-f0-9]{64}$/.test(fp)) throw new Error('Invalid source fingerprint')
  return 'dicomvision:qa-water:v1:'+fp
}

export function waterSnapshot(geometry:QaWaterGeometryPayload | undefined, placements:WaterCircle[], selected:string):WaterSnapshot {
  return {
    geometry:geometry ? {waterDiameterMm:geometry.waterDiameterMm ?? null,noiseDiameterMm:geometry.noiseDiameterMm ?? null,
      edgeClearanceMm:geometry.edgeClearanceMm ?? 10} : null,
    placements:placements.map(({id,center,diameterMm})=>({id,center:[...center] as [number,number],diameterMm})).sort((a,b)=>a.id.localeCompare(b.id)),
    selected
  }
}

export function captureWaterSnapshot(analysis:QaWaterAnalysis, geometry:QaWaterGeometryPayload | undefined,
  previous:WaterCircle[], selected:string):WaterSnapshot | null {
  if (analysis.status !== 'ready' || !analysis.sample?.sourceSlice) return null
  const circles = new Map(previous.map(p => [p.id,p]))
  for (const r of analysis.rois) {
    if (r.kind === 'air') continue
    if (!ids.has(r.id) || !r.sourceCenter || !r.sourceRadii) return null
    const diameterMm = 2*r.sourceRadii[0]*analysis.sample.spacingXY[0]
    if (!diameter(diameterMm) || Math.abs(2*r.sourceRadii[1]*analysis.sample.spacingXY[1]-diameterMm)>1e-6) return null
    const id = r.id as WaterCircle['id'], old = circles.get(id)
    if (!old || !old.center.every((v,i)=>v === r.sourceCenter![i]) || Math.abs(old.diameterMm-diameterMm)>1e-6) {
      circles.set(id,{id,center:[...r.sourceCenter],diameterMm})
    }
  }
  const placements = [...circles.values()]
  return placements.length ? waterSnapshot(geometry,placements,placements.some(p=>p.id === selected) ? selected : '') : null
}
function parse(raw:string,fp:string):Saved {
  if (raw.length > 8192) return {state:'invalid'}
  const d = JSON.parse(raw), g = d?.geometry
  if (d?.version !== 1 || d.fingerprint !== fp || !(d.selected === '' || ids.has(d.selected)) ||
    !(g === null || (g && (g.waterDiameterMm === null || diameter(g.waterDiameterMm)) &&
    (g.noiseDiameterMm === null || diameter(g.noiseDiameterMm)) && Number.isFinite(g.edgeClearanceMm) && g.edgeClearanceMm >= 0 && g.edgeClearanceMm <= 100)) ||
    !Array.isArray(d.placements) || !d.placements.length || d.placements.length > ids.size) return {state:'invalid'}
  const seen = new Set<string>()
  for (const p of d.placements) {
    if (!ids.has(p?.id) || seen.has(p.id) || !diameter(p.diameterMm) || !Array.isArray(p.center) ||
      p.center.length !== 2 || !p.center.every((n:unknown)=>typeof n === 'number' && Number.isFinite(n) && n >= 0)) return {state:'invalid'}
    seen.add(p.id)
  }
  if (d.selected && !seen.has(d.selected)) return {state:'invalid'}
  return {state:'ready', layout:waterSnapshot(g,d.placements,d.selected)}
}
export function readWaterSnapshot(fp:string):Saved {
  let raw:string|null
  try { raw = localStorage.getItem(waterSnapshotKey(fp)) } catch { return {state:'unavailable'} }
  if (raw === null) return {state:'absent'}
  try { return parse(raw,fp) } catch { return {state:'invalid'} }
}
export function writeWaterSnapshot(fp:string,layout:WaterSnapshot) {
  const raw = JSON.stringify({version:1,fingerprint:fp,...waterSnapshot(layout.geometry ?? undefined,layout.placements,layout.selected)})
  if (parse(raw,fp).state !== 'ready') throw new Error('Invalid water layout')
  localStorage.setItem(waterSnapshotKey(fp),raw)
}
export function forgetWaterSnapshot(fp:string) { localStorage.removeItem(waterSnapshotKey(fp)) }
