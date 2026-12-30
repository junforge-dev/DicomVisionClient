import { afterEach, expect, it, vi } from 'vitest'
import { captureNumericExport } from './export'
import type { SliceHeader } from './protocol'
import { acceptSlice, applyLocalSliceOperation, captureStackWorkspace, clearSliceViewports, releaseSliceViewport,
  resizeSliceViewport, slicePresentation, subscribeSliceErrors, subscribeSlices } from './runtime'

function open(index = 0, viewType = 'Stack', version = 'series', id = 'v') {
  const header: SliceHeader = {
    protocol: 'slice-v1', viewId: id, frameId: 'frame' + index, dataVersion: version, requestId: '', generation: 1, byteOrder: 'little',
    geometry: { width: 8, height: 4, spacing: [1, 1], frameOfReferenceUid: '1.4',
      pixelToPatient: [[1,0,0,10],[0,1,0,20],[0,0,1,index],[0,0,0,1]],
      patientToPixel: [[1,0,0,-10],[0,1,0,-20],[0,0,1,-index],[0,0,0,1]] },
    layers: [{ key: viewType === 'FusionCTAxial' ? 'ct' : 'image', dtype: 'float32', channels: 1, byteOffset: 0, byteLength: 128, unit: 'HU', monochrome1: false }],
    metadata: { viewType, seriesId: 's', studyInstanceUid: '1.2', seriesInstanceUid: '1.3', sourceSopInstanceUid: '1.3.' + index,
      sourceFrameNumber: 1, slice_info: { current: index, total: 3 } }
  }
  const view = acceptSlice(header, new Float32Array(32).buffer)!
  resizeSliceViewport(id, 80, 80)
  return view
}

const note = { viewId: 'v', opType: 'annotation' as const, subOpType: 'arrow', actionType: 'end' as const,
  annotationId: 'a', points: [{ x: .375, y: .375 }, { x: .625, y: .625 }], sliceIndex: 0,
  color: '#ffd166', size: 'md', text: 'QC-82' }
const remove = { viewId: 'v', opType: 'annotation' as const, actionType: 'delete' as const, annotationId: 'a' }
const all = (view: ReturnType<typeof open>) => slicePresentation(view).annotations

afterEach(() => {
  clearSliceViewports()
  localStorage.clear()
})

it.each(['Stack', 'PET', 'AX', 'COR', 'SAG', 'Fusion'])('preserves arrow source pixels across display transforms (%s)', viewType => {
  const view = open(0, viewType)
  expect(applyLocalSliceOperation(note)).toBe(true)
  expect(all(view)).toMatchObject([{ points: note.points, text: 'QC-82', size: 'md', sliceIndex: 0 }])
  // 8 x 4 source in an 80 x 80 viewport. Pixel centers start at (5, 25).
  const original = captureNumericExport('v', 'dicom-gsps')?.annotations
  expect(original).toMatchObject([{ text: 'QC-82', pixelPoints: [[2.5, .5], [4.5, 2.5]] }])
  view.display.transform.flipX = true
  resizeSliceViewport('v', 160, 80)
  expect(all(view)?.[0].points).toEqual([{ x: .625, y: .25 }, { x: .375, y: .75 }])
  expect(captureNumericExport('v', 'dicom-gsps')?.annotations).toEqual(original)
  view.display.transform.rotation = 90
  // The physical zoom stays fixed during rotation, at 20 pixels per mm.
  expect(all(view)?.[0].points).toEqual([{ x: .625, y: .75 }, { x: expect.closeTo(.375, 12), y: .25 }])
  expect(captureNumericExport('v', 'dicom-gsps')?.annotations).toEqual(original)
  expect(JSON.stringify(localStorage)).not.toContain('QC-82')
})

it('does not silently omit annotations on other slices from the workspace completeness check', () => {
  const view = open()
  expect(captureStackWorkspace('v', 'editable')).toBeTruthy()
  const changed = vi.fn()
  const off = subscribeSlices(changed)
  try {
    expect(applyLocalSliceOperation(note)).toBe(true)
    expect(changed).toHaveBeenCalledWith(view)
    expect(captureStackWorkspace('v', 'editable')).toBeNull()
    expect(all(open(1))).toEqual([])
    expect(captureStackWorkspace('v', 'editable')).toBeNull()
    expect(all(open(0))).toMatchObject([{ text: 'QC-82' }])
    expect(applyLocalSliceOperation({ ...note, color: '#ffffff', text: 'updated', size: 'lg' })).toBe(true)
    expect(all(open(0))).toMatchObject([{ text: 'updated', color: '#ffffff', size: 'lg' }])
    expect(applyLocalSliceOperation(remove)).toBe(true)
    expect(all(open())).toEqual([])
    expect(captureStackWorkspace('v', 'editable')).toBeTruthy()
  } finally { off() }
})

it('refuses a cross-plane edit, a pending navigation and non-finite pointers without falling back to remote input', () => {
  const view = open()
  expect(applyLocalSliceOperation(note)).toBe(true)
  const reject = vi.fn()
  const off = subscribeSliceErrors(reject)
  try {
    view.requestedIndex = 1
    expect(applyLocalSliceOperation(remove)).toBe(true)
    expect(all(view)).toMatchObject([{ text: 'QC-82' }])
    view.requestedIndex = 0
    expect(applyLocalSliceOperation({ ...note, points: [{ x: NaN, y: .2 }, note.points[1]] })).toBe(true)
    expect(applyLocalSliceOperation({ ...note, sliceIndex: 2 })).toBe(true)
    const other = open(1)
    expect(applyLocalSliceOperation({ ...note, sliceIndex: 1, text: 'not here' })).toBe(true)
    expect(applyLocalSliceOperation(remove)).toBe(true)
    expect(all(other)).toEqual([])
    expect(all(open())).toMatchObject([{ points: note.points, text: 'QC-82' }])
    expect(reject).toHaveBeenCalledTimes(5)
  } finally { off() }
})

it('limits an explicit series note to the original dataset and compatible in-plane grid', () => {
  open()
  expect(applyLocalSliceOperation({ ...note, scope: 'series' })).toBe(true)
  const next = open(1)
  expect(all(next)).toMatchObject([{ text: 'QC-82', scope: 'series' }])
  expect(applyLocalSliceOperation({ ...note, text: 'new' })).toBe(true)
  expect(all(open(0))).toMatchObject([{ text: 'new', scope: 'series' }])
  const different = open(2)
  different.frame.header.geometry.spacing = [2, 1]
  expect(all(different)).toEqual([])
  expect(all(open(1, 'Stack', 'different'))).toEqual([])
  expect(all(open(1, 'SAG'))).toEqual([])
})

it('isolates a reused frame ID from a different study, another viewport, reset and release', () => {
  open()
  applyLocalSliceOperation(note)
  expect(all(open(0, 'Stack', 'other'))).toEqual([])
  expect(all(open(0, 'Stack', 'series', 'other'))).toEqual([])
  const view = open()
  applyLocalSliceOperation(note)
  expect(applyLocalSliceOperation({ opType: 'reset', subOpType: 'annotations', viewId: 'v' })).toBe(true)
  expect(all(view)).toEqual([])
  applyLocalSliceOperation(note)
  releaseSliceViewport('v')
  expect(all(open())).toEqual([])
})

it('only sends stored annotation text to the current GSPS plane', () => {
  open()
  applyLocalSliceOperation(note)
  expect(captureNumericExport('v', 'dicom-sr')?.annotations).toEqual([])
  expect(captureNumericExport('v', 'dicom-gsps')?.annotations).toMatchObject([{ text: 'QC-82' }])
  open(1)
  expect(captureNumericExport('v', 'dicom-gsps')?.annotations).toEqual([])
})

it.each(['image', 'series'] as const)('anchors the %s arrow to its registered CT source despite in-plane grid growth', scope => {
  function ct(index = 0, version = 'pair', dx = 0) {
    const view = open(index, 'FusionCTAxial', version)
    const h = view.frame.header
    h.frameId = 'ct-' + version + '-' + index + '-' + dx
    Object.assign(h.metadata, {fusionInfo: {paneRole:'fusion-ct-ax',revision:dx}, fusionSourceUids: {ct:'ct',pet:'pt'}})
    h.geometry.pixelToPatient = [[1,0,0,10-dx],[0,1,0,20],[0,0,1,index],[0,0,0,1]]
    h.geometry.patientToPixel = [[1,0,0,-10+dx],[0,1,0,-20],[0,0,1,-index],[0,0,0,1]]
    return view
  }
  ct()
  expect(applyLocalSliceOperation({...note, scope})).toBe(true)
  expect(all(ct(0,'different',1))).toEqual([])
  expect(applyLocalSliceOperation(remove)).toBe(true)
  expect(all(ct(1,'pair',1))).toHaveLength(scope === 'series' ? 1 : 0)
  const same = ct(0,'pair',1)
  expect(all(same)).toMatchObject([{points:[{x:.5,y:.375},{x:.75,y:.625}],text:'QC-82'}])
  expect(applyLocalSliceOperation({...note, text:'Adjusted'})).toBe(true)
  expect(all(ct())).toMatchObject([{points:[{x:.25,y:.375},{x:.5,y:.625}],text:'Adjusted'}])
  expect(applyLocalSliceOperation(remove)).toBe(true)
  expect(all(ct(0,'pair',1))).toEqual([])
})
