import { afterEach, describe, expect, it } from 'vitest'
import { decodeSlice, type SliceHeader } from './protocol'
import { colorAt } from './display'
import {
  acceptSlice, applyLocalSliceOperation, applyStackWorkspace, captureStackWorkspace, clearSliceViewports,
  copySliceDisplays, getSliceViewport
} from './runtime'

const field = (windowFunction: 'LINEAR' | 'SIGMOID' | 'LINEAR_EXACT' = 'LINEAR', ww = 1, wl = .26) =>
  ({ ww, wl, windowFunction })
const source = (settings = field(), viewId = 'view', viewType = 'Stack'): SliceHeader => ({
  protocol: 'slice-v1', viewId, frameId: viewId, requestId: '', dataVersion: 'volume', byteOrder: 'little', generation: 1,
  geometry: { width: 2, height: 2, spacing: [1, 1], pixelToPatient: null, patientToPixel: null, frameOfReferenceUid: null },
  layers: [{ key: 'image', dtype: 'float32', channels: 1, byteOffset: 0, byteLength: 16, unit: 'HU', monochrome1: false }],
  metadata: { modality: 'CT', viewType, window_info: { ww: settings.ww, wl: settings.wl },
    windowFunction: settings.windowFunction, sourceWindow: settings }
})
const pixels = () => new Float32Array([0, .5, -1, NaN]).buffer
const state = (id = 'view') => getSliceViewport(id)!.display.layers.image
const gray = (id = 'view') => {
  const { frame, display } = getSliceViewport(id)!
  return colorAt(frame, display, 0, 0)[0]
}
const edit = (ww: number, wl: number, viewId = 'view') =>
  applyLocalSliceOperation({ viewId, opType: 'window', ww, wl })
const drag = (actionType: 'start' | 'move' | 'end', x?: number, y?: number) =>
  applyLocalSliceOperation({ viewId: 'view', opType: 'window', actionType, x, y })

afterEach(clearSliceViewports)

describe('source window selection on numeric slices', () => {
  it.each(['LINEAR', 'SIGMOID', 'LINEAR_EXACT'] as const)('uses the %s curve only for exactly matching values', fn => {
    for (const legacy of [true, false]) {
      const h = source(field(fn))
      if (legacy) delete h.metadata.sourceWindow
      acceptSlice(h, pixels())
      const level = { LINEAR: 255, SIGMOID: 66, LINEAR_EXACT: 61 }[fn]
      expect(gray()).toBe(level)
      edit(1, .26)
      expect(gray()).toBe(level)
      edit(1, .25999999999999995)
      expect(gray()).toBe(61)
      edit(4.25, .26)
      expect(gray()).toBe(111)
      edit(1, .26)
      expect(gray()).toBe(level)
      clearSliceViewports()
    }
  })

  it('selects the curve of the target slice, without copying the prior curve or changing WW/WL', () => {
    const first = source(), second = source(field('SIGMOID')), third = source(field('SIGMOID', 4.25))
    second.frameId = 'second'
    third.frameId = 'third'
    // A numeric view can stay at the same pair across different native windows.
    third.metadata.window_info = { ww: 1, wl: .26 }
    third.metadata.windowFunction = 'LINEAR_EXACT'
    acceptSlice(first, pixels())
    edit(1, .26)
    acceptSlice(second, pixels())
    expect(gray()).toBe(66)
    acceptSlice(first, pixels())
    expect(gray()).toBe(255)
    acceptSlice(third, pixels())
    expect(state()).toMatchObject({ width: 1, center: .26, windowFunction: 'LINEAR_EXACT' })
    expect(gray()).toBe(61)
    applyLocalSliceOperation({ viewId: 'view', opType: 'reset', subOpType: 'window' })
    expect(state()).toMatchObject({ width: 4.25, center: .26, windowFunction: 'SIGMOID' })
    expect(gray()).toBe(111)
  })

  it('keeps a volume reset separate from the native MR pair for every MPR plane', () => {
    const planes = ['AX', 'COR', 'SAG']
    for (const plane of planes) {
      const h = source(field('LINEAR_EXACT', 5, 1), plane, plane)
      Object.assign(h.metadata, { modality: 'MR', viewGroupId: 'mpr', declaredWindow: field('SIGMOID') })
      h.layers[0].unit = 'a.u.'
      acceptSlice(h, pixels())
    }
    edit(1, .26, 'COR')
    for (const plane of planes) expect(gray(plane)).toBe(66)
    edit(5, 1, 'SAG')
    for (const plane of planes) expect(gray(plane)).toBe(76)
  })

  it.each([['AX', 'COR', 'SAG'], ['COR', 'SAG', 'AX'], ['SAG', 'AX', 'COR']])(
    'keeps an edit on %s for late planes, within one reconstruction and one data version', (lead, next, last) => {
      const register = (id: string, fn: 'LINEAR' | 'SIGMOID', group = 'mpr', version = 'v1') => {
        const h = source(field(fn), id, id.split('-')[0])
        Object.assign(h.metadata, { viewGroupId: group, seriesId: 'series' })
        h.dataVersion = version
        acceptSlice(h, pixels())
      }
      register(lead, 'SIGMOID')
      edit(4.25, .26, lead)
      register(next, 'LINEAR')
      expect(state(next).width).toBe(4.25)
      expect(gray(next)).toBe(111)
      edit(1, .26, next)
      register(last, 'LINEAR')
      expect(gray(last)).toBe(255)
      expect(gray(lead)).toBe(66)
      register('COR-fresh', 'SIGMOID', 'mpr', 'v2')
      register('AX-other', 'LINEAR', 'independent')
      edit(4.25, .26, last)
      expect(gray(lead)).toBe(111)
      expect(gray(next)).toBe(111)
      expect(gray('COR-fresh')).toBe(66)
      expect(gray('AX-other')).toBe(255)
      register('SAG-fresh', 'LINEAR', 'mpr', 'v2')
      expect(gray('SAG-fresh')).toBe(255)
      expect(getSliceViewport('SAG-fresh')!.windowEdited).toBeFalsy()
    }
  )

  it('keeps sub-unit CT widths when moving vertically and when widening then narrowing', () => {
    const h = source(field('LINEAR_EXACT', .0147, .126))
    acceptSlice(h, pixels())
    drag('start')
    drag('end', 0, 0)
    expect(state()).toMatchObject({ width: .0147, center: .126 })
    expect(getSliceViewport('view')!.windowEdited).toBeFalsy()
    drag('start')
    drag('end', 0, -40)
    expect(state()).toMatchObject({ width: .0147 })
    expect(state().center).toBeCloseTo(.12747, 10)
    drag('start')
    drag('end', 400, 0)
    expect(state().width).toBeCloseTo(.0294, 10)
    drag('start')
    drag('end', -200, 0)
    expect(state().width).toBeCloseTo(.0147, 10)
    drag('start')
    drag('end', -500, 0)
    expect(state().width).toBe(.0147)
  })

  it('restores LUT on a cancelled drag, exits on deliberate windowing, and restores on reset', () => {
    const h = source(field('LINEAR_EXACT'))
    h.metadata.voiLut = { first: 0, values: [73, 150] }
    h.metadata.windowFunction = 'LUT'
    acceptSlice(h, pixels())
    expect(gray()).toBe(73)
    drag('start')
    drag('move', 35, 12)
    expect(gray()).not.toBe(73)
    drag('end', 0, 0)
    expect(gray()).toBe(73)
    expect(getSliceViewport('view')!.windowEdited).toBeFalsy()
    drag('start')
    drag('end', -2, 0)
    expect(gray()).toBe(73)
    edit(1, .26)
    expect(gray()).toBe(61)
    applyLocalSliceOperation({ viewId: 'view', opType: 'reset', subOpType: 'window' })
    expect(gray()).toBe(73)
  })

  it('keeps an explicit or source width as a drag limit only in the same calibration', () => {
    const h = source(field('LINEAR_EXACT', 350, 40))
    h.metadata.windowDomain = 'first'
    acceptSlice(h, pixels())
    edit(.0125, .055)
    drag('start')
    drag('move', 800, -8)
    drag('end')
    expect(state().width).toBeCloseTo(.0375, 14)
    expect(state().center).toBeCloseTo(.05525, 14)
    drag('start')
    drag('end', -720, 0)
    expect(state().width).toBe(.0125)
    drag('start')
    const next = source(field('LINEAR_EXACT', 80, 4))
    next.metadata.windowDomain = 'second'
    acceptSlice(next, pixels())
    expect(getSliceViewport('view')!.drag).toBeUndefined()
    expect(state()).toMatchObject({ width: 80, center: 4 })
    drag('start')
    drag('end', -800, 0)
    expect(state().width).toBe(1)
  })

  it('retains same-unit native and manually set windows on the receiving phase, including cached returns', () => {
    const a = source(field('LINEAR_EXACT', .0147, 700.00049), 'phase-a', 'AX')
    const b = source(field('LINEAR_EXACT', .0147, 699.99951), 'phase-b', 'AX')
    const aIds = { ax: a.viewId }, bIds = { ax: b.viewId }
    const phasePixels = () => new Float32Array([700, 699, 701, 702]).buffer
    acceptSlice(a, phasePixels())
    acceptSlice(b, phasePixels())
    for (const adjusted of [false, true]) {
      if (adjusted) edit(400, 600, a.viewId)
      copySliceDisplays(aIds, bIds)
      expect(gray(b.viewId)).toBe(136)
      expect(state(b.viewId).center).toBe(699.99951)
      expect(getSliceViewport(b.viewId)?.windowEdited).toBeFalsy()
      copySliceDisplays(bIds, aIds)
      expect(gray(a.viewId)).toBe(adjusted ? 191 : 118)
    }
    edit(2, 700, b.viewId)
    copySliceDisplays(bIds, aIds)
    copySliceDisplays(aIds, bIds)
    expect(gray(a.viewId)).toBe(191)
    expect(gray(b.viewId)).toBe(127)
    expect(getSliceViewport(b.viewId)?.windowEdited).toBe(true)
  })

  it('selects the receiving phase curve on copy, with no stale drag or display alias', () => {
    const a = source(field('SIGMOID'), 'phase-a', 'AX')
    const b = source(field('LINEAR'), 'phase-b', 'AX')
    acceptSlice(a, pixels())
    acceptSlice(b, pixels())
    edit(2, .26, 'phase-a')
    edit(1, .26, 'phase-a')
    copySliceDisplays({ plane: 'phase-a' }, { plane: 'phase-b' })
    expect(gray('phase-a')).toBe(66)
    expect(gray('phase-b')).toBe(255)
    edit(4.25, .26, 'phase-b')
    expect(gray('phase-b')).toBe(111)
    expect(gray('phase-a')).toBe(66)
  })

  it('does not reinterpret an older saved explicit LINEAR_EXACT as native after a refresh', () => {
    const h = source()
    Object.assign(h.metadata, { seriesId: 'series', sourceSopInstanceUid: '1.2.3', sourceFrameNumber: 1,
      viewGroupId: 'group', slice_info: { current: 0, total: 1 } })
    acceptSlice(h, pixels())
    const saved = captureStackWorkspace('view')!
    expect(saved.display.windowFunction).toBe('LINEAR')
    const legacy = { ...saved.display }
    delete legacy.windowFunction
    expect(applyStackWorkspace('view', saved.index, legacy)).toBe(true)
    expect(gray()).toBe(61)
    acceptSlice(h, pixels())
    expect(gray()).toBe(61)
    expect(captureStackWorkspace('view')!.display).toEqual(legacy)
    expect(applyStackWorkspace('view', saved.index, saved.display)).toBe(true)
    expect(gray()).toBe(255)
  })

  it('restores scalar state on a full reset after starting from a manually windowed server image', () => {
    const h = source(field('SIGMOID'))
    h.metadata.window_info = { ww: 8, wl: 4 }
    h.metadata.windowFunction = 'LINEAR_EXACT'
    acceptSlice(h, pixels())
    expect(gray()).toBe(0)
    applyLocalSliceOperation({ viewId: 'view', opType: 'reset', subOpType: 'view' })
    expect(gray()).toBe(66)
  })

  it.each([{ ww: 0 }, { ww: -1 }, { wl: Infinity }, { windowFunction: 'LUT' }, { windowFunction: 'unrecognized' }])(
    'rejects invalid scalar VOI metadata before replacing the live image (%o)', patch => {
      for (const key of ['sourceWindow', 'declaredWindow'] as const) {
        const h = source()
        h.metadata[key] = Object.assign(field(), patch)
        expect(() => decodeSlice(h, pixels())).toThrow(/window/i)
      }
    })
})
