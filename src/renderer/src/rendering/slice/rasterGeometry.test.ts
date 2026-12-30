import { describe, expect, it } from 'vitest'
import { defaultTransform, displayMatrix, invertDisplay, project2, rasterTransform } from './geometry'
import { localScaleBar } from './overlays'
import type { SliceGeometry } from './protocol'

const geometry: SliceGeometry = {
  width: 512, height: 320, spacing: [.75, 2.25],
  pixelToPatient: null, patientToPixel: null, frameOfReferenceUid: null
}

describe('device raster and patient display geometry', () => {
  it.each([1, 1.25, 1.5, 1.75, 2])('agrees in a non-square field at DPR %s', dpr => {
    for (const [width, height] of [[400, 801], [955.5, 681.75], [127, 89]]) {
      for (const rotation of [-270, -90, 0, 31.5, 90, 180, 270, 420]) {
        for (const flipX of [false, true]) for (const flipY of [false, true]) {
          const view = { zoom: 1.65, pan: [10.25, -3.5] as const, rotation, flipX, flipY }
          const r = rasterTransform(geometry, view, width, height, dpr)
          const inverse = invertDisplay(displayMatrix(geometry, view, width, height))
          for (const [x, y] of [[.5, .5], [r.w / 2, r.h / 2], [r.w - .5, r.h - .5], [24.5, 35.5]]) {
            const [i, j] = project2(inverse, [x * width / r.w, y * height / r.h])
            expect((r.a * (x - r.ox) + r.c * (y - r.oy)) / r.spanX + r.cx).toBeCloseTo(i, 10)
            expect((r.b * (x - r.ox) + r.d * (y - r.oy)) / r.spanY + r.cy).toBeCloseTo(j, 10)
          }
        }
      }
    }
  })

  it('preserves both sides of a tie, including very small pans', () => {
    const square = { ...geometry, height: 512, spacing: [1, 1] as [number, number] }
    const atCenter = (pan: number) => {
      const r = rasterTransform(square, { ...defaultTransform(), pan: [pan, 0] }, 393, 617, 1)
      return (r.a * (196.5 - r.ox) + r.c * (308.5 - r.oy)) / r.spanX + r.cx
    }
    expect(atCenter(0)).toBe(255.5)
    expect(atCenter(1e-8)).toBeLessThan(255.5)
    expect(atCenter(-1e-8)).toBeGreaterThan(255.5)
  })
})

describe('ruler legibility on a short numeric pane', () => {
  it.each([
    [135, 20], [145, 20], [175, 10], [279.5, 10], [400, 10]
  ])('fits ten tick intervals without changing patient scale at %s px', (width, mm) => {
    const plane: SliceGeometry = { ...geometry, width: 80, height: 64, spacing: [.5, .8] }
    for (const angle of [0, 45, 90, 270]) {
      const height = 290
      const matrix = displayMatrix(plane, { ...defaultTransform(), rotation: angle, flipX: true }, width, height)
      const ruler = localScaleBar(plane, matrix, width)!
      expect(ruler.label).toBe(`${mm / 10} cm`)
      const length = ruler.lengthNorm * width
      const pxPerMm = Math.min(width / 40, height / 51.2)
      expect(length).toBeCloseTo(mm * pxPerMm, 8)
      expect(length).toBeGreaterThanOrEqual(40)
      expect(length).toBeLessThanOrEqual(width - 32)
    }
  })

  it('prefers a shorter calibrated ruler to overflowing a tiny pane, and keeps ordinary scales unchanged', () => {
    const square: SliceGeometry = { ...geometry, width: 40, height: 40, spacing: [1, 1] }
    const identity = defaultTransform()
    const short = localScaleBar(square, displayMatrix(square, identity, 64, 64), 64)!
    expect(short).toEqual({ lengthNorm: .5, label: '2 cm' })
    const full = localScaleBar(square, displayMatrix(square, identity, 600, 600), 600)
    expect(full).toEqual({ lengthNorm: .125, label: '5 mm' })
    expect(localScaleBar({ ...square, spacing: null }, displayMatrix(square, identity, 64, 64), 64)).toBeNull()
  })
})
