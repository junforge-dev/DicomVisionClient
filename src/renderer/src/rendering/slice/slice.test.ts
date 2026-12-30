import { describe, expect, it, vi } from 'vitest'
import { decodeHttpSlice, decodeSlice, type SliceHeader } from './protocol'
import { displayMatrix, invertDisplay, patientToScreen, project2, screenToPatient } from './geometry'
import { colorAt, initialDisplay, sampleLayer, windowIndex } from './display'
import { numericExportMeasurements } from './measurements'
import { LatestSliceQueue, SliceCache } from './cache'
import { canvasNormalizedPointToWorld, worldPointToCanvasNormalized } from '../../composables/measurements/mprVoiGeometry'
import { acceptSlice, applyLocalSliceOperation, clearSliceViewports, copySliceDisplays, getSliceViewport, hoverSlice, prepareSliceOperation, releaseSliceViewport, resizeSliceViewport, slicePresentation, subscribeSlices } from './runtime'

function header(): SliceHeader {
  return { protocol: 'slice-v1', viewId: 'test', requestId: 'r1', generation: 1, frameId: 'frame1', dataVersion: 'v1', byteOrder: 'little',
    geometry: { width: 2, height: 2, spacing: [.5, 2], frameOfReferenceUid: 'patient',
      pixelToPatient: [[.5,0,0,10], [0,2,0,20], [0,0,1,30], [0,0,0,1]],
      patientToPixel: [[2,0,0,-20], [0,.5,0,-10], [0,0,1,-30], [0,0,0,1]] },
    layers: [{ key: 'image', dtype: 'float32', channels: 1, byteOffset: 0, byteLength: 16, unit: 'HU', monochrome1: false }],
    metadata: { window_info: { ww: 1, wl: .5 }, renderRevision: 1 } }
}
const samples = () => new Float32Array([0, .25, .5, NaN]).buffer

describe('numeric hover over the displayed bitmap', () => {
  it.each([[162.40625, 320], [320, 162.75], [200.25, 162.75]])(
    'keeps the painted canvas at %f by %f when the workspace repeats its integer size',
    (width, height) => {
      const view = acceptSlice(header(), samples())!
      resizeSliceViewport('test', width, height, 'canvas')
      const repaint = vi.fn()
      const stop = subscribeSlices(repaint, 'display')
      try {
        const w = Math.floor(width), h = Math.floor(height)
        resizeSliceViewport('test', w, h)
        expect(repaint).not.toHaveBeenCalled()
        expect([view.width, view.height]).toEqual([width, height])

        // Even within the same layout cell an actual canvas resize is authoritative.
        resizeSliceViewport('test', w, h, 'canvas')
        expect([view.width, view.height]).toEqual([w, h])
        expect(repaint).toHaveBeenCalledTimes(1)
        resizeSliceViewport('test', w + 1, h)
        expect([view.width, view.height]).toEqual([w + 1, h])
        expect(repaint).toHaveBeenCalledTimes(2)
      } finally { stop(); clearSliceViewports() }
    }
  )

  it('reports the same one-based positions as remote rendering without losing zero HU', () => {
    acceptSlice(header(), samples())
    try {
      resizeSliceViewport('test', 400, 400)
      expect(hoverSlice('test', 175/400, .25)).toMatchObject({
        col: 1, row: 1, pixelValue: 0, displayText: 'X:1 Y:1 0.000 HU'
      })
      expect(hoverSlice('test', 225/400, .25)).toMatchObject({ col: 2, row: 1, pixelValue: .25 })
      expect(hoverSlice('test', 175/400, .75)).toMatchObject({ col: 1, row: 2, pixelValue: .5 })
    } finally { clearSliceViewports() }
  })

  it.each([1, 2])('includes the last displayed row and column but not a margin at DPR %i', dpr => {
    vi.stubGlobal('devicePixelRatio', dpr)
    acceptSlice(header(), new Float32Array([0, .25, .5, .75]).buffer)
    try {
      resizeSliceViewport('test', 100, 400)
      expect(hoverSlice('test', 0, 0)).toMatchObject({ row: 1, col: 1, pixelValue: 0 })
      expect(hoverSlice('test', 1, 0)).toMatchObject({ row: 1, col: 2, pixelValue: .25 })
      expect(hoverSlice('test', 0, 1)).toMatchObject({ row: 2, col: 1, pixelValue: .5 })
      expect(hoverSlice('test', 1, 1)).toMatchObject({ row: 2, col: 2, pixelValue: .75 })
      // The same source extent followed by a black column is outside.
      resizeSliceViewport('test', 400, 400)
      expect(hoverSlice('test', 250/400, 1)).toMatchObject({ row: 0, col: 0, pixelValue: null })
      expect(hoverSlice('test', 249.999/400, 1)).toMatchObject({ row: 2, col: 2, pixelValue: .75 })
    } finally { clearSliceViewports(); vi.unstubAllGlobals() }
  })

  it.each([1, 2, 3])('ignores a sample on black margin at device scale %i', dpr => {
    vi.stubGlobal('devicePixelRatio', dpr)
    const view = acceptSlice(header(), samples())!
    try {
      resizeSliceViewport('test', 400, 400)
      // Cell support [150.375, 250.375). The point is inside but the pixel
      // center is at 250.5 (DPR 1), or 250.25 at the renderer's DPR cap of 2.
      view.display.transform.pan = [.375, 0]
      const edge = hoverSlice('test', 250.125/400, .25)
      if (dpr === 1) expect(edge).toMatchObject({ pixelValue: null, displayText: null })
      else expect(edge).toMatchObject({ pixelValue: .25 })
      expect(hoverSlice('test', 250.375/400, .25)).toMatchObject({ pixelValue: null, displayText: null })
      expect(hoverSlice('test', 150.125/400, .25)).toMatchObject({ pixelValue: null, displayText: null })
    } finally { clearSliceViewports(); vi.unstubAllGlobals() }
  })
})

describe('linear sampling at a window boundary', () => {
  it.each([112, -1023, 1000.25])('keeps a constant %s exact even at a padding edge', value => {
    const layer = header().layers[0]
    for (const mask of [0, 1, 5, 7, 13, 14]) {
      const pixels = new Float32Array(Array.from({ length: 4 }, (_, i) => mask & (1 << i) ? NaN : value))
      for (let i = 1; i < 43; ++i) {
        expect(sampleLayer(pixels, layer, 2, 2, i / 43, (43 - i) / 43, true)).toEqual([value])
      }
    }
  })

  it('excludes zero weights and leaves real sub-unit gradients intact', () => {
    const layer = header().layers[0]
    const sample = (values: number[], x: number, y: number) =>
      sampleLayer(new Float32Array(values), layer, 2, 2, x, y, true)
    expect(sample([NaN, 7, NaN, 9], 0, .1)).toBeNull()
    expect(sample([112, 3, 112, 4], 0, .3)).toEqual([112])
    expect(sample([112, 112.25, 112, 112.25], .25, .5)).toEqual([112.0625])
    expect(sample([NaN, 1, 2, 3], .5, .5)).toEqual([2])
    expect(sample([0, 1, 0, 1], .00000001, 0)).toEqual([.00000001])
  })
})

describe('slice-v1 protocol', () => {
  it('preserves unwindowed fractional samples and invalid values', () => {
    const frame = decodeSlice(header(), samples())
    expect([...frame.layers[0].values]).toEqual([0, .25, .5, NaN])
  })
  it('accepts HTTP JSON plus unaligned little-endian binary', () => {
    const metadata = new TextEncoder().encode(JSON.stringify(header()))
    const wire = new Uint8Array(4 + metadata.length + 16)
    new DataView(wire.buffer).setUint32(0, metadata.length, true)
    wire.set(metadata, 4); wire.set(new Uint8Array(samples()), 4 + metadata.length)
    expect(decodeHttpSlice(wire.buffer).layers[0].values[2]).toBe(.5)
  })
  it('rejects truncated, overlapping and oversized layers', () => {
    expect(() => decodeSlice(header(), new ArrayBuffer(12))).toThrow()
    const invalid = header(); invalid.layers[0].byteOffset = 4
    expect(() => decodeSlice(invalid, samples())).toThrow()
    invalid.geometry.width = 1e12
    expect(() => decodeSlice(invalid, samples())).toThrow()
  })
})

describe('patient geometry and display', () => {
  it.each([0, 37, 90])('aligns MPR segmentation with numeric pixel centers at rotation %s', (rotation) => {
    clearSliceViewports()
    const h = header()
    h.metadata.mprPlane = {
      viewport: 'mpr-ax', centerWorld: [10.25, 21, 30], cursorCenterWorld: [10.25, 21, 30],
      rowWorld: [0, 1, 0], colWorld: [1, 0, 0], normalWorld: [0, 0, 1],
      row: [0, 1, 0], col: [1, 0, 0], normal: [0, 0, 1],
      pixelSpacingRowMm: 2, pixelSpacingColMm: .5, pixelSpacingNormalMm: 1,
      outputShape: [2, 2], isOblique: false
    }
    acceptSlice(h, samples()); resizeSliceViewport('test', 970, 570)
    const view = getSliceViewport('test')!
    view.display.transform = { zoom: 2.4, pan: [71, -32], rotation, flipX: true, flipY: false }
    const plane = slicePresentation(view).mprPlane!
    const matrix = displayMatrix(h.geometry, view.display.transform, view.width, view.height)
    const frame = { width: view.width, height: view.height }
    for (const point of [[10, 20, 30], [10.5, 20, 30], [10.5, 22, 30], [10, 22, 30]] as const) {
      const screen = patientToScreen(point, h.geometry, matrix)!
      const overlay = worldPointToCanvasNormalized(plane, [...point], frame)
      expect(overlay.x * view.width).toBeCloseTo(screen[0], 2)
      expect(overlay.y * view.height).toBeCloseTo(screen[1], 2)
      const hit = canvasNormalizedPointToWorld(plane, { x: screen[0] / view.width, y: screen[1] / view.height }, frame)
      hit.forEach((value, axis) => expect(value).toBeCloseTo(point[axis], 3))
    }
    clearSliceViewports()
  })
  it('uses one reversible transform for every rotated/flipped handle', () => {
    const geometry = header().geometry
    for (const rotation of [-150, -45, 0, 25, 90]) for (const flipX of [false, true]) {
      const matrix = displayMatrix(geometry, { zoom: 6, pan: [71,-32], rotation, flipX, flipY: true }, 970, 570)
      for (const point of [[0,0], [1,0], [1,1], [0,1]] as const) {
        const screen = project2(matrix, point)
        const patient = screenToPatient(screen, geometry, matrix)!
        const roundTrip = patientToScreen(patient, geometry, matrix)!
        expect(roundTrip[0]).toBeCloseTo(screen[0], 10); expect(roundTrip[1]).toBeCloseTo(screen[1], 10)
        const pixel = project2(invertDisplay(matrix), screen)
        expect(pixel[0]).toBeCloseTo(point[0], 10); expect(pixel[1]).toBeCloseTo(point[1], 10)
      }
    }
  })
  it('keeps PET windows smaller than one and masks invalid samples', () => {
    const frame = decodeSlice(header(), samples()), display = initialDisplay(frame)
    display.layers.image.width = .5; display.layers.image.center = .25
    expect(windowIndex(.25, display.layers.image)).toBe(127)
    expect(colorAt(frame, display, 1, 1)).toEqual([0,0,0])
    expect(colorAt(frame, display, 0, 1)).toEqual([255,255,255])
  })
  it('does not invent patient coordinates when geometry is absent', () => {
    const geometry = { ...header().geometry, pixelToPatient: null, patientToPixel: null, spacing: null }
    expect(screenToPatient([20,40], geometry, [1,0,0,1,0,0])).toBeNull()
  })
})

describe('bounded cache and latest-only sampling', () => {
  it('cannot present a late frame or fetch a superseded position after a pane is hidden',async ()=>{
    const frame=decodeSlice(header(),samples()),present=vi.fn(),failure=vi.fn()
    let resolve!:(f:typeof frame)=>void
    const fetch=vi.fn(()=>new Promise<typeof frame>(r=>{resolve=r}))
    const queue=new LatestSliceQueue(new SliceCache(128),fetch,present,failure)
    queue.request('old','old');queue.request('skipped','skipped');queue.invalidate()
    resolve(frame);await Promise.resolve()
    expect(fetch).toHaveBeenCalledTimes(1);expect(present).not.toHaveBeenCalled()
    queue.request('visible','visible');resolve(frame);await Promise.resolve()
    expect(fetch).toHaveBeenCalledTimes(2);expect(present).toHaveBeenCalledTimes(1);expect(failure).not.toHaveBeenCalled()
    queue.dispose()
  })
  it('enforces byte limits with LRU eviction', () => {
    const cache = new SliceCache(32), frame = decodeSlice(header(), samples())
    cache.put('a', frame); cache.put('b', frame); cache.get('a'); cache.put('c', frame)
    expect(cache.get('b')).toBeUndefined(); expect(cache.byteLength).toBe(32)
    cache.clear(); expect(cache.byteLength).toBe(0)
  })
  it('replaces the pending request and never presents stale responses', async () => {
    let finish!: (value: ReturnType<typeof decodeSlice>) => void
    const frame = decodeSlice(header(), samples())
    const fetch = vi.fn(() => new Promise<ReturnType<typeof decodeSlice>>(resolve => { finish = resolve }))
    const present = vi.fn(), queue = new LatestSliceQueue(new SliceCache(128), fetch, present, vi.fn())
    queue.request('a', 'a'); queue.request('b', 'b'); queue.request('c', 'c')
    expect(fetch).toHaveBeenCalledTimes(1)
    finish(frame); await Promise.resolve()
    expect(fetch).toHaveBeenLastCalledWith('c', 3); expect(present).not.toHaveBeenCalled()
    finish(frame); await Promise.resolve()
    expect(present).toHaveBeenCalledTimes(1)
    queue.request('c', 'c'); expect(fetch).toHaveBeenCalledTimes(2)
    queue.dispose()
  })
})

describe('local display state isolation', () => {
  it('preserves fractional MR windows through zero-motion and fine window drags', () => {
    clearSliceViewports()
    const h = header()
    h.metadata.modality = 'MR'
    h.metadata.window_info = { ww: .08, wl: 0 }
    h.layers[0].unit = 'a.u.'
    h.layers[0].monochrome1 = true
    acceptSlice(h, samples())
    applyLocalSliceOperation({ viewId: 'test', opType: 'window', actionType: 'start' })
    applyLocalSliceOperation({ viewId: 'test', opType: 'window', actionType: 'move', x: 0, y: 0 })
    expect(getSliceViewport('test')!.display.layers.image.width).toBe(.08)
    expect(getSliceViewport('test')!.display.layers.image.center).toBe(0)
    applyLocalSliceOperation({ viewId: 'test', opType: 'window', actionType: 'end', x: 1, y: 1 })
    expect(getSliceViewport('test')!.display.layers.image.width).toBeCloseTo(.0802)
    expect(getSliceViewport('test')!.display.layers.image.center).toBeCloseTo(-.0002)
    expect(getSliceViewport('test')!.display.layers.image.invert).toBe(true)
    expect(colorAt(getSliceViewport('test')!.frame, getSliceViewport('test')!.display, 1, 1)).toEqual([0, 0, 0])
  })
  it('carries the camera and palette across 4D phases without replacing the receiving window or frame', () => {
    clearSliceViewports()
    for (const id of ['first-ax', 'first-cor', 'second-ax', 'second-cor']) {
      const h = header(); h.viewId = id; h.frameId = id
      h.metadata.viewType = id.endsWith('ax') ? 'AX' : 'COR'
      acceptSlice(h, samples())
    }
    applyLocalSliceOperation({ viewId: 'first-ax', opType: 'window', ww: 1500, wl: -600 })
    applyLocalSliceOperation({ viewId: 'first-ax', opType: 'pan', x: 24, y: -15 })
    const sources = { ax: 'first-ax', cor: 'first-cor' }, targets = { ax: 'second-ax', cor: 'second-cor' }
    applyLocalSliceOperation({ viewId: 'first-ax', opType: 'pseudocolor', pseudocolorPreset: 'hotiron' })
    const originalFrame = getSliceViewport('second-ax')!.frame
    copySliceDisplays(sources, targets)
    expect(getSliceViewport('second-ax')!.display.transform).toEqual(getSliceViewport('first-ax')!.display.transform)
    expect(getSliceViewport('second-ax')!.display.layers.image).toMatchObject({ width: 1, center: .5, preset: 'hotiron' })
    expect(getSliceViewport('second-ax')!.display).not.toBe(getSliceViewport('first-ax')!.display)
    expect(getSliceViewport('second-cor')!.display.transform.pan).toEqual([0, 0])
    expect(getSliceViewport('second-ax')!.frame).toBe(originalFrame)
    applyLocalSliceOperation({ viewId: 'second-ax', opType: 'window', ww: 350, wl: 40 })
    copySliceDisplays(targets, sources)
    expect(getSliceViewport('first-ax')!.display.layers.image.width).toBe(1500)
    const newer = { ...header(), viewId: 'first-ax', frameId: 'newer', generation: 2 }
    acceptSlice(newer, samples())
    expect(getSliceViewport('first-ax')!.display.layers.image.width).toBe(1500)
  })
  it('applies absolute pan resets locally without changing sampling or other display transforms', () => {
    clearSliceViewports(); acceptSlice(header(), samples())
    const view = getSliceViewport('test')!, frame = view.frame
    applyLocalSliceOperation({ viewId: 'test', opType: 'pan', x: 24, y: -15 })
    applyLocalSliceOperation({ viewId: 'test', opType: 'transform2d', rotationDegrees: 37, zoom: 2, hor_flip: true })
    expect(view.display.transform.pan).toEqual([24, -15])
    expect(applyLocalSliceOperation({ viewId: 'test', opType: 'transform2d', x: 0, y: 0 })).toBe(true)
    expect(view.display.transform).toMatchObject({ pan: [0, 0], rotation: 37, zoom: 2, flipX: true })
    expect(view.frame).toBe(frame)
    applyLocalSliceOperation({ viewId: 'test', opType: 'transform2d', x: 12, y: -8 })
    applyLocalSliceOperation({ viewId: 'test', opType: 'transform2d', x: 0 })
    expect(view.display.transform.pan).toEqual([0, -8])
    expect(slicePresentation(view).transform).toMatchObject({ offsetX: 0, offsetY: -8 })
  })
  it('updates all MPR windows during drag without changing another group', () => {
    clearSliceViewports()
    for (const id of ['ax', 'cor', 'sag', 'other']) {
      const h = header(); h.viewId = id; h.metadata.viewGroupId = id === 'other' ? 'other' : 'mpr'
      acceptSlice(h, samples())
    }
    applyLocalSliceOperation({ viewId: 'ax', opType: 'window', actionType: 'start' })
    applyLocalSliceOperation({ viewId: 'ax', opType: 'window', actionType: 'move', x: 15, y: 5 })
    const expected = getSliceViewport('ax')!.display.layers.image
    expect(getSliceViewport('cor')!.display.layers.image).toEqual(expected)
    expect(getSliceViewport('sag')!.display.layers.image).toEqual(expected)
    expect(getSliceViewport('other')!.display.layers.image.width).toBe(1)
  })
  it('waits for PET MPR conversion and applies it to the same plane without resetting its transform', () => {
    clearSliceViewports()
    const h = header()
    h.layers[0].unit = 'source'
    h.metadata.viewType = 'AX'
    h.metadata.petInfo = { petUnit: 'SUVbw', petWindowMin: 0, petWindowMax: 4, unitOptions: [
      { unit: 'SUVbw', label: 'g/ml', available: true, scale: .01 },
      { unit: 'kBqml', label: 'kBq/ml', available: true, scale: .001 }
    ] } as NonNullable<SliceHeader['metadata']['petInfo']>
    acceptSlice(h, samples())
    applyLocalSliceOperation({ viewId: 'test', opType: 'transform2d', zoom: 2 })
    expect(applyLocalSliceOperation({ viewId: 'test', opType: 'petConfig', petUnit: 'kBqml' })).toBe(false)
    expect(slicePresentation(getSliceViewport('test')!).petInfo?.petUnit).toBe('SUVbw')
    const next = structuredClone(h)
    Object.assign(next.metadata.petInfo!, { petUnit: 'kBqml', petWindowMax: 40 })
    acceptSlice(next, samples())
    const view = getSliceViewport('test')!
    expect(slicePresentation(view).petInfo).toMatchObject({ petUnit: 'kBqml', petWindowMax: 40 })
    expect(view.display.layers.image.scale).toBe(.001)
    expect(view.display.transform.zoom).toBe(2)
    clearSliceViewports()
  })
  function prepareCheckedPet(id = 'test', type = 'PET', group?: string) {
    const h = header()
    h.viewId = id
    h.layers[0].unit = 'source'
    Object.assign(h.metadata, {
      viewType: type, viewGroupId: group, petInfo: {
        supportsPetWindowCheck: true, petUnit: 'SUVbw', petWindowMin: -3, petWindowMax: 17, controlWindowMax: 30,
        unitOptions: [
          { unit: 'source', label: 'CNTS', available: true, scale: 1, autoWindowMin: 0, autoWindowMax: 20000 },
          { unit: 'SUVbw', label: 'SUVbw', available: true, scale: .001, offset: -3, autoWindowMin: -3, autoWindowMax: 17 }
        ]
      }
    })
    acceptSlice(h, samples())
    return getSliceViewport(id)!
  }
  const checkedPet = { viewId: 'test', opType: 'petConfig', expectedPetUnit: 'SUVbw', expectedDataVersion: 'v1' } as const
  it.each([[-5, -1], [-3, 12], [7, 21], [-3, 163], [0, 5]])(
    'preserves a signed PET interval %d..%d, even on the next window drag', (low, high) => {
      clearSliceViewports()
      const view = prepareCheckedPet()
      const reject = vi.fn()
      const cap = Math.max(high + 1, 30)
      expect(applyLocalSliceOperation({
        ...checkedPet, petWindowMin: low, petWindowMax: high, petControlWindowMax: cap
      }, reject)).toBe(true)
      expect(reject).not.toHaveBeenCalled()
      expect(slicePresentation(view).petInfo).toMatchObject({ petWindowMin: low, petWindowMax: high, controlWindowMax: cap })
      applyLocalSliceOperation({ viewId: 'test', opType: 'window', actionType: 'start' })
      applyLocalSliceOperation({ viewId: 'test', opType: 'window', actionType: 'end', y: 2 })
      expect(slicePresentation(view).petInfo?.petWindowMin).toBeCloseTo(low, 6)
      expect(slicePresentation(view).petInfo!.petWindowMax!).toBeLessThan(high)
    }
  )
  it.each([{ expectedPetUnit: 'source' }, { expectedDataVersion: 'v2' }, { expectedPetUnit: '' },
    { petWindowMin: 25 }, { petWindowMax: NaN }, { petWindowMin: 4 - 1e-9 }, { petUnit: 'source' }])(
    'rejects stale or invalid checked PET operations %o without forwarding or relabeling', overrides => {
      clearSliceViewports()
      const view = prepareCheckedPet()
      const before = structuredClone(view.display)
      const reject = vi.fn()
      expect(applyLocalSliceOperation({ ...checkedPet, petWindowMin: -2, petWindowMax: 4, ...overrides }, reject)).toBe(true)
      expect(reject).toHaveBeenCalledOnce()
      expect(view.display).toEqual(before)
    }
  )
  it('propagates a checked PET range only to matching MPR planes and resets on a converted frame', () => {
    clearSliceViewports()
    const ax = prepareCheckedPet('test', 'AX', 'pet')
    const cor = prepareCheckedPet('cor', 'COR', 'pet')
    const sag = prepareCheckedPet('sag', 'SAG', 'pet')
    const other = prepareCheckedPet('other', 'AX', 'other')
    const untouched = structuredClone(other.display)
    expect(applyLocalSliceOperation({ ...checkedPet, petWindowMin: 4, petWindowMax: 37, petControlWindowMax: 60 })).toBe(true)
    for (const pane of [ax, cor, sag]) {
      expect(slicePresentation(pane).petInfo).toMatchObject({ petWindowMin: 4, petWindowMax: 37, controlWindowMax: 60 })
    }
    expect(other.display).toEqual(untouched)
    expect(applyLocalSliceOperation({ ...checkedPet, petUnit: 'source' })).toBe(false)
    expect(slicePresentation(ax).petInfo?.petUnit).toBe('SUVbw')
  })

  it('preserves the selected physical PET default while keeping manual control zero-based', () => {
    clearSliceViewports()
    const h = header()
    h.layers[0].unit = 'source'
    h.metadata.petInfo = { petUnit: 'source', petWindowMin: 0, petWindowMax: 20, unitOptions: [
      { unit: 'source', label: 'CNTS', available: true, scale: 1, autoWindowMin: 0, autoWindowMax: 20 },
      { unit: 'SUVbw', label: 'SUVbw', available: true, scale: .001, offset: -3, autoWindowMin: -3, autoWindowMax: 17 }
    ] } as NonNullable<SliceHeader['metadata']['petInfo']>
    acceptSlice(h, samples())
    const view = getSliceViewport('test')!
    applyLocalSliceOperation({ viewId: 'test', opType: 'petConfig', petUnit: 'SUVbw' })
    expect(slicePresentation(view).petInfo).toMatchObject({ petWindowMin: -3, petWindowMax: 17 })
    expect(view.display.layers.image).toMatchObject({ width: 20, center: 7 })
    applyLocalSliceOperation({ viewId: 'test', opType: 'petConfig', petControlWindowMax: 25 })
    expect(slicePresentation(view).petInfo).toMatchObject({ petWindowMin: -3, petWindowMax: 17 })
    applyLocalSliceOperation({ viewId: 'test', opType: 'petConfig', petControlWindowMax: 14 })
    expect(slicePresentation(view).petInfo).toMatchObject({ petWindowMin: 0, petWindowMax: 14 })
    applyLocalSliceOperation({ viewId: 'test', opType: 'petConfig', petUnit: 'SUVbw', petWindowMin: -3, petWindowMax: 6 })
    expect(slicePresentation(view).petInfo).toMatchObject({ petWindowMin: 0, petWindowMax: 6 })
  })

  it('keeps a signed automatic PET range across opacity changes in every fusion pane', () => {
    clearSliceViewports()
    const h = header()
    h.layers = [{ ...h.layers[0], key: 'ct' }, { ...h.layers[0], key: 'pet', byteOffset: 16, unit: 'source' }]
    h.metadata.viewGroupId = 'signed-group'
    h.metadata.fusionInfo = { paneRole: 'fusion-overlay-ax', ctSeriesId: 'ct', petSeriesId: 'pet',
      petPseudocolorPreset: 'hotiron', petWindowMin: 0, petWindowMax: 20, alpha: .5, revision: 1,
      registration: { translateRowMm: 0, translateColMm: 0, rotationDegrees: 0, saved: false } }
    h.metadata.petInfo = { petUnit: 'source', petWindowMin: 0, petWindowMax: 20, unitOptions: [
      { unit: 'source', label: 'CNTS', available: true, scale: 1, autoWindowMin: 0, autoWindowMax: 20 },
      { unit: 'SUVbw', label: 'SUVbw', available: true, scale: .001, offset: -3, autoWindowMin: -3, autoWindowMax: 17 }
    ] } as NonNullable<SliceHeader['metadata']['petInfo']>
    acceptSlice(h, new Float32Array([0,20,40,60, 10,20,30,40]).buffer)
    const roles = ['fusion-ct-ax', 'fusion-pet-ax', 'fusion-pet-cor-mip'] as const
    for (const role of roles) {
      const peer = structuredClone(h)
      peer.viewId = role
      peer.layers = [{ ...h.layers[role === 'fusion-ct-ax' ? 0 : 1], byteOffset: 0 }]
      peer.metadata.fusionInfo!.paneRole = role
      acceptSlice(peer, samples())
    }
    for (const change of [{ fusionPetUnit: 'SUVbw' }, { fusionAlpha: .4 },
      { fusionPetUnit: 'SUVbw', fusionPetWindowMin: -3, fusionPetWindowMax: 17 }]) {
      expect(applyLocalSliceOperation({ viewId: 'test', opType: 'fusionConfig', ...change })).toBe(true)
      for (const role of ['test', ...roles]) {
        const peer = getSliceViewport(role)!
        const presentation = slicePresentation(peer)
        expect(presentation.petInfo).toMatchObject({ petWindowMin: -3, petWindowMax: 17 })
        expect(presentation.fusionInfo).toMatchObject({ petWindowMin: -3, petWindowMax: 17 })
        if (role !== 'fusion-ct-ax') expect(peer.display.layers.pet).toMatchObject({ width: 20, center: 7 })
      }
    }
    applyLocalSliceOperation({ viewId: 'test', opType: 'fusionConfig', fusionPetWindowMin: 0, fusionPetWindowMax: 6.25 })
    expect(slicePresentation(getSliceViewport('test')!).petInfo).toMatchObject({ petWindowMin: 0, petWindowMax: 6.25 })
  })

  it('keeps PET zero-based, clamps to the selected unit control and updates auto metadata', () => {
    clearSliceViewports()
    const h = header(); h.layers[0].unit = 'source'
    h.metadata.petInfo = { petUnit: 'SUVbw', petWindowMin: 0, petWindowMax: .5, controlWindowMax: 30, unitOptions: [
      { unit: 'SUVbw', label: 'g/ml', available: true, scale: .01, autoWindowMin: 0, autoWindowMax: .5, controlWindowMax: 30 },
      { unit: 'kBq/ml', label: 'kBq/ml', available: true, scale: .001, autoWindowMin: 0, autoWindowMax: .05, controlWindowMax: 1 }
    ] } as NonNullable<SliceHeader['metadata']['petInfo']>
    acceptSlice(h, samples())
    applyLocalSliceOperation({ viewId: 'test', opType: 'petConfig', petUnit: 'kBq/ml' })
    let pet = slicePresentation(getSliceViewport('test')!).petInfo!
    expect(pet.controlWindowMax).toBe(1); expect(pet.autoWindowMax).toBe(.05)
    applyLocalSliceOperation({ viewId: 'test', opType: 'window', actionType: 'start' })
    applyLocalSliceOperation({ viewId: 'test', opType: 'window', actionType: 'move', x: 55, y: 20 })
    pet = slicePresentation(getSliceViewport('test')!).petInfo!
    expect(pet.petWindowMin).toBe(0); expect(pet.petWindowMax).toBeCloseTo(.085)
    applyLocalSliceOperation({ viewId: 'test', opType: 'window', actionType: 'end', x: 1e6, y: 0 })
    pet = slicePresentation(getSliceViewport('test')!).petInfo!
    expect(pet.petWindowMin).toBe(0); expect(pet.petWindowMax).toBe(1)
  })
  it('stores local line measurements in patient coordinates and restores them on cached frames', () => {
    clearSliceViewports(); acceptSlice(header(), samples()); resizeSliceViewport('test', 400, 400)
    const view = getSliceViewport('test')!
    const matrix = displayMatrix(view.frame.header.geometry, view.display.transform, 400, 400)
    const points = [[0, 0], [1, 1]].map(p => { const s = project2(matrix, p as [number, number]); return { x: s[0] / 400, y: s[1] / 400 } })
    expect(applyLocalSliceOperation({ viewId: 'test', opType: 'measurement', subOpType: 'line', actionType: 'end', points, measurementId: 'line' })).toBe(true)
    expect(slicePresentation(view).measurements?.[0].labelLines).toEqual(['2.1 mm'])
    applyLocalSliceOperation({ viewId: 'test', opType: 'transform2d', rotationDegrees: 30, zoom: 2 })
    expect(slicePresentation(view).measurements?.[0].points).not.toEqual(points)
    expect(slicePresentation(view).measurements?.[0].labelLines).toEqual(['2.1 mm'])
    const next = header(); next.frameId = 'different'
    acceptSlice(next, samples()); expect(slicePresentation(getSliceViewport('test')!).measurements).toEqual([])
    acceptSlice(header(), samples()); expect(slicePresentation(getSliceViewport('test')!).measurements).toHaveLength(1)
    applyLocalSliceOperation({ viewId: 'test', opType: 'measurement', actionType: 'delete', measurementId: 'line' })
    expect(slicePresentation(getSliceViewport('test')!).measurements).toEqual([])
  })
  it.each(['view', 'all'])('does not replay the discarded MPR segmentation revision during %s reset', subOpType => {
    clearSliceViewports()
    const frames = ['ax','cor','sag'].map(id => {
      const old = header()
      old.viewId = id
      Object.assign(old.metadata, {
        viewGroupId: 'mpr', viewType: id.toUpperCase(), mprPlane: { viewport: 'mpr-' + id },
        mprRevision: 19, mprSegmentationConfig: { clientRevision: 2 },
        mprSegmentationOverlay: { voxels: [1] }
      })
      return acceptSlice(old, samples())!
    })
    const revisions = new Map<string, number>()
    const unsubscribe = subscribeSlices(view => {
      const metadata = slicePresentation(view)
      revisions.set(view.frame.header.viewId, metadata.mprSegmentationConfig?.clientRevision ?? 0)
      expect(metadata.mprSegmentationOverlay).toBeNull()
    })
    try {
      expect(applyLocalSliceOperation({viewId:'ax',opType:'reset',subOpType})).toBe(false)
      expect([...revisions.values()]).toEqual([0, 0, 0])
      // A late layout update must not reattach the old region either.
      for (const view of frames) {
        resizeSliceViewport(view.frame.header.viewId, 512, 512)
        expect(slicePresentation(view).mprSegmentationConfig?.clientRevision ?? 0).toBe(0)
      }
    } finally { unsubscribe(); clearSliceViewports() }
  })

  it('commits all MPR planes before publishing any member of a batch', () => {
    clearSliceViewports()
    const first = header(), second = header()
    first.viewId = 'ax'; second.viewId = 'cor'
    for (const [item, viewport] of [[first, 'mpr-ax'], [second, 'mpr-cor']] as const) {
      item.metadata = { ...item.metadata, viewGroupId: 'group', mprBatchId: 'batch', mprRevision: 2, mprBatchViewportKeys: ['mpr-ax', 'mpr-cor'],
        mprPlane: { viewport } as NonNullable<SliceHeader['metadata']['mprPlane']> }
    }
    const published: string[] = []
    const unsubscribe = subscribeSlices(view => {
      expect(getSliceViewport('ax')).toBeDefined(); expect(getSliceViewport('cor')).toBeDefined()
      published.push(view.frame.header.viewId)
    })
    expect(acceptSlice(first, samples())).toBeNull(); expect(getSliceViewport('ax')).toBeUndefined()
    acceptSlice(second, samples()); expect(published).toEqual(['ax', 'cor'])
    unsubscribe(); clearSliceViewports()
  })
  it('does not revive a closed viewport from a partial first MPR batch', () => {
    clearSliceViewports()
    try {
      const first = header(), second = header()
      first.viewId = 'ax'; second.viewId = 'cor'
      for (const [item, viewport] of [[first, 'mpr-ax'], [second, 'mpr-cor']] as const) {
        item.metadata = { ...item.metadata, viewGroupId: 'group', mprBatchId: 'first', mprRevision: 1,
          mprBatchViewportKeys: ['mpr-ax', 'mpr-cor'], mprPlane: { viewport } as NonNullable<SliceHeader['metadata']['mprPlane']> }
      }
      expect(acceptSlice(first, samples())).toBeNull()
      releaseSliceViewport('ax')
      expect(acceptSlice(second, samples())).toBeNull()
      expect(getSliceViewport('ax')).toBeUndefined()
      expect(getSliceViewport('cor')).toBeUndefined()
    } finally { clearSliceViewports() }
  })

  it('preserves the depth of an absolute patient locate instead of projecting a pointer', () => {
    clearSliceViewports()
    const h = header()
    h.metadata.viewType = 'AX'
    acceptSlice(h, samples()); resizeSliceViewport('test', 400, 500)
    const op = {viewId:'test', opType:'crosshair' as const, subOpType:'locatePatient',
      coordinateSpace:'patient-lps' as const, patientPoint:[3,4,80] as [number,number,number],
      expectedMprSamplingRevision:3, confirmationId:'confirmed'}
    expect(prepareSliceOperation(op)).toEqual(op)
  })
  it('crosshair presentation and drag share the inverse patient transform after local rotation', () => {
    clearSliceViewports()
    const h = header()
    h.metadata.mprRevision = 4
    h.metadata.crosshairPatient = { center: [10.5,20,30], horizontal: [1,0,0], vertical: [0,1,0], horizontalSlab: null, verticalSlab: null }
    acceptSlice(h, samples()); resizeSliceViewport('test', 400, 500)
    applyLocalSliceOperation({ viewId: 'test', opType: 'transform2d', rotationDegrees: 37, hor_flip: true })
    const view = getSliceViewport('test')!, crosshair = slicePresentation(view).mpr_crosshair!
    const payload = prepareSliceOperation({ viewId: 'test', opType: 'crosshair', x: crosshair.centerX, y: crosshair.centerY })!
    expect(payload.coordinateSpace).toBe('patient-lps'); expect(payload.expectedMprRevision).toBe(4)
    payload.patientPoint!.forEach((value, i) => expect(value).toBeCloseTo(h.metadata.crosshairPatient!.center[i], 10))
  })
  it('uses the confirmed sampling revision for segmentation independently of render ordering', () => {
    clearSliceViewports()
    const h = header()
    h.metadata.viewType = 'AX'
    h.metadata.mprRevision = 12
    h.metadata.mprSamplingRevision = 3
    acceptSlice(h, samples())
    const operation = () => prepareSliceOperation({ viewId: 'test', opType: 'mprSegmentation', actionType: 'end' })!
    expect(operation()).toMatchObject({ coordinateSpace: 'patient-lps', expectedMprRevision: 12, expectedMprSamplingRevision: 3 })
    acceptSlice({ ...h, metadata: { ...h.metadata, mprRevision: 15 } }, samples())
    expect(operation()).toMatchObject({ expectedMprRevision: 15, expectedMprSamplingRevision: 3 })
    acceptSlice({ ...h, metadata: { ...h.metadata, mprRevision: 16, mprSamplingRevision: 4 } }, samples())
    expect(operation().expectedMprSamplingRevision).toBe(4)
    delete h.metadata.mprSamplingRevision
    clearSliceViewports(); acceptSlice(h, samples())
    expect(operation().expectedMprSamplingRevision).toBeUndefined()
    expect(operation().expectedMprRevision).toBe(12)
  })
  it.each(['combined', 'reset', 'manual', 'tiny', 'signed', 'invalid'])('keeps the PET interval on every local fusion pane for %s settings', mode => {
    clearSliceViewports()
    const h = header()
    const low = mode === 'signed' ? -3 : 0
    const high = mode === 'tiny' ? 2e-7 : 17
    h.layers = [{ ...h.layers[0], key: 'ct' }, { ...h.layers[0], key: 'pet', byteOffset: 16, unit: 'source' }]
    h.metadata.viewGroupId = 'paired'
    h.metadata.fusionInfo = { paneRole: 'fusion-overlay-ax', ctSeriesId: 'ct', petSeriesId: 'pet', petWindowMin: 0,
      petWindowMax: 1.25, petPseudocolorPreset: 'hotiron', ctWindow: { ww: 400, wl: 40 }, alpha: .5, revision: 1,
      registration: { translateRowMm: 0, translateColMm: 0, rotationDegrees: 0, saved: false } }
    h.metadata.petInfo = { petUnit: 'SUVbw', petWindowMin: 0, petWindowMax: 1.25, controlWindowMax: 1.5,
      autoWindowMin: low, autoWindowMax: high, rangeIsAutoSuggestion: false, unitOptions: [
        { unit: 'SUVbw', label: 'g/ml', available: true, scale: .01, offset: 0,
          autoWindowMin: low, autoWindowMax: high, controlWindowMax: 30 }
      ] } as NonNullable<SliceHeader['metadata']['petInfo']>
    acceptSlice(h, new Float32Array([0, 20, 40, 60, 10, 20, 30, 40]).buffer)
    const ct = structuredClone(h)
    ct.viewId = 'ct-pane'
    ct.layers = [ct.layers[0]]
    ct.metadata.fusionInfo!.paneRole = 'fusion-ct-ax'
    acceptSlice(ct, samples())
    const apply = (op: object) => expect(applyLocalSliceOperation({
      viewId: 'test', opType: 'fusionConfig', ...op
    })).toBe(true)
    const check = (min: number, max: number, control: number, automatic: boolean) => {
      for (const key of ['test', 'ct-pane']) {
        const shown = slicePresentation(getSliceViewport(key)!)
        expect(shown.fusionInfo?.petWindowMin).toBeCloseTo(min, 13)
        expect(shown.fusionInfo?.petWindowMax).toBeCloseTo(max, 13)
        expect(shown.petInfo?.petWindowMin).toBeCloseTo(min, 13)
        expect(shown.petInfo?.petWindowMax).toBeCloseTo(max, 13)
        expect(shown.petInfo?.controlWindowMax).toBe(control)
        expect(shown.petInfo?.rangeIsAutoSuggestion).toBe(automatic)
      }
    }
    if (mode === 'invalid') {
      for (const control of [-1, 0, NaN, Infinity]) {
        expect(applyLocalSliceOperation({
          viewId: 'test', opType: 'fusionConfig', fusionAlpha: .1, fusionPetControlWindowMax: control
        })).toBe(false)
        for (const key of ['test', 'ct-pane']) expect(getSliceViewport(key)!.display.alpha).toBe(.5)
        check(0, 1.25, 1.5, false)
      }
    } else if (mode === 'combined') {
      apply({ fusionPetControlWindowMax: 5, fusionPetWindowMin: 0, fusionPetWindowMax: 3.75 })
      check(0, 3.75, 5, false)
      apply({ fusionPetUnit: 'SUVbw' })
      check(0, 3.75, 5, false)
      apply({ fusionPetUnit: 'SUVbw', fusionPetWindowMin: low, fusionPetWindowMax: high, fusionPetControlWindowMax: 4 })
      check(0, 4, 4, false)
    } else if (mode === 'manual') {
      apply({ fusionPetControlWindowMax: 2e-7 })
      check(0, 1e-6, 1e-6, false)
    } else {
      apply({ fusionPetUnit: 'SUVbw', fusionPetWindowMin: low, fusionPetWindowMax: high })
      if (mode === 'tiny') check(-4e-7, 6e-7, 30, true)
      else check(low, high, 30, true)
      apply({ fusionPetWindowMin: 0, fusionPetWindowMax: high })
      check(0, Math.max(1e-6, high), 30, mode === 'reset')
      apply({ fusionPetWindowMin: 0, fusionPetWindowMax: 0.0002845 })
      check(0, 0.0002845, 30, false)
    }
    clearSliceViewports()
  })

  it('fusion display changes update registered peers locally, but registration still goes to the server', () => {
    clearSliceViewports()
    const h = header()
    h.layers = [{ ...h.layers[0], key: 'ct' }, { ...h.layers[0], key: 'pet', byteOffset: 16, unit: 'source' }]
    h.metadata.viewGroupId = 'fusion-group'
    h.metadata.fusionInfo = { paneRole: 'fusion-overlay-ax', ctSeriesId: 'ct', petSeriesId: 'pet', petPseudocolorPreset: 'hotiron',
      ctWindow: { ww: 400, wl: 40 }, alpha: .5, revision: 1, registration: { translateRowMm: 0, translateColMm: 0, rotationDegrees: 0, saved: false } }
    h.metadata.petInfo = { petUnit: 'SUVbw', petWindowMin: 0, petWindowMax: .5, unitOptions: [
      { unit: 'SUVbw', label: 'g/ml', available: true, scale: .01, offset: 0 }
    ] } as NonNullable<SliceHeader['metadata']['petInfo']>
    acceptSlice(h, new Float32Array([0,20,40,60, 10,20,30,40]).buffer)
    const ct = structuredClone(h)
    ct.viewId = 'ct-pane'; ct.layers = [ct.layers[0]]
    ct.metadata.fusionInfo!.paneRole = 'fusion-ct-ax'
    acceptSlice(ct, samples())
    for (const role of ['fusion-pet-ax', 'fusion-pet-cor-mip'] as const) {
      const petPane = structuredClone(h)
      petPane.viewId = role; petPane.layers = [{ ...h.layers[1], byteOffset: 0 }]
      petPane.metadata.fusionInfo!.paneRole = role
      acceptSlice(petPane, samples())
    }
    resizeSliceViewport('ct-pane', 400, 400)
    const ctView = getSliceViewport('ct-pane')!
    const ctPoint = project2(displayMatrix(ct.geometry, ctView.display.transform, 400, 400), [1, 0])
    const ctHover = hoverSlice('ct-pane', ctPoint[0] / 400, ctPoint[1] / 400)
    expect(ctHover?.pixelValue).toBe(.25)
    expect(ctHover?.valueUnit).toBe('HU')
    resizeSliceViewport('test', 400, 400)
    const petHover = hoverSlice('test', ctPoint[0] / 400, ctPoint[1] / 400)
    expect(petHover?.pixelValue).toBeCloseTo(.2)
    expect(petHover?.valueUnit).toBe('g/ml')
    expect(petHover?.displayText).toContain('CT 20.000 HU')
    expect(petHover?.displayText).toContain('PET 0.200 g/ml')
    expect(slicePresentation(getSliceViewport('ct-pane')!).petInfo?.petWindowMax).toBe(.5)
    expect(getSliceViewport('test')!.display.layers.ct.width).toBe(400)
    expect(applyLocalSliceOperation({ viewId: 'test', opType: 'fusionConfig', fusionAlpha: .8, fusionPetWindowMin: 0, fusionPetWindowMax: .3 })).toBe(true)
    const view = getSliceViewport('test')!
    expect(view.display.layers.pet.width).toBe(.3); expect(view.display.alpha).toBe(.8)
    expect(slicePresentation(view).fusionInfo?.petWindowMax).toBe(.3)
    const ctPet = slicePresentation(getSliceViewport('ct-pane')!).petInfo!
    expect(ctPet.petWindowMin).toBe(0); expect(ctPet.petWindowMax).toBe(.3)
    expect(ctPet.pseudocolorPreset).toBe('hotiron')
    applyLocalSliceOperation({ viewId: 'test', opType: 'pseudocolor', pseudocolorPreset: 'rainbow', fusionPseudocolorTargets: ['fusion-overlay-ax'] })
    expect(view.display.layers.pet.preset).toBe('rainbow')
    expect(view.display.layers.ct.preset).toBe('bw')
    expect(slicePresentation(view).color?.pseudocolorPreset).toBe('rainbow')
    expect(slicePresentation(getSliceViewport('ct-pane')!).color?.pseudocolorPreset).toBe('bw')
    expect(getSliceViewport('ct-pane')!.display.layers.ct.preset).toBe('bw')
    expect(getSliceViewport('fusion-pet-ax')!.display.layers.pet.preset).not.toBe('rainbow')
    applyLocalSliceOperation({ viewId: 'ct-pane', opType: 'pseudocolor', pseudocolorPreset: 'blackbody', fusionPseudocolorTargets: ['fusion-ct-ax', 'fusion-pet-cor-mip'] })
    expect(view.display.layers.ct.preset).toBe('blackbody')
    expect(view.display.layers.pet.preset).toBe('rainbow')
    expect(getSliceViewport('ct-pane')!.display.layers.ct.preset).toBe('blackbody')
    expect(getSliceViewport('fusion-pet-cor-mip')!.display.layers.pet.preset).toBe('blackbody')
    expect(slicePresentation(view).color?.pseudocolorPreset).toBe('rainbow')
    expect(slicePresentation(getSliceViewport('ct-pane')!).color?.pseudocolorPreset).toBe('blackbody')
    expect(slicePresentation(getSliceViewport('fusion-pet-cor-mip')!).color?.pseudocolorPreset).toBe('blackbody')
    // Unrelated PET settings must not restore an old palette from stale group metadata.
    applyLocalSliceOperation({ viewId: 'test', opType: 'fusionConfig', fusionAlpha: .4 })
    expect(view.display.layers.pet.preset).toBe('rainbow')
    expect(applyLocalSliceOperation({ viewId: 'test', opType: 'fusionConfig', fusionManualRegistration: true })).toBe(false)
  })
  it('keeps the displayed image on invalid windows and accepts positive fractional widths', () => {
    clearSliceViewports()
    const view = acceptSlice(header(), samples())!
    const display = structuredClone(view.display)
    const op = { viewId: 'test', opType: 'window' } as const
    for (const bad of [{ ww: -10 }, { ww: 0 }, { ww: NaN }, { wl: Infinity }, { x: NaN }, { y: -Infinity }]) {
      expect(applyLocalSliceOperation({ ...op, ...bad })).toBe(true)
      expect(view.display).toEqual(display)
      expect(view.windowEdited).toBeFalsy()
    }
    expect(applyLocalSliceOperation({ ...op, ww: 0.0147, wl: -2.5 })).toBe(true)
    expect(view.display.layers.image).toMatchObject({ windowFunction: 'LINEAR_EXACT', width: 0.0147, center: -2.5 })
  })
  it('does not apply a linked window or reset to a pending, replaced or differently calibrated numeric slice', () => {
    clearSliceViewports()
    const h = header()
    h.metadata = { ...h.metadata, viewType: 'Stack', supportsWindowCheck: true, windowDomain: '0',
      windowUnit: 'HU', slice_info: { current: 0, total: 2 } }
    const view = acceptSlice(h, samples())!
    const op = { viewId: 'test', opType: 'window', expectedWindowDomain: '0', expectedDataVersion: h.dataVersion } as const
    applyLocalSliceOperation({ ...op, ww: 420, wl: 66 })
    expect(view.display.layers.image.width).toBe(420)
    for (const change of [{ expectedDataVersion: 'other' }, { expectedWindowDomain: '1' }]) {
      applyLocalSliceOperation({ ...op, ...change, ww: 120, wl: 70 })
      applyLocalSliceOperation({ ...op, ...change, opType: 'reset', subOpType: 'window' })
      expect(view.display.layers.image).toMatchObject({ width: 420, center: 66 })
    }
    view.requestedIndex = 1
    const rejected = vi.fn()
    applyLocalSliceOperation({ ...op, ww: 1500, wl: -600 }, rejected)
    applyLocalSliceOperation({ ...op, opType: 'reset', subOpType: 'window' }, rejected)
    expect(rejected).toHaveBeenCalledTimes(2)
    expect(view.display.layers.image).toMatchObject({ width: 420, center: 66 })
  })
  it('preserves local window and transform across newer samples', () => {
    clearSliceViewports(); acceptSlice(header(), samples()); resizeSliceViewport('test', 400, 400)
    expect(applyLocalSliceOperation({ viewId: 'test', opType: 'window', ww: .6, wl: .3 })).toBe(true)
    applyLocalSliceOperation({ viewId: 'test', opType: 'transform2d', rotationDegrees: 37, hor_flip: true })
    const next = header(); next.frameId = 'frame2'; next.metadata.renderRevision = 2
    acceptSlice(next, samples())
    expect(getSliceViewport('test')!.display.layers.image.width).toBe(.6)
    expect(getSliceViewport('test')!.display.transform.rotation).toBe(37)
    expect(acceptSlice(header(), samples())).toBeNull()
    expect(applyLocalSliceOperation({ viewId: 'test', opType: 'rotate3d' })).toBe(false)
  })
  it('samples both registered ROI layers and keeps their units and valid counts independent', () => {
    clearSliceViewports()
    const h = header()
    h.layers = [{ ...h.layers[0], key: 'ct' }, { ...h.layers[0], key: 'pet', byteOffset: 16, unit: 'source' }]
    h.metadata.fusionInfo = { paneRole: 'fusion-overlay-ax', ctSeriesId: 'ct', petSeriesId: 'pet', revision: 1, alpha: .5, petPseudocolorPreset: 'hotiron',
      ctWindow: { ww: 400, wl: 40 }, registration: { translateRowMm: 0, translateColMm: 0, rotationDegrees: 0, saved: false } }
    h.metadata.petInfo = { petUnit: 'SUVbw', petWindowMin: 0, petWindowMax: 1, unitOptions: [
      { unit: 'SUVbw', label: 'g/ml', available: true, scale: .01, offset: 0 },
      { unit: 'kBq/ml', label: 'kBq/ml', available: true, scale: .001, offset: 0 }
    ] } as NonNullable<SliceHeader['metadata']['petInfo']>
    acceptSlice(h, new Float32Array([0,20,40,60, 10,20,30,NaN]).buffer)
    resizeSliceViewport('test', 400, 400)
    const view = getSliceViewport('test')!
    const matrix = displayMatrix(h.geometry, view.display.transform, 400, 400)
    const points = ([[0,0], [1,1]] as const).map(p => project2(matrix, p)).map(([x,y]) => ({ x: x/400, y: y/400 }))
    applyLocalSliceOperation({ viewId: 'test', opType: 'measurement', subOpType: 'rect', actionType: 'end', points, measurementId: 'double' })
    const labels = () => slicePresentation(view).measurements?.[0].labelLines
    expect(labels()).toEqual(expect.arrayContaining(['CT Mean 30 HU', 'PET Mean 0.2 g/ml', 'CT N 4', 'PET N 3']))
    expect(applyLocalSliceOperation({ viewId: 'test', opType: 'fusionConfig', fusionPetUnit: 'kBq/ml' })).toBe(true)
    expect(labels()).toContain('PET Mean 0.02 kBq/ml')
    expect(numericExportMeasurements(view)[0].quantities).toEqual(expect.arrayContaining([
      { name: 'CT mean', value: 30, unit: 'HU' }, { name: 'PET mean', value: .02, unit: 'kBq/ml' },
      { name: 'CT Sample count', value: 4, unit: '1' }, { name: 'PET Sample count', value: 3, unit: '1' }
    ]))
  })

  it('hover uses source values and the inverse local display matrix', () => {
    clearSliceViewports(); acceptSlice(header(), samples()); resizeSliceViewport('test', 400, 400)
    const view = getSliceViewport('test')!
    const screen = project2(displayMatrix(view.frame.header.geometry, view.display.transform, 400, 400), [1, 0])
    expect(hoverSlice('test', screen[0]/400, screen[1]/400)?.pixelValue).toBe(.25)
  })
})

it('preserves all 256 gray levels without moving a fractional value across a boundary', () => {
  const display = initialDisplay(decodeSlice(header(), samples())).layers.image
  for (const invert of [false, true]) {
    for (const exact of [false, true]) {
      const state = { ...display, width: exact ? 255 : 256, center: exact ? 127.5 : 128, invert,
        windowFunction: exact ? 'LINEAR_EXACT' as const : 'LINEAR' as const }
      for (let level = 0; level < 256; level++) {
        expect(windowIndex(level, state)).toBe(invert ? 255 - level : level)
      }
      for (const value of [111.99997, 112.00003, -1, 256]) {
        const expected = Math.min(255, Math.max(0, invert ? 255 - value : value))
        expect(windowIndex(value, state)).toBe(Math.floor(expected))
      }
    }
  }
})

it('applies the declared DICOM source VOI before quantizing gray levels', () => {
  const h = header()
  h.metadata.window_info = { ww: 4, wl: 0 }
  h.metadata.windowFunction = 'SIGMOID'
  const display = initialDisplay(decodeSlice(h, samples())).layers.image
  expect([-2, 0, 2].map(x => windowIndex(x, display))).toEqual([30, 127, 224])
  h.metadata.window_info = { ww: 1, wl: 1 }
  h.metadata.windowFunction = 'LINEAR'
  const threshold = initialDisplay(decodeSlice(h, samples())).layers.image
  expect([0, 0.5, 1, 2].map(x => windowIndex(x, threshold))).toEqual([0, 0, 255, 255])
})

it('uses the next stack frame VOI until the reader chooses a custom window', () => {
  clearSliceViewports()
  try {
    const frame = header()
    frame.metadata.viewType = 'Stack'
    frame.metadata.window_info = { ww: 4, wl: 0 }
    frame.metadata.windowFunction = 'SIGMOID'
    acceptSlice(frame, samples())
    const next = structuredClone(frame)
    next.frameId = 'next'
    next.metadata.windowFunction = 'LINEAR'
    const state = () => getSliceViewport(frame.viewId)!.display.layers.image
    acceptSlice(next, samples())
    expect(state().windowFunction).toBe('LINEAR')
    applyLocalSliceOperation({ viewId: frame.viewId, opType: 'window', ww: 5, wl: 1 })
    acceptSlice(frame, samples())
    expect(state().windowFunction).toBe('LINEAR_EXACT')
    expect(state().width).toBe(5)
  } finally {
    clearSliceViewports()
  }
})

describe('Stack VOI LUT', () => {
  const stack = () => {
    const h = header()
    h.metadata.viewType = 'Stack'
    h.metadata.windowFunction = 'LINEAR_EXACT'
    h.metadata.voiLut = { first: -1, values: [9, 43, 81] }
    return h
  }

  it('uses modality samples, floors and clips indices, then inverts only valid pixels', () => {
    const h = stack()
    h.layers[0].monochrome1 = true
    const frame = decodeSlice(h, new Float32Array([-20, .875, 100, NaN]).buffer)
    const display = initialDisplay(frame)
    const levels = [0, 1, 2, 3].map(i => colorAt(frame, display, i % 2, i >> 1)[0])
    expect(levels).toEqual([246, 212, 174, 0])
    expect([...frame.layers[0].values]).toEqual([-20, .875, 100, NaN])
  })

  it('follows each slice until manual windowing, then resets to the current LUT', () => {
    clearSliceViewports()
    try {
      const h = stack(), next = stack(), plain = stack()
      next.frameId = 'next'
      next.metadata.voiLut = { first: 0, values: [11] }
      plain.frameId = 'plain'
      delete plain.metadata.voiLut
      const draw = (frame: SliceHeader) => {
        const view = acceptSlice(frame, samples())!
        return colorAt(view.frame, view.display, 1, 0)[0]
      }
      expect([draw(h), draw(next), draw(plain), draw(h)]).toEqual([43, 11, 63, 43])
      applyLocalSliceOperation({ viewId: 'test', opType: 'window', ww: 1, wl: .25 })
      expect(draw(next)).toBe(127)
      applyLocalSliceOperation({ viewId: 'test', opType: 'zoom', zoom: 2 })
      applyLocalSliceOperation({ viewId: 'test', opType: 'reset', subOpType: 'window' })
      expect(getSliceViewport('test')!.display.transform.zoom).toBe(2)
      expect(draw(h)).toBe(43)
      applyLocalSliceOperation({ viewId: 'test', opType: 'window', ww: 1, wl: .25 })
      expect(draw(next)).toBe(127)
      applyLocalSliceOperation({ viewId: 'test', opType: 'reset', subOpType: 'view' })
      const current = getSliceViewport('test')!
      expect(colorAt(current.frame, current.display, 1, 0)[0]).toBe(11)
    } finally {
      clearSliceViewports()
    }
  })

  it.each([[], [-1], [256], [.5], [NaN], Array<number>(65537).fill(0)].map(values => ({ values })))('rejects invalid LUT entries', ({ values }) => {
    const h = stack()
    h.metadata.voiLut = { first: 0, values }
    expect(() => decodeSlice(h, samples())).toThrow(/VOI LUT/)
  })
})
