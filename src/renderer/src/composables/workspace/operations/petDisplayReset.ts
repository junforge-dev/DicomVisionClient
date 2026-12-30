import type { PetInfo } from '../../../types/viewer'
import { DEFAULT_FUSION_PET_WINDOW_MAX, DEFAULT_FUSION_PET_WINDOW_MIN } from '../../../constants/pseudocolor'

/** Calibrated PET can start below zero. Only the complete automatic
 * range of the chosen unit may override the manual zero baseline. */
export function automaticPetLowerBound(
  option: { autoWindowMin?: number | null; autoWindowMax?: number | null } | undefined,
  min?: number, max?: number
): number {
  return min != null && max != null && Number.isFinite(min) && Number.isFinite(max) &&
    min < 0 && max > 0 && min === option?.autoWindowMin && max === option.autoWindowMax
    ? min
    : DEFAULT_FUSION_PET_WINDOW_MIN
}

export function petDisplayReset(info?: PetInfo | null, fallbackUnit = 'source') {
  const petUnit = ['SUVbw', 'SUL', 'SUVbsa', 'kBqml', 'source']
    .find(unit => info?.unitOptions?.some(option => option.unit === unit && option.available))
    ?? info?.petUnit ?? fallbackUnit
  const option = info?.unitOptions?.find(item => item.unit === petUnit && item.available)
  // Top-level suggestions describe the current unit, not necessarily the reset unit.
  return {
    petUnit,
    petWindowMin: option?.autoWindowMin ?? (info?.petUnit === petUnit ? info.autoWindowMin : undefined) ?? DEFAULT_FUSION_PET_WINDOW_MIN,
    petWindowMax: option?.autoWindowMax ?? (info?.petUnit === petUnit ? info.autoWindowMax : undefined) ?? DEFAULT_FUSION_PET_WINDOW_MAX
  }
}
