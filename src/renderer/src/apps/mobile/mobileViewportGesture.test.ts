import { describe, expect, it } from 'vitest'
import { classifyMobileTwoFingerGesture, getMobilePinchCanvas } from './mobileViewportGesture'

describe('mobileViewportGesture', () => {
  it('anchors a pinch to the displayed remote sample center after a contained resize', () => {
    const pane = document.createElement('div')
    pane.getBoundingClientRect = () => new DOMRect(10, 15, 180, 160)
    const image = document.createElement('img')
    image.className = 'viewer-image-buffer--active'
    Object.defineProperties(image, { naturalWidth: { value: 360 }, naturalHeight: { value: 200 } })
    image.getBoundingClientRect = pane.getBoundingClientRect
    pane.append(image)
    // The 360 × 200 image occupies [10, 190] × [45, 145]. The wire format
    // scales the touch point by the supplied canvas size at the receiver.
    const pinch = getMobilePinchCanvas(pane, { x: 70.25, y: 85.25 })!
    expect(pinch.anchorX / pinch.canvasWidth * 360).toBeCloseTo(120, 10)
    expect(pinch.anchorY / pinch.canvasHeight * 200).toBeCloseTo(80, 10)
  })

  it('preserves edge coordinates for local canvases and the independent 3D camera', () => {
    const pane = document.createElement('div')
    pane.getBoundingClientRect = () => new DOMRect(10, 15, 390, 616)
    const image = document.createElement('img')
    image.className = 'viewer-image-buffer--active'
    Object.defineProperties(image, { naturalWidth: { value: 390 }, naturalHeight: { value: 616 } })
    image.getBoundingClientRect = pane.getBoundingClientRect
    pane.append(image)
    const center = { x: 228, y: 359 }
    const edge = { canvasWidth: 390, canvasHeight: 616, anchorX: 218, anchorY: 344 }
    expect(getMobilePinchCanvas(pane, center, 'volume')).toEqual(edge)
    expect(getMobilePinchCanvas(pane, center)).toEqual({ ...edge, anchorX: 217.5, anchorY: 343.5 })
    const canvas = document.createElement('canvas')
    canvas.className = 'viewer-numeric-slice'
    pane.append(canvas)
    expect(getMobilePinchCanvas(pane, center)).toEqual(edge)
  })

  it('classifies two fingers moving together as slice scrolling', () => {
    expect(classifyMobileTwoFingerGesture({
      initialCenter: { x: 50, y: 50 },
      initialDistance: 80,
      currentCenter: { x: 52, y: 82 },
      currentDistance: 81
    })).toBe('scroll')
  })

  it('classifies fingers moving apart as zoom even when the center also moves', () => {
    expect(classifyMobileTwoFingerGesture({
      initialCenter: { x: 50, y: 50 },
      initialDistance: 80,
      currentCenter: { x: 54, y: 60 },
      currentDistance: 105
    })).toBe('zoom')
  })

  it('keeps small ambiguous movement pending', () => {
    expect(classifyMobileTwoFingerGesture({
      initialCenter: { x: 50, y: 50 },
      initialDistance: 80,
      currentCenter: { x: 52, y: 54 },
      currentDistance: 82
    })).toBe('pending')
  })
})
