import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { api } from '../../services/api'
import { acceptSlice, applyLocalSliceOperation, clearSliceViewports, getSliceViewport, prepareSliceOperation, resizeSliceViewport, slicePresentation, subscribeSliceErrors } from './runtime'
import { displayMatrix, patientToScreen, project2, screenToPatient } from './geometry'
import type { SliceHeader } from './protocol'
import { measureNumericSlice, type NumericMeasurementInput, type NumericMeasurementMetrics } from './measurementMetrics'

vi.mock('../../services/api', () => ({ api: { post: vi.fn() } }))
const pixels = (value = 5) => new Float32Array(10000).fill(value).buffer
function header(index = 0): SliceHeader {
  return { protocol: 'slice-v1', viewId: 'v', requestId: '', generation: 0, frameId: `frame-${index}`, dataVersion: 'data', byteOrder: 'little',
    geometry: { width: 100, height: 100, spacing: [1, 2], frameOfReferenceUid: 'patient',
      pixelToPatient: [[1,0,0,10],[0,2,0,20],[0,0,1,index * 3],[0,0,0,1]],
      patientToPixel: [[1,0,0,-10],[0,.5,0,-10],[0,0,1,-index * 3],[0,0,0,1]] },
    layers: [{ key: 'image', dtype: 'float32', channels: 1, byteOffset: 0, byteLength: 40000, unit: 'HU', monochrome1: false }],
    metadata: { viewType: 'Stack', seriesId: 'series', slice_info: { current: index, total: 5 }, numericNavigationGeneration: 0, renderRevision: 1 } }
}
function install(index = 0, value = 5) { acceptSlice(header(index), pixels(value)); resizeSliceViewport('v', 500, 400) }
function screenPoints(points: [number, number][]) {
  const view = getSliceViewport('v')!
  const matrix = displayMatrix(view.frame.header.geometry, view.display.transform, view.width, view.height)
  return points.map(point => { const screen = project2(matrix, point); return { x: screen[0] / view.width, y: screen[1] / view.height } })
}
beforeEach(() => { clearSliceViewports(); vi.clearAllMocks(); vi.stubGlobal('Worker', undefined) })
afterEach(() => { clearSliceViewports(); vi.unstubAllGlobals() })

describe('navigation and business snapshots', () => {
  it.each(['index','requestId','generation','series','version','viewId'])('rejects an unrelated HTTP %s before caching or presenting a navigated frame', async mismatch=>{
    install(0)
    let bad=true
    vi.mocked(api.post).mockImplementation(async(_url,body)=>{
      const request=body as {requestId:string;generation:number;sliceIndex:number}
      const h=header(request.sliceIndex)
      h.requestId=request.requestId; h.generation=request.generation
      if(bad) {
        if(mismatch==='index') h.metadata.slice_info!.current=2
        else if(mismatch==='series') h.metadata.seriesId='wrong-series'
        else if(mismatch==='version') h.dataVersion='changed'
        else if(mismatch==='viewId') h.viewId='other'
        else if(mismatch==='requestId') h.requestId='stale'
        else h.generation++
      }
      const json=new TextEncoder().encode(JSON.stringify(h)), packet=new Uint8Array(4+json.length+40000)
      new DataView(packet.buffer).setUint32(0,json.length,true);packet.set(json,4)
      return {data:packet.buffer}
    })
    const error=vi.fn(), stop=subscribeSliceErrors(error)
    try {
      applyLocalSliceOperation({viewId:'v',opType:'scroll',delta:1})
      await vi.waitFor(()=>expect(error).toHaveBeenCalledOnce(),{timeout:500,interval:5})
      expect(getSliceViewport('v')!.frame.header.frameId).toBe('frame-0')
      bad=false
      applyLocalSliceOperation({viewId:'v',opType:'scroll',delta:1})
      await vi.waitFor(()=>expect(getSliceViewport('v')!.frame.header.frameId).toBe('frame-1'))
      expect(api.post).toHaveBeenCalledTimes(2)
    } finally {stop()}
  })
  it('keeps cached navigation separate from cached transport generations and rejects old socket redraws', () => {
    install(3); install(0)
    applyLocalSliceOperation({ viewId: 'v', opType: 'scroll', delta: 3 })
    expect(api.post).not.toHaveBeenCalled()
    const operation = prepareSliceOperation({ viewId: 'v', opType: 'annotation', actionType: 'end' })!
    expect(operation.numericSliceContext).toEqual({ frameId: 'frame-3', dataVersion: 'data', sliceIndex: 3, navigationGeneration: 1 })
    expect(acceptSlice(header(0), pixels())).toBeNull()
    expect(acceptSlice(header(3), pixels())).toBeNull()
    const response = header(3); response.metadata.numericNavigationGeneration = 1; response.metadata.renderRevision = 2
    expect(acceptSlice(response, pixels())).not.toBeNull()
    applyLocalSliceOperation({ viewId: 'v', opType: 'scroll', delta: -3 })
    applyLocalSliceOperation({ viewId: 'v', opType: 'scroll', delta: 3 })
    expect(prepareSliceOperation({ viewId: 'v', opType: 'reset' })!.numericSliceContext?.navigationGeneration).toBe(3)
    expect(acceptSlice(response, pixels())).toBeNull()
    expect(getSliceViewport('v')!.frame.header.metadata.slice_info?.current).toBe(3)
  })
  it('blocks editing while the requested frame is unconfirmed', () => {
    vi.mocked(api.post).mockImplementation(() => new Promise(() => {}))
    install(0)
    applyLocalSliceOperation({ viewId: 'v', opType: 'scroll', delta: 1 })
    expect(prepareSliceOperation({ viewId: 'v', opType: 'annotation' })).toBeNull()
    applyLocalSliceOperation({ viewId: 'v', opType: 'measurement', subOpType: 'line', actionType: 'end', points: screenPoints([[20,20],[40,40]]) })
    expect(slicePresentation(getSliceViewport('v')!).measurements).toEqual([])
    expect(getSliceViewport('v')!.requestedIndex).toBe(1)
  })
})

describe('patient-based fusion gestures', () => {
  it('projects calibration marks through the displayed plane, including the coronal MIP', () => {
    const h = header(4)
    h.metadata.viewType = 'FusionOverlayAxial'
    h.metadata.fusionInfo = { paneRole: 'fusion-overlay-ax', ctSeriesId: 'ct', petSeriesId: 'pet', revision: 0,
      petPseudocolorPreset: 'hotiron', alpha: .5,
      registration: { translateRowMm: 0, translateColMm: 0, rotationDegrees: 0, saved: false } }
    acceptSlice(h, pixels())
    resizeSliceViewport('v', 500, 400)
    const first = slicePresentation(getSliceViewport('v')!).fusionProjection!
    expect(first?.referenceWorld).toEqual([59.5,119,12])
    const world = (x: number, y: number) => first.normalizedToWorldOrigin.map((v, i) =>
      v + first.normalizedToWorldX[i] * x + first.normalizedToWorldY[i] * y)
    const mip = structuredClone(h)
    mip.viewId = 'mip'
    mip.metadata.viewType = 'FusionPETCoronalMip'
    mip.metadata.fusionInfo!.paneRole = 'fusion-pet-cor-mip'
    mip.geometry.pixelToPatient = [[1,0,0,10],[0,0,1,119],[0,-2,0,112],[0,0,0,1]]
    mip.geometry.patientToPixel = [[1,0,0,-10],[0,0,-.5,56],[0,1,0,-119],[0,0,0,1]]
    acceptSlice(mip, pixels())
    resizeSliceViewport('mip', 500, 400)
    const project = (w: number[]) => {
      const m = slicePresentation(getSliceViewport('mip')!).fusionProjection!
      return [m.worldToNormalizedX, m.worldToNormalizedY].map(row =>
        row[0]*w[0]+row[1]*w[1]+row[2]*w[2]+row[3])
    }
    expect(project(world(.5, .5))[1]).toBeCloseTo(50.5 / 100)
    expect(project(world(.53, .65))[1]).toBeCloseTo(50.5 / 100)
    expect(project(world(.53, .65))[0]).toBeCloseTo(.53)
    applyLocalSliceOperation({ viewId:'mip', opType:'transform2d', hor_flip:true, rotationDegrees:37, zoom:1.6 })
    const view = getSliceViewport('mip')!
    const xy = patientToScreen([67,149,12], mip.geometry, displayMatrix(mip.geometry, view.display.transform, 500, 400))!
    project([67,149,12]).forEach((p,i) => expect(p * [500,400][i]).toBeCloseTo(xy[i], 9))
  })

  it('keeps CT patient landmarks fixed when registered PET expands the sampled canvas', () => {
    const h = header(); h.metadata.viewType = 'FusionOverlayAxial'
    h.metadata.fusionInfo = { paneRole: 'fusion-overlay-ax', ctSeriesId: 'ct', petSeriesId: 'pet', revision: 0,
      petPseudocolorPreset: 'hotiron', alpha: .5,
      registration: { translateRowMm: 0, translateColMm: 0, rotationDegrees: 0, saved: false } }
    acceptSlice(h, pixels()); resizeSliceViewport('v', 500, 400)
    applyLocalSliceOperation({ viewId: 'v', opType: 'transform2d', zoom: 2, rotationDegrees: 37, hor_flip: true })
    applyLocalSliceOperation({ viewId: 'v', opType: 'pan', x: 31, y: -14 })
    const position = () => {
      const v = getSliceViewport('v')!, g = v.frame.header.geometry
      return patientToScreen([40, 70, 0], g, displayMatrix(g, v.display.transform, v.width, v.height))!
    }
    const before = position()
    const expanded = structuredClone(h)
    expanded.frameId = 'expanded'; expanded.metadata.fusionInfo!.revision = 1
    expanded.metadata.renderRevision = 2
    expanded.geometry.width = expanded.geometry.height = 200
    expanded.geometry.pixelToPatient = [[1,0,0,-40],[0,2,0,-80],[0,0,1,0],[0,0,0,1]]
    expanded.geometry.patientToPixel = [[1,0,0,40],[0,.5,0,40],[0,0,1,0],[0,0,0,1]]
    expanded.layers[0].byteLength = 160000
    acceptSlice(expanded, new Float32Array(40000).buffer)
    position().forEach((value, index) => expect(value).toBeCloseTo(before[index], 10))
    h.metadata.renderRevision = 3; h.metadata.fusionInfo!.revision = 2
    acceptSlice(h, pixels())
    position().forEach((value, index) => expect(value).toBeCloseTo(before[index], 10))
    expect(getSliceViewport('v')!.display.transform.zoom).toBe(2)
  })
  it.each([false, true])('freezes the plane and display inverse across server previews (flip=%s)', flip => {
    const h = header(); h.metadata.viewType = 'FusionOverlayAxial'
    h.metadata.fusionInfo = { paneRole: 'fusion-overlay-ax', ctSeriesId: 'ct', petSeriesId: 'pet', revision: 7,
      petPseudocolorPreset: 'hotiron', alpha: .5, registration: { translateRowMm: 0, translateColMm: 0, rotationDegrees: 0, saved: false } }
    acceptSlice(h, pixels()); resizeSliceViewport('v', 500, 400)
    applyLocalSliceOperation({ viewId: 'v', opType: 'transform2d', zoom: 2, rotationDegrees: 37, hor_flip: flip })
    applyLocalSliceOperation({ viewId: 'v', opType: 'pan', x: 41, y: -22 })
    const view = getSliceViewport('v')!, geometry = structuredClone(h.geometry)
    const matrix = displayMatrix(geometry, view.display.transform, view.width, view.height)
    const base = { viewId: 'v', opType: 'fusionRegistration' as const, subOpType: 'translate', anchorX: 260, anchorY: 220, pivotX: 250, pivotY: 200 }
    const start = prepareSliceOperation({ ...base, actionType: 'start', currentX: 260, currentY: 220 })!
    expect(start.coordinateSpace).toBe('patient-lps')
    expect(start.patientPoint).toEqual(start.patientAnchor)
    const next = structuredClone(h); next.frameId = 'resampled'; next.metadata.fusionInfo!.revision = 8
    next.geometry.pixelToPatient = [[1,0,0,1000], ...next.geometry.pixelToPatient!.slice(1)]
    next.metadata.renderRevision = 2
    acceptSlice(next, pixels())
    const moved = prepareSliceOperation({ ...base, actionType: 'move', currentX: 270, currentY: 224 })!
    expect(moved.patientPoint).toEqual(screenToPatient([270,224], geometry, matrix))
    expect(moved.expectedFusionRevision).toBe(7)
    expect(moved.interactionId).toBe(start.interactionId)
    const end = prepareSliceOperation({ ...base, actionType: 'end', currentX: 260, currentY: 220 })!
    expect(end.patientPoint).toEqual(start.patientAnchor)
    expect(prepareSliceOperation({ ...base, actionType: 'move' })).toBeNull()
  })
  it('rejects missing physical geometry instead of falling back to stale server canvas coordinates', () => {
    const h = header(); h.metadata.viewType = 'FusionOverlayAxial'
    h.geometry.pixelToPatient = h.geometry.patientToPixel = null
    acceptSlice(h, pixels())
    expect(prepareSliceOperation({ viewId: 'v', opType: 'fusionRegistration', actionType: 'start' })).toBeNull()
  })
})

describe('whole-series numeric measurements', () => {
  it('rejects late worker statistics from a previously displayed slice', async () => {
    const jobs: { id: number; input: NumericMeasurementInput }[] = []
    let onmessage: ((event: { data: { id: number; metrics: NumericMeasurementMetrics } }) => void) | undefined
    vi.stubGlobal('Worker', class {
      set onmessage(callback: typeof onmessage) { onmessage = callback }
      postMessage(job: typeof jobs[number]) { jobs.push(job) }
      terminate() {}
    })
    install()
    applyLocalSliceOperation({ viewId: 'v', opType: 'measurement', subOpType: 'rect', actionType: 'end', measurementId: 'roi', scope: 'series', points: screenPoints([[20,20],[40,40]]) })
    slicePresentation(getSliceViewport('v')!)
    install(1, 25)
    slicePresentation(getSliceViewport('v')!)
    expect(jobs).toHaveLength(2)
    const complete = (index: number) => {
      const job = jobs[index]
      onmessage!({ data: { id: job.id, metrics: measureNumericSlice(job.input) } })
    }
    complete(1)
    await Promise.resolve()
    complete(0)
    expect(slicePresentation(getSliceViewport('v')!).measurements![0].labelLines).toContain('Mean 25 HU')
    install(0, 5)
    slicePresentation(getSliceViewport('v')!)
    expect(jobs).toHaveLength(3)
    complete(2)
    expect(slicePresentation(getSliceViewport('v')!).measurements![0].labelLines).toContain('Mean 5 HU')
  })
  it('keeps patient anchors through navigation and display changes and recalculates each slice ROI', () => {
    install()
    applyLocalSliceOperation({ viewId: 'v', opType: 'measurement', subOpType: 'rect', actionType: 'end', measurementId: 'roi', scope: 'series', points: screenPoints([[20,20],[40,40]]) })
    expect(slicePresentation(getSliceViewport('v')!).measurements?.[0].labelLines).toContain('Mean 5 HU')
    install(1, 25)
    applyLocalSliceOperation({ viewId: 'v', opType: 'transform2d', rotationDegrees: 25, zoom: 2 })
    const view = getSliceViewport('v')!, overlay = slicePresentation(view).measurements![0]
    expect(overlay.scope).toBe('series')
    expect(overlay.labelLines).toContain('Mean 25 HU')
    expect(overlay.points).toEqual(screenPoints([[20,20],[40,20],[40,40],[20,40]]))
    install(0, 5)
    expect(slicePresentation(getSliceViewport('v')!).measurements?.[0].labelLines).toContain('Mean 5 HU')
    applyLocalSliceOperation({ viewId: 'v', opType: 'measurement', actionType: 'delete', measurementId: 'roi' })
    expect(slicePresentation(getSliceViewport('v')!).measurements).toEqual([])
  })
  it('does not leak measurements across another series or frame of reference', () => {
    install()
    applyLocalSliceOperation({ viewId: 'v', opType: 'measurement', subOpType: 'line', actionType: 'end', scope: 'series', points: screenPoints([[20,20],[40,40]]) })
    const other = header(1); other.geometry.frameOfReferenceUid = 'different'
    acceptSlice(other, pixels())
    expect(slicePresentation(getSliceViewport('v')!).measurements).toEqual([])
    other.geometry.frameOfReferenceUid = 'patient'; other.metadata.seriesId = 'different'
    acceptSlice(other, pixels())
    expect(slicePresentation(getSliceViewport('v')!).measurements).toEqual([])
  })
})
