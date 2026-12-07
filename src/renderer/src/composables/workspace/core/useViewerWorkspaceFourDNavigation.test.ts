import { defineComponent } from 'vue'
import { mount } from '@vue/test-utils'
import { afterEach, expect, it, vi } from 'vitest'
import * as socket from '../../../services/socket'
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

it('releases hidden phase viewports once and does not autoplay a reopened tab', async () => {
  let ready!: () => void
  const pending = new Promise<void>(resolve => { ready = resolve })
  const createViews = workspaceViews.useViewerWorkspaceViews
  vi.spyOn(workspaceViews, 'useViewerWorkspaceViews').mockImplementation(options => ({
    ...createViews(options), preloadFourDPhases: () => pending
  }))
  const release = vi.spyOn(sliceRuntime, 'releaseSliceViewport')
  const start = vi.spyOn(socket, 'emitFourDPlaybackStart').mockImplementation(() => {})
  const { w } = open()
  const tab = w.viewerTabs.value[0]
  w.handleFourDPlaybackChange({tabKey: tab.key, isPlaying: true})
  w.closeTab(tab.key)
  w.viewerTabs.value = [{...tab}]
  ready()
  await pending
  expect(start).not.toHaveBeenCalled()
  expect(release.mock.calls.map(([id]) => id).sort()).toEqual(['a','b','c','d','s','t'])
})
