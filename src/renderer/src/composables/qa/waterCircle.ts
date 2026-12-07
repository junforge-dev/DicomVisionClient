import type { InjectionKey } from 'vue'
import type { QaStackSliceIdentity, QaWaterCirclePlacementPayload } from '@shared/generated/backendApi'
import type { AirPlacementControls } from './airPlacement'
import type { QaWaterMetricKey } from '../../types/viewer'

export type WaterCircle = QaWaterCirclePlacementPayload
export type WaterEdit = { sourceSlice: QaStackSliceIdentity; waterPlacements: WaterCircle[] }
export const WATER_CIRCLE: InjectionKey<Pick<AirPlacementControls,
  'available' | 'dragging' | 'busy' | 'selectedId' | 'diameter' | 'place' | 'error' |
  'undo' | 'redo' | 'canUndo' | 'canRedo' | 'save' | 'forget' | 'canSave' | 'canForget' | 'snapshotState'>> = Symbol('qa-water-circle')

export function activeWaterCircle(id: string, metrics: QaWaterMetricKey[]) {
  return id === 'noise' ? metrics.includes('noise') : metrics.includes('uniformity') ||
    (id === 'center' && metrics.includes('accuracy'))
}
