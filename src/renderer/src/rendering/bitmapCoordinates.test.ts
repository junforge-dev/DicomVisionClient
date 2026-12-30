import { describe, expect, it } from 'vitest'
import { getAnnotationPointerProjection } from '../composables/annotations/annotationProjection'
import { drawingPoint, drawingRect, visibleRaster } from './bitmapCoordinates'

function fixture() {
  const pane = document.createElement('div')
  pane.className = 'viewer-viewport'
  const old = document.createElement('img')
  old.className = 'viewer-image viewer-image-buffer'
  const image = old.cloneNode() as HTMLImageElement
  image.classList.add('viewer-image-buffer--active')
  Object.defineProperties(image, {naturalWidth: {value: 360}, naturalHeight: {value: 200}})
  image.getBoundingClientRect = () => new DOMRect(10, 20, 180, 160)
  pane.append(old, image)
  return { pane, image }
}

describe('displayed bitmap coordinates', () => {
  it('uses sample centers for the active buffer including CSS letterboxing', () => {
    const { pane, image } = fixture()
    expect(visibleRaster(pane)).toBe(image)
    const rect = drawingRect(image)
    expect([rect.left, rect.top, rect.width, rect.height]).toEqual([10.25, 50.25, 180, 100])
    const pointer = { clientX: 80.25, clientY: 80.25, target: pane } as unknown as PointerEvent
    expect(getAnnotationPointerProjection(pointer)).toMatchObject({
      screenPoint: { x: 80.25, y: 80.25 }, sourcePoint: { x: 140/360, y: 60/200 },
      frame: { left: 10.25, top: 50.25, width: 180, height: 100 }
    })
    expect(drawingPoint({clientX:10,clientY:50}, image)).toEqual({x:0,y:0})
    expect(drawingPoint({clientX:190,clientY:150}, image)).toEqual({x:359/360,y:199/200})
  })

  it('keeps the edge coordinates already used by a numeric slice even with a retained remote image', () => {
    const { pane } = fixture()
    const canvas = document.createElement('canvas')
    canvas.className = 'viewer-numeric-slice'
    canvas.width = 360
    canvas.height = 200
    canvas.getBoundingClientRect = () => new DOMRect(10, 50, 180, 100)
    pane.append(canvas)
    expect(visibleRaster(pane)).toBe(canvas)
    expect(drawingPoint({clientX:100,clientY:100},canvas)).toEqual({x:.5,y:.5})
    expect(drawingPoint({clientX:190,clientY:150},canvas)).toEqual({x:1,y:1})
  })
})
