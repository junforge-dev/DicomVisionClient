import { formatWindowBounds, formatWindowNumber } from '../../../utils/windowValue'
import { normalizePseudocolorPresetKey } from '../../../constants/pseudocolor'
import type { ViewerTabItem, WindowLevelInfo } from '../../../types/viewer'

export function normalizeMontageWindowInfo(
  windowInfo: WindowLevelInfo | null | undefined
): WindowLevelInfo | null {
  const ww = Number(windowInfo?.ww)
  const wl = Number(windowInfo?.wl)
  if (!Number.isFinite(ww) || ww <= 0 || !Number.isFinite(wl)) return null
  return windowInfo?.sourceVoiLut ? { ww, wl, sourceVoiLut: true } : { ww, wl }
}

export function advanceMontageDisplayRevision(tab: ViewerTabItem): ViewerTabItem {
  return {
    ...tab,
    montageDisplayRevision: Math.max(0, Math.trunc(tab.montageDisplayRevision ?? 0)) + 1
  }
}

export function applyMontageWindowInfoToTab(
  tab: ViewerTabItem,
  windowInfo: WindowLevelInfo,
  options: { seedInitial?: boolean } = {}
): ViewerTabItem {
  const isPet = Boolean(tab.petInfo)
  const normalized = normalizeMontageWindowInfo(windowInfo)
  if (!normalized) {
    return tab
  }
  const { ww, wl } = normalized
  const initialWindowInfo = options.seedInitial === false
    ? tab.initialWindowInfo
    : normalizeMontageWindowInfo(tab.initialWindowInfo) ?? normalized
  const petWindowMin = wl - ww / 2
  const petWindowMax = wl + ww / 2
  const petUnitLabel = tab.petInfo?.petUnitLabel ?? tab.petInfo?.petUnit ?? 'PET'
  return {
    ...tab,
    initialWindowInfo,
    currentWindowInfo: normalized,
    windowLabel: normalized.sourceVoiLut ? 'VOI LUT' : isPet
      ? `${petUnitLabel} ${formatWindowBounds(petWindowMin, petWindowMax).join('-')}`
      : `WW ${formatWindowNumber(ww)} / WL ${formatWindowNumber(wl)}`,
    ...(tab.petInfo
      ? {
          petInfo: {
            ...tab.petInfo,
            petWindowMin,
            petWindowMax
          }
        }
      : {}),
    cornerInfo: {
      ...tab.cornerInfo,
      tags: {
        ...(tab.cornerInfo.tags ?? {}),
        windowLevel: normalized.sourceVoiLut ? ['VOI LUT'] : isPet ? [] : [`W: ${formatWindowNumber(ww)} L: ${formatWindowNumber(wl)}`]
      }
    }
  }
}

export function commitMontageWindowInfo(
  tab: ViewerTabItem,
  windowInfo: WindowLevelInfo,
  options: { seedInitial?: boolean } = {}
): ViewerTabItem {
  return advanceMontageDisplayRevision(applyMontageWindowInfoToTab(tab, windowInfo, options))
}

export function commitMontagePseudocolor(tab: ViewerTabItem, preset: string): ViewerTabItem {
  const pseudocolorPreset = normalizePseudocolorPresetKey(preset)
  return advanceMontageDisplayRevision({
    ...tab,
    pseudocolorPreset,
    ...(tab.petInfo
      ? {
          petInfo: {
            ...tab.petInfo,
            pseudocolorPreset
          }
        }
      : {})
  })
}
