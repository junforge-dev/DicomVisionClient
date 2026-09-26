import { describe, expect, it } from 'vitest'
import { measureNumericSlice, measurementLabels, type NumericMeasurementInput } from './measurementMetrics'

const input = (): NumericMeasurementInput => ({ tool: 'rect', points: [[0,0], [2,2]], roiCorners: [[0,0], [2,0], [2,2], [0,2]],
  spacing: [.5, 2], width: 3, height: 3, channels: 1, values: new Float32Array([0,1,2,3,NaN,5,6,7,8]) })
describe('numeric measurement metrics', () => {
  it('includes rectangle boundary pixels, ignores invalid samples and uses population SD', () => {
    const result = measureNumericSlice(input())
    expect(result.count).toBe(8); expect(result.mean).toBe(4); expect(result.sd).toBeCloseTo(Math.sqrt(7.5))
    expect(result.labels).toEqual(['Size 1.0 * 4.0 mm', 'Area 4.0 mm2'])
    expect(measurementLabels(result, .01, 0, 'g/ml')).toContain('Mean 0.04 g/ml')
  })
  it('samples ellipse centers and does not invent physical spacing', () => {
    const result = measureNumericSlice({ ...input(), tool: 'ellipse', spacing: null })
    expect(result.count).toBe(4); expect(result.mean).toBe(4)
    expect(result.labels[1]).toBe('Area 3.1 px2')
  })
  it('uses physical lengths and angles for anisotropic samples', () => {
    expect(measureNumericSlice({ ...input(), tool: 'line' }).labels).toEqual(['4.1 mm'])
    expect(measureNumericSlice({ ...input(), tool: 'angle', points: [[1,0], [0,0], [1,1]] }).labels).toEqual(['76.0\u00b0'])
  })
})
