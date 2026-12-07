import type { InjectionKey, Ref } from 'vue'
import type { QaNamedAirPlacementPayload, QaStackSliceIdentity } from '@shared/generated/backendApi'
import type { QaWaterAnalysis, QaWaterMetrics } from '../../types/viewer'

export function airRows(metrics?: QaWaterMetrics) {
  return metrics?.airRois ?? (metrics?.air ? [{id:'air', ...metrics.air}] : [])
}

export function airLayout(analysis: QaWaterAnalysis): QaNamedAirPlacementPayload[] {
  const rows = airRows(analysis.metrics)
  return analysis.rois.filter(r => r.kind === 'air').map(r => {
    const row = rows.find(item => item.id === r.id)
    if (!r.sourceCenter || !row) throw new Error('Incomplete air layout')
    return {id:r.id, center:[...r.sourceCenter], diameterMm:row.diameterMm}
  })
}

export interface AirEdit {
  fingerprint?: string
  sourceSlice: QaStackSliceIdentity
  placements: QaNamedAirPlacementPayload[]
}

export function nextAirId(circles: AirEdit['placements']) {
  return circles.length ? 'air-'+(1+Math.max(...circles.map(r => Number(r.id.slice(4)) || 1))) : 'air'
}

export function copyAirCircle(source: QaNamedAirPlacementPayload, circles: AirEdit['placements'],
  [sx,sy]: readonly [number,number], [w,h]: readonly [number,number]): QaNamedAirPlacementPayload {
  const radius = source.diameterMm/2
  let center: [number,number] = [...source.center]
  for (const angle of [45,135,225,315,0,90,180,270]) {
    const rad = angle*Math.PI/180
    const x = source.center[0]+2.2*radius*Math.cos(rad)/sx, y = source.center[1]+2.2*radius*Math.sin(rad)/sy
    if (x*sx >= radius && (w-1-x)*sx >= radius && y*sy >= radius && (h-1-y)*sy >= radius &&
        circles.every(r => Math.hypot((x-r.center[0])*sx,(y-r.center[1])*sy) >= radius+r.diameterMm/2)) {
      center = [x,y]
      break
    }
  }
  return {id:nextAirId(circles),center,diameterMm:source.diameterMm}
}

export interface AirPlacementControls {
  available: Readonly<Ref<boolean>>
  armed: Ref<boolean>
  busy: Ref<boolean>
  dragging: Ref<boolean>
  diameter: Ref<number>
  error: Ref<string>
  canUndo: Readonly<Ref<boolean>>
  canRedo: Readonly<Ref<boolean>>
  undo: () => Promise<void>
  redo: () => Promise<void>
  begin: () => void
  add: () => void
  copy: () => Promise<void>
  remove: () => Promise<void>
  selectedId: Ref<string>
  canSave: Readonly<Ref<boolean>>
  canForget: Readonly<Ref<boolean>>
  snapshotState: Readonly<Ref<'none'|'saved'|'modified'|'invalid'|'unavailable'>>
  save: () => void
  forget: () => void
  cancel: () => void
  place: (source: string, center: readonly [number, number], dragDiameter?: number, roiId?: string) => Promise<void>
}

export const AIR_PLACEMENT: InjectionKey<AirPlacementControls> = Symbol('qa-air-placement')
