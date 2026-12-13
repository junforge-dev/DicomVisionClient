import { PSEUDOCOLOR_PRESET_OPTIONS, normalizePseudocolorPresetKey } from '../../constants/pseudocolor'
import type { SliceFrame, SliceLayer, VoiLut } from './protocol'
import type { FusionInfo } from '../../types/viewer'
import { defaultTransform, type SliceTransform } from './geometry'

type SliceHeaderWindowFunction = NonNullable<SliceFrame['header']['metadata']['windowFunction']>

export interface LayerDisplay {
  width: number
  center: number
  scale: number
  offset: number
  preset: string
  windowFunction?: SliceHeaderWindowFunction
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

export function sourceWindowFunction(frame: SliceFrame): SliceHeaderWindowFunction | undefined {
  const { voiLut, windowFunction } = frame.header.metadata
  return voiLut ? 'LUT' : windowFunction
}

export function initialDisplay(frame: SliceFrame): SliceDisplay {
  const meta = frame.header.metadata
  const windowFunction = sourceWindowFunction(frame)
  const fusion = meta.fusionInfo
  const pet = meta.petInfo
  const unit = pet?.petUnit ?? 'source'
  const mapping = pet?.unitOptions?.find(option => option.unit === unit && option.available)
  const layers: Record<string, LayerDisplay> = {}
  for (const { descriptor, values } of frame.layers) {
    const isPet = descriptor.unit === 'source' && Boolean(pet)
    const scale = isPet ? mapping?.scale ?? 1 : 1, offset = isPet ? mapping?.offset ?? 0 : 0
    const ww = isPet && pet?.petWindowMax != null && pet.petWindowMin != null ? pet.petWindowMax - pet.petWindowMin : fusion?.ctWindow?.ww ?? meta.window_info?.ww
    const wl = isPet && pet?.petWindowMax != null && pet.petWindowMin != null ? (pet.petWindowMax + pet.petWindowMin) / 2 : fusion?.ctWindow?.wl ?? meta.window_info?.wl
    let minimum = Infinity, maximum = -Infinity
    if (!(ww != null && ww > 0) || !(wl != null && Number.isFinite(wl))) {
      for (const value of values) if (Number.isFinite(value)) {
        minimum = Math.min(minimum, value * scale + offset)
        maximum = Math.max(maximum, value * scale + offset)
      }
    }
    const preset = isPet ? pet?.pseudocolorPreset ?? 'hotiron' : fusion?.ctPseudocolorPreset ?? meta.color?.pseudocolorPreset ?? 'bw'
    layers[descriptor.key] = { width: ww != null && ww > 0 ? ww : Math.max(1e-6, maximum - minimum) || 1,
      center: wl != null && Number.isFinite(wl) ? wl : Number.isFinite(minimum) ? (maximum + minimum) / 2 : 0,
      ...(isPet || !windowFunction ? {} : { windowFunction }),
      scale, offset, preset, invert: descriptor.monochrome1 }
  }
  return { transform: defaultTransform(), layers, petUnit: unit, alpha: fusion?.alpha ?? .5, interpolation: 'linear',
    fusion: fusion ? structuredClone(fusion) : undefined, petControlWindowMax: pet?.controlWindowMax ?? undefined }
}

export function windowIndex(value: number, display: LayerDisplay, voiLut?: VoiLut): number {
  if (display.windowFunction === 'LUT') {
    if (!voiLut) throw new Error('Missing Stack VOI LUT')
    const index = Math.max(0, Math.min(voiLut.values.length - 1, Math.floor(value - voiLut.first)))
    const gray = voiLut.values[index]
    return display.invert ? 255 - gray : gray
  }
  const delta = value * display.scale + display.offset - display.center
  let fraction: number
  if (display.windowFunction === 'SIGMOID') {
    fraction = 1 / (1 + Math.exp(-4 * delta / display.width))
  } else if (display.windowFunction === 'LINEAR') {
    fraction = display.width <= 1 ? Number(delta > -.5) : (delta + .5) / (display.width - 1) + .5
  } else {
    fraction = delta / Math.max(display.width, 1e-12) + .5
  }
  const normalized = Math.max(0, Math.min(1, fraction))
  return Math.floor(255 * (display.invert ? 1 - normalized : normalized))
}

export function sampleLayer(values: Float32Array | Uint8Array, descriptor: SliceLayer, width: number, height: number, x: number, y: number, linear: boolean): number[] | null {
  const result: number[] = []
  return sampleLayerInto(values, descriptor, width, height, x, y, linear, result) ? result : null
}

function sampleLayerInto(values: Float32Array | Uint8Array, descriptor: SliceLayer, width: number, height: number, x: number, y: number, linear: boolean, result: number[], useVoiLut = false): boolean {
  if (x < -.5 || y < -.5 || x >= width - .5 || y >= height - .5) return false
  const channels = descriptor.channels
  if (!linear) {
    const offset = (Math.floor(y + .5) * width + Math.floor(x + .5)) * channels
    for (let channel = 0; channel < channels; channel++) {
      const value = values[offset + channel]
      if (!Number.isFinite(value)) return false
      result[channel] = value
    }
    return true
  }
  const ix = Math.floor(x), iy = Math.floor(y), dx = x - ix, dy = y - iy
  const x0 = Math.max(0, ix), x1 = Math.min(width - 1, ix + 1)
  const y0 = Math.max(0, iy), y1 = Math.min(height - 1, iy + 1)
  const p00 = (y0 * width + x0) * channels, p10 = (y0 * width + x1) * channels
  const p01 = (y1 * width + x0) * channels, p11 = (y1 * width + x1) * channels
  const w00 = (1 - dx) * (1 - dy), w10 = dx * (1 - dy), w01 = (1 - dx) * dy, w11 = dx * dy
  for (let channel = 0; channel < descriptor.channels; channel++) {
    const v00 = values[p00 + channel], v10 = values[p10 + channel]
    const v01 = values[p01 + channel], v11 = values[p11 + channel]
    // Preserve flat fields exactly. A sub-ULP error can select the previous LUT entry.
    const base = !useVoiLut ? 0 : Number.isFinite(v00) ? v00 : Number.isFinite(v10) ? v10 :
      Number.isFinite(v01) ? v01 : Number.isFinite(v11) ? v11 : 0
    let value = 0, weight = 0
    if (Number.isFinite(v00)) { value += (v00 - base) * w00; weight += w00 }
    if (Number.isFinite(v10)) { value += (v10 - base) * w10; weight += w10 }
    if (Number.isFinite(v01)) { value += (v01 - base) * w01; weight += w01 }
    if (Number.isFinite(v11)) { value += (v11 - base) * w11; weight += w11 }
    if (!(weight > 1e-12)) return false
    result[channel] = base + value / weight
  }
  return true
}

/** Per-draw sampler. Its result is reused and must be consumed before the next call. */
export function createSliceColorSampler(frame: SliceFrame, display: SliceDisplay): (x: number, y: number) => readonly number[] {
  const { width, height } = frame.header.geometry
  const linear = display.interpolation === 'linear'
  const layers = frame.layers.map(layer => {
    const state = display.layers[layer.descriptor.key]
    return { ...layer, state, lut: palette(state.preset), sample: [0, 0, 0] }
  })
  const color = [0, 0, 0]
  return (x, y) => {
    color[0] = color[1] = color[2] = 0
    for (let layerIndex = 0; layerIndex < layers.length; layerIndex++) {
      const { descriptor, values, state, lut, sample } = layers[layerIndex]
      if (!sampleLayerInto(values, descriptor, width, height, x, y, linear, sample, state.windowFunction === 'LUT')) continue
      const index = windowIndex(sample[0], state, frame.header.metadata.voiLut)
      const next = descriptor.channels === 3 ? sample : lut[index]
      const alpha = layerIndex === 0 ? 1 : display.alpha * index / 255
      for (let channel = 0; channel < 3; channel++) {
        color[channel] = next[channel] * alpha + color[channel] * (1 - alpha)
      }
    }
    return color
  }
}

export function colorAt(frame: SliceFrame, display: SliceDisplay, x: number, y: number): readonly number[] {
  return createSliceColorSampler(frame, display)(x, y)
}
