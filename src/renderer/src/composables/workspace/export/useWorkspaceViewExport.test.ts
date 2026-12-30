import { createApp, effectScope, nextTick, ref, shallowRef } from 'vue'
import { beforeEach, expect, it, vi } from 'vitest'
import { useWorkspaceViewExport } from './useWorkspaceViewExport'
import { useUiLocale } from '../../ui/useUiLocale'
import { useUiPreferences } from '../../ui/useUiPreferences'
import type { ViewerTabItem } from '../../../types/viewer'
import { MPR_SLAB_READING, createMprSlabReading } from '../views/mprSlabReading'
import { createDefaultMprMipConfig } from '../../../types/viewer'

const {post,capture,save,identity} = vi.hoisted(()=>({post:vi.fn(),capture:vi.fn(),save:vi.fn(),identity:vi.fn()}))
vi.mock('../../../services/api',()=>({api:{post}}))
vi.mock('../../../rendering/slice/export',()=>({captureNumericExport:capture,captureMeasurementCsv:vi.fn()}))
vi.mock('../../../rendering/presentedExportFrame',()=>({
  getPresentedNumericCorners:()=>({cornerInfo:null}),
  getPresentedFrameIdentity:identity
}))
vi.mock('../../../platform/exporting',()=>({saveFilePayload:save,openExportLocation:vi.fn(),captureExportDirectory:()=>Promise.resolve(null)}))

function deferred<T>() {
  let resolve!:(v:T)=>void, reject!:(e:Error)=>void
  const promise=new Promise<T>((r,j)=>{resolve=r;reject=j})
  return {promise,resolve,reject}
}
function setup() {
  const activeTab=shallowRef({viewType:'MPR',seriesTitle:'CT',viewportViewIds:{'mpr-ax':'ax','mpr-sag':'sag'}} as ViewerTabItem)
  const key=ref('mpr-ax'), scope=effectScope()
  const getExportMeasurements=vi.fn(()=>[{measurementId:'old',toolType:'line' as const,points:[],labelLines:['old mm']}])
  const ui=scope.run(()=>useWorkspaceViewExport({activeTab,activeViewportKey:key,exportNameInputRef:ref(null),
    getAnnotations:()=>[],
    getExportMeasurements,workspaceExportCopy:useUiLocale().workspaceExportCopy}))!
  return {ui,key,scope,getExportMeasurements,activeTab}
}
const { exportPreference: prefs, setExportPreference } = useUiPreferences()
beforeEach(()=>{
  vi.resetAllMocks()
  setExportPreference({...prefs.value,useDefaultFileName:false,includePngMeasurements:true})
  save.mockResolvedValue({mode:'download'})
  post.mockResolvedValue({data:new Uint8Array([1]).buffer})
  identity.mockReturnValue({mode:'numeric',frameId:'painted',dataVersion:'v1',supportsSourceGeometryExport:true})
  capture.mockReturnValue({ frameId: 'painted', dataVersion: 'v1', measurements: [] })
})

it.each(['slab', 'scroll'])('holds all export formats on %s without blocking a confirmed neighbouring pane', async kind => {
  const app = createApp({})
  const tab = { key: 'mpr', viewType: 'MPR', seriesId: 'ct',
    viewportViewIds: { 'mpr-ax': 'ax', 'mpr-sag': 'sag' },
    viewportImages: { 'mpr-ax': 'a', 'mpr-sag': 's' }
  } as ViewerTabItem
  const slabs = createMprSlabReading(() => tab, vi.fn())
  app.provide(MPR_SLAB_READING, slabs)
  const { ui, key, scope, getExportMeasurements } = app.runWithContext(setup)
  try {
    setExportPreference({ ...prefs.value, useDefaultFileName: true })
    const config = createDefaultMprMipConfig()
    config.enabled = true
    config.viewports['mpr-sag'].thickness = 0
    if (kind === 'scroll') slabs.scroll(tab, 'mpr-ax')
    else slabs.begin(tab, config, 'end')
    for (const format of ['measurement-csv', 'png', 'dicom', 'dicom-sr', 'dicom-gsps'] as const) {
      await ui.handleExportCurrentView(format)
      expect(ui.exportNotice.value?.message).toMatch(/等待目标切片|Wait for the requested slice/)
    }
    expect(post).not.toHaveBeenCalled()
    expect(getExportMeasurements).not.toHaveBeenCalled()
    expect(save).not.toHaveBeenCalled()
    key.value = 'mpr-sag'
    await ui.handleExportCurrentView('png')
    expect(capture).toHaveBeenCalledWith('sag', 'png')
    expect(post).toHaveBeenCalledTimes(1)
  } finally {
    slabs.clear()
    scope.stop()
  }
})

it.each(['switch','mixed','playing','preloading','loading','error'])(
  'does not capture an outgoing 4D phase during %s and resumes after confirmation', async state => {
    const { ui, activeTab, getExportMeasurements, scope } = setup()
    const first = { 'mpr-ax': 'a', 'mpr-cor': 'b', 'mpr-sag': 'c' }
    const next = { 'mpr-ax': 'd', 'mpr-cor': 'e', 'mpr-sag': 'f' }
    const tab = { ...activeTab.value, viewType: '4D', fourDPhaseIndex: 1, fourDPhaseCount: 2,
      fourDPhaseViewIds: { '0': first, '1': next }, viewportViewIds: next } as ViewerTabItem
    try {
      setExportPreference({ ...prefs.value, useDefaultFileName: true })
      activeTab.value = {
        ...tab, fourDIsPlaying: state === 'playing', fourDIsPreloading: state === 'preloading',
        viewportViewIds: state === 'switch' ? first : state === 'mixed' ? { ...next, 'mpr-cor': 'b' } : next,
        fourDPhaseCache: state === 'loading' || state === 'error' ? { '1': { status: state } } : {}
      }
      for (const format of ['png', 'dicom', 'dicom-sr', 'dicom-gsps', 'measurement-csv'] as const) {
        await ui.handleExportCurrentView(format)
        expect(ui.exportNotice.value?.message).toMatch(/相位|phase/)
      }
      expect(getExportMeasurements).not.toHaveBeenCalled()
      expect(capture).not.toHaveBeenCalled()
      expect(post).not.toHaveBeenCalled()
      expect(save).not.toHaveBeenCalled()
      activeTab.value = tab
      await ui.handleExportCurrentView('png')
      expect(capture).toHaveBeenCalledExactlyOnceWith('d', 'png')
      expect(post).toHaveBeenCalledOnce()
    } finally { scope.stop() }
  })

it('captures pane and overlays before opening a custom-name prompt and never reads them again',async()=>{
  const {ui,key,scope,getExportMeasurements}=setup()
  try{
    const action=ui.handleExportCurrentView('png')
    expect(capture).toHaveBeenCalledWith('ax','png')
    expect(getExportMeasurements).toHaveBeenCalledTimes(1)
    expect(post.mock.calls[0][1].overlays.measurements[0].labelLines).toEqual(['old mm'])
    key.value='mpr-sag';setExportPreference({...prefs.value,includePngMeasurements:false})
    await vi.waitFor(()=>expect(ui.isExportNameDialogOpen.value).toBe(true))
    expect(ui.exportNameInput.value).toBe('CT-mpr-ax')
    ui.exportNameInput.value='chosen';ui.confirmExportNameDialog()
    await action
    expect(save).toHaveBeenCalledWith(expect.objectContaining({fileName:'chosen.png',
      preference:expect.objectContaining({includePngMeasurements:true})}))
    expect(getExportMeasurements).toHaveBeenCalledTimes(1)
  }finally{scope.stop()}
})

it.each(['cancel','dispose','supersede'])('does not save or surface a late failure after %s',async kind=>{
  const wait=deferred<{data:ArrayBuffer}>()
  post.mockReturnValueOnce(wait.promise)
  const {ui,scope}=setup()
  try{
    const action=ui.handleExportCurrentView('png')
    await vi.waitFor(()=>expect(ui.isExportNameDialogOpen.value).toBe(true))
    if(kind==='cancel')ui.cancelExportNameDialog()
    if(kind==='dispose')scope.stop()
    if(kind==='supersede'){
      setExportPreference({...prefs.value,useDefaultFileName:true})
      await ui.handleExportCurrentView('dicom')
    }
    await action
    const notice=ui.exportNotice.value
    wait.reject(new Error('old export'));await nextTick()
    expect(ui.exportNotice.value).toBe(notice)
    expect(save).toHaveBeenCalledTimes(kind==='supersede'?1:0)
    expect(ui.isExportNameDialogOpen.value).toBe(false)
  }finally{scope.stop()}
})

it.each(['default','confirmed name'])('keeps an already accepted %s save when the next export starts',async kind=>{
  setExportPreference({...prefs.value,useDefaultFileName:kind==='default'})
  const firstResponse=deferred<{data:ArrayBuffer}>()
  post.mockReturnValueOnce(firstResponse.promise)
  const {ui,scope}=setup()
  try {
    const first=ui.handleExportCurrentView('png')
    if(kind==='confirmed name'){
      ui.exportNameInput.value='accepted';ui.confirmExportNameDialog()
      setExportPreference({...prefs.value,useDefaultFileName:true})
    }
    const firstSignal=post.mock.calls[0][2].signal
    await ui.handleExportCurrentView('dicom')
    const newerNotice=ui.exportNotice.value
    firstResponse.resolve({data:new Uint8Array([2]).buffer});await first
    expect(firstSignal.aborted).toBe(false)
    expect(save).toHaveBeenCalledTimes(2)
    expect(save).toHaveBeenLastCalledWith(expect.objectContaining({
      signal:firstSignal,fileName:kind==='default'?'CT-mpr-ax.png':'accepted.png'
    }))
    expect(ui.exportNotice.value).toBe(newerNotice)
  }finally{scope.stop()}
})

it('aborts every not-yet-written accepted export on scope disposal',async()=>{
  setExportPreference({...prefs.value,useDefaultFileName:true})
  const wait=deferred<{data:ArrayBuffer}>()
  post.mockReturnValue(wait.promise)
  const {ui,scope}=setup()
  const a=ui.handleExportCurrentView('png'), b=ui.handleExportCurrentView('dicom')
  scope.stop()
  await Promise.all([a,b])
  expect(post.mock.calls.every(([, ,config])=>config.signal.aborted)).toBe(true)
  wait.resolve({data:new ArrayBuffer(0)})
  await nextTick()
  expect(save).not.toHaveBeenCalled()
})

it('reports the older accepted failure after the newer prompt and notice, with its own file name', async () => {
  setExportPreference({ ...prefs.value, useDefaultFileName: true })
  const response = deferred<{ data: ArrayBuffer }>()
  post.mockReturnValueOnce(response.promise)
  const { ui, scope } = setup()
  try {
    const older = ui.handleExportCurrentView('png')
    setExportPreference({ ...prefs.value, useDefaultFileName: false })
    const newer = ui.handleExportCurrentView('dicom')
    response.reject(new Error('Export source file changed; reload the series.'))
    await older
    expect(ui.exportNotice.value).toBeNull()
    expect(ui.isExportNameDialogOpen.value).toBe(true)
    ui.confirmExportNameDialog()
    await newer
    expect(save).toHaveBeenCalledOnce()
    ui.exportNotice.value = null
    await nextTick()
    expect(ui.exportNotice.value).toMatchObject({ message: expect.stringMatching(/源影像文件已变更|Export source file changed/) })
    expect(ui.exportNotice.value).toMatchObject({ title: expect.stringContaining('CT-mpr-ax.png') })
  } finally {
    scope.stop()
  }
})

it('forwards disposal through a save still awaiting platform handoff', async () => {
  setExportPreference({ ...prefs.value, useDefaultFileName: true })
  const entered = deferred<void>()
  save.mockImplementation(({ signal }: { signal: AbortSignal }) => new Promise((_, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason), { once: true })
    entered.resolve()
  }))
  const { ui, scope } = setup()
  const action = ui.handleExportCurrentView('png')
  await entered.promise
  scope.stop()
  await action
  expect(save.mock.calls[0][0].signal).toBe(post.mock.calls[0][2].signal)
  expect(ui.exportNotice.value).toBeNull()
})

it('settles cancellation in the same turn that the name dialog opens',async()=>{
  const {ui,scope,activeTab,key,getExportMeasurements}=setup()
  activeTab.value = { ...activeTab.value, viewportMeasurements: { 'mpr-ax': getExportMeasurements() } }
  try {
    const action=ui.handleExportCurrentView('dicom-sr')
    expect(ui.exportNameInput.value).toBe('CT-mpr-ax-measurements-sr')
    ui.cancelExportNameDialog()
    await action
    expect(save).not.toHaveBeenCalled()
    // GSPS requires a source image. Switch from the previous MPR plane.
    activeTab.value = { viewType:'Stack', seriesTitle:'CT', viewId:'original', pseudocolorPreset:'bw' } as ViewerTabItem
    key.value = 'single'
    capture.mockReturnValue(undefined)
    identity.mockReturnValue({mode:'remote', frameId:'original', dataVersion:'v1', supportsSourceGeometryExport:true})
    post.mockResolvedValue({ data:new Uint8Array([1]).buffer, headers:{'x-dicomvision-export-frame-id':'original'} })
    const next=ui.handleExportCurrentView('dicom-gsps')
    await nextTick()
    expect(ui.exportNameInput.value).toBe('CT-stack-presentation-state')
    ui.confirmExportNameDialog()
    await next
    expect(save).toHaveBeenCalledOnce()
  } finally {scope.stop()}
})

it('reports a current preparation failure and dismisses the pending name prompt',async()=>{
  const {ui,scope}=setup()
  const log=vi.spyOn(console,'error').mockImplementation(()=>{})
  try{
    post.mockRejectedValueOnce(new Error('Wait for the requested slice before exporting.'))
    await ui.handleExportCurrentView('png')
    expect(ui.exportNotice.value?.message).toMatch(/等待目标切片|Wait for the requested slice/)
    expect(ui.isExportNameDialogOpen.value).toBe(false)
    expect(save).not.toHaveBeenCalled()
  }finally{scope.stop();log.mockRestore()}
})

it.each([true,false])('reviews the captured PNG once before saving (default name=%s)',async defaultName=>{
  setExportPreference({...prefs.value,useDefaultFileName:defaultName})
  const {ui,scope,key}=setup()
  try {
    const action=ui.handleExportCurrentView('png',undefined,true)
    key.value='mpr-sag'
    await vi.waitFor(()=>expect(ui.pngPreview.value?.type).toBe('image/png'))
    const original=ui.pngPreview.value
    expect(ui.isExportNameDialogOpen.value).toBe(false)
    expect(save).not.toHaveBeenCalled()
    ui.confirmPngPreview()
    if(!defaultName){
      await vi.waitFor(()=>expect(ui.isExportNameDialogOpen.value).toBe(true))
      ui.cancelExportNameDialog()
      await vi.waitFor(()=>expect(ui.pngPreview.value).toBe(original))
      expect(save).not.toHaveBeenCalled()
      ui.confirmPngPreview()
      await vi.waitFor(()=>expect(ui.isExportNameDialogOpen.value).toBe(true))
      ui.exportNameInput.value='reviewed'
      ui.confirmExportNameDialog()
    }
    await action
    expect(ui.pngPreview.value).toBeNull()
    expect(post).toHaveBeenCalledOnce()
    expect(save).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      fileName:defaultName?'CT-mpr-ax.png':'reviewed.png',data:original
    }))
  } finally {scope.stop()}
})

it.each(['cancel','supersede','dispose'])('discards the PNG review on %s', async kind=>{
  setExportPreference({...prefs.value,useDefaultFileName:true})
  const {ui,scope}=setup()
  try {
    const action=ui.handleExportCurrentView('png',undefined,true)
    await vi.waitFor(()=>expect(ui.pngPreview.value).toBeInstanceOf(Blob))
    if(kind==='cancel')ui.cancelPngPreview()
    if(kind==='supersede')await ui.handleExportCurrentView('dicom')
    if(kind==='dispose')scope.stop()
    await action
    expect(ui.pngPreview.value).toBeNull()
    expect(save).toHaveBeenCalledTimes(kind==='supersede'?1:0)
  } finally {scope.stop()}
})

it('does not reopen an obsolete PNG preview when its capture returns late',async()=>{
  setExportPreference({...prefs.value,useDefaultFileName:true})
  const {ui,scope}=setup()
  const older=deferred<{data:ArrayBuffer}>()
  post.mockReturnValueOnce(older.promise)
  try {
    const first=ui.handleExportCurrentView('png',undefined,true)
    const second=ui.handleExportCurrentView('png','mpr-sag',true)
    await first
    await vi.waitFor(()=>expect(ui.pngPreview.value).toBeInstanceOf(Blob))
    const preview=ui.pngPreview.value
    older.resolve({data:new Uint8Array([99]).buffer})
    await nextTick()
    expect(ui.pngPreview.value).toBe(preview)
    expect(post.mock.calls[0][2].signal.aborted).toBe(true)
    ui.confirmPngPreview()
    await second
    expect(save).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      fileName:'CT-mpr-sag.png',data:preview
    }))
  } finally {scope.stop()}
})

it('keeps opaque transport details and submitted patient annotations out of diagnostics', async () => {
  const {ui,scope} = setup()
  const log = vi.spyOn(console, 'error').mockImplementation(() => {})
  try {
    const detail = 'server detail: SYNTHETIC-RAW-BACKEND'
    const config = {data: '{"overlays":{"annotations":[{"text":"SYNTHETIC-ANNOTATION"}]}}', headers: {'X-DicomVision-Workspace':'SYNTHETIC-WORKSPACE'}}
    const data = new Uint8Array(new TextEncoder().encode(JSON.stringify({detail}))).buffer
    const error = Object.assign(new Error('Request failed with status code 400'), {
      isAxiosError: true, config, response: {status: 400, data}
    })
    post.mockRejectedValueOnce(error)
    await ui.handleExportCurrentView('png')
    expect(log).toHaveBeenCalledExactlyOnceWith('Failed to export current view. (HTTP 400)')
    expect(ui.exportNotice.value?.message).toBe(useUiLocale().workspaceExportCopy.value.exportFailedMessage)
    expect(save).not.toHaveBeenCalled()
  } finally {
    scope.stop()
    log.mockRestore()
  }
})
