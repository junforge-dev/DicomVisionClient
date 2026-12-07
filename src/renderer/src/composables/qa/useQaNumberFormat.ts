import { useUiPreferences } from '../ui/useUiPreferences'
import { formatMeasurementNumber } from '../../rendering/slice/measurementPrecision'

export function useQaNumberFormat() {
  const { measurementDecimalPlaces } = useUiPreferences()
  return (value: number | null | undefined, legacyPlaces: number): string => {
    if (value == null || !Number.isFinite(value)) return '\u2014'
    const places = measurementDecimalPlaces.value
    return places === 'auto' ? value.toFixed(legacyPlaces) : formatMeasurementNumber(value, places)
  }
}
