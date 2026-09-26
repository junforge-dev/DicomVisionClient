import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { acceptSlice, applyLocalSliceOperation, clearSliceViewports, getSliceViewport, releaseSliceViewport, resizeSliceViewport, slicePresentation, subscribeSliceErrors } from './runtime'
import { numericExportMeasurements } from './measurements'
import { measurementSeriesKey } from './measurementStorage'
import type { SliceHeader } from './protocol'

function header(viewId = 'first', sop = '1.2.3.4', series = '1.2.3'): SliceHeader {
  return { protocol: 'slice-v1', viewId, frameId: `volatile-${viewId}-${sop}`, dataVersion: `upload-${viewId}`,
    requestId: '', generation: 1, byteOrder: 'little',
    geometry: { width: 8, height: 6, spacing: [.5, 2], frameOfReferenceUid: '1.2.5',
      pixelToPatient: [[.5,0,0,10],[0,2,0,20],[0,0,1,30],[0,0,0,1]],
      patientToPixel: [[2,0,0,-20],[0,.5,0,-10],[0,0,1,-30],[0,0,0,1]] },
    layers: [{ key: 'image', dtype: 'float32', channels: 1, byteOffset: 0, byteLength: 192, unit: 'HU', monochrome1: false }],
    metadata: { studyInstanceUid: '1.2', seriesInstanceUid: series, sourceSopInstanceUid: sop, sourceFrameNumber: 1,
      seriesId: viewId, viewType: 'Stack', slice_info: { current: 0, total: 2 }, window_info: { ww: 200, wl: 0 } } }
}
function open(h = header()) {
  acceptSlice(h, new Float32Array(48).fill(13).buffer)
  resizeSliceViewport(h.viewId, 320, 240)
  return getSliceViewport(h.viewId)!
}
function draw(viewId = 'first') {
  return applyLocalSliceOperation({ viewId, opType: 'measurement', subOpType: 'line', actionType: 'end',
    measurementId: 'line', points: [{ x: .4, y: .4 }, { x: .6, y: .6 }] })
}
beforeEach(() => { localStorage.clear(); clearSliceViewports() })
afterEach(() => { vi.restoreAllMocks(); localStorage.clear(); clearSliceViewports() })

describe('persistent numeric measurements', () => {
  it('restores after close, reload and reimport with new view IDs and upload versions', () => {
    const original = open(); draw()
    const expected = numericExportMeasurements(original)
    releaseSliceViewport('first'); clearSliceViewports()
    const reopened = open(header('second'))
    expect(numericExportMeasurements(reopened)).toEqual(expected)
    expect(slicePresentation(reopened).measurements).toHaveLength(1)
    expect(JSON.parse(localStorage.getItem(measurementSeriesKey(header())!)!).records[0]).not.toHaveProperty('metrics')
  })
  it('does not leak image measurements to other SOPs or series', () => {
    open(); draw(); clearSliceViewports()
    expect(slicePresentation(open(header('second', 'different-sop'))).measurements).toEqual([])
    expect(slicePresentation(open(header('third', '1.2.3.4', 'other-series'))).measurements).toEqual([])
  })
  it('persists deletion and reset without treating closing a view as deletion', () => {
    open(); draw()
    applyLocalSliceOperation({ viewId: 'first', opType: 'measurement', actionType: 'delete', measurementId: 'line' })
    clearSliceViewports(); expect(slicePresentation(open()).measurements).toEqual([])
    draw(); applyLocalSliceOperation({ viewId: 'first', opType: 'reset', subOpType: 'measurements' })
    clearSliceViewports(); expect(slicePresentation(open()).measurements).toEqual([])
  })
  it('exports identical source coordinates after pan/zoom/rotation/flip', () => {
    const view = open(); draw()
    const before = numericExportMeasurements(view)
    view.display.transform = { zoom: 3, pan: [93, -71], rotation: 37, flipX: true, flipY: false }
    expect(numericExportMeasurements(view)).toEqual(before)
  })
  it('reports quota errors without silently committing unsaved geometry', () => {
    const view = open(), errors: string[] = []
    const stop = subscribeSliceErrors(error => errors.push(error.message))
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('QuotaExceededError') })
    draw(); expect(slicePresentation(view).measurements).toEqual([])
    expect(errors.at(-1)).toContain('Unable to save measurement'); stop()
  })
  it('preserves corrupt storage and refuses to overwrite it', () => {
    const key = measurementSeriesKey(header())!
    localStorage.setItem(key, 'broken')
    open(); draw()
    expect(localStorage.getItem(key)).toBe('broken')
  })
})
