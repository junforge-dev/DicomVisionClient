import type { SliceDisplay } from './display'
import type { SliceFrame } from './protocol'

// A decoded plane owns its samples. Cache the range by buffer view, like
// the texture cache, so changing the window never rescans the frame.
const scalarRanges = new WeakMap<Float32Array | Uint8Array, { peak: number, flat: boolean, masked: boolean }>()
function scalarRange(values: Float32Array | Uint8Array) {
  const saved = scalarRanges.get(values)
  if (saved) return saved
  let masked = false
  let low = Infinity, high = -Infinity
  for (let i = 0; i < values.length; i++) {
    const value = values[i]
    if (!Number.isFinite(value)) { masked = true; continue }
    if (value < low) low = value
    if (value > high) high = value
  }
  const range = { peak: Math.max(Math.abs(low), Math.abs(high)), flat: low === high, masked }
  scalarRanges.set(values, range)
  return range
}

// Float32 coordinates and sums can put a bilinear sample on the wrong
// side of a binary threshold, even with an integer window centre. A tight
// continuous window can amplify the error over several display levels.
export function requiresPreciseWindow(frame: SliceFrame, display: SliceDisplay): boolean {
  const aligned = display.transform.rotation % 90 === 0
  for (const { descriptor, values } of frame.layers) {
    if (descriptor.channels !== 1) continue
    const layer = display.layers[descriptor.key]
    const { peak, flat, masked } = scalarRange(values)
    // Near a mask boundary even a tiny coordinate error can remove the
    // only contributing texel. This is independent of window width.
    if (masked && !aligned) return true
    if (layer.windowFunction === 'LUT') {
      // Adjacent table entries can differ by 255. Only a constant field
      // or a direct texel fetch avoids rounding the interpolated bin.
      if ((!flat && display.interpolation !== 'nearest') || !aligned) return true
      continue
    }
    const linear = layer.windowFunction === 'LINEAR'
    const center = linear ? layer.center - .5 : layer.center
    const span = linear ? layer.width - 1 : layer.width
    // Budget for coordinate rounding, four weighted samples, normalization
    // and calibration. With opposite signs the peak matters even at level 0.
    const magnitude = Math.max(Math.abs(center), Math.abs(layer.offset), peak * Math.abs(layer.scale))
    if (span / 255 > magnitude * (64 * 2 ** -23)) continue
    if (layer.scale !== 1 || layer.offset !== 0 || Math.fround(layer.center) !== layer.center ||
      Math.fround(center) !== center) return true
    // No interpolation error for the nearest sample or a constant field.
    if (span <= 0 && ((aligned && display.interpolation === 'nearest') || flat)) continue
    if (!flat || values[0] !== center) return true
  }
  return false
}
