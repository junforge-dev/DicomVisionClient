import { effectScope, nextTick, ref, shallowRef } from 'vue'
import { beforeEach, expect, it, vi } from 'vitest'
import { useWorkspaceViewExport } from './useWorkspaceViewExport'
import { useUiLocale } from '../../ui/useUiLocale'
import { useUiPreferences } from '../../ui/useUiPreferences'
import type { ViewerTabItem } from '../../../types/viewer'

const {post,capture,save} = vi.hoisted(()=>({post:vi.fn(),capture:vi.fn(),save:vi.fn()}))
vi.mock('../../../services/api',()=>({api:{post}}))
vi.mock('../../../rendering/slice/export',()=>({captureNumericExport:capture,captureMeasurementCsv:vi.fn()}))
vi.mock('../../../rendering/presentedExportFrame',()=>({getPresentedNumericCorners:()=>({cornerInfo:null})}))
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
  return {ui,key,scope,getExportMeasurements}
}
const { exportPreference: prefs, setExportPreference } = useUiPreferences()
beforeEach(()=>{
  vi.resetAllMocks()
  setExportPreference({...prefs.value,useDefaultFileName:false,includePngMeasurements:true})
  save.mockResolvedValue({mode:'download'})
  post.mockResolvedValue({data:new Uint8Array([1]).buffer})
  capture.mockReturnValue({ measurements: [] })
})

it('captures pane and overlays before opening a custom-name prompt and never reads them again',async()=>{
  const {ui,key,scope,getExportMeasurements}=setup()
  try{
    const action=ui.handleExportCurrentView('png')
    expect(capture).toHaveBeenCalledWith('ax','png',[])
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
    response.reject(new Error('earlier export failed'))
    await older
    expect(ui.exportNotice.value).toBeNull()
    expect(ui.isExportNameDialogOpen.value).toBe(true)
    ui.confirmExportNameDialog()
    await newer
    expect(save).toHaveBeenCalledOnce()
    ui.exportNotice.value = null
    await nextTick()
    expect(ui.exportNotice.value).toMatchObject({ message: 'earlier export failed' })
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
  const {ui,scope}=setup()
  try {
    const action=ui.handleExportCurrentView('dicom-sr')
    expect(ui.exportNameInput.value).toBe('CT-mpr-ax-measurements-sr')
    ui.cancelExportNameDialog()
    await action
    expect(save).not.toHaveBeenCalled()
    const next=ui.handleExportCurrentView('dicom-gsps')
    await nextTick()
    expect(ui.exportNameInput.value).toBe('CT-mpr-ax-presentation-state')
    ui.confirmExportNameDialog()
    await next
    expect(save).toHaveBeenCalledOnce()
  } finally {scope.stop()}
})

it('reports a current preparation failure and dismisses the pending name prompt',async()=>{
  const {ui,scope}=setup()
  const log=vi.spyOn(console,'error').mockImplementation(()=>{})
  try{
    post.mockRejectedValueOnce(new Error('capture failed'))
    await ui.handleExportCurrentView('png')
    expect(ui.exportNotice.value?.message).toBe('capture failed')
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
