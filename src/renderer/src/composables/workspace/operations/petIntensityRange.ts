import { getPresentedFrameIdentity, getPresentedMprDataVersion, repaintVolumeBinding } from '../../../rendering/presentedExportFrame'
import { MPR_VIEWPORT_KEYS } from '../views/fourDPhaseState'
import type { PetInfo, ViewerTabItem } from '../../../types/viewer'

export const PET_MINIMUM_SPAN = 1e-6

export function petNumber(text: string): number | undefined {
  const normalized = text.trim().replace(/^−/, '-').replace(',', '.')
  if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(normalized)) return
  const n = Number(normalized)
  return Number.isFinite(n) ? n : undefined
}

export function validPetInterval(low: number, high: number): boolean {
  return Number.isFinite(high - low) && high - low >= PET_MINIMUM_SPAN && Number.isFinite(high + low)
}

export function petIntensityText(value: number | null | undefined) {
  if (value == null || !Number.isFinite(value)) return ''
  // Avoid presenting the IEEE residue from reconstructing a bound as centre ± width/2.
  return String(Number(value.toPrecision(14)))
}

export function petRangeRequest(text: string) {
  const [first, last, ...extra] = text.replace(/^petWindow:/, '').split(':')
  const low = petNumber(first ?? ''), high = petNumber(last ?? '')
  if (extra.length || low == null || high == null || !validPetInterval(low, high)) return
  return { petWindowMin: low, petWindowMax: high }
}

export function petAutoRange(info: PetInfo) {
  const option = info.unitOptions?.find(item => item.unit === info.petUnit && item.available)
  const low = option?.autoWindowMin ?? info.autoWindowMin
  const high = option?.autoWindowMax ?? info.autoWindowMax
  if (low == null || high == null || !Number.isFinite(high - low) || !(high > low)) return
  return {
    petWindowMin: low,
    petWindowMax: high,
    ...(option?.controlWindowMax != null && option.controlWindowMax > 0
      ? { petControlWindowMax: Math.max(option.controlWindowMax, high) }
      : {})
  }
}

export function petWindowGuard(tab: ViewerTabItem, key: string, viewId: string) {
  if ((tab.viewType !== 'MPR' && tab.viewType !== 'PET') || !tab.petInfo?.supportsPetWindowCheck) return
  const expectedPetUnit = tab.petInfo.petUnit
  const shown = getPresentedFrameIdentity(viewId, key)
  if (tab.petFrameVersion === null || tab.pendingMprPetUnit || !expectedPetUnit || !shown?.dataVersion ||
      (tab.petFrameVersion && shown.dataVersion !== tab.petFrameVersion) ||
      (tab.viewType === 'MPR' && shown.dataVersion !== getPresentedMprDataVersion(tab.viewportViewIds))) return null
  return { expectedPetUnit, expectedDataVersion: shown.dataVersion }
}

// Use the same painted view for both enabling the control and issuing the command.
// A mobile viewer may have only one of the three planes mounted.
export function petWindowTarget(tab: ViewerTabItem, preferred?: string | null) {
  const candidates = tab.viewType === 'MPR' ? MPR_VIEWPORT_KEYS.map(key => ({ key, id: tab.viewportViewIds?.[key] })) :
    [{ key: 'single', id: tab.viewId }]
  const visible = candidates.filter(({ key, id }) => id && getPresentedFrameIdentity(id, key))
  const target = visible.find(({ key }) => key === preferred) ?? visible[0]
  if (!target?.id) return
  const guard = petWindowGuard(tab, target.key, target.id)
  if (guard) return { viewId: target.id, views: visible.map(({ id }) => id!), guard }
}

export type PetRangePresentation = 'ready' | 'refreshing' | 'blocked'

export function petRangePresentation(tab: ViewerTabItem | null): PetRangePresentation {
  if (!tab || !tab.petInfo?.supportsPetWindowCheck || tab.pendingMprPetUnit || !tab.petInfo.petUnit ||
      (tab.viewType !== 'PET' && tab.viewType !== 'MPR')) return 'blocked'
  if (petWindowTarget(tab)) return 'ready'
  const ids = tab.viewType === 'MPR' ? tab.viewportViewIds : { single: tab.viewId }
  return tab.petFrameVersion && ids && repaintVolumeBinding(ids) === tab.petFrameVersion
    ? 'refreshing' : 'blocked'
}
