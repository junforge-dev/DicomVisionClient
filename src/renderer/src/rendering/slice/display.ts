import { PSEUDOCOLOR_PRESET_OPTIONS, normalizePseudocolorPresetKey } from '../../constants/pseudocolor'
import type { SliceFrame, SliceLayer } from './protocol'
import type { FusionInfo } from '../../types/viewer'
import { defaultTransform, type SliceTransform } from './geometry'

export interface LayerDisplay {
  width: number
  center: number
  scale: number
  offset: number
  preset: string
  invert: boolean
}
export interface SliceDisplay {
  transform: SliceTransform
  layers: Record<string, LayerDisplay>
  petUnit: string
  alpha: number
  interpolation: 'nearest' | 'linear'
  fusion?: FusionInfo
  petControlWindowMax?: number
}
export const palette = (preset: string): readonly (readonly [number, number, number])[] =>
  PSEUDOCOLOR_PRESET_OPTIONS.find(option => option.key === normalizePseudocolorPresetKey(preset))!.lut

export function initialDisplay(frame: SliceFrame): SliceDisplay {
  const meta = frame.header.metadata
  const fusion = meta.fusionInfo
  const pet = meta.petInfo
  const unit = pet?.petUnit ?? 'source'
  const mapping = pet?.unitOptions?.find(option => option.unit === unit && option.available)
  const layers: Record<string, LayerDisplay> = {}
  for (const { descriptor, values } of frame.layers) {
    const isPet = descriptor.unit === 'source' && Boolean(pet)
    const scale = isPet ? mapping?.scale ?? 1 : 1, offset = isPet ? mapping?.offset ?? 0 : 0
    let minimum = Infinity, maximum = -Infinity
    for (const value of values) if (Number.isFinite(value)) { minimum = Math.min(minimum, value * scale + offset); maximum = Math.max(maximum, value * scale + offset) }
    const ww = isPet && pet?.petWindowMax != null && pet.petWindowMin != null ? pet.petWindowMax - pet.petWindowMin : fusion?.ctWindow?.ww ?? meta.window_info?.ww
    const wl = isPet && pet?.petWindowMax != null && pet.petWindowMin != null ? (pet.petWindowMax + pet.petWindowMin) / 2 : fusion?.ctWindow?.wl ?? meta.window_info?.wl
    const preset = isPet ? pet?.pseudocolorPreset ?? 'hotiron' : fusion?.ctPseudocolorPreset ?? meta.color?.pseudocolorPreset ?? 'bw'
    layers[descriptor.key] = { width: ww != null && ww > 0 ? ww : Math.max(1e-6, maximum - minimum) || 1,
      center: wl != null && Number.isFinite(wl) ? wl : Number.isFinite(minimum) ? (maximum + minimum) / 2 : 0,
      scale, offset, preset, invert: descriptor.monochrome1 }
  }
  return { transform: defaultTransform(), layers, petUnit: unit, alpha: fusion?.alpha ?? .5, interpolation: 'linear',
    fusion: fusion ? structuredClone(fusion) : undefined, petControlWindowMax: pet?.controlWindowMax ?? undefined }
}

export function windowIndex(value: number, display: LayerDisplay): number {
  const normalized = Math.max(0, Math.min(1, (value * display.scale + display.offset - display.center) / Math.max(display.width, 1e-12) + .5))
  // Existing Python display path truncates to uint8 before the LUT.
  const index = Math.floor(normalized * 255)
  return display.invert ? 255 - index : index
}

export function sampleLayer(values: Float32Array | Uint8Array, descriptor: SliceLayer, width: number, height: number, x: number, y: number, linear: boolean): number[] | null {
  if (x < -.5 || y < -.5 || x >= width - .5 || y >= height - .5) return null
  const pixel = (px: number, py: number, channel: number): number => values[(Math.max(0, Math.min(height - 1, py)) * width + Math.max(0, Math.min(width - 1, px))) * descriptor.channels + channel]
  const result: number[] = []
  for (let channel = 0; channel < descriptor.channels; channel++) {
    if (!linear) { result.push(pixel(Math.floor(x + .5), Math.floor(y + .5), channel)); continue }
    const ix = Math.floor(x), iy = Math.floor(y), dx = x - ix, dy = y - iy
    const weights = [(1 - dx) * (1 - dy), dx * (1 - dy), (1 - dx) * dy, dx * dy]
    const samples = [pixel(ix, iy, channel), pixel(ix + 1, iy, channel), pixel(ix, iy + 1, channel), pixel(ix + 1, iy + 1, channel)]
    let value = 0, weight = 0
    samples.forEach((sample, index) => { if (Number.isFinite(sample)) { value += sample * weights[index]; weight += weights[index] } })
    result.push(weight > 1e-12 ? value / weight : NaN)
  }
  return result.every(Number.isFinite) ? result : null
}

export function colorAt(frame: SliceFrame, display: SliceDisplay, x: number, y: number): readonly number[] {
  let color: readonly number[] = [0, 0, 0]
  frame.layers.forEach(({ descriptor, values }, layerIndex) => {
    const sample = sampleLayer(values, descriptor, frame.header.geometry.width, frame.header.geometry.height, x, y, display.interpolation === 'linear')
    if (!sample) return
    const state = display.layers[descriptor.key]
    const index = windowIndex(sample[0], state)
    const next = descriptor.channels === 3 ? sample : palette(state.preset)[index]
    const alpha = layerIndex === 0 ? 1 : display.alpha * index / 255
    color = next.map((value, channel) => value * alpha + color[channel] * (1 - alpha))
  })
  return color
}
