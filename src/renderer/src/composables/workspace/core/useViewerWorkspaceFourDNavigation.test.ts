import { defineComponent } from 'vue'
import { mount } from '@vue/test-utils'
import { afterEach, expect, it, vi } from 'vitest'
import * as socket from '../../../services/socket'
import { beginDicomRegistration } from '../../../services/dicomRegistration'
import * as connection from '../connection/useViewerWorkspaceConnection'
import * as sliceRuntime from '../../../rendering/slice/runtime'
import * as workspaceViews from '../views/useViewerWorkspaceViews'
import { viewerRuntime } from '../../../platform/runtime'
import * as masks from '../../segmentation/useOrganMasks'
import { createDefaultTransformInfo, createEmptyCornerInfo, createEmptyOrientationInfo } from '../views/viewerWorkspaceTabs'
import { useViewerWorkspace } from './useViewerWorkspace'

const ids={'mpr-ax':'a','mpr-cor':'c','mpr-sag':'s'}
const peerIds={'mpr-ax':'b','mpr-cor':'d','mpr-sag':'t'}
let unmount:(()=>void)|undefined
afterEach(()=>{unmount?.();vi.restoreAllMocks()})

function open(playing=false){
  const send=vi.spyOn(socket,'emitViewOperation').mockImplementation(()=>{})
  const crosshair=vi.spyOn(socket,'emitMprCrosshairState').mockImplementation(()=>{})
  vi.spyOn(viewerRuntime,'getBackendStatus').mockResolvedValue({ready:false,starting:false,error:null,origin:'http://127.0.0.1:18081'})
  const maskHook=vi.spyOn(masks,'useOrganMasks')
  let w!:ReturnType<typeof useViewerWorkspace>
  const wrapper=mount(defineComponent({setup(){w=useViewerWorkspace();return ()=>null}}))
  unmount=()=>wrapper.unmount()
  w.viewerTabs.value=[{key:'t',viewType:'4D',title:'4D',seriesId:'series',seriesTitle:'series',viewId:'',
    imageSrc:'',sliceLabel:'',windowLabel:'',cornerInfo:createEmptyCornerInfo(),orientation:createEmptyOrientationInfo(),
    transformState:createDefaultTransformInfo(),pseudocolorPreset:'bw',fourDPhaseViewIds:{'0':ids,'1':peerIds},
    fourDPhaseIndex:0,fourDPhaseCount:2,fourDIsPlaying:playing,viewportViewIds:ids,
    fourDPhaseCache:{'0':{status:'ready',viewportImages:ids},'1':{status:'ready',viewportImages:peerIds}}
  }]
  w.activeTabKey.value='t'
  w.setActiveViewportKey('mpr-ax')
  const status=(phase='1')=>w.viewerTabs.value[0].fourDPhaseCache![phase].status
  const gesture=(mode:'move'|'rotate',phase:'start'|'move'|'end',viewportKey='mpr-ax')=>w.handleMprCrosshair({
    viewportKey,mode,phase,line:mode==='rotate'?'horizontal':undefined,interactionId:'gesture',
    x:phase==='start'?.4:.6,y:.5
  })
  return {w,send,crosshair,gesture,status,locate:maskHook.mock.calls[0][2]!}
}

it('asks for the applied MPR revision on each scroll without serializing subsequent steps', () => {
  const { w, send } = open()
  w.viewerTabs.value[0].viewType = 'MPR'
  w.handleViewportWheel({ viewportKey: 'mpr-ax', deltaY: 120 })
  w.handleViewportWheel({ viewportKey: 'mpr-ax', deltaY: -3, exact: true })
  expect(send).toHaveBeenCalledTimes(2)
  expect(send).toHaveBeenNthCalledWith(1, { viewId: 'a', opType: 'scroll', delta: 1 }, undefined, expect.any(Function))
  expect(send).toHaveBeenNthCalledWith(2, { viewId: 'a', opType: 'scroll', delta: -3 }, undefined, expect.any(Function))
  send.mock.calls[1][2]!(3)
  send.mock.calls[0][2]!(2)
  expect(send).toHaveBeenCalledTimes(2)
})

it('observes only the requested 4D range rejection without wiring the callback into the payload', () => {
  const { w, send, status } = open()
  const rejected = vi.fn()
  const step = { viewportKey: 'mpr-ax', deltaY: 3, exact: true, onFourDScrollRejected: rejected }
  w.handleViewportWheel(step)
  expect(send).toHaveBeenCalledWith({ viewId: 'a', opType: 'scroll', delta: 3 }, undefined, expect.any(Function))
  expect(status()).toBe('pending')
  send.mock.calls[0][2]!(23)
  expect(rejected).not.toHaveBeenCalled()
  w.handleViewportWheel(step)
  send.mock.calls[1][2]!(false)
  expect(rejected).toHaveBeenCalledOnce()
})

it.each(['wheel','slider','drag-scroll'])('invalidates the other warm phase on a dispatched %s',kind=>{
  const {w,send,status}=open()
  if(kind==='drag-scroll')w.handleViewportDrag({viewportKey:'mpr-ax',opType:'scroll',phase:'move',deltaX:0,deltaY:14})
  else w.handleViewportWheel({viewportKey:'mpr-ax',deltaY:kind==='wheel'?120:3,exact:kind==='slider'})
  expect(send).toHaveBeenCalledWith(expect.objectContaining({viewId:'a',opType:'scroll',delta:kind==='slider'?3:1}))
  expect(status()).toBe('pending')
  expect(status('0')).toBe('ready')
})

it.each(['move','rotate'] as const)('invalidates on the first %s mutation without waiting for pointer-up',mode=>{
  const {gesture,status,crosshair}=open()
  gesture(mode,'start')
  expect(status()).toBe('ready')
  gesture(mode,'move')
  expect(crosshair).toHaveBeenCalledWith(expect.objectContaining({viewId:'a',actionType:'move',opType:mode==='move'?'crosshair':'mprOblique'}))
  expect(status()).toBe('pending')
})

it('scrolls the still-displayed phase during a deferred switch and invalidates the requested peer',()=>{
  const {w,send,status}=open()
  w.viewerTabs.value[0].fourDPhaseIndex=1
  w.handleViewportWheel({viewportKey:'mpr-ax',deltaY:120})
  expect(send).toHaveBeenCalledWith(expect.objectContaining({viewId:'a',opType:'scroll'}))
  expect(status('0')).toBe('ready')
  expect(status('1')).toBe('pending')
  expect(w.viewerTabs.value[0].fourDPhaseCache!['0'].pendingMprSync).toBeUndefined()
  expect(w.viewerTabs.value[0].fourDPhaseCache!['1'].pendingMprSync).toBeGreaterThan(0)
})

it.each(['click','reset crosshair','reset view'])('invalidates on %s without an intermediate move',kind=>{
  const {gesture,w,status}=open()
  if(kind==='click'){gesture('move','start');gesture('move','end')}
  else w.triggerViewAction({action:kind==='reset crosshair'?'mprCrosshairReset':'reset'})
  expect(status()).toBe('pending')
})

it.each(['substep','unknown pane','playback'])('does not dirty warm phases for ignored input: %s',kind=>{
  const {w,gesture,status,send,crosshair}=open(kind==='playback')
  const key=kind==='unknown pane'?'missing':'mpr-ax'
  w.handleViewportWheel({viewportKey:key,deltaY:kind==='substep'?1:120})
  if(kind!=='substep')gesture('move','end',key)
  expect(send).not.toHaveBeenCalled()
  expect(crosshair).not.toHaveBeenCalled()
  expect(status()).toBe('ready')
})

it('dirties warm phases when dispatching an absolute review-point jump, before its ack',async()=>{
  let ack!:(ok:boolean)=>void
  const emit=vi.spyOn(socket,'emitViewOperationWithAck').mockImplementation(()=>new Promise(r=>{ack=r}))
  const {status,locate}=open()
  const op={viewId:'a',opType:'crosshair' as const,subOpType:'locatePatient',coordinateSpace:'patient-lps' as const,patientPoint:[3,4,5] as [number,number,number]}
  const result=locate(op)
  try{expect(emit).toHaveBeenCalledWith(op);expect(status()).toBe('pending')}
  finally{ack(true);await result}
})

it.each(['select', 'play'])('checks a cached cycle before %s and leaves the current phase untouched on refusal', async action => {
  const createViews = workspaceViews.useViewerWorkspaceViews
  const verifyFourDTab = vi.fn(async () => false)
  const preload = vi.fn(async () => {})
  const change = vi.fn(async () => {})
  vi.spyOn(workspaceViews, 'useViewerWorkspaceViews').mockImplementation(options => ({
    ...createViews(options), verifyFourDTab, preloadFourDPhases: preload, setFourDPhase: change
  }))
  const start = vi.spyOn(socket, 'emitFourDPlaybackStart').mockImplementation(() => {})
  const { w } = open()
  if (action === 'play') w.handleFourDPlaybackChange({ tabKey: 't', isPlaying: true })
  else w.handleFourDPhaseChange({ tabKey: 't', phaseIndex: 1 })
  await Promise.resolve()
  await Promise.resolve()
  expect(verifyFourDTab).toHaveBeenCalledWith('t')
  expect(preload).not.toHaveBeenCalled()
  expect(change).not.toHaveBeenCalled()
  expect(start).not.toHaveBeenCalled()
})

function playback(playing = false) {
  const createViews = workspaceViews.useViewerWorkspaceViews
  const verifyFourDTab = vi.fn(async () => true)
  const preload = vi.fn(async () => {})
  const change = vi.fn(async () => {})
  vi.spyOn(workspaceViews, 'useViewerWorkspaceViews').mockImplementation(options => ({
    ...createViews(options), verifyFourDTab, preloadFourDPhases: preload, setFourDPhase: change
  }))
  const wire = vi.spyOn(connection, 'useViewerWorkspaceConnection')
  const start = vi.spyOn(socket, 'emitFourDPlaybackStart').mockImplementation(() => {})
  const stop = vi.spyOn(socket, 'emitFourDPlaybackStop').mockImplementation(() => {})
  const { w } = open(playing)
  return { w, callbacks: wire.mock.calls[0][0], start, stop, verifyFourDTab, change, preload }
}

it.each(['playing', 'pending', 'sent'])('stops a %s cycle at registration and ignores delayed playback events until a verified restart', async state => {
  const { w, callbacks, start, stop, verifyFourDTab, change } = playback(state === 'playing')
  const payload = { tabKey: 't', isPlaying: true }
  await Promise.resolve()
  if (state !== 'playing') w.handleFourDPlaybackChange(payload)
  if (state === 'sent') await vi.waitFor(() => expect(start).toHaveBeenCalledOnce())
  start.mockClear()
  const controller = new AbortController()
  beginDicomRegistration({ signal: controller.signal }, 'upload')
  expect(w.viewerTabs.value[0].fourDIsPlaying).toBe(false)
  expect(stop).toHaveBeenCalledWith({ tabKey: 't' })
  callbacks.onFourDPlaybackState({ ...payload, phaseIndex: 1 })
  callbacks.onFourDPhaseIndex({ tabKey: 't', phaseIndex: 1 })
  expect(w.viewerTabs.value[0].fourDIsPlaying).toBe(false)
  expect(change).not.toHaveBeenCalled()
  verifyFourDTab.mockClear()
  controller.abort()
  await Promise.resolve()
  await Promise.resolve()
  expect(verifyFourDTab).toHaveBeenCalledExactlyOnceWith('t', { passive: true })
  expect(start).not.toHaveBeenCalled()
  w.handleFourDPlaybackChange(payload)
  await vi.waitFor(() => expect(start).toHaveBeenCalledOnce())
  expect(verifyFourDTab).toHaveBeenCalledTimes(2)
  callbacks.onFourDPlaybackState(payload)
  callbacks.onFourDPhaseIndex({ tabKey: 't', phaseIndex: 1 })
  expect(w.viewerTabs.value[0].fourDIsPlaying).toBe(true)
  expect(change).toHaveBeenCalledExactlyOnceWith('t', 1)
})

it('does not probe a replacement tab after a cancelled registration', async () => {
  const { w, verifyFourDTab } = playback(true)
  await Promise.resolve()
  const controller = new AbortController()
  beginDicomRegistration({ signal: controller.signal })
  const tab = w.viewerTabs.value[0]
  w.closeTab('t')
  w.viewerTabs.value = [{ ...tab }]
  w.activeTabKey.value = 't'
  controller.abort()
  expect(verifyFourDTab).not.toHaveBeenCalled()
})

it('rechecks a visible but paused cycle without interrupting the playback service', () => {
  const { verifyFourDTab, stop } = playback()
  const controller = new AbortController()
  beginDicomRegistration({ signal: controller.signal })
  controller.abort()
  expect(stop).not.toHaveBeenCalled()
  expect(verifyFourDTab).toHaveBeenCalledExactlyOnceWith('t', { passive: true })
})

it('does not probe an inactive cycle after stopping a registration', () => {
  const { w, verifyFourDTab, stop } = playback()
  w.activeTabKey.value = 'other'
  const controller = new AbortController()
  beginDicomRegistration({ signal: controller.signal })
  controller.abort()
  expect(stop).not.toHaveBeenCalled()
  expect(verifyFourDTab).not.toHaveBeenCalled()
})

it('withdraws the cycle on a server stop reason without accepting an attached phase', () => {
  const { w, callbacks, change } = playback(true)
  const stop = { tabKey: 't', phaseIndex: 1, isPlaying: false, code: 'phase-source-conflict' as const }
  callbacks.onFourDPlaybackState({ ...stop, tabKey: 'other' })
  expect(w.viewerTabs.value).toHaveLength(1)
  callbacks.onFourDPlaybackState(stop)
  expect(w.viewerTabs.value).toHaveLength(0)
  expect(w.viewUnavailableNotice.value).toEqual({ viewType: '4D', blockedCode: 'phase-source-conflict' })
  expect(change).not.toHaveBeenCalled()
})

it('releases hidden phase viewports once and does not autoplay a reopened tab', async () => {
  let ready!: () => void
  const pending = new Promise<void>(resolve => { ready = resolve })
  const createViews = workspaceViews.useViewerWorkspaceViews
  vi.spyOn(workspaceViews, 'useViewerWorkspaceViews').mockImplementation(options => ({
    ...createViews(options), verifyFourDTab: async () => true, preloadFourDPhases: () => pending
  }))
  const release = vi.spyOn(sliceRuntime, 'releaseSliceViewport')
  const start = vi.spyOn(socket, 'emitFourDPlaybackStart').mockImplementation(() => {})
  const { w } = open()
  const tab = w.viewerTabs.value[0]
  w.handleFourDPlaybackChange({tabKey: tab.key, isPlaying: true})
  await Promise.resolve()
  w.closeTab(tab.key)
  w.viewerTabs.value = [{...tab}]
  ready()
  await pending
  expect(start).not.toHaveBeenCalled()
  expect(release.mock.calls.map(([id]) => id).sort()).toEqual(['a','b','c','d','s','t'])
})

it.each(['preload', 'state', 'phase'])('reports a %s failure and only resumes from a new request', async where => {
  const { w, callbacks, change, preload, start, stop } = playback()
  const payload = { tabKey: 't', isPlaying: true }
  const error = new Error('sensitive transport details')
  const diagnostic = vi.spyOn(console, 'error').mockImplementation(() => {})
  if (where === 'preload') preload.mockRejectedValueOnce(error)
  else change.mockRejectedValueOnce(error)
  const submitted = w.handleFourDPlaybackChange(payload)
  if (where !== 'preload') {
    await vi.waitFor(() => expect(start).toHaveBeenCalledOnce())
    callbacks.onFourDPlaybackState(where === 'state' ? { ...payload, phaseIndex: 1 } : payload)
    if (where === 'phase') callbacks.onFourDPhaseIndex({ tabKey: 't', phaseIndex: 1 })
  }
  await vi.waitFor(() => expect(w.statusToast.value?.tone).toBe('error'), { timeout: 500 })
  expect(await submitted).toBe(where !== 'preload')
  expect(w.statusToast.value?.message).not.toContain(error.message)
  expect(JSON.stringify(diagnostic.mock.calls)).not.toContain(error.message)
  expect(w.viewerTabs.value[0].fourDIsPlaying).toBe(false)
  expect(start).toHaveBeenCalledTimes(where === 'preload' ? 0 : 1)
  expect(stop).toHaveBeenCalledTimes(where === 'preload' ? 0 : 1)
  change.mockClear()
  callbacks.onFourDPlaybackState(payload)
  callbacks.onFourDPhaseIndex({ tabKey: 't', phaseIndex: 1 })
  expect(change).not.toHaveBeenCalled()
  expect(w.viewerTabs.value[0].fourDIsPlaying).toBe(false)
  start.mockClear()
  if (where === 'state') w.showStatusToast('A different warning', 'error')
  const retry = w.handleFourDPlaybackChange(payload)
  if (where === 'state') expect(w.statusToast.value?.message).toBe('A different warning')
  else expect(w.statusToast.value).toBeNull()
  expect(await retry).toBe(true)
  expect(start).toHaveBeenCalledOnce()
  callbacks.onFourDPlaybackState(payload)
  callbacks.onFourDPhaseIndex({ tabKey: 't', phaseIndex: 1 })
  expect(change).toHaveBeenCalledExactlyOnceWith('t', 1)
  expect(w.viewerTabs.value[0].fourDIsPlaying).toBe(true)
})

it.each(['preload', 'phase'])('ignores a %s failure from the previous playback after restarting', async where => {
  const { w, callbacks, change, preload, start, stop } = playback()
  const payload = { tabKey: 't', isPlaying: true }
  let fail!: (reason: Error) => void
  const pending = new Promise<void>((_, reject) => { fail = reject })
  const operation = where === 'preload' ? preload : change
  operation.mockImplementationOnce(() => pending)
  w.handleFourDPlaybackChange(payload)
  if (where === 'phase') {
    await vi.waitFor(() => expect(start).toHaveBeenCalledOnce())
    callbacks.onFourDPlaybackState(payload)
    callbacks.onFourDPhaseIndex({ tabKey: 't', phaseIndex: 1 })
  }
  await vi.waitFor(() => expect(operation).toHaveBeenCalledOnce())
  w.handleFourDPlaybackChange({ ...payload, isPlaying: false })
  start.mockClear()
  stop.mockClear()
  w.handleFourDPlaybackChange(payload)
  await vi.waitFor(() => expect(start).toHaveBeenCalledOnce())
  callbacks.onFourDPlaybackState(payload)
  const before = w.statusToast.value
  fail(new Error('late reply'))
  await pending.catch(() => {})
  await Promise.resolve()
  expect(w.statusToast.value).toBe(before)
  expect(w.viewerTabs.value[0].fourDIsPlaying).toBe(true)
  expect(stop).not.toHaveBeenCalled()
})

it('removes a visible playback warning when leaving its tab', async () => {
  const { w, preload } = playback()
  vi.spyOn(console, 'error').mockImplementation(() => {})
  preload.mockRejectedValueOnce(new Error('failed'))
  expect(await w.handleFourDPlaybackChange({ tabKey: 't', isPlaying: true })).toBe(false)
  expect(w.statusToast.value?.tone).toBe('error')
  w.activeTabKey.value = 'other'
  await Promise.resolve()
  expect(w.statusToast.value).toBeNull()
})
