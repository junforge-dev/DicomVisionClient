import type { ExpectedFusionPetDisplay, ExpectedFusionRegistration } from '@shared/generated/backendApi'
import type { ViewerTabItem } from '../../../types/viewer'
import { getPresentedFrameIdentity, isVolumeDataVersion, petDisplay } from '../../../rendering/presentedExportFrame'
import { FUSION_OVERLAY_AXIAL_PANE_KEY as overlay } from '../views/viewerWorkspaceTabs'

export type RegistrationTarget = {
  stamp: string
  viewId: string
  expectedRegistration: ExpectedFusionRegistration
  display?: {
    expectedPetDisplay: ExpectedFusionPetDisplay
    displayedPetSettings?: ExpectedFusionPetDisplay
    deriveBlock: 'upgrade' | 'unit' | null
    confirmGeometry: boolean
    sourceUnit?: string
  }
}

function samePet(a: ExpectedFusionPetDisplay, b: ExpectedFusionPetDisplay) {
  // Rebuilding the range from center and width can lose a few low bits. Avoid a fixed
  // absolute tolerance because different units can have very small, meaningful ranges.
  const scale = Math.max(Math.abs(a.petWindowMin), Math.abs(a.petWindowMax),
    Math.abs(b.petWindowMin), Math.abs(b.petWindowMax))
  const allowance = 4 * Number.EPSILON * scale
  return a.petUnit === b.petUnit && Math.abs(a.petWindowMin - b.petWindowMin) <= allowance &&
    Math.abs(a.petWindowMax - b.petWindowMax) <= allowance
}

export function exportTabKey(tab?: ViewerTabItem | null) {
  const key = registrationTabKey(tab)
  const info = tab?.fusionInfo
  return key && !tab?.pendingFusionPetUnit ? JSON.stringify([key, info?.petUnit, info?.petWindowMin, info?.petWindowMax]) : null
}

export function registrationTabKey(tab?: ViewerTabItem | null): string | null {
  if (!tab || tab.viewType !== 'PETCTFusion' || tab.fusionRegistrationDragActive) return null
  const ids = tab.fusionSeriesIds
  const viewId = tab.fusionViewIds?.[overlay]
  const info = tab.fusionInfo
  const pose = info?.registration
  if (!ids?.ctSeriesId || !ids.petSeriesId || ids.ctSeriesId === ids.petSeriesId || !viewId ||
      info?.ctSeriesId !== ids.ctSeriesId || info.petSeriesId !== ids.petSeriesId || !pose ||
      ![pose.translateRowMm, pose.translateColMm, pose.rotationDegrees].every(Number.isFinite)) return null
  return JSON.stringify([tab.key, viewId, ids.ctSeriesId, ids.petSeriesId,
    pose.translateRowMm, pose.translateColMm, pose.rotationDegrees])
}

/** The controls can be ahead of decode, particularly when resetting or finishing a drag. */
export function registrationTarget(tab: ViewerTabItem | null | undefined, kind: 'export' | 'session'):
    RegistrationTarget | 'upgrade' | 'pending' {
  const key = registrationTabKey(tab)
  const viewId = tab?.fusionViewIds?.[overlay]
  const info = tab?.fusionInfo
  if (!key || !viewId || !info) return 'pending'
  if (kind === 'export' && tab.pendingFusionPetUnit) return 'pending'
  const frame = getPresentedFrameIdentity(viewId, overlay)
  if (!frame) return 'pending'
  const shown = frame.registration
  if (!shown || !(kind === 'export' ? shown.canExport : shown.canSave)) return 'upgrade'
  const ct = frame.sourceDataVersions?.[info.ctSeriesId]
  const pet = frame.sourceDataVersions?.[info.petSeriesId]
  const { translateRowMm, translateColMm, rotationDegrees } = info.registration
  if (!isVolumeDataVersion(ct) || !isVolumeDataVersion(pet) ||
      shown.ctSeriesId !== info.ctSeriesId || shown.petSeriesId !== info.petSeriesId ||
      shown.translateRowMm !== translateRowMm || shown.translateColMm !== translateColMm ||
      shown.rotationDegrees !== rotationDegrees) return 'pending'
  let display: RegistrationTarget['display']
  if (kind === 'export') {
    const { expected, displayed, canUseLocal, canDerive, sameReference } = shown
    const controls = petDisplay(info.petUnit, info.petWindowMin, info.petWindowMax)
    if (!expected || !displayed || !controls || !samePet(controls, displayed)) return 'pending'
    const local = !samePet(expected, displayed)
    if (local && !canUseLocal) return 'upgrade'
    display = {
      expectedPetDisplay: expected,
      ...(local && { displayedPetSettings: displayed }),
      deriveBlock: !canDerive ? 'upgrade' : displayed.petUnit !== 'source' ? 'unit' : null,
      confirmGeometry: !sameReference,
      sourceUnit: shown.sourceUnit
    }
  }
  return {
    display,
    stamp: JSON.stringify([key, ct, pet, display]),
    viewId,
    expectedRegistration: { translateRowMm, translateColMm, rotationDegrees }
  }
}

export function registrationFailure(reason: 'upgrade' | 'pending' | 'changed' | 'failed', zh: boolean): string {
  if (reason === 'upgrade') return zh
    ? '服务端不支持当前配准和显示设置校验，请升级服务端并重新打开融合视图。'
    : 'Update the server and reopen fusion to verify registration and display settings before saving.'
  if (reason === 'pending') return zh
    ? '请等待融合图像和配准位置更新后再保存。'
    : 'Wait for the fusion image and registration to finish updating, then save again.'
  if (reason === 'changed') return zh
    ? '影像或配准位置已变化，请重新打开融合视图并核对。'
    : 'The images or registration changed. Reopen fusion and check the alignment.'
  return zh ? '无法确认配准已保存，请检查连接并重新核对位置。'
    : 'Could not confirm the save. Check your connection and verify alignment.'
}
