import { describe, expect, it } from 'vitest'
import { roiLabelPosition } from './roiLabelPosition'

describe('automatic ROI statistics placement', () => {
  const frame = { left: 31, top: 11, width: 333, height: 288 }
  const card = { width: 122, height: 122 }

  it('keeps the usual label alignment or moves to the left when right space runs out', () => {
    const roi = { left: 123, top: 110, width: 50, height: 30 }
    expect(roiLabelPosition(frame, roi, card)).toEqual({ x: 185, y: 86 })
    expect(roiLabelPosition(frame, { ...roi, left: 280 }, card)).toEqual({ x: 146, y: 86 })
  })

  it('uses the vertical gap in a short cell after reflow and when the label grows', () => {
    const narrow = { ...frame, width: 205, height: 227.5 }
    const roi = { left: 114.6, top: 110.5, width: 33, height: 24.43 }
    const { x, y } = roiLabelPosition(narrow, roi, { width: 180, height: 97 })
    expect(y).toBeGreaterThan(roi.top + roi.height)
    expect(y + 97).toBeLessThan(narrow.top + narrow.height)
    expect(x).toBeGreaterThan(narrow.left)
    expect(x + 180).toBeLessThan(narrow.left + narrow.width)
  })

  it('keeps the card in the offset frame and clears even partially offscreen ROIs if possible', () => {
    const lastX = frame.left + frame.width - card.width
    const lastY = frame.top + frame.height - card.height
    for (const left of [-500, 15, 60, 142, 207, 320, 680]) {
      for (const top of [-500, 100, 135, 200, 300, 680]) {
        const roi = { left, top, width: 98, height: 56 }
        const { x, y } = roiLabelPosition(frame, roi, card)
        expect(x >= frame.left && x <= lastX && y >= frame.top && y <= lastY).toBe(true)
        const space = left + roi.width <= lastX || top + roi.height <= lastY ||
          left >= frame.left + card.width || top >= frame.top + card.height
        if (space) {
          expect(x >= left + roi.width || y >= top + roi.height ||
            x + card.width <= left || y + card.height <= top).toBe(true)
        }
      }
    }
  })

  it('minimises overlap in a corner when every side is occupied', () => {
    const roi = { left: 65, top: 80, width: 200, height: 211 }
    expect(roiLabelPosition(frame, roi, card)).toEqual({ x: 242, y: 11 })
  })

  it('keeps PET statistics off the scale, directions and corner readings', () => {
    // CT 9/16, 2 mm, resampled on PET 5/8 in the 2 x 2 viewer.
    const pane = { left: 0, top: 0, width: 456, height: 427 }
    const shape = { left: 197, top: 177, width: 63, height: 87 }
    const size = { width: 205, height: 122 }
    const guides = [
      { left: 154, top: 319, width: 146, height: 36 },
      { left: 10, top: 364, width: 176, height: 52 },
      { left: 346, top: 364, width: 100, height: 52 },
      { left: 10, top: 12, width: 113, height: 64 },
      { left: 334, top: 12, width: 112, height: 32 },
      { left: 218, top: 14, width: 20, height: 18 }
    ]
    const preferred = roiLabelPosition(pane, shape, size)
    expect(preferred.y).toBeGreaterThan(264)
    const { x, y } = roiLabelPosition(pane, shape, size, guides)
    expect(x).toBeGreaterThan(123)
    expect(x + size.width).toBeLessThan(334)
    expect(y).toBeGreaterThan(32)
    expect(y + size.height).toBeLessThan(177)
    expect(roiLabelPosition(pane, shape, size, guides.slice(3))).toEqual(preferred)
  })

  it('uses a gap beside a guide without covering the measurement or leaving the image', () => {
    const shape = { left: 83, top: 125, width: 55, height: 56 }
    const indicator = { left: 148, top: 100, width: 92, height: 30 }
    const p = roiLabelPosition(frame, shape, card, [indicator])
    expect(p.x).toBeGreaterThan(138)
    expect(p.x + card.width).toBeLessThanOrEqual(frame.left + frame.width)
    expect(p.y).toBeGreaterThan(130)
    expect(p.y + card.height).toBeLessThanOrEqual(frame.top + frame.height)
    expect(roiLabelPosition(frame, shape, card, [frame])).toEqual(roiLabelPosition(frame, shape, card))
  })
})
