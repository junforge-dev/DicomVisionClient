import { afterEach, describe, expect, it } from 'vitest'
import type { ViewOperationPayload } from '../../services/socket'
import type { SliceHeader } from './protocol'
import { acceptSlice, applyLocalSliceOperation, clearSliceViewports, getSliceViewport, prepareSliceOperation, releaseSliceViewport, resizeSliceViewport } from './runtime'
import { displayMatrix, patientToScreen } from './geometry'

function header(): SliceHeader {
  return { protocol: 'slice-v1', viewId: 'rotation', requestId: '', generation: 0,
    frameId: 'frame', dataVersion: 'data', byteOrder: 'little',
    geometry: { width: 100, height: 100, spacing: [1, 2], frameOfReferenceUid: 'patient',
      pixelToPatient: [[0, 0, 1, 10], [1, 0, 0, 20], [0, 2, 0, 30], [0, 0, 0, 1]],
      patientToPixel: [[0, 1, 0, -20], [0, 0, .5, -15], [1, 0, 0, -10], [0, 0, 0, 1]] },
    layers: [{ key: 'image', dtype: 'float32', channels: 1, byteOffset: 0, byteLength: 40000, unit: 'HU', monochrome1: false }],
    metadata: { viewType: 'MPR', mprRevision: 12, mprSamplingRevision: 3, renderRevision: 1 } }
}
function install(h = header()) {
  acceptSlice(h, new Float32Array(10000).buffer)
  resizeSliceViewport('rotation', 400, 400)
  return h
}
function pointer(actionType: 'start' | 'move' | 'end', x: number, y: number): ViewOperationPayload {
  return { viewId: 'rotation', opType: 'rotate3d', actionType, interactionId: 'drag',
    x: x / 400, y: y / 400, canvasX: x, canvasY: y, canvasWidth: 400, canvasHeight: 400 }
}
afterEach(clearSliceViewports)

describe('numeric MPR model rotation', () => {
  it('maps an 80px local pan and 90 degree pointer arc to physical patient points', () => {
    install()
    expect(applyLocalSliceOperation({ viewId: 'rotation', opType: 'pan', x: 80, y: 0 })).toBe(true)
    const start = pointer('start', 330, 200)
    expect(applyLocalSliceOperation(start)).toBe(false)
    const prepared = prepareSliceOperation(start)!
    expect(prepared).toMatchObject({ coordinateSpace: 'patient-lps', expectedMprRevision: 12,
      expectedMprSamplingRevision: 3, patientAnchor: [10, 94.5, 129], patientPoint: [10, 94.5, 129] })
    const end = prepareSliceOperation(pointer('end', 280, 250))!
    expect(end.patientPoint).toEqual([10, 69.5, 154])
    expect(end.patientAnchor).toEqual(prepared.patientAnchor)
    expect(prepareSliceOperation(pointer('move', 280, 250))).toBeNull()
  })

  it.each([[false, false], [true, false], [false, true], [true, true]])(
    'shares crosshair mapping with zoom, rotation and flips (%s, %s)', (flipX, flipY) => {
      install()
      applyLocalSliceOperation({ viewId: 'rotation', opType: 'transform2d', x: 80, y: -30,
        zoom: 1.8, rotationDegrees: 37, hor_flip: flipX, ver_flip: flipY })
      const view = getSliceViewport('rotation')!
      const point: [number, number, number] = [10, 90, 140]
      const screen = patientToScreen(point, view.frame.header.geometry,
        displayMatrix(view.frame.header.geometry, view.display.transform, 400, 400))!
      const raw = pointer('start', screen[0], screen[1])
      const rotation = prepareSliceOperation(raw)!
      const crosshair = prepareSliceOperation({ ...raw, opType: 'crosshair' })!
      expect(rotation.patientPoint).toEqual(crosshair.patientPoint)
      rotation.patientPoint!.forEach((value, index) => expect(value).toBeCloseTo(point[index], 10))
    })

  it('keeps anchor and current point in the start frame across rotated previews', () => {
    const h = install()
    const start = prepareSliceOperation(pointer('start', 250, 200))!
    const preview = structuredClone(h)
    preview.frameId = 'rotated'; preview.metadata.renderRevision = 2
    preview.metadata.mprRevision = 14; preview.metadata.mprSamplingRevision = 4
    preview.geometry.pixelToPatient = [[1, 0, 0, 100], [0, 0, 1, 200], [0, -2, 0, 300], [0, 0, 0, 1]]
    acceptSlice(preview, new Float32Array(10000).buffer)
    const move = prepareSliceOperation(pointer('move', 200, 250))!
    expect(move).toMatchObject({ expectedMprSamplingRevision: 3, patientPoint: [10, 69.5, 154] })
    expect(move.patientAnchor).toEqual(start.patientAnchor)
    expect(prepareSliceOperation({ ...pointer('end', 200, 250), interactionId: 'foreign' })).toBeNull()
    expect(prepareSliceOperation(pointer('end', 150, 200))!.patientPoint).toEqual([10, 44.5, 129])
  })

  it.each(['reset', 'release', 'clear'] as const)('discards the session on %s', action => {
    install()
    prepareSliceOperation(pointer('start', 250, 200))
    if (action === 'reset') applyLocalSliceOperation({ viewId: 'rotation', opType: 'reset', subOpType: 'rotate3d' })
    else if (action === 'release') { releaseSliceViewport('rotation'); install() }
    else { clearSliceViewports(); install() }
    expect(prepareSliceOperation(pointer('end', 200, 250))).toBeNull()
  })

  it('rejects unavailable geometry instead of forwarding stale canvas coordinates', () => {
    const h = header(); h.geometry.pixelToPatient = h.geometry.patientToPixel = null
    install(h)
    expect(prepareSliceOperation(pointer('start', 250, 200))).toBeNull()
  })

  it('leaves legacy volume rotation and rotation reset payloads untouched', () => {
    const raw = { ...pointer('start', 250, 200), viewId: 'volume' }
    expect(prepareSliceOperation(raw)).toEqual(raw)
    install()
    const reset = { viewId: 'rotation', opType: 'reset', subOpType: 'rotate3d' } as const
    expect(applyLocalSliceOperation(reset)).toBe(false)
    expect(prepareSliceOperation(reset)).toEqual(reset)
  })

  it('supports normalized-only pointers and an end without a release coordinate', () => {
    install()
    const start = prepareSliceOperation({ viewId: 'rotation', opType: 'rotate3d', actionType: 'start', x: .625, y: .5 })!
    expect(start.patientAnchor).toEqual([10, 94.5, 129])
    const move = prepareSliceOperation({ viewId: 'rotation', opType: 'rotate3d', actionType: 'move', x: .5, y: .625 })!
    const end = prepareSliceOperation({ viewId: 'rotation', opType: 'rotate3d', actionType: 'end' })!
    expect(end.patientPoint).toEqual(move.patientPoint)
    expect(end.interactionId).toBe(start.interactionId)
    expect(prepareSliceOperation(pointer('move', 200, 250))).toBeNull()
  })

  it('clears an owning end rejected after source replacement', () => {
    const h = install()
    prepareSliceOperation(pointer('start', 250, 200))
    h.dataVersion = 'replacement'; h.metadata.renderRevision = 2
    acceptSlice(h, new Float32Array(10000).buffer)
    expect(prepareSliceOperation(pointer('end', 200, 250))).toBeNull()
    expect(prepareSliceOperation(pointer('move', 200, 250))).toBeNull()
    expect(prepareSliceOperation({ ...pointer('start', 250, 200), interactionId: 'new' })).not.toBeNull()
  })
})
