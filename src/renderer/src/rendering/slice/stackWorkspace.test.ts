import { afterEach, expect, it, vi } from 'vitest'
import { api } from '../../services/api'
import type { StackWorkspaceDisplay } from '../workspace/workspaceDocument'
import type { SliceHeader } from './protocol'
import { colorAt } from './display'
import {
  acceptSlice, applyLocalSliceOperation, applyStackWorkspace, captureStackWorkspace,
  clearSliceViewports, clearStackWorkspaceMeasurementDraft, subscribeSlices
} from './runtime'

vi.mock('../../services/api', () => ({ api: { post: vi.fn() } }))

function header(viewId = 'stack'): SliceHeader {
  return {
    protocol: 'slice-v1', viewId, frameId: 'frame', dataVersion: 'version', generation: 0, requestId: '',
    byteOrder: 'little', geometry: { width: 1, height: 1, spacing: null, pixelToPatient: null,
      patientToPixel: null, frameOfReferenceUid: null },
    layers: [{ key: 'image', dtype: 'float32', channels: 1, byteOffset: 0, byteLength: 4, unit: 'HU', monochrome1: true }],
    metadata: { viewType: 'Stack', seriesId: 'series', sourceSopInstanceUid: '1.2.3', sourceFrameNumber: 1,
      viewGroupId: 'group', slice_info: { current: 3, total: 6 }, window_info: { ww: 140, wl: -20 } }
  }
}
const install = (h = header()) => acceptSlice(h, new Float32Array([17]).buffer)!
const settings = { width: 35.5, center: -7, zoom: 1.75, panX: -18.25, panY: 7.5, rotation: 37,
  flipX: true, flipY: false, invert: true, preset: 'bw', interpolation: 'nearest', petUnit: 'source' } as const
afterEach(() => { clearSliceViewports(); vi.clearAllMocks() })

const rgbPixels = new Uint8Array([235, 17, 63, 5, 200, 111])
function rgbHeader(viewId = 'stack'): SliceHeader {
  const h = header(viewId)
  h.geometry.width = 2
  h.layers = [{ key: 'image', dtype: 'uint8', channels: 3, byteOffset: 0, byteLength: 6, unit: null, monochrome1: false }]
  return h
}

it('restores native RGB display and geometry without remapping or reordering channels', () => {
  const source = acceptSlice(rgbHeader(), rgbPixels)!
  applyLocalSliceOperation({ viewId: 'stack', opType: 'transform2d', zoom: 2.5,
    rotationDegrees: 90, hor_flip: true, x: 8, y: -12 })
  source.display.interpolation = 'nearest'
  source.display.layers.image.preset = 'hotiron'
  const sampled = (v: typeof source) => [0, 1].map(x => colorAt(v.frame, v.display, x, 0))
  const colors = [[235, 17, 63], [5, 200, 111]]
  expect(sampled(source)).toEqual(colors)
  const saved = captureStackWorkspace('stack')
  expect(saved).not.toBeNull()
  const target = acceptSlice(rgbHeader('target'), rgbPixels)!, frame = target.frame
  expect(applyStackWorkspace('target', saved!.index, saved!.display)).toBe(true)
  expect(target.frame).toBe(frame)
  expect(target.display.transform).toEqual(source.display.transform)
  expect(target.display.interpolation).toBe('nearest')
  expect(target.display.layers.image.preset).toBe('hotiron')
  expect(sampled(target)).toEqual(colors)
  expect(api.post).not.toHaveBeenCalled()
})

it.each(['PET view', 'PT modality', 'PET metadata', 'source unit', 'monochrome1', 'float32/3', 'wrong buffer'] as const)(
  'rejects non-native RGB: %s', kind => {
    const h = rgbHeader()
    if (kind === 'PET view') h.metadata.viewType = 'PET'
    if (kind === 'PT modality') h.metadata.modality = 'PT'
    if (kind === 'monochrome1') h.layers[0].monochrome1 = true
    if (kind === 'PET metadata' || kind === 'source unit') {
      h.layers[0].unit = 'source'
      if (kind === 'PET metadata') h.metadata.petInfo = { seriesId: 'series', petUnit: 'source',
        unitOptions: [{ unit: 'source', label: 'raw', available: true, scale: 1 }] }
    }
    const view = acceptSlice(h, rgbPixels)!
    // The transport rejects invalid layouts; exercise the workspace boundary independently.
    if (kind === 'float32/3') view.frame.layers[0].descriptor.dtype = 'float32'
    if (kind === 'wrong buffer') view.frame.layers[0].values = new Float32Array(rgbPixels)
    const display = view.display
    expect(captureStackWorkspace('stack')).toBeNull()
    expect(applyStackWorkspace('stack', 3, settings)).toBe(false)
    expect(view.display).toBe(display)
  })

it.each(['uint8/1', 'PET without source', 'annotated'] as const)('rejects unsupported scalar frames: %s', kind => {
  const h = header()
  if (kind === 'PET without source') h.metadata.viewType = 'PET'
  if (kind === 'annotated') h.metadata.annotations = [{ annotationId: 'note', toolType: 'arrow', text: 'note',
    size: 'md', color: 'red', points: [{ x: 0, y: 0 }, { x: 1, y: 1 }] }]
  const view = install(h)
  if (kind === 'uint8/1') view.frame.layers[0].descriptor.dtype = 'uint8'
  const display = view.display
  expect(captureStackWorkspace('stack')).toBeNull()
  expect(applyStackWorkspace('stack', 3, settings)).toBe(false)
  expect(view.display).toBe(display)
})

it('captures the sampled index and detached local settings in canvas pixels and degrees', () => {
  const view = install()
  applyLocalSliceOperation({ viewId: 'stack', opType: 'transform2d', rotationDegrees: 37,
    zoom: 1.75, x: -18.25, y: 7.5, hor_flip: true })
  const snapshot = captureStackWorkspace('stack')
  expect(snapshot).toEqual({ index: 3, display: { ...settings, width: 140, center: -20, interpolation: 'linear' } })
  snapshot!.display.width = 1
  expect(view.display.layers.image.width).toBe(140)
})

it('restores only local display, for exactly the installed index, with a single publication', () => {
  const peer = install(header('peer')), beforePeer = structuredClone(peer.display)
  const view = install(), frame = view.frame
  const listener = vi.fn(), stop = subscribeSlices(listener)
  try {
    expect(applyStackWorkspace('stack', 4, settings)).toBe(false)
    expect(view.display.layers.image.width).toBe(140)
    expect(listener).not.toHaveBeenCalled()
    expect(applyStackWorkspace('stack', 3, settings)).toBe(true)
    expect(captureStackWorkspace('stack')).toEqual({ index: 3, display: settings })
    expect(view.frame).toBe(frame)
    expect(peer.display).toEqual(beforePeer)
    expect(listener.mock.calls).toEqual([[view]])
    expect(api.post).not.toHaveBeenCalled()
  } finally { stop() }
})

it('declines an absent, non-Stack, or mid-navigation frame without changing it or requesting data', () => {
  const h = header('other'); h.metadata.viewType = 'MPR'
  install(h)
  const view = install()
  vi.mocked(api.post).mockImplementationOnce(() => new Promise(() => {}))
  applyLocalSliceOperation({ viewId: 'stack', opType: 'scroll', delta: 1 })
  const before = structuredClone(view)
  vi.clearAllMocks()
  for (const id of ['missing', 'other', 'stack']) {
    expect(captureStackWorkspace(id)).toBeNull()
    for (const index of [3, 4]) expect(applyStackWorkspace(id, index, settings)).toBe(false)
  }
  expect(structuredClone(view)).toEqual(before)
  expect(api.post).not.toHaveBeenCalled()
})

it.each(['Stack', 'PET'])('uses only the target frame PET conversion and rejects unavailable units atomically (%s)', viewType => {
  const h = header()
  h.metadata.viewType = viewType
  h.layers[0].unit = 'source'
  h.metadata.petInfo = { seriesId: 'series', petUnit: 'source', unitOptions: [
    { unit: 'source', label: 'raw', available: true, scale: 1 },
    { unit: 'SUVbw', label: 'SUVbw', available: true, scale: 0.025, offset: 2, controlWindowMax: 50 },
    { unit: 'SUL', label: 'SUL', available: false, scale: 2 }
  ] }
  const view = install(h)
  const pet = { ...settings, width: 7, center: 3.5, petUnit: 'SUVbw' } as const
  const untrusted = { ...pet, scale: 999, offset: 999 }
  expect(applyStackWorkspace('stack', 3, untrusted)).toBe(true)
  expect(view.display.layers.image).toMatchObject({ scale: 0.025, offset: 2, width: 7, center: 3.5 })
  expect(view.display.petControlWindowMax).toBe(50)
  expect(captureStackWorkspace('stack')).toEqual({ index: 3, display: pet })
  const before = structuredClone(view.display)
  const unavailable: StackWorkspaceDisplay = { ...settings, petUnit: 'SUL' }
  expect(applyStackWorkspace('stack', 3, unavailable)).toBe(false)
  expect(view.display).toEqual(before)
})

it.each(['drag', 'clip', 'source', 'invalid index'] as const)('rejects an unsupported Stack state: %s', kind => {
  const view = install()
  if (kind === 'drag') applyLocalSliceOperation({ viewId: 'stack', opType: 'pan', actionType: 'start' })
  if (kind === 'clip') Object.assign(view.display.layers.image, { clipMode: 'below' })
  if (kind === 'source') view.source = 'slice:stack:old-frame'
  if (kind === 'invalid index') view.frame.header.metadata.slice_info!.total = 3
  const before = structuredClone(view)
  expect(captureStackWorkspace('stack')).toBeNull()
  expect(applyStackWorkspace('stack', 3, settings)).toBe(false)
  expect(structuredClone(view)).toEqual(before)
})

it.each([false, true])('declines measurements belonging to a different slice (persisted=%s)', persisted => {
  const h = header()
  if (persisted) Object.assign(h.metadata, { studyInstanceUid: 'study', seriesInstanceUid: 'series' })
  install(h)
  applyLocalSliceOperation({ viewId: 'stack', opType: 'measurement', subOpType: 'line', scope: 'image',
    measurementId: 'line', actionType: 'end', points: [{ x: 0, y: 0 }, { x: 1, y: 1 }] })
  if (persisted) clearSliceViewports()
  const next = structuredClone(h)
  next.frameId = 'next'; next.metadata.sourceSopInstanceUid = '1.2.4'; next.metadata.slice_info!.current = 4
  install(next)
  try {
    expect(captureStackWorkspace('stack')).toBeNull()
    expect(applyStackWorkspace('stack', 4, settings)).toBe(false)
    expect(captureStackWorkspace('stack', 'editable')?.index).toBe(4)
    expect(applyStackWorkspace('stack', 4, settings, 'editable')).toBe(true)
    next.metadata.measurements = [{ measurementId: 'server', toolType: 'line', labelLines: [], points: [] }]
    expect(captureStackWorkspace('stack', 'editable')).toBeNull()
    expect(applyStackWorkspace('stack', 4, settings, 'editable')).toBe(false)
  } finally { if (persisted) localStorage.clear() }
})

it('blocks a live measurement gesture in strict and editable modes until it ends', () => {
  install()
  const edit = { viewId: 'stack', opType: 'measurement', subOpType: 'line', measurementId: 'line',
    points: [{ x: 0, y: 0 }, { x: 1, y: 1 }] } as const
  for (const actionType of ['start', 'move'] as const) {
    applyLocalSliceOperation({ ...edit, points: [...edit.points], actionType })
    expect(captureStackWorkspace('stack')).toBeNull()
    expect(captureStackWorkspace('stack', 'editable')).toBeNull()
    expect(applyStackWorkspace('stack', 3, settings, 'editable')).toBe(false)
  }
  applyLocalSliceOperation({ ...edit, points: [...edit.points], actionType: 'end' })
  expect(captureStackWorkspace('stack', 'editable')?.index).toBe(3)
})

it('re-enables capture after an explicit draft cancellation without creating or deleting records', () => {
  install()
  applyLocalSliceOperation({ viewId: 'stack', opType: 'measurement', subOpType: 'line', actionType: 'start',
    points: [{ x: 0, y: 0 }, { x: .2, y: .2 }] })
  expect(captureStackWorkspace('stack')).toBeNull()
  clearStackWorkspaceMeasurementDraft('stack')
  expect(captureStackWorkspace('stack')?.index).toBe(3)
})

it('keeps the first leg of a three-point angle as a draft, including its intermediate end event', () => {
  install()
  const leg = { viewId: 'stack', opType: 'measurement', subOpType: 'angle',
    points: [{ x: .2, y: .1 }, { x: .4, y: .5 }] } as const
  for (const actionType of ['start', 'end'] as const)
    applyLocalSliceOperation({ ...leg, actionType, points: [...leg.points] })
  expect(captureStackWorkspace('stack', 'editable')).toBeNull()
  clearStackWorkspaceMeasurementDraft('stack')
  expect(captureStackWorkspace('stack')?.index).toBe(3)
})

it('restores the frame VOI LUT from the source and keeps manual windows independent', () => {
  const h = header()
  h.metadata.voiLut = { first: 16, values: [8, 77] }
  const view = install(h)
  const gray = () => colorAt(view.frame, view.display, 0, 0)[0]
  expect(gray()).toBe(178)
  const saved = captureStackWorkspace('stack')!
  expect(saved.display.windowFunction).toBe('LUT')
  install(header('other'))
  expect(applyStackWorkspace('other', saved.index, saved.display)).toBe(false)
  applyLocalSliceOperation({ viewId: 'stack', opType: 'window', ww: 8, wl: 17 })
  expect(gray()).toBe(127)
  const manual = captureStackWorkspace('stack')!
  expect(applyStackWorkspace('stack', saved.index, saved.display)).toBe(true)
  expect(gray()).toBe(178)
  expect(applyStackWorkspace('stack', manual.index, manual.display)).toBe(true)
  expect(gray()).toBe(127)
})
