import { describe, expect, it } from 'vitest'
import { calibratedWidth, guideColor } from './presentedPngGuides'

describe('presented PNG guide geometry', () => {
  it('accepts aspect-fit roundoff of an integer bitmap without accepting a different scale', () => {
    // Chromium: a pane of 799.375 x 248.5 CSS px received its 799 x 249 frame.
    const width = 799 * 248.5 / 249
    const stage = { width: 799.375, height: 248.5 }
    const bitmap = { width: 799, height: 249 }
    expect(calibratedWidth(200, 0.25, width, stage, bitmap)).toBe(true)
    expect(calibratedWidth(201, 0.25, width, stage, bitmap)).toBe(false)
    expect(calibratedWidth(200, 0.25, 750, stage, { ...bitmap, width: 750 })).toBe(false)
  })

  it('converts the computed theme mix to opaque sRGB and refuses ambiguous colors', () => {
    expect(guideColor('color(srgb 1 0.602275 0.488)')).toBe('#ff9a7c')
    expect(guideColor('rgb(17, 34, 51)')).toBe('#112233')
    expect(guideColor('color(srgb 1 0 1 / 0.2)')).toBeNull()
    expect(guideColor('var(--missing)')).toBeNull()
  })
})
