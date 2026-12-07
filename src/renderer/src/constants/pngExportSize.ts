export const PNG_PRESET_EDGES = { hd: 1920, '2k': 2560, '4k': 3840 } as const
export type PngSizePreset = 'current' | keyof typeof PNG_PRESET_EDGES | 'custom'
export const MIN_PNG_LONG_EDGE = 512
export const MAX_PNG_LONG_EDGE = 8192
export const DEFAULT_CUSTOM_PNG_LONG_EDGE = 2048

export function isPngLongEdge(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) &&
    value >= MIN_PNG_LONG_EDGE && value <= MAX_PNG_LONG_EDGE
}

export function normalizePngSizePreset(preset: unknown, custom: unknown): PngSizePreset {
  if (preset === 'custom' && isPngLongEdge(custom)) return preset
  if (preset === 'hd' || preset === '2k' || preset === '4k') return preset
  return 'current'
}

export function pngExportLongEdge(preset?: PngSizePreset, custom?: number): number | undefined {
  const size = normalizePngSizePreset(preset, custom)
  return size === 'current' ? undefined : size === 'custom' ? custom : PNG_PRESET_EDGES[size]
}
