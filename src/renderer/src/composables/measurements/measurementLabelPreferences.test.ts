import { describe, expect, it } from 'vitest'
import { filterMeasurementDraftByPreferences, filterMeasurementLabelLines, filterMeasurementOverlayByPreferences } from './measurementLabelPreferences'

describe('measurementLabelPreferences', () => {
  const roiStatOptions = [
    { key: 'mean', label: 'Mean', enabled: true },
    { key: 'max', label: 'Max', enabled: false },
    { key: 'min', label: 'Min', enabled: false },
    { key: 'area', label: 'Area', enabled: true },
    { key: 'stddev', label: 'StdDev', enabled: false },
    { key: 'width', label: 'Width', enabled: true },
    { key: 'height', label: 'Height', enabled: false }
  ]

  it('filters rectangle roi stats by enabled options and expands Size into width and height fields', () => {
    expect(
      filterMeasurementLabelLines(
        'rect',
        ['Size 120.0 * 80.0 mm', 'Area 2400.0 mm2', 'Mean 42.0', 'StdDev 3.5'],
        roiStatOptions
      )
    ).toEqual(['Width 120.0 mm', 'Area 2400.0 mm2', 'Mean 42.0'])
  })

  it('filters freeform roi stats like other roi measurements', () => {
    expect(
      filterMeasurementLabelLines(
        'freeform',
        ['Size 90.0 * 75.0 px', 'Area 2300.0 px2', 'Mean 12.0', 'Max 80.0'],
        roiStatOptions
      )
    ).toEqual(['Width 90.0 px', 'Area 2300.0 px2', 'Mean 12.0'])
  })

  it.each(['Perimeter 2.125 mm', 'Perimeter 1.0e-5 px'])('keeps the supplied freeform distance verbatim: %s', line => {
    const options = [...roiStatOptions, { key: 'perimeter', label: 'Perimeter', enabled: true }]
    const area = 'Area 999 mm2'
    expect(filterMeasurementLabelLines('freeform', [line, area], options)).toEqual([line, area])
    expect(filterMeasurementLabelLines('freeform', [line, area], roiStatOptions)).toEqual([area])
    expect(filterMeasurementLabelLines('freeform', [area], options)).toEqual([area])
    expect(filterMeasurementLabelLines('rect', [line, area], options)).toEqual([area])
    for (const invalid of ['Perimeter', 'Perimeter NaN mm', 'Perimeter 12 mm2', 'Perimeter -3 px', 'Perimeter 3 mm copied']) {
      expect(filterMeasurementLabelLines('freeform', [invalid, area], options)).toEqual([area])
    }
  })

  it('filters both modalities by the metric, including the numeric SD spelling', () => {
    const options = [...roiStatOptions, { key: 'stddev', label: 'StdDev', enabled: true }]
    const lines = ['CT Mean 30 HU', 'PET Mean 7 g/ml', 'PET SD 0 g/ml', 'CT Max 30 HU']
    expect(filterMeasurementLabelLines('rect', lines, options)).toEqual(lines.slice(0, 3))
  })

  it('leaves non-roi measurement labels unchanged', () => {
    expect(filterMeasurementLabelLines('line', ['12.4 mm'], roiStatOptions)).toEqual(['12.4 mm'])
  })

  it('preserves compact legacy units and does not borrow an exponent as a unit', () => {
    const options = roiStatOptions.map(item => ({ ...item, enabled: true }))
    expect(filterMeasurementLabelLines('rect', ['Size 2.000 * 8.0mm', 'Size 1 * 2e-6'], options))
      .toEqual(['Width 2.000 mm', 'Height 8.0mm', 'Width 1', 'Height 2e-6'])
  })

  it.each([
    ['2.000', '0.010', 'mm'],
    ['2', '10', 'px'],
    ['2e-7', '0.12345', 'mm']
  ])('splits Size without interpreting either displayed number: %s, %s', (w, h, unit) => {
    const options = roiStatOptions.map(item => ({ ...item, enabled: true }))
    expect(filterMeasurementLabelLines('ellipse', [`Size ${w} * ${h} ${unit}`], options))
      .toEqual([`Width ${w} ${unit}`, `Height ${h} ${unit}`])
  })

  it('filters overlays and drafts without mutating points or ids', () => {
    expect(
      filterMeasurementOverlayByPreferences(
        {
          measurementId: 'roi-1',
          toolType: 'ellipse',
          points: [
            { x: 0.1, y: 0.2 },
            { x: 0.5, y: 0.7 }
          ],
          labelLines: ['Size 60.0 * 45.0 mm', 'Max 99.0', 'Area 1200.0 mm2']
        },
        roiStatOptions
      )
    ).toEqual({
      measurementId: 'roi-1',
      toolType: 'ellipse',
      points: [
        { x: 0.1, y: 0.2 },
        { x: 0.5, y: 0.7 }
      ],
      labelLines: ['Width 60.0 mm', 'Area 1200.0 mm2']
    })

    expect(
      filterMeasurementDraftByPreferences(
        {
          measurementId: 'roi-draft',
          toolType: 'rect',
          points: [
            { x: 0.2, y: 0.2 },
            { x: 0.4, y: 0.6 }
          ],
          labelLines: ['Size 22.0 * 18.0 mm', 'Mean 55.0', 'Min 10.0']
        },
        roiStatOptions
      )
    ).toEqual({
      measurementId: 'roi-draft',
      toolType: 'rect',
      points: [
        { x: 0.2, y: 0.2 },
        { x: 0.4, y: 0.6 }
      ],
      labelLines: ['Width 22.0 mm', 'Mean 55.0']
    })
  })
})
