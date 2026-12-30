import { PSEUDOCOLOR_PRESET_OPTIONS, normalizePseudocolorPresetKey } from '../../constants/pseudocolor'
import type { PetSamplingBounds, SliceFrame, SliceGeometry, SliceLayer, VoiLut } from './protocol'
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

// The server selects a DICOM curve by exact pair, not by a tolerance or
// by the previously displayed instance. A legacy frame may only describe
// its current pair. A deliberate manual choice never activates a LUT.
export function scalarWindowFunction(frame: SliceFrame, width: number, center: number): SliceHeaderWindowFunction {
  const { declaredWindow, sourceWindow, window_info, windowFunction } = frame.header.metadata
  const native = declaredWindow ?? sourceWindow
  const pair = native ?? window_info
  if (pair?.ww === width && pair.wl === center) {
    const fn = native?.windowFunction ?? windowFunction
    if (fn === 'LINEAR' || fn === 'SIGMOID') return fn
  }
  return 'LINEAR_EXACT'
}

// Mirror the bitmap path. Small source and manual widths are valid bounds,
// even after an intermediate drag has temporarily widened the window.
export function dragScalarWindow(
  frame: SliceFrame, original: LayerDisplay, explicitWidth: number | undefined, dx: number, dy: number
): Pick<LayerDisplay, 'width' | 'center'> {
  const { modality, sourceWindow, window_info } = frame.header.metadata
  const mr = modality?.toUpperCase() === 'MR'
  const minimum = mr ? .001 : 1
  const step = original.width < minimum ? original.width / 400 :
    Math.max(mr ? .0000025 : .01, Math.min(2, original.width / 400))
  const sourceWidth = sourceWindow?.ww ?? window_info?.ww
  const floor = Math.min(minimum, original.width, explicitWidth ?? Infinity,
    sourceWidth != null && sourceWidth > 0 ? sourceWidth : Infinity)
  return { width: Math.max(floor, original.width + dx * step), center: original.center - dy * step }
}

export function resetScalarWindow(frame: SliceFrame): Pick<LayerDisplay, 'width' | 'center' | 'windowFunction'> {
  const { sourceWindow, voiLut } = frame.header.metadata
  if (sourceWindow) return {
    width: sourceWindow.ww, center: sourceWindow.wl,
    windowFunction: voiLut ? 'LUT' : sourceWindow.windowFunction
  }
  const { width, center, windowFunction } = initialDisplay(frame).layers.image
  return { width, center, windowFunction }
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

export function windowIndex(value: number, display: LayerDisplay, voiLut?: VoiLut, pet = false): number {
  if (display.windowFunction === 'LUT') {
    if (!voiLut) throw new Error('Missing Stack VOI LUT')
    const index = Math.max(0, Math.min(voiLut.values.length - 1, Math.floor(value - voiLut.first)))
    const gray = voiLut.values[index]
    return display.invert ? 255 - gray : gray
  }
  const delta = value * display.scale + display.offset - display.center
  if (display.windowFunction === 'SIGMOID') {
    // Apply polarity before the exponential, as in the bitmap renderer.
    const exponent = (display.invert ? 4 : -4) * delta / display.width
    return Math.floor(255 / (1 + Math.exp(exponent)))
  }
  const linear = display.windowFunction === 'LINEAR'
  if (linear && display.width <= 1) return (delta > -.5) !== display.invert ? 255 : 0
  // Quantize the distance from the black end once. Dividing first loses
  // integer steps even for the identity window (level 128, width 256).
  const span = linear ? display.width - 1 : Math.max(display.width, 1e-12)
  const centered = linear ? delta + .5 : delta
  const distance = span / 2 + (display.invert ? -centered : centered)
  // A saturated PET sample must reach the last LUT entry. Even in double
  // precision, (255 * span) / span can round below 255 for decimal windows.
  if (pet && !linear) {
    // Match the two float32 operations used to derive the PET auto range.
    const calibrated = display.scale === 1 && display.offset === 0 ? value
      : Math.fround(Math.fround(value * Math.fround(display.scale)) + Math.fround(display.offset))
    const white = display.center + (display.invert ? -.5 : .5) * span
    if (calibrated !== display.center && (display.invert ? calibrated <= white : calibrated >= white)) return 255
  }
  return Math.floor((255 * Math.min(span, Math.max(0, distance))) / span)
}

export function sampleLayer(values: Float32Array | Uint8Array, descriptor: SliceLayer, width: number, height: number, x: number, y: number, linear: boolean): number[] | null {
  const result: number[] = []
  return sampleLayerInto(values, descriptor, width, height, x, y, linear, result) ? result : null
}

export function isPetLayer(frame: SliceFrame, descriptor: SliceLayer): boolean {
  const meta = frame.header.metadata
  return descriptor.channels === 1 && (descriptor.key === 'pet' ||
    (descriptor.key === 'image' && descriptor.unit === 'source' &&
      (!!meta.petInfo || meta.viewType === 'PET' || meta.modality === 'PT' || meta.modality === 'PET')))
}

/** A registered PET edge may fall within a single CT grid cell. Check
 * the native field of view before borrowing any interpolation neighbors.
 * Older frames and projections only have the nearest cell validity mask. */
export function hasPetSample(values: Float32Array | Uint8Array, geometry: SliceGeometry, x: number, y: number,
  bounds: PetSamplingBounds | undefined): boolean {
  // A pointer on the exact far canvas edge may still target the last cell.
  const col = Math.min(geometry.width - 1, Math.floor(x + .5))
  const row = Math.min(geometry.height - 1, Math.floor(y + .5))
  if (!Number.isFinite(values[row * geometry.width + col])) return false
  if (!bounds) return true
  for (let i = 0; i < 3; i++) {
    const row = bounds.pixelToVoxel[i]
    const p = row[0] * x + row[1] * y + row[2]
    if (p < -.5 || p >= bounds.shape[i] - .5) return false
  }
  return true
}

// Use the bitmap renderer's coverage rule for ordinary scalar displays.
// The margin is for roundoff at pixel centres. Do not fill a gap from a
// single neighbour. PET has its own nearest-cell and registration tests.
export const MAX_MISSING_WEIGHT = 1e-5

// Raster draws start with exact distances in a common unit on each axis.
// Ordinary source-space samples use unit spans and the fractional coordinate.
interface InterpolationPhase {
  dx: number
  dy: number
  spanX: number
  spanY: number
}

function sampleLayerInto(values: Float32Array | Uint8Array, descriptor: SliceLayer, width: number, height: number, x: number, y: number, linear: boolean, result: number[], useVoiLut = false, phase?: InterpolationPhase, requireCoverage = false): boolean {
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
  const ix = Math.floor(x), iy = Math.floor(y)
  const dx = phase?.dx ?? x - ix, dy = phase?.dy ?? y - iy
  const sx = phase?.spanX ?? 1, sy = phase?.spanY ?? 1
  const x0 = Math.max(0, ix), x1 = Math.min(width - 1, ix + 1)
  const y0 = Math.max(0, iy), y1 = Math.min(height - 1, iy + 1)
  const p00 = (y0 * width + x0) * channels, p10 = (y0 * width + x1) * channels
  const p01 = (y1 * width + x0) * channels, p11 = (y1 * width + x1) * channels
  const w00 = (sx - dx) * (sy - dy), w10 = dx * (sy - dy), w01 = (sx - dx) * dy, w11 = dx * dy
  for (let channel = 0; channel < descriptor.channels; channel++) {
    const v00 = values[p00 + channel], v10 = values[p10 + channel]
    const v01 = values[p01 + channel], v11 = values[p11 + channel]
    const value = weightedSample(v00, v10, v01, v11, w00, w10, w01, w11,
      (requireCoverage ? 1 - MAX_MISSING_WEIGHT : 1e-12) * sx * sy, channels === 1, useVoiLut)
    if (!Number.isFinite(value)) return false
    result[channel] = value
  }
  return true
}

// Keep the order of the four products and normalize only the finite contributors.
// Both the general sampler and aligned Canvas renderer use the same arithmetic.
export function weightedSample(
  v00: number, v10: number, v01: number, v11: number,
  w00: number, w10: number, w01: number, w11: number,
  minimum: number, scalar: boolean, useVoiLut: boolean
): number {
  const use00 = w00 > 0 && Number.isFinite(v00), use10 = w10 > 0 && Number.isFinite(v10)
  const use01 = w01 > 0 && Number.isFinite(v01), use11 = w11 > 0 && Number.isFinite(v11)
  const weight = (use00 ? w00 : 0) + (use10 ? w10 : 0) + (use01 ? w01 : 0) + (use11 ? w11 : 0)
  if (!(weight >= minimum)) return NaN
  // Normalization can move a constant just across a binary window or LUT threshold.
  // Compare only contributing samples. A window-independent epsilon would change gradients.
  const first = use00 ? v00 : use10 ? v10 : use01 ? v01 : v11
  if (scalar && (!use10 || v10 === first) && (!use01 || v01 === first) && (!use11 || v11 === first)) return first
  const base = useVoiLut ? first : 0
  const value = (use00 ? (v00 - base) * w00 : 0) + (use10 ? (v10 - base) * w10 : 0) +
    (use01 ? (v01 - base) * w01 : 0) + (use11 ? (v11 - base) * w11 : 0)
  return base + value / weight
}

/** Per-draw sampler. Its result is reused and must be consumed before the next call. */
export function createSliceColorSampler(frame: SliceFrame, display: SliceDisplay): (x: number, y: number, phase?: InterpolationPhase) => readonly number[] {
  const { width, height } = frame.header.geometry
  const { petSamplingBounds } = frame.header.metadata
  const linear = display.interpolation === 'linear'
  const layers = frame.layers.map(layer => {
    const state = display.layers[layer.descriptor.key]
    return { ...layer, pet: isPetLayer(frame, layer.descriptor), state, lut: palette(state.preset), sample: [0, 0, 0] }
  })
  // Match the server outside the image rectangle. Missing cells inside
  // it remain black, even when an inverse PET palette maps zero to white.
  const margin = layers[0].descriptor.channels === 3 ? [0, 0, 0] : layers[0].lut[0]
  const color = [0, 0, 0]
  return (x, y, phase) => {
    if (x < -.5 || y < -.5 || x >= width - .5 || y >= height - .5) return margin
    color[0] = color[1] = color[2] = 0
    for (let layerIndex = 0; layerIndex < layers.length; layerIndex++) {
      const { descriptor, values, state, lut, sample, pet } = layers[layerIndex]
      if (pet && !hasPetSample(values, frame.header.geometry, x, y, petSamplingBounds)) continue
      if (!sampleLayerInto(values, descriptor, width, height, x, y, linear, sample, state.windowFunction === 'LUT',
        phase, !pet && descriptor.channels === 1)) continue
      const index = windowIndex(sample[0], state, frame.header.metadata.voiLut, pet)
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
