import { afterEach, describe, expect, it } from 'vitest'
import { colorAt, initialDisplay } from './display'
import { decodeSlice, type SliceHeader, type PetSamplingBounds } from './protocol'
import { acceptSlice, applyLocalSliceOperation, clearSliceViewports, hoverSlice, resizeSliceViewport } from './runtime'

// A 0.5 mm shift on a 0.5 mm CT grid. PET spacing is 0.25 mm, so its first
// sample lies at output x=2 and the outer edge at x=1.75, not 1.5.
const support: PetSamplingBounds = {
  pixelToVoxel: [[2, 0, -4], [0, 2, 0], [0, 0, 4]], shape: [17, 13, 9]
}

function source(kind: 'FusionPETAxial' | 'FusionOverlayAxial' | 'PET' | 'AX' | 'FusionPETCoronalMip',
  bounds?: PetSamplingBounds) {
  const overlay = kind === 'FusionOverlayAxial'
  const pet = Array.from({ length: 77 }, (_, i) => [NaN, NaN, 100, 200, 0, 110, 120, 130, 140, 150, 160][i % 11])
  const values = new Float32Array(overlay ? [...Array<number>(77).fill(80), ...pet] : pet)
  const layer: SliceHeader['layers'][number] = {
    key: 'ct', dtype: 'float32', channels: 1, byteOffset: 0, byteLength: 77 * 4, unit: 'HU', monochrome1: false
  }
  const header: SliceHeader = {
    protocol: 'slice-v1', byteOrder: 'little', viewId: 'pet', requestId: '', generation: 1,
    frameId: kind, dataVersion: '1',
    geometry: { width: 11, height: 7, spacing: [.5, 1], pixelToPatient: null, patientToPixel: null, frameOfReferenceUid: null },
    layers: [...(overlay ? [layer] : []), { ...layer, key: kind.startsWith('Fusion') ? 'pet' : 'image',
      byteOffset: overlay ? layer.byteLength : 0, unit: 'source' }],
    metadata: {
      viewType: kind, window_info: { ww: 255, wl: 127.5 },
      petInfo: { seriesId: 'pt', petUnit: 'source', petWindowMin: 0, petWindowMax: 255, pseudocolorPreset: 'bw' },
      ...(bounds && { petSamplingBounds: bounds })
    }
  }
  return { header, values }
}

afterEach(clearSliceViewports)

describe('PET view support', () => {
  it.each(['linear', 'nearest'] as const)('clips only the registered PET layer during %s display', interpolation => {
    for (const kind of ['FusionPETAxial', 'FusionOverlayAxial'] as const) {
      const { header, values } = source(kind, support)
      const frame = decodeSlice(header, values.buffer), display = initialDisplay(frame)
      display.interpolation = interpolation
      const color = (x: number) => [...colorAt(frame, display, x, 3)]
      const background = kind === 'FusionOverlayAxial' ? 80 : 0
      expect(color(1.2)).toEqual([background, background, background])
      expect(color(1.7499)).toEqual([background, background, background])
      expect(color(1.75)).toEqual(color(2))
      expect(color(2)[0]).toBeGreaterThan(background)
      expect(color(10.249)[0]).toBeGreaterThan(background)
      expect(color(10.25)).toEqual([background, background, background])
      expect(colorAt(frame, display, 2, -.25)[0]).toBeGreaterThan(background)
      expect(colorAt(frame, display, 2, 6.25)).toEqual([background, background, background])
      if (kind === 'FusionPETAxial') expect(color(2.5)).toEqual(Array(3).fill(interpolation === 'linear' ? 150 : 200))
    }
  })

  it.each(['PET', 'AX', 'FusionPETAxial', 'FusionOverlayAxial', 'FusionPETCoronalMip'] as const)(
    'uses valid cell support for %s padding when no volume transform is available', kind => {
      const { header, values } = source(kind)
      const frame = decodeSlice(header, values.buffer), display = initialDisplay(frame)
      const background = kind === 'FusionOverlayAxial' ? 80 : 0
      expect(colorAt(frame, display, 1.49, 3)).toEqual([background, background, background])
      expect(colorAt(frame, display, 1.51, 3)[0]).toBeGreaterThan(background)
      if (kind !== 'FusionOverlayAxial') {
        display.layers[frame.layers[0].descriptor.key].preset = 'bwinverse'
        expect(colorAt(frame, display, 4, 3)).toEqual([255, 255, 255])
        expect(colorAt(frame, display, 1.4, 3)).toEqual([0, 0, 0])
      }
    })

  it('keeps the lower-inclusive and upper-exclusive boundaries on oblique planes', () => {
    const oblique: PetSamplingBounds = { pixelToVoxel: [[0, 1, 0], [-1, 0, 8], [.5, .5, -3.5]], shape: [7, 9, 2] }
    const { header, values } = source('FusionPETAxial', oblique)
    const frame = decodeSlice(header, values.buffer), display = initialDisplay(frame)
    const gray = (x: number, y: number) => colorAt(frame, display, x, y)[0]
    expect(gray(3, 2.99)).toBe(0)
    expect(gray(3, 3)).toBe(200)
    expect(gray(3, 6)).toBe(200)
    expect(gray(5, 5)).toBe(0)
    expect(gray(5, 4.99)).toBeGreaterThan(0)
    expect(gray(8.51, 0)).toBe(0)
  })

  it.each(['FusionPETAxial', 'FusionOverlayAxial'] as const)('does not borrow an edge value for hover in %s', kind => {
    const { header, values } = source(kind, support)
    acceptSlice(header, values.buffer)
    resizeSliceViewport('pet', 220, 140)
    const hover = (x: number) => hoverSlice('pet', x / 220, .5)!
    expect(hover(76.5).pixelValue).toBeNull()
    expect(hover(77.49).pixelValue).toBeNull()
    if (kind === 'FusionOverlayAxial') expect(hover(76.5).displayText).toContain('CT 80.000 HU  PET --')
    else expect(hover(76.5).displayText).toBeNull()
    expect(hover(77.5).pixelValue).toBe(100)
    expect(hover(100).pixelValue).toBe(0)
    expect(hover(162.5).pixelValue).toBeNull()
  })

  it('checks both the location under the pointer and the center of the rendered PET pixel', () => {
    const { header, values } = source('FusionPETAxial', support)
    const viewport = acceptSlice(header, values.buffer)!
    resizeSliceViewport('pet', 220, 140)
    viewport.display.transform.pan = [.25, 0]
    // The leftmost valid PET position is now at 77.75. Entering the
    // native volume at 77.8 still leaves the painted center at 77.5 blank.
    expect(hoverSlice('pet', 77.8 / 220, .5)?.pixelValue).toBeNull()
    expect(hoverSlice('pet', 78.2 / 220, .5)?.pixelValue).toBe(100)
  })

  it('does not wrap the exact far edge of a legacy PET frame onto the next row', () => {
    const { header, values } = source('PET')
    acceptSlice(header, values.buffer)
    resizeSliceViewport('pet', 110, 140)
    expect(hoverSlice('pet', 1, 1)).toMatchObject({ col: 11, row: 7, pixelValue: 160 })
  })

  it('keeps real gaps in CT separate from the nearest-cell rule in PET', () => {
    const { header, values } = source('AX')
    header.metadata.petInfo = undefined
    header.layers[0].unit = 'HU'
    const frame = decodeSlice(header, values.buffer)
    const display = initialDisplay(frame)
    for (const x of [1.25, 1.75, 1.99998]) {
      expect(colorAt(frame, display, x, 3)).toEqual([0, 0, 0])
    }
    for (const x of [1.999991, 2]) {
      expect(colorAt(frame, display, x, 3)).toEqual([100, 100, 100])
    }
    expect(colorAt(frame, display, 2.25, 3)).toEqual([125, 125, 125])
    display.interpolation = 'nearest'
    expect(colorAt(frame, display, 1.75, 3)).toEqual([100, 100, 100])
  })

  it('keeps local PET window and unit changes within the same physical support', () => {
    const { header, values } = source('FusionOverlayAxial', support)
    header.metadata.fusionInfo = {
      paneRole: 'fusion-overlay-ax', ctSeriesId: 'ct', petSeriesId: 'pt', petPseudocolorPreset: 'bw',
      alpha: .5, revision: 1, registration: { translateRowMm: 0, translateColMm: .5, rotationDegrees: 0, saved: false },
      petUnit: 'source', petWindowMin: 0, petWindowMax: 255
    }
    header.metadata.petInfo!.unitOptions = [
      { unit: 'kBqml', label: 'kBq/ml', available: true, scale: .001, controlWindowMax: 2 },
      { unit: 'source', label: 'BQML', available: true, scale: 1, controlWindowMax: 255 }
    ]
    const wire = structuredClone(header.metadata)
    const view = acceptSlice(header, values.buffer)!
    resizeSliceViewport('pet', 220, 140)
    for (const [unit, max, width, value] of [['source', 13.4064, 13.4064, 100], ['kBqml', 13.4064, 2, .1], ['source', 255, 255, 100]] as const) {
      expect(applyLocalSliceOperation({
        viewId: 'pet', opType: 'fusionConfig', fusionPetUnit: unit, fusionPetWindowMax: max, fusionPetWindowMin: 0
      })).toBe(true)
      expect(view.display.layers.pet.width).toBe(width)
      expect(view.display.fusion?.petUnit).toBe(unit)
      expect(header.metadata).toEqual(wire)
      expect(colorAt(view.frame, view.display, 1.6, 3)).toEqual([80, 80, 80])
      expect(hoverSlice('pet', 76.5 / 220, .5)?.pixelValue).toBeNull()
      expect(hoverSlice('pet', 80 / 220, .5)?.pixelValue).toBeCloseTo(value)
      expect(hoverSlice('pet', 100 / 220, .5)?.pixelValue).toBe(0)
    }
  })

  it.each([null, {}, { ...support, shape: [17, 13] }, { ...support, shape: [17, 0, 9] },
    { ...support, shape: [17, .5, 9] }, { ...support, pixelToVoxel: [[0, 0, 0]] },
    { ...support, pixelToVoxel: [[1, 2, 3], [0, 1, NaN], [0, 0, 0]] },
    { ...support, pixelToVoxel: [[1, 1, 1], [2, 2, 2], [0, 0, 0]] }
  ].map(input => ({ input })))('rejects invalid PET coverage $input', ({ input }) => {
    const { header, values } = source('FusionPETAxial')
    header.metadata.petSamplingBounds = input as PetSamplingBounds
    expect(() => decodeSlice(header, values.buffer)).toThrow(/PET/)
  })
})
