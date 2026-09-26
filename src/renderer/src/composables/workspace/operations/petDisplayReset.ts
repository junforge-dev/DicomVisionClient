import type { PetInfo } from '../../../types/viewer'
import { DEFAULT_FUSION_PET_WINDOW_MAX, DEFAULT_FUSION_PET_WINDOW_MIN } from '../../../constants/pseudocolor'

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
