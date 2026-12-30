import { beforeEach, expect, it, vi } from 'vitest'
import { exportCurrentView, exportCurrentViewFromBackend, prepareCurrentView } from './viewExport'
import type { ViewerTabItem } from '../../../types/viewer'
import { useUiPreferences, type ExportPreference } from '../../ui/useUiPreferences'

const { post, capture, csv, save, presented, identity, numericCorners, directory, reveal, runtime } = vi.hoisted(() => ({
  post: vi.fn(), capture: vi.fn(), csv: vi.fn(), save: vi.fn(), presented: vi.fn(), identity: vi.fn(), numericCorners: vi.fn(), directory: vi.fn(),
  reveal: vi.fn(), runtime: { platform: 'desktop' }
}))
vi.mock('../../../platform/runtime', () => ({ viewerRuntime: runtime }))
vi.mock('../../../services/api', () => ({ api: { post } }))
vi.mock('../../../rendering/slice/export', () => ({ captureNumericExport: capture, captureMeasurementCsv: csv }))
vi.mock('../../../platform/exporting', () => ({ saveFilePayload: save, captureExportDirectory: directory, openExportLocation: reveal }))
vi.mock('../../../rendering/presentedExportFrame', () => ({ getPresentedFrameIdentity: identity, getPresentedExportFrame: presented, getPresentedNumericCorners: numericCorners }))
const preference = (): ExportPreference => ({
  locationMode: 'custom', desktopDirectory: '/first', webDirectoryName: null, useDefaultFileName: true,
  includePngAnnotations: true, includePngCornerInfo: true, includePngMeasurements: true,
  includeDicomAnnotations: true, includeDicomMeasurements: true
})
const confirmed = { 'x-dicomvision-export-frame-id': 'shown' }
const tab = () => ({ viewId: 'v', viewType: 'Stack', seriesTitle: 'Original' } as ViewerTabItem)

const savedPng = { mode: 'filesystem', filePath: '/exports/report-2.png', directoryPath: '/exports', locationDescription: '/exports/report-2.png' }
it('reveals the actual saved file, never a preview or a predicted path', async () => {
  const pref = { ...preference(), revealPngAfterSave: true }
  const starting = prepareCurrentView({ activeTab: tab(), activeViewportKey: 'single', exportFormat: 'png',
    data: Uint8Array.of(1), exportPreference: pref })
  pref.revealPngAfterSave = false
  const prepared = (await starting)!
  prepared.pngBlob()
  let finish!: (result: typeof savedPng) => void
  save.mockImplementation(() => new Promise(resolve => { finish = resolve }))
  reveal.mockResolvedValue(true)
  const saving = prepared.save('report')
  expect(reveal).not.toHaveBeenCalled()
  finish(savedPng)
  expect(await saving).toEqual(savedPng)
  expect(reveal).toHaveBeenCalledExactlyOnceWith({ filePath: savedPng.filePath, directoryPath: savedPng.directoryPath })
})

it.each(['default', 'web', 'download', 'dicom', 'failed-save', 'disposed'])('does not reveal for %s', async kind => {
  const controller = new AbortController()
  runtime.platform = kind === 'web' ? 'web' : 'desktop'
  try {
    save.mockImplementation(async () => {
      if (kind === 'failed-save') throw new Error('disk full')
      if (kind === 'disposed') controller.abort()
      return kind === 'download' ? { mode: 'download' } : savedPng
    })
    const action = exportCurrentView({ activeTab: tab(), activeViewportKey: 'single', exportFormat: kind === 'dicom' ? 'dicom' : 'png',
      data: Uint8Array.of(1), signal: controller.signal, exportPreference: { ...preference(), revealPngAfterSave: kind !== 'default' } })
    if (kind === 'failed-save') await expect(action).rejects.toThrow('disk full')
    else await action
    expect(reveal).not.toHaveBeenCalled()
  } finally { runtime.platform = 'desktop' }
})

it.each(['unavailable', 'ipc error'])('reports a saved file even if reveal fails: %s', async failure => {
  save.mockResolvedValue(savedPng)
  if (failure === 'ipc error') reveal.mockRejectedValue(new Error('shell unavailable'))
  else reveal.mockResolvedValue(false)
  await expect(exportCurrentView({ activeTab: tab(), activeViewportKey: 'single', exportFormat: 'png',
    data: Uint8Array.of(1), exportPreference: { ...preference(), revealPngAfterSave: true } }))
    .resolves.toEqual({ ...savedPng, revealFailed: true })
  expect(save).toHaveBeenCalledOnce()
})

const guideLabel = { text:'R', x:.2, y:.5, fontSize:.03, color:'#cc7733' }
const guideScale = { label:{ ...guideLabel,text:'2 cm' }, marks:[{ x:.4,y:.9,width:.2,height:.01,color:'#ffffff' }] }
it.each([true,false])('freezes only the selected presented PNG guides (numeric=%s)', async numeric=>{
  const stage = numeric ? numericCorners : presented
  if (numeric) capture.mockReturnValue({frameId:'f',dataVersion:'v1',measurements:[]})
  const shown = { directions:[{...guideLabel}], scale:guideScale }
  stage.mockReturnValue({ pngGuides:shown, cornerInfo:null, exportFrameToken:'shown', measurements:[], annotations:[] })
  post.mockResolvedValue({data:new ArrayBuffer(1),headers:{'x-dicomvision-png-guides':'1'}})
  for (const [directions,scale] of [[true,false],[false,true],[false,false],[true,true]]) {
    const action=prepareCurrentView({activeTab:tab(),activeViewportKey:'single',exportFormat:'png',
      exportPreference:{...preference(),includePngDirections:directions,includePngScale:scale}})
    const sent=post.mock.lastCall![1].pngGuides
    const label=shown.directions[0]
    label.text='A'
    expect(sent).toEqual(directions || scale ? {
      ...(numeric ? {} : {frameToken:'shown'}),...(directions && {directions:[guideLabel]}),...(scale && {scale:guideScale})
    }:undefined)
    label.text='R'
    expect(stage.mock.lastCall?.at(-1)).toEqual({directions,scale})
    await action
  }
})

it('does not save silently when an older server ignores the visible PNG guides',async()=>{
  numericCorners.mockReturnValue({cornerInfo:null,pngGuides:{directions:[guideLabel]}})
  capture.mockReturnValue({frameId:'f',dataVersion:'v1',measurements:[]})
  post.mockResolvedValue({data:new ArrayBuffer(1)})
  await expect(exportCurrentView({activeTab:tab(),activeViewportKey:'single',exportFormat:'png',
    exportPreference:preference()})).rejects.toThrow(/PNG guides/)
  expect(save).not.toHaveBeenCalled()
})

function pngHeader(width:number, height:number):ArrayBuffer {
  const bytes = new Uint8Array(33)
  bytes.set([137,80,78,71,13,10,26,10,0,0,0,13,73,72,68,82])
  const data = new DataView(bytes.buffer)
  data.setUint32(16,width); data.setUint32(20,height)
  return bytes.buffer
}

it.each([['hd',1920],['2k',2560],['4k',3840],['custom',731]] as const)(
  'sends the selected %s long edge and freezes that choice before waiting for the server', async(preset,edge)=>{
    const prefs:ExportPreference = { ...preference(), pngSizePreset:preset, pngCustomLongEdge:731 }
    const data=pngHeader(122,edge)
    post.mockResolvedValue({ data })
    const action=prepareCurrentView({activeTab:tab(),activeViewportKey:'single',exportFormat:'png',exportPreference:prefs})
    prefs.pngSizePreset='current'
    const prepared=await action
    expect(post.mock.calls[0][1]).toMatchObject({pngLongEdge:edge})
    await prepared!.save()
    expect(save.mock.calls[0][0].data).toEqual(new Uint8Array(data))
  })

it.each([pngHeader(720,400),pngHeader(0,1920),new ArrayBuffer(0)])('does not save a sized PNG from an incompatible server', async data=>{
  post.mockResolvedValue({data})
  await expect(exportCurrentView({activeTab:tab(),activeViewportKey:'single',exportFormat:'png',
    exportPreference:{...preference(),pngSizePreset:'hd'}})).rejects.toThrow(/PNG size/)
  expect(save).not.toHaveBeenCalled()
})

it.each(['dicom','dicom-sr','dicom-gsps'] as const)('does not apply a PNG output size to %s',async format=>{
  post.mockResolvedValue({data:new ArrayBuffer(1),headers:confirmed})
  await prepareCurrentView({activeTab:tab(),activeViewportKey:'single',exportFormat:format,
    exportPreference:{...preference(),pngSizePreset:'4k'}})
  expect(post.mock.calls[0][1]).not.toHaveProperty('pngLongEdge')
})
beforeEach(() => {
  vi.resetAllMocks()
  save.mockResolvedValue({ mode: 'download' })
  directory.mockResolvedValue(null)
  identity.mockReturnValue({ mode: 'remote', frameId: 'shown', dataVersion: 'volume::one', supportsSourceGeometryExport: true })
  presented.mockReturnValue({ exportFrameToken: 'shown', annotations: [], measurements: [], cornerInfo: null })
})

it('starts preparation at click and saves frozen bytes, labels, default name and destination only on demand', async () => {
  const activeTab = tab(), exportPreference = preference()
  let finish!: (value: {data:ArrayBuffer}) => void
  post.mockReturnValue(new Promise(r => { finish = r }))
  const imported = { toolType: 'polyline', pixelPoints: [[1, 2]], labelLines: ['5 mm'] }
  const snapshot = { frameId: 'f1', dataVersion: 'v1', imagePng: 'pixels', measurements: [{ ...imported }] }
  capture.mockReturnValue(snapshot)
  const corner = { topLeft:['first'], topRight:[], bottomLeft:[], bottomRight:[] }
  numericCorners.mockReturnValue({ cornerInfo: corner })
  const pending = prepareCurrentView({ activeTab, activeViewportKey:'single', exportFormat:'png', exportPreference,
    overlays:{ annotations:[], measurements:[], cornerInfo:{...corner,topLeft:['raw tab text']} } })
  expect(capture).toHaveBeenCalledWith('v','png')
  expect(post).toHaveBeenCalledOnce()
  activeTab.seriesTitle='Later'; activeTab.viewId='v2'; exportPreference.desktopDirectory='/later'
  corner.topLeft[0]='later'; imported.labelLines[0]='later'; imported.pixelPoints[0][0]=99
  expect(post.mock.calls[0][1]).toEqual({ viewId:'v', exportFormat:'png', clientSnapshot:{
    frameId:'f1',dataVersion:'v1',imagePng:'pixels',measurements:[{toolType:'polyline',pixelPoints:[[1,2]],labelLines:['5 mm']}]
  },overlayMode:'burned-in',overlays:{annotations:[],measurements:[],cornerInfo:{...corner,topLeft:['first']}},preserveSourceDicom:true })
  finish({data:new Uint8Array([11,22]).buffer})
  const prepared = (await pending)!
  expect(save).not.toHaveBeenCalled()
  await prepared.save()
  expect(save).toHaveBeenCalledWith({data:new Uint8Array([11,22]),fileName:'Original-stack.png',
    mimeType:'image/png',directory:null,preference:{...exportPreference,desktopDirectory:'/first'}})
  expect(presented).not.toHaveBeenCalled()
  expect(numericCorners).toHaveBeenCalledExactlyOnceWith('v', 'single', 'f1', 'v1', { directions: true, scale: true })
})

it('refuses a pending numeric PNG before POST or save', async () => {
  capture.mockReturnValue({ frameId: 'next', dataVersion: 'v1', measurements: [] })
  numericCorners.mockReturnValue(null)
  await expect(prepareCurrentView({ activeTab: tab(), activeViewportKey: 'single',
    exportFormat: 'png', exportPreference: preference() })).rejects.toThrow('export-frame-unavailable')
  expect(post).not.toHaveBeenCalled()
  expect(save).not.toHaveBeenCalled()
})

it('omits displayed numeric corners when the PNG corner option is off', async () => {
  capture.mockReturnValue({ frameId: 'f1', dataVersion: 'v1', measurements: [] })
  numericCorners.mockReturnValue({ cornerInfo: { topLeft: ['visible'], topRight: [], bottomLeft: [], bottomRight: [] } })
  post.mockResolvedValue({ data: new ArrayBuffer(1) })
  await prepareCurrentView({ activeTab: tab(), activeViewportKey: 'single', exportFormat: 'png',
    exportPreference: { ...preference(), includePngCornerInfo: false } })
  expect(post.mock.calls[0][1].overlays).toEqual({ annotations: [], measurements: [], cornerInfo: null })
})

it.each(['png','dicom','dicom-sr','dicom-gsps','measurement-csv'] as const)('keeps direct %s saving compatible',async format=>{
  const bytes=new Uint8Array([7,8])
  csv.mockReturnValue(bytes);post.mockResolvedValue({data:bytes.buffer,headers:confirmed})
  const result=await exportCurrentViewFromBackend({activeTab:tab(),activeViewportKey:'single',exportFormat:format,exportPreference:preference()})
  expect(result).toEqual({mode:'download'})
  expect(save).toHaveBeenCalledWith(expect.objectContaining({data:bytes,fileName:format==='measurement-csv'?'slice-measurements.csv':
    'Original-stack.'+(format==='png'?'png':'dcm')}))
  if (format==='measurement-csv') expect(post).not.toHaveBeenCalled()
  else expect(post.mock.calls[0][1].overlayMode).toBe(format==='dicom-sr'?'structured-report':format==='dicom-gsps'?'presentation-state':'burned-in')
})

it('copies caller-supplied bytes and preserves the custom filename without POST or recapture',async()=>{
  const bytes=new Uint8Array([1])
  const pending=exportCurrentView({activeTab:tab(),activeViewportKey:'single',exportFormat:'png',
    exportPreference:preference(),fileNameStem:' custom ',data:bytes})
  bytes[0]=2;await pending
  expect(save).toHaveBeenCalledWith(expect.objectContaining({data:new Uint8Array([1]),fileName:'custom.png'}))
  expect(post).not.toHaveBeenCalled();expect(capture).not.toHaveBeenCalled()
})

it.each([true, false])('uses only the presented volume and its enabled overlays (include=%s)', async include => {
  const activeTab = { ...tab(), viewType: 'MPR', viewId: 'volume-id', viewportViewIds: { 'mpr-ax': 'ax-id' } } as ViewerTabItem
  const shown = {
    exportFrameToken: 'opaqueA',
    cornerInfoFrameToken: 'opaqueA',
    annotations: [{ annotationId: 'presented', toolType: 'text', points: [], text: 'A', color: 'red', size: 1 }],
    measurements: [{ measurementId: 'presented', toolType: 'line', points: [], labelLines: ['A'] }],
    cornerInfo: { topLeft: ['A'], topRight: [], bottomLeft: [], bottomRight: [] }
  }
  presented.mockReturnValue(shown)
  post.mockResolvedValue({ data: new ArrayBuffer(1) })
  const action = exportCurrentView({ activeTab, activeViewportKey: 'volume', exportFormat: 'png',
    exportPreference: { ...preference(), includePngAnnotations: include, includePngMeasurements: include, includePngCornerInfo: include },
    overlays: { annotations: [], measurements: [], cornerInfo: null } })
  expect(presented).toHaveBeenCalledWith('volume-id', 'volume', { directions: true, scale: true })
  expect(capture).toHaveBeenCalledWith('volume-id', 'png')
  const body = post.mock.calls[0][1]
  if (include) expect(body.overlays.cornerInfoFrameToken).toBe(shown.cornerInfoFrameToken)
  else expect(body.overlays).not.toHaveProperty('cornerInfoFrameToken')
  expect(body).toMatchObject({ viewId: 'volume-id', exportFrameToken: 'opaqueA', overlays: {
    annotations: include ? shown.annotations : [], measurements: include ? shown.measurements : [], cornerInfo: include ? shown.cornerInfo : null
  } })
  shown.measurements[0].labelLines[0] = 'B'
  if (include) expect(body.overlays.measurements[0].labelLines).toEqual(['A'])
  await action
  expect(save).toHaveBeenCalledWith(expect.objectContaining({ fileName: 'Original-mpr-volume.png' }))
})

it.each([null, 'older'])('rejects enabled corner text with missing or stale proof (%s)', async cornerInfoFrameToken => {
  presented.mockReturnValue({
    exportFrameToken: 'shown', cornerInfoFrameToken, annotations: [], measurements: [],
    cornerInfo: { topLeft: ['transformed'], topRight: [], bottomLeft: [], bottomRight: [] }
  })
  await expect(exportCurrentView({ activeTab: tab(), activeViewportKey: 'single', exportFormat: 'png',
    exportPreference: preference() })).rejects.toThrow('export-frame-unavailable')
  expect(post).not.toHaveBeenCalled()
  expect(save).not.toHaveBeenCalled()
})

it('refuses a legacy PNG with no presented proof without requesting pixels or saving', async () => {
  presented.mockReturnValue(null)
  await expect(exportCurrentView({ activeTab: tab(), activeViewportKey: 'single', exportFormat: 'png',
    exportPreference: preference() })).rejects.toThrow('export-frame-unavailable')
  expect(post).not.toHaveBeenCalled()
  expect(save).not.toHaveBeenCalled()
})

it('matches the standalone 3D view to its actual volume stage even for a single-view caller', async () => {
  const activeTab = { ...tab(), viewType: '3D' as const }
  post.mockResolvedValue({ data: new ArrayBuffer(1) })
  await exportCurrentView({ activeTab, activeViewportKey: 'single', exportFormat: 'png', exportPreference: preference() })
  expect(presented).toHaveBeenCalledWith('v', 'volume', { directions: true, scale: true })
  expect(post.mock.calls[0][1]).toMatchObject({ viewId: 'v', exportFrameToken: 'shown' })
  expect(post.mock.calls[0][1].overlays).not.toHaveProperty('cornerInfoFrameToken')
})

it('does not substitute an axial slice when a stale volume selection reaches a 4D tab', async () => {
  const activeTab = { ...tab(), viewType: '4D', viewportViewIds: { 'mpr-ax': 'ax-id' } } as ViewerTabItem
  post.mockResolvedValue({ data: new ArrayBuffer(1) })
  const result = await exportCurrentView({ activeTab, activeViewportKey: 'volume', exportFormat: 'png', exportPreference: preference() })
  expect(result).toBeNull()
  expect(capture).not.toHaveBeenCalled()
  expect(post).not.toHaveBeenCalled()
})

it('binds the directory at click without delaying pixel capture or consulting it again on save', async () => {
  let finish!: (value: FileSystemDirectoryHandle) => void
  directory.mockReturnValue(new Promise(resolve => { finish = resolve }))
  post.mockResolvedValue({ data: new ArrayBuffer(1), headers: confirmed })
  const prefs = preference()
  const pending = prepareCurrentView({ activeTab: tab(), activeViewportKey: 'single', exportFormat: 'dicom', exportPreference: prefs })
  expect(directory).toHaveBeenCalledExactlyOnceWith(prefs)
  expect(post).toHaveBeenCalledOnce()
  const selected = { name: 'at-click' } as FileSystemDirectoryHandle
  finish(selected)
  const prepared = await pending
  expect(save).not.toHaveBeenCalled()
  await prepared!.save()
  expect(directory).toHaveBeenCalledTimes(1)
  expect(save.mock.calls[0][0].directory).toBe(selected)
})

it.each(['dicom', 'dicom-sr', 'dicom-gsps'] as const)('binds live %s to the loaded plane and requires the same receipt', async exportFormat => {
  const original = exportFormat === 'dicom-gsps'
  const activeTab = original ? tab() : { ...tab(), viewType: 'MPR', viewportViewIds: { 'mpr-cor': 'cor' },
    viewportMeasurements: { 'mpr-cor': [{ measurementId: 'f', toolType: 'freeform', points: [], labelLines: [],
      outlinePoints: [{x:.2,y:.3}, {x:.4,y:.4}, {x:.3,y:.6}] }] } } as ViewerTabItem
  const activeViewportKey = original ? 'single' : 'mpr-cor'
  const viewId = original ? 'v' : 'cor'
  const request = () => exportCurrentView({ activeTab, activeViewportKey, exportFormat, exportPreference: preference() })
  for (const headers of [undefined, { 'x-dicomvision-export-frame-id': 'later' }]) {
    post.mockResolvedValue({ data: new ArrayBuffer(1), headers })
    await expect(request()).rejects.toThrow('export-frame-unconfirmed')
    expect(identity).toHaveBeenCalledWith(viewId, activeViewportKey)
    const body = post.mock.lastCall![1]
    expect(body).toMatchObject({viewId, expectedFrameId:'shown'})
    expect(body.exportFrameToken).toBeUndefined()
    expect(body.clientSnapshot).toBeUndefined()
    expect(save).not.toHaveBeenCalled()
  }
  post.mockResolvedValue({ data: new ArrayBuffer(1), headers: confirmed })
  await request()
  expect(save).toHaveBeenCalledOnce()
})

it('does not send a live DICOM request when no settled frame is presented', async () => {
  const request = () => exportCurrentView({ activeTab: tab(), activeViewportKey: 'single', exportFormat: 'dicom', exportPreference: preference() })
  for (const shown of [null, { mode:'numeric',frameId:'f',dataVersion:'v' }]) {
    identity.mockReturnValue(shown)
    await expect(request()).rejects.toThrow('export-frame-unavailable')
    expect(post).not.toHaveBeenCalled()
    expect(save).not.toHaveBeenCalled()
  }
})

it('checks the presented numeric frame before DICOM export and keeps its snapshot separate', async () => {
  const request = () => exportCurrentView({ activeTab: tab(), activeViewportKey: 'single', exportFormat: 'dicom-sr', exportPreference: preference() })
  capture.mockReturnValue({ frameId:'f', dataVersion:'v', measurements:[] })
  identity.mockReturnValue({ mode:'numeric', frameId:'old', dataVersion:'v' })
  await expect(request()).rejects.toThrow('export-frame-unavailable')
  expect(post).not.toHaveBeenCalled()
  identity.mockReturnValue({ mode:'numeric', frameId:'f', dataVersion:'v', supportsSourceGeometryExport:true })
  post.mockResolvedValue({ data: new ArrayBuffer(1) })
  await request()
  const body=post.mock.lastCall![1]
  expect(body.clientSnapshot).toMatchObject({ frameId:'f', dataVersion:'v' })
  expect(body.expectedFrameId).toBeUndefined()
  expect(save).toHaveBeenCalledOnce()
})

it.each([false, true])('exports only visible corner rows and preserves actual readings (numeric=%s)', async numeric => {
  const cornerInfo = {
    topLeft: ['Im: 2/24'], topRight: ['Synthetic'],
    bottomLeft: ['X: 23   Y: 41   15 HU'], bottomRight: ['Zoom:2x', 'X:     Y:', 'Rot:0°']
  }
  if (numeric) {
    capture.mockReturnValue({frameId:'f1',dataVersion:'v1',imagePng:'pixels',measurements:[]})
    numericCorners.mockReturnValue({ cornerInfo })
  } else {
    capture.mockReturnValue(null)
    presented.mockReturnValue({cornerInfo, cornerInfoFrameToken:'opaque', exportFrameToken:'opaque', annotations:[], measurements:[]})
  }
  post.mockResolvedValue({ data: new ArrayBuffer(1) })
  await prepareCurrentView({ activeTab: tab(), activeViewportKey: 'stack', exportFormat: 'png',
    exportPreference: { ...preference(), includePngCornerInfo: true } })
  expect(post.mock.calls[0][1].overlays.cornerInfo).toEqual({ ...cornerInfo, bottomRight: ['Zoom:2x', 'Rot:0°'] })
  expect(cornerInfo.bottomRight).toHaveLength(3)
})

it.each(['png', 'dicom'] as const)('keeps disabled text and measurements out of the complete numeric %s request', async format => {
  capture.mockReturnValue({ frameId: 'f1', dataVersion: 'v1', imagePng: 'pixels',
    annotations: [{ annotationId: 'arrow-private', text: 'omitted label', pixelPoints: [[1,2],[2,3]] }],
    measurements: [{ toolType: 'line', pixelPoints: [[1,2],[3,4]], labelLines: ['omitted value'] }] })
  identity.mockReturnValue({ mode: 'numeric', frameId: 'f1', dataVersion: 'v1' })
  numericCorners.mockReturnValue({ cornerInfo: null })
  post.mockResolvedValue({ data: new ArrayBuffer(1) })
  await prepareCurrentView({ activeTab: tab(), activeViewportKey: 'single', exportFormat: format,
    exportPreference: { ...preference(), includePngAnnotations: false, includePngMeasurements: false,
      includeDicomAnnotations: false, includeDicomMeasurements: false },
    overlays: { annotations: [{ annotationId: 'arrow-private', toolType: 'arrow', size: 'md', text: 'omitted label',
      color: '#ffffff', points: [{ x: .1, y: .2 }, { x: .2, y: .3 }] }], measurements: [], cornerInfo: null } })
  const request = post.mock.calls[0][1]
  expect(JSON.stringify(request)).not.toMatch(/omitted|arrow-private/)
  expect(request.clientSnapshot.imagePng).toBe('pixels')
})

it.each(['remote', 'numeric'] as const)('refuses unchecked %s structural writes even when invoked outside the toolbar', async mode => {
  identity.mockReturnValue({ mode, frameId: 'shown', dataVersion: 'v' })
  if (mode === 'numeric') capture.mockReturnValue({ frameId: 'shown', dataVersion: 'v', measurements: [] })
  post.mockResolvedValue({ data: new ArrayBuffer(3), headers: confirmed })
  for (const format of ['dicom-sr','dicom-gsps'] as const) {
    await expect(prepareCurrentView({ activeTab: tab(), activeViewportKey: 'single', exportFormat: format,
      exportPreference: preference() })).rejects.toThrow('export-source-unverified')
  }
  expect(post).not.toHaveBeenCalled()
  expect(save).not.toHaveBeenCalled()
})

it('rejects a misleading geometry flag for a combined PET/CT viewport', async () => {
  const activeTab = { ...tab(), viewType: 'PETCTFusion', fusionViewIds: { 'fusion-overlay-ax': 'f' } } as ViewerTabItem
  identity.mockReturnValue({ mode: 'numeric', frameId: 'shown', dataVersion: 'v', supportsSourceGeometryExport: true })
  capture.mockReturnValue({ frameId: 'shown', dataVersion: 'v', measurements: [] })
  post.mockResolvedValue({ data: new ArrayBuffer(3), headers: confirmed })
  for (const format of ['dicom-sr','dicom-gsps'] as const) {
    await expect(prepareCurrentView({ activeTab, activeViewportKey: 'fusion-overlay-ax', exportFormat: format,
      exportPreference: preference() })).rejects.toThrow('export-source-unverified')
  }
  expect(post).not.toHaveBeenCalled()
})

function exportNumericRoi(displayed: string[], lines: string[], {
  tool = 'rect', id = 'on-screen', include = true
}: {tool?: 'rect' | 'ellipse' | 'freeform'; id?: string; include?: boolean} = {}) {
  const roi = { measurementId: 'on-screen', toolType: tool, points: [{x: .25, y: .3}, {x: .5, y: .6}], labelLines: displayed }
  capture.mockReturnValue({ frameId: 'f1', dataVersion: 'v1', imagePng: 'pixels', measurements: [
    { measurementId: id, toolType: tool, pixelPoints: [[0, 0], [4, 4]], labelLines: lines }
  ] })
  numericCorners.mockReturnValue({ cornerInfo: null })
  post.mockResolvedValue({ data: new ArrayBuffer(1) })
  return exportCurrentView({
    activeTab: tab(), activeViewportKey: 'single', exportFormat: 'png',
    exportPreference: { ...preference(), includePngMeasurements: include },
    overlays: { annotations: [], measurements: include ? [roi] : [], cornerInfo: null }
  })
}

it.each(['rect', 'ellipse', 'freeform'] as const)('requires current visible %s values before sending the numeric PNG', async tool => {
  const lines = ['Size 1 * 2 mm', 'CT Mean 40 HU', 'PET Mean 7.5e-7 g/ml', 'PET N 2']
  const visible = ['Width 1 mm', 'Height 2 mm', 'CT Mean 40 HU', 'PET Mean 7.5e-7 g/ml']
  await expect(exportNumericRoi([], lines, { tool })).rejects.toThrow('export-roi-pending')
  await expect(exportNumericRoi(visible, lines, { tool, id: 'previous-plane' })).rejects.toThrow('export-frame-unavailable')
  await expect(exportNumericRoi(['PET Mean 7 g/ml'], lines, { tool })).rejects.toThrow('export-frame-unavailable')
  expect(post).not.toHaveBeenCalled()
  expect(save).not.toHaveBeenCalled()
  await exportNumericRoi(visible, lines, { tool })
  expect(post).toHaveBeenCalledOnce()
  expect(post.mock.calls[0][1].overlays.measurements[0].labelLines).toEqual(visible)
  expect(save).toHaveBeenCalledOnce()
})

it('does not require hidden, disabled or unavailable numeric ROI statistics for a PNG', async () => {
  const { roiStatOptions, setRoiStatOptions } = useUiPreferences()
  const original = roiStatOptions.value
  try {
    const lines = ['Mean 7 g/ml', 'Min 1 g/ml', 'N 2']
    await exportNumericRoi([], lines, { include: false })
    expect(post.mock.lastCall![1].overlays.measurements).toEqual([])
    await exportNumericRoi([], [])
    await exportNumericRoi(['Mean -'], ['Mean -', 'N 0'])
    setRoiStatOptions(original.map(item => ({ ...item, enabled: item.key === 'min' })))
    await exportNumericRoi(['Min 1 g/ml'], lines)
    expect(post.mock.lastCall![1].overlays.measurements[0].labelLines).toEqual(['Min 1 g/ml'])
    setRoiStatOptions(original.map(item => ({ ...item, enabled: false })))
    await exportNumericRoi([], lines)
    expect(post.mock.lastCall![1].overlays.measurements[0].labelLines).toEqual([])
    expect(save).toHaveBeenCalledTimes(5)
  } finally { setRoiStatOptions(original) }
})
