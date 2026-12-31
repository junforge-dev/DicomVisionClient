import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { acceptSlice, applyLocalSliceOperation, clearSliceViewports, getSliceViewport, hasLocalSliceEdits, releaseSliceViewport, resizeSliceViewport, slicePresentation, subscribeSliceErrors, subscribeSlices } from './runtime'
import { numericExportMeasurements } from './measurements'
import { captureMeasurementCsv, captureNumericExport } from './export'
import { findHandleIndexAtPoint, isMeasurementHit, isValidMeasurement } from '../../composables/measurements/measurementGeometry'
import { editRectRoiDraftPoints, moveRectRoiDraftPoints } from '../../composables/measurements/rectRoiPointerController'
import { displayMatrix, project2 } from './geometry'
import { measurementFrameKey, measurementSeriesKey, readMeasuredSections, writeMeasurementRecords } from './measurementStorage'
import {historyRequest,measuredSection,rememberSection,sectionHeader} from './cprSectionHistory'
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
  it('keeps upload protection across slices only for committed in-memory drawings', () => {
    open()
    draw()
    expect(hasLocalSliceEdits('first')).toBe(false)
    const arrow = { viewId: 'first', opType: 'annotation', subOpType: 'arrow', annotationId: 'a',
      points: [{x:.4,y:.4},{x:.6,y:.6}] } as const
    applyLocalSliceOperation({ ...arrow, points: [...arrow.points], actionType:'end' })
    expect(hasLocalSliceEdits('first')).toBe(true)
    const other = open(header('first', '1.2.3.5'))
    expect(slicePresentation(other).annotations).toEqual([])
    expect(hasLocalSliceEdits('first')).toBe(true)
    open()
    applyLocalSliceOperation({ ...arrow, points: [...arrow.points], actionType:'delete' })
    expect(hasLocalSliceEdits('first')).toBe(false)
    const missing = header('second')
    delete missing.metadata.studyInstanceUid
    open(missing)
    expect(hasLocalSliceEdits('second')).toBe(false)
    draw('second')
    expect(hasLocalSliceEdits('second')).toBe(true)
    applyLocalSliceOperation({viewId:'second',opType:'reset',subOpType:'measurements'})
    expect(hasLocalSliceEdits('second')).toBe(false)
    draw('second')
    releaseSliceViewport('second')
    expect(hasLocalSliceEdits('second')).toBe(false)
  })

  it.each(['Stack', 'PET', 'AX', 'FusionOverlayAxial'])('keeps an unfinished angle out of storage and export on %s', type => {
    const h = type === 'Stack' || type === 'PET' ? header() : volume('first', 'a', type)
    h.metadata.viewType = type
    const key = measurementSeriesKey(h)!
    const leg = [{ x: .4, y: .4 }, { x: .6, y: .4 }]
    const operation = { viewId: h.viewId, opType: 'measurement', subOpType: 'angle' } as const
    const firstLeg = () => {
      for (const actionType of ['start', 'end'] as const)
        applyLocalSliceOperation({ ...operation, actionType, points: leg })
    }
    const view = open(h)
    firstLeg()
    expect(localStorage.getItem(key)).toBeNull()
    expect(numericExportMeasurements(view)).toEqual([])
    releaseSliceViewport(h.viewId)
    const reopened = open(h)
    expect(slicePresentation(reopened).measurements).toEqual([])
    firstLeg()
    applyLocalSliceOperation({ ...operation, actionType: 'end', measurementId: 'full-angle',
      points: [...leg, { x: .6, y: .6 }] })
    expect(JSON.parse(localStorage.getItem(key)!).records).toMatchObject([{ id: 'full-angle', tool: 'angle' }])
    const saved = numericExportMeasurements(reopened)
    expect(saved).toHaveLength(1)
    expect(saved[0].pixelPoints).toHaveLength(3)
  })

  it.each(['Stack', 'PET', 'AX', 'FusionOverlayAxial'])('clears persisted measurements and arrows only on whole-view reset (%s)', type => {
    const h = type === 'Stack' || type === 'PET' ? header() : volume('first', 'a', type)
    h.metadata.viewType = type
    const view = open(h)
    draw()
    applyLocalSliceOperation({ viewId: 'first', opType: 'annotation', subOpType: 'arrow', actionType: 'end',
      annotationId: 'arrow', text: 'Q', points: [{x: .4, y: .4}, {x: .6, y: .6}] })
    view.display.transform.zoom = 2
    applyLocalSliceOperation({ viewId: 'first', opType: 'reset', subOpType: 'view' })
    expect(view.display.transform.zoom).toBe(1)
    expect(slicePresentation(view).annotations).toHaveLength(1)
    expect(numericExportMeasurements(view)).toHaveLength(1)
    view.display.transform.zoom = 2
    // Continue to the server for the existing full reset as well.
    expect(applyLocalSliceOperation({ viewId: 'first', opType: 'reset', subOpType: 'all' })).toBe(false)
    expect(view.display.transform.zoom).toBe(1)
    expect(slicePresentation(view).annotations).toEqual([])
    expect(slicePresentation(view).measurements).toEqual([])
    expect(numericExportMeasurements(view)).toEqual([])
    clearSliceViewports()
    expect(numericExportMeasurements(open(h))).toEqual([])
  })

  it('preserves the previous phase when all is reset on the current one', () => {
    open(volume('first', 'a'))
    draw()
    const second = open(volume('second', 'b'))
    applyLocalSliceOperation({ viewId: 'second', opType: 'measurement', subOpType: 'line', actionType: 'end',
      measurementId: 'other', points: [{x: .4, y: .4}, {x: .6, y: .6}] })
    expect(numericExportMeasurements(second)).toHaveLength(1)
    applyLocalSliceOperation({ viewId: 'second', opType: 'reset', subOpType: 'all' })
    clearSliceViewports()
    expect(numericExportMeasurements(open(volume('retained', 'a')))).toHaveLength(1)
    expect(numericExportMeasurements(open(volume('cleared', 'b')))).toEqual([])
  })

  it('rejects a whole-view reset without deleting local arrows when measurements changed in another window', () => {
    const view = open()
    draw()
    applyLocalSliceOperation({ viewId: 'first', opType: 'annotation', subOpType: 'arrow', actionType: 'end',
      annotationId: 'arrow', text: 'Q', points: [{x: .4, y: .4}, {x: .6, y: .6}] })
    const key = measurementSeriesKey(view.frame.header)!
    const imported = JSON.parse(localStorage.getItem(key)!)
    imported.records.push({ ...imported.records[0], id: 'imported' })
    const updated = JSON.stringify(imported)
    localStorage.setItem(key, updated)
    const errors: string[] = []
    const stop = subscribeSliceErrors(error => errors.push(error.message))
    try {
      expect(applyLocalSliceOperation({ viewId: 'first', opType: 'reset', subOpType: 'all' })).toBe(true)
      expect(errors.at(-1)).toMatch(/changed/i)
      expect(localStorage.getItem(key)).toBe(updated)
      expect(numericExportMeasurements(view)).toHaveLength(2)
      expect(slicePresentation(view).annotations).toHaveLength(1)
    } finally { stop() }
  })

  it('keeps one immutable sampling recipe per measured section, never an old transport view',()=>{
    const h=sectionHeader(header()), points:[number,number,number][]=[[1,2,3],[4,5,6]]
    h.metadata.cprPixelFingerprint='a'.repeat(64)
    h.metadata.cpr={pathId:'p',pathRevision:1,sectionColumn:0,distanceMm:0}
    rememberSection({...h.metadata.cpr,points,viewId:'obsolete',dataVersion:'obsolete'},h)
    points[0][0]=999
    const capture=measuredSection(h)!,key=measurementSeriesKey(h)!,r={frameKey:capture.key}
    writeMeasurementRecords(key,[r,r],capture,true)
    writeMeasurementRecords(key,[r,r],capture,true)
    expect(readMeasuredSections(key)).toEqual([capture])
    expect(historyRequest(capture,h)).toMatchObject({viewId:h.viewId,dataVersion:h.dataVersion,points:[[1,2,3],[4,5,6]]})
    writeMeasurementRecords(key,[{frameKey:'legacy-without-snapshot'}],undefined,true)
    expect(readMeasuredSections(key)).toEqual([])
    writeMeasurementRecords(key,[],undefined,true)
    expect(localStorage.getItem(key)).toBeNull()
  })
  it('keeps CPR cross-section measurements on the exact source, path revision, station and sampled pixels',()=>{
    const a=header()
    a.metadata.viewType='CPR:section'
    a.metadata.cprPixelFingerprint='c'.repeat(64)
    a.metadata.cpr={pathId:'centerline',pathRevision:1,sectionColumn:2,distanceMm:1}
    const key=measurementFrameKey(a)
    expect(measurementFrameKey({...a,viewId:'reopened',frameId:'new-request'})).toBe(key)
    for(const change of [{pathId:'other'},{pathRevision:2},{sectionColumn:3}]){
      expect(measurementFrameKey({...a,metadata:{...a.metadata,cpr:{...a.metadata.cpr,...change}}})).not.toBe(key)
    }
    expect(measurementFrameKey({...a,metadata:{...a.metadata,cprPixelFingerprint:'b'.repeat(64)}})).not.toBe(key)
    expect(measurementSeriesKey({...a,dataVersion:'other-source'})).not.toBe(measurementSeriesKey(a))
  })
  it('reopens and exports the measured freeform boundary without converting old polygons', () => {
    const view = open(), op = {viewId:'first', opType:'measurement', subOpType:'freeform', actionType:'end',
      measurementId:'roi', points:[{x:.41,y:.32},{x:.6,y:.67},{x:.41,y:.67}]} as const
    applyLocalSliceOperation({...op,points:[...op.points]})
    const key = measurementSeriesKey(view.frame.header)!, stored = JSON.parse(localStorage.getItem(key)!)
    expect(stored.records[0].freeformMode).toBe('smooth')
    expect(stored.records[0].points).toHaveLength(3)
    const first = numericExportMeasurements(view)[0]
    expect(first.pixelPoints.length).toBeGreaterThan(4)
    expect(first.pixelPoints.at(-1)).toEqual(first.pixelPoints[0])
    const length=first.pixelPoints.slice(1).reduce((sum,p,i)=>{
      const [x,y]=first.pixelPoints[i]
      return sum+Math.hypot((p[0]-x)*.5,(p[1]-y)*2)
    },0)
    const perimeter=captureNumericExport('first','dicom-sr')!.measurements[0].quantities.filter(q=>q.name==='Perimeter')
    expect(perimeter).toEqual([{name:'Perimeter',value:expect.closeTo(length,11),unit:'mm'}])
    const csv=new TextDecoder().decode(captureMeasurementCsv('first'))
    expect(csv.split('\r\n').filter(row=>row.includes(',Perimeter,'))).toEqual([expect.stringContaining(`,Perimeter,${perimeter[0].value},mm,ok`)])
    clearSliceViewports()
    expect(numericExportMeasurements(open())[0]).toEqual(first)
    delete stored.records[0].freeformMode
    localStorage.setItem(key,JSON.stringify(stored)); clearSliceViewports()
    const old = open()
    expect(numericExportMeasurements(old)[0].pixelPoints).toHaveLength(4)
    applyLocalSliceOperation({...op,points:[...op.points]})
    expect(JSON.parse(localStorage.getItem(key)!).records[0].freeformMode).toBe('polygon')
    expect(slicePresentation(old).measurements![0].outlinePoints).toHaveLength(3)
  })
  it('does not snap a partially offscreen projected ROI back into the viewport on body drag', () => {
    const corners = [{x:-.15,y:.1},{x:.3,y:-.12},{x:.5,y:.6},{x:.05,y:.82}]
    const from = {x:.15,y:.2}
    expect(moveRectRoiDraftPoints(corners,from,from)).toEqual(corners)
    const moved = moveRectRoiDraftPoints(corners,from,{x:.16,y:.22})
    corners.forEach((p,i)=>{
      expect(moved[i].x-p.x).toBeCloseTo(.01,10)
      expect(moved[i].y-p.y).toBeCloseTo(.02,10)
    })
  })
  it.each(['rect','ellipse'] as const)('keeps the physical %s basis when selecting and editing after rotation and mirror', tool => {
    const v = open(), operation = { viewId:'first', opType:'measurement', subOpType:tool, actionType:'end', measurementId:'roi' } as const
    applyLocalSliceOperation({ ...operation, points:[{x:.41,y:.32},{x:.6,y:.67}] })
    const original = numericExportMeasurements(v)[0]
    const corners = numericCorners()
    v.display.transform = { zoom:1.1, pan:[6,-8], rotation:37, flipX:true, flipY:false }
    const matrix = displayMatrix(v.frame.header.geometry,v.display.transform,v.width,v.height)
    const expected = corners.map(([x,y]) => {
      const [px,py] = project2(matrix,[x,y])
      return {x:px/v.width,y:py/v.height}
    })
    const overlay = slicePresentation(v).measurements![0]
    expect(overlay.points).toHaveLength(4)
    const rect = new DOMRect(0,0,v.width,v.height)
    for (let i=0; i<4; i++) {
      expect(overlay.points[i].x).toBeCloseTo(expected[i].x,10)
      expect(overlay.points[i].y).toBeCloseTo(expected[i].y,10)
      expect(findHandleIndexAtPoint(tool,overlay.points,expected[i],rect)).toBe(i)
    }
    const [a,,c] = expected
    expect(isMeasurementHit(overlay,{x:(a.x+c.x)/2,y:(a.y+c.y)/2},rect).hit).toBe(true)
    for (let i=0; i<4; i++) {
      const opposite=(i+2)%4, target={x:expected[i].x+.013,y:expected[i].y-.017}
      const edited=editRectRoiDraftPoints(expected,i,target)
      expect(isValidMeasurement(tool,edited)).toBe(true)
      expect(edited[opposite]).toEqual(expected[opposite])
      expect(edited[i].x).toBeCloseTo(target.x,10)
      expect(edited[i].y).toBeCloseTo(target.y,10)
      applyLocalSliceOperation({...operation,points:edited})
      expect(slicePresentation(v).measurements![0].points[opposite].x).toBeCloseTo(expected[opposite].x,10)
    }
    applyLocalSliceOperation({...operation,points:expected})
    const after = numericExportMeasurements(v)[0]
    for (const [i,p] of after.pixelPoints.entries()) {
      expect(p[0]).toBeCloseTo(original.pixelPoints[i][0],10)
      expect(p[1]).toBeCloseTo(original.pixelPoints[i][1],10)
    }
    function numericCorners(): [number,number][] {
      const stored = JSON.parse(localStorage.getItem(measurementSeriesKey(v.frame.header)!)!).records[0]
      return stored.roiCorners.map(([x,y]:number[])=>[(x-10)*2,(y-20)*.5])
    }
  })
  function overlay(pet = 'pet-uid'): SliceHeader {
    const h = header()
    Object.assign(h.metadata, { viewType: 'FusionOverlayAxial', sourceSopInstanceUid: null,
      fusionSourceUids: { ct: 'ct-uid', pet }, fusionInfo: { paneRole: 'fusion-overlay-ax' } })
    return h
  }
  it('binds a fused ROI to both source series, not just the CT', () => {
    expect(measurementSeriesKey(overlay())).not.toBe(measurementSeriesKey(overlay('other-pet')))
    const old = overlay()
    Reflect.deleteProperty(old.metadata, 'fusionSourceUids')
    expect(measurementSeriesKey(old)).toBeNull()
  })
  it('keeps a patient ROI on the same plane after the registration grid grows', () => {
    const h = overlay(), enlarged = overlay()
    enlarged.geometry.width += 4
    enlarged.geometry.pixelToPatient = [[.5,0,0,9],[0,2,0,20],[0,0,1,30],[0,0,0,1]]
    enlarged.geometry.patientToPixel = [[2,0,0,-18],[0,.5,0,-10],[0,0,1,-30],[0,0,0,1]]
    expect(measurementFrameKey(enlarged)).toBe(measurementFrameKey(h))
    enlarged.geometry.pixelToPatient = [[.5,0,0,9],[0,2,0,20],[0,0,1,31],[0,0,0,1]]
    expect(measurementFrameKey(enlarged)).not.toBe(measurementFrameKey(h))
  })
  function volume(id: string, version: string, viewType = 'AX', modality = 'CT') {
    const h = viewType.startsWith('Fusion') ? overlay() : header()
    h.viewId = id
    h.frameId = 'plane-' + version
    h.dataVersion = 'volume::' + version
    Object.assign(h.metadata, {viewType, modality, seriesId: id, sourceSopInstanceUid: null})
    return h
  }

  function slab(viewType = 'AX', viewport = 'mpr-ax', algorithm = 'maximum', thickness = 10) {
    const h = volume('first', 'a', viewType)
    Object.assign(h.metadata, {
      mprPlane: { viewport },
      projection: { algorithm, thickness },
      mprMipConfig: {
        enabled: true, algorithm,
        viewports: { 'mpr-ax': {thickness: 11}, 'mpr-cor': {thickness: 12}, 'mpr-sag': {thickness: 13},
          [viewport]: {thickness} }
      }
    })
    return h
  }

  function measuredRows(h: SliceHeader) {
    open(h)
    draw()
    return new TextDecoder().decode(captureMeasurementCsv('first')).trimEnd().split('\r\n')
  }

  it.each([
    ['AX','mpr-ax','maximum',10], ['SAG','mpr-sag','minimum',5],
    ['COR','mpr-cor','average',20], ['COR','mpr-cor','sum',40]
  ] as const)('labels the %s %s %s CSV with the actual slab and centre plane', (type,pane,algorithm,mm) => {
    const [head,...rows] = measuredRows(slab(type,pane,algorithm,mm))
    expect(head.split(',').slice(19)).toEqual([
      'projection_algorithm','slab_thickness_mm','slice_and_coordinates_refer_to'
    ])
    expect(rows.length).toBeGreaterThan(0)
    for (const row of rows) {
      expect(row.split(',').slice(0,6)).toEqual([type,'1','','10','20','30'])
      expect(row.split(',').slice(19)).toEqual([algorithm,String(mm),'slab_center_plane'])
    }
  })

  it('preserves the plain CSV if only another pane has a positive thickness', () => {
    const current = measuredRows(slab('AX','mpr-ax','maximum',0))
    clearSliceViewports()
    localStorage.clear()
    expect(current).toEqual(measuredRows(volume('first','a')))
    expect(current[0].split(',')).toHaveLength(19)
  })

  it('labels older MPR samples from their own pane configuration', () => {
    const h = slab()
    Reflect.deleteProperty(h.metadata,'projection')
    const [,row] = measuredRows(h)
    expect(row.endsWith(',maximum,10,slab_center_plane')).toBe(true)
  })

  it('refuses to describe samples using a conflicting viewport setting', () => {
    const h = slab()
    Object.assign(h.metadata,{projection: {algorithm:'maximum',thickness:17}})
    expect(()=>measuredRows(h)).toThrow('projection')
  })

  it.each([-1, 101, NaN, .5])('rejects malformed slab evidence (%s mm)', thickness => {
    const h = slab()
    Object.assign(h.metadata,{projection: {algorithm:'maximum',thickness},mprMipConfig:undefined})
    expect(()=>measuredRows(h)).toThrow('projection')
  })

  it('distinguishes a full PET MIP from a known-thickness MPR slab', () => {
    const h = volume('first','a','FusionPETCoronalMip','PT')
    Object.assign(h.metadata,{projection: {algorithm:'maximum'},fusionInfo:{paneRole:'fusion-pet-cor-mip'}})
    const [,row] = measuredRows(h)
    expect(row.endsWith(',maximum,,projection_plane')).toBe(true)
  })

  it.each([
    ['AX', 'CT'], ['COR', 'CT'], ['SAG', 'CT'], ['MPR', 'PT'],
    ['FusionOverlayAxial', 'PT'], ['FusionCTAxial', 'CT'], ['FusionPETAxial', 'PT'], ['FusionPETCoronalMip', 'PT']
  ])('rejects a %s %s vector on a different source volume with the same UIDs and geometry', (type, modality) => {
    const h = volume('first', 'a', type, modality)
    const original = open(h)
    draw()
    const expected = numericExportMeasurements(original)
    expect(expected).toHaveLength(1)
    clearSliceViewports()

    const other = open(volume('phase-two', 'b', type, modality))
    expect(slicePresentation(other).measurements).toEqual([])
    expect(numericExportMeasurements(other)).toEqual([])
    expect(() => captureMeasurementCsv('phase-two')).toThrow('No measurements')
    applyLocalSliceOperation({viewId:'phase-two', opType:'measurement', actionType:'delete', measurementId:'line'})
    applyLocalSliceOperation({viewId:'phase-two', opType:'reset', subOpType:'measurements'})
    clearSliceViewports()
    expect(numericExportMeasurements(open(volume('returned', 'a', type, modality)))).toEqual(expected)
  })

  it('does not treat a volume-wide measurement as belonging to any other respiratory phase', () => {
    open(volume('first', 'a'))
    const drawSeries = (viewId:string, measurementId:string) => applyLocalSliceOperation({
      viewId,measurementId,opType:'measurement',subOpType:'line',scope:'series',actionType:'end',
      points:[{x:.4,y:.4},{x:.6,y:.6}]
    })
    drawSeries('first', 'phase-one')
    const shifted = volume('adjacent', 'a')
    shifted.frameId += '-next'
    shifted.geometry.pixelToPatient = [[.5,0,0,10],[0,2,0,20],[0,0,1,31],[0,0,0,1]]
    shifted.geometry.patientToPixel = [[2,0,0,-20],[0,.5,0,-10],[0,0,1,-31],[0,0,0,1]]
    expect(numericExportMeasurements(open(shifted)).map(x => x.measurementId)).toEqual(['phase-one'])
    const other = open(volume('second','b'))
    expect(numericExportMeasurements(other)).toEqual([])
    drawSeries('second', 'phase-two')
    expect(numericExportMeasurements(other).map(x => x.measurementId)).toEqual(['phase-two'])
    clearSliceViewports()
    expect(numericExportMeasurements(open(volume('back','a'))).map(x => x.measurementId)).toEqual(['phase-one'])
  })

  it.each(['AX', 'FusionOverlayAxial'])('accepts a pre-upgrade %s vector only on its verified original frame', type => {
    const h = volume('first','a',type)
    const view = open(h)
    draw()
    const original = numericExportMeasurements(view)
    expect(original).toHaveLength(1)
    const key = measurementSeriesKey(h)!
    const previous = JSON.parse(localStorage.getItem(key)!)
    for (const record of previous.records) delete record.volumeVersion
    const raw = JSON.stringify(previous)
    clearSliceViewports()
    localStorage.setItem(key,raw)

    expect(numericExportMeasurements(open(volume('reopened','a',type)))).toEqual(original)
    const other = open(volume('changed','b',type))
    expect(numericExportMeasurements(other)).toEqual([])
    applyLocalSliceOperation({viewId:'changed',opType:'reset',subOpType:'measurements'})
    clearSliceViewports()
    expect(JSON.parse(localStorage.getItem(key)!)).toEqual(previous)
    expect(numericExportMeasurements(open(volume('back','a',type)))).toEqual(original)
  })

  it('reprojects CT pane measurements onto a wider registration grid only on the original source plane', () => {
    const ct = (id: string, version = 'a', z = 30) => {
      const h = volume(id, version, 'FusionCTAxial')
      h.metadata.fusionInfo!.paneRole = 'fusion-ct-ax'
      h.layers[0].key = 'ct'
      if (id !== 'first') {
        h.frameId = id
        h.geometry.width = 12
        h.geometry.pixelToPatient = [[.5,0,0,9],[0,2,0,20],[0,0,1,z],[0,0,0,1]]
        h.geometry.patientToPixel = [[2,0,0,-18],[0,.5,0,-10],[0,0,1,-z],[0,0,0,1]]
      }
      const data = new Float32Array(h.geometry.width * h.geometry.height).fill(13)
      h.layers[0].byteLength = data.byteLength
      acceptSlice(h, data.buffer)
      resizeSliceViewport(id, 320, 240)
      return getSliceViewport(id)!
    }
    const first = ct('first')
    draw()
    const line = numericExportMeasurements(first)[0]
    clearSliceViewports()
    expect(numericExportMeasurements(ct('other-source','b'))).toEqual([])
    expect(numericExportMeasurements(ct('other-plane','a',31))).toEqual([])
    expect(numericExportMeasurements(ct('same-plane'))).toEqual([{
      ...line, pixelPoints: line.pixelPoints.map(([x,y]) => [expect.closeTo(x+2,10),y])
    }])
  })

  it('keeps the CT vector while changing only the registration on the same fusion volumes', () => {
    const h = volume('first','a','FusionOverlayAxial')
    open(h)
    draw()
    clearSliceViewports()
    const moved = volume('moved','a','FusionOverlayAxial')
    moved.frameId = 'registered-pet-shift'
    expect(numericExportMeasurements(open(moved))).toHaveLength(1)
  })

  it('preserves stored MPR measurements from a different tab when saving a stale phase', () => {
    const h = volume('first','a')
    open(h)
    draw()
    const key = measurementSeriesKey(h)!
    const alternate = JSON.parse(localStorage.getItem(key)!)
    alternate.records[0].id = 'other-tab'
    const raw = JSON.stringify(alternate)
    localStorage.setItem(key, raw)
    applyLocalSliceOperation({viewId:'first',opType:'reset',subOpType:'measurements'})
    expect(localStorage.getItem(key)).toBe(raw)
  })

  it('leaves an invalid saved MPR source marker intact rather than downgrading it to a legacy frame', () => {
    const h = volume('first','a')
    open(h)
    draw()
    const key = measurementSeriesKey(h)!
    const invalid = JSON.parse(localStorage.getItem(key)!)
    invalid.records[0].volumeVersion = null
    const raw = JSON.stringify(invalid)
    clearSliceViewports()
    localStorage.setItem(key, raw)
    expect(numericExportMeasurements(open(h))).toEqual([])
    applyLocalSliceOperation({viewId:'first',opType:'reset',subOpType:'measurements'})
    expect(localStorage.getItem(key)).toBe(raw)
  })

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
  it('keeps image measurements on the original file across incremental imports, but not reused SOPs', () => {
    const source = header()
    source.metadata.sourceInstanceContentKey = 'file-one'
    open(source); draw(); clearSliceViewports()
    const extended = header('extended')
    extended.metadata.sourceInstanceContentKey = 'file-one'
    extended.metadata.slice_info!.total++
    expect(numericExportMeasurements(open(extended))).toHaveLength(1)
    const changed = header('changed')
    changed.metadata.sourceInstanceContentKey = 'file-two'
    const replacement = open(changed)
    expect(slicePresentation(replacement).measurements).toEqual([])
    expect(numericExportMeasurements(replacement)).toEqual([])
    expect(() => captureMeasurementCsv('changed')).toThrow('No measurements')
    applyLocalSliceOperation({ viewId: 'changed', opType: 'reset', subOpType: 'measurements' })
    clearSliceViewports()
    expect(numericExportMeasurements(open(source))).toHaveLength(1)
  })
  it('shares a series measurement across slices of only the registered volume', () => {
    const h = header()
    h.metadata.sourceInstanceContentKey = 'file-one'
    open(h)
    applyLocalSliceOperation({ viewId: h.viewId, opType: 'measurement', subOpType: 'line', actionType: 'end',
      scope: 'series', points: [{ x: .4, y: .4 }, { x: .6, y: .6 }] })
    const peer = header('peer', 'other-sop')
    peer.dataVersion = h.dataVersion
    peer.metadata.sourceInstanceContentKey = 'file-two'
    expect(numericExportMeasurements(open(peer))).toHaveLength(1)
    expect(numericExportMeasurements(open({ ...peer, dataVersion: 'replacement' }))).toHaveLength(0)
  })
  it('requires a matching frame digest before showing legacy vectors on a fingerprinted file', () => {
    const original = header()
    open(original); draw(); clearSliceViewports()
    original.metadata.sourceInstanceContentKey = 'original'
    expect(numericExportMeasurements(open(original))).toHaveLength(1)
    const changed = header('changed')
    changed.metadata.sourceInstanceContentKey = 'replacement'
    expect(numericExportMeasurements(open(changed))).toHaveLength(0)
    const key = measurementSeriesKey(original)!
    const saved = JSON.parse(localStorage.getItem(key)!)
    saved.records[0].frameId = ''
    localStorage.setItem(key, JSON.stringify(saved))
    clearSliceViewports()
    expect(numericExportMeasurements(open(changed))).toHaveLength(0)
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
  it('checks only key presence for background measurements without reading stored vectors', () => {
    open()
    draw()
    const read = vi.spyOn(Storage.prototype, 'getItem')
    expect(hasLocalSliceEdits('first', false)).toBe(false)
    localStorage.removeItem(measurementSeriesKey(header())!)
    expect(hasLocalSliceEdits('first', false)).toBe(true)
    expect(read).not.toHaveBeenCalled()
  })
  it.each(['clear', 'deny'])('adds upload protection when a committed vector loses storage access: %s', mode => {
    open()
    draw()
    expect(hasLocalSliceEdits('first')).toBe(false)
    if (mode === 'clear') localStorage.clear()
    else vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('disabled') })
    expect(hasLocalSliceEdits('first')).toBe(true)
  })
  it('reports quota errors without silently committing unsaved geometry', () => {
    const view = open(), errors: string[] = []
    const stop = subscribeSliceErrors(error => errors.push(error.message))
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('QuotaExceededError') })
    draw(); expect(slicePresentation(view).measurements).toEqual([])
    expect(hasLocalSliceEdits('first')).toBe(false)
    expect(errors.at(-1)).toContain('Unable to save measurement'); stop()
  })
  it('preserves corrupt storage and refuses to overwrite it', () => {
    const key = measurementSeriesKey(header())!
    localStorage.setItem(key, 'broken')
    open(); draw()
    expect(localStorage.getItem(key)).toBe('broken')
  })
  it('rejects a stale edit after another window imports measurements and reloads the new records', () => {
    const view = open(), errors: string[] = []
    const stop = subscribeSliceErrors(error => errors.push(error.message))
    const painted: number[] = []
    const unsubscribe = subscribeSlices(v => painted.push(slicePresentation(v).measurements?.length ?? 0))
    try {
      draw()
      const key = measurementSeriesKey(view.frame.header)!
      const imported = JSON.parse(localStorage.getItem(key)!)
      imported.records.push({ ...imported.records[0], id: 'imported' })
      const updated = JSON.stringify(imported)
      localStorage.setItem(key, updated)
      applyLocalSliceOperation({viewId:'first', opType:'measurement', actionType:'delete', measurementId:'line'})
      expect(localStorage.getItem(key)).toBe(updated)
      expect(errors.at(-1)).toMatch(/changed/i)
      expect(painted.at(-1)).toBe(2)
      expect(slicePresentation(view).measurements).toHaveLength(2)
      applyLocalSliceOperation({viewId:'first', opType:'measurement', actionType:'delete', measurementId:'line'})
      expect(JSON.parse(localStorage.getItem(key)!).records.map((r: {id:string}) => r.id)).toEqual(['imported'])
    } finally { stop(); unsubscribe() }
  })
})
