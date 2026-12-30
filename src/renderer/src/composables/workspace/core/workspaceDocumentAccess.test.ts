import { effectScope, ref } from 'vue'
import { describe, expect, it, vi } from 'vitest'
import { createTab } from '../views/viewerWorkspaceTabs'
import type { CornerInfo, FolderSeriesItem, ViewerTabItem } from '../../../types/viewer'
import { useWorkspaceDocumentAccess } from './workspaceDocumentAccess'
import { getWorkspaceId, resetWorkspaceIdentityForTest, usesSessionWorkspace } from '../../../services/workspaceIdentity'
import type { StackWorkspaceEntry } from '../../../rendering/workspace/workspaceDocument'

const stackState = () => ({
  index: 1,
  display: { width: 350, center: 45, zoom: 2, panX: 14, panY: -3, rotation: 90,
    flipX: false, flipY: true, invert: false, preset: 'bw', interpolation: 'linear' as const, petUnit: 'source' }
})

function fixture() {
  const item=(seriesId:string):FolderSeriesItem=>({seriesId,instanceCount:3,folderPath:'/private',patientName:'not portable'})
  const lists=ref([item('alpha'),item('beta')]), tabs=ref<ViewerTabItem[]>([])
  const active=ref(''), selected=ref('beta'), externalBusy=ref(false), scope=effectScope()
  const identify=vi.fn(async(ids:string[])=>ids.map(seriesId=>({seriesId,instanceCount:3,
    fingerprint:(seriesId.endsWith('alpha')?'a':'b').repeat(64)})))
  const tags=vi.fn(async(seriesId:string,index:number)=>({seriesId,index,total:3,items:[],instanceNumber:index+10}))
  const locate=vi.fn(async()=>true)
  const captureStack=vi.fn<(tab:ViewerTabItem,s:AbortSignal)=>Promise<Omit<StackWorkspaceEntry,'type'|'source'>|null>>(
    async tab=>tab.viewId ? stackState() : null)
  const dispose=vi.fn(async()=>{})
  const seriesCornerInfoMap=ref<Record<string,CornerInfo>>({})
  const seriesCornerInfo:CornerInfo={topLeft:[],topRight:['Synthetic'],bottomLeft:[],bottomRight:[]}
  const stageStack=vi.fn<(s:FolderSeriesItem,e:StackWorkspaceEntry,signal:AbortSignal)=>Promise<{
    tab:ViewerTabItem;seriesCornerInfo:CornerInfo;dispose:()=>Promise<void>;edits?:{commit():void;rollback():void}
  }>>(async(s)=>({
    tab:{...createTab(s,'Stack'),viewId:'staged-'+s.seriesId},dispose,seriesCornerInfo
  }))
  const access=scope.run(()=>useWorkspaceDocumentAccess({series:lists,tabs,active,selected,externalBusy,seriesCornerInfoMap,
    scope:()=>'origin/workspace',identify,tags,locate,captureStack,stageStack,resetViewport:vi.fn()}))!
  function open() {
    tabs.value=lists.value.map((s,i)=>({...createTab(s,'Tag'),tagIndex:2-i,tagTotal:3,tagIsLoading:false}))
    active.value=tabs.value[1].key
  }
  return {lists,tabs,access,active,selected,seriesCornerInfoMap,seriesCornerInfo,open,identify,tags,locate,scope,item,captureStack,stageStack,dispose}
}

function openMixed(f:ReturnType<typeof fixture>) {
  f.open()
  f.tabs.value[0]={...createTab(f.lists.value[1],'Stack'),viewId:'original',imageSrc:'slice:original:one'}
  f.active.value=f.tabs.value[0].key
}

describe('mixed Stack and TAG workspace',()=>{
  it('retains the workspace before saving or restoring any source identities', async () => {
    const f = fixture()
    const key = 'dicomVision.workspaceId'
    const fresh = () => {
      resetWorkspaceIdentityForTest()
      sessionStorage.removeItem(key)
      expect(usesSessionWorkspace(getWorkspaceId(), location.origin)).toBe(true)
    }
    try {
      f.open()
      fresh()
      const saved = await f.access.save()
      expect(usesSessionWorkspace(getWorkspaceId(), location.origin)).toBe(false)
      f.tabs.value = []
      fresh()
      await f.access.restore(saved)
      expect(usesSessionWorkspace(getWorkspaceId(), location.origin)).toBe(false)
    } finally {
      f.scope.stop()
      resetWorkspaceIdentityForTest()
      sessionStorage.removeItem(key)
    }
  })
  it('does not inspect the persistent records of every Stack to update the save button',async()=>{
    const f=fixture()
    try {
      openMixed(f)
      expect(f.access.canSave.value).toBe(true)
      f.tabs.value[0]={...f.tabs.value[0],imageSrc:'slice:original:two'}
      expect(f.access.canSave.value).toBe(true)
      expect(f.captureStack).not.toHaveBeenCalled()
      f.captureStack.mockResolvedValue(null)
      await expect(f.access.save()).rejects.toThrow('workspace-stack-unavailable')
      expect(f.identify).not.toHaveBeenCalled()
    } finally { f.scope.stop() }
  })
  it('restores a standalone PET Stack with the PET controls of the verified series',async()=>{
    const f=fixture()
    try {
      f.lists.value[0].modality='PT'
      f.tabs.value=[{...createTab(f.lists.value[0],'PET'),viewId:'pet',imageSrc:'slice:pet:one'}]
      f.active.value=f.tabs.value[0].key
      f.captureStack.mockResolvedValue({...stackState(),display:{...stackState().display,petUnit:'SUVbw'}})
      const file=await f.access.save(); f.tabs.value=[]
      f.stageStack.mockImplementationOnce(async s=>({tab:{...createTab(s,'PET'),viewId:'pet-restored'},seriesCornerInfo:f.seriesCornerInfo,dispose:f.dispose}))
      await f.access.restore(file)
      expect(f.stageStack.mock.calls[0][1].display.petUnit).toBe('SUVbw')
      expect(f.tabs.value[0].viewType).toBe('PET')
      expect(f.seriesCornerInfoMap.value).toEqual({alpha:f.seriesCornerInfo})
    } finally { f.scope.stop() }
  })
  it('round trips exact Stack state with a TAG page of the same source',async()=>{
    const f=fixture()
    try {
      openMixed(f)
      const file=await f.access.save()
      expect(JSON.parse(file).version).toBe(2)
      f.tabs.value=[]; f.lists.value=[f.item('new-alpha'),f.item('new-beta')]
      await f.access.restore(file)
      expect(f.stageStack.mock.calls[0][1]).toMatchObject({type:'Stack',source:1,...stackState()})
      expect(f.seriesCornerInfoMap.value).toEqual({'new-beta':f.seriesCornerInfo})
      expect(f.tabs.value.map(t=>[t.viewType,t.seriesId])).toEqual([['Stack','new-beta'],['Tag','new-beta']])
      expect(f.active.value).toBe(f.tabs.value[0].key)
      expect(f.dispose).not.toHaveBeenCalled()
    } finally { f.scope.stop() }
  })
  it('disposes staged views on a later TAG failure without touching the sidebar',async()=>{
    const f=fixture()
    try {
      openMixed(f);const file=await f.access.save()
      f.tabs.value=[];f.lists.value.reverse()
      f.tags.mockRejectedValueOnce(new Error('failed to load TAG'))
      await expect(f.access.restore(file)).rejects.toThrow('failed to load TAG')
      expect(f.dispose).toHaveBeenCalledTimes(1)
      expect(f.tabs.value).toEqual([])
      expect(f.seriesCornerInfoMap.value).toEqual({})
      expect(f.lists.value.map(s=>s.seriesId)).toEqual(['beta','alpha'])
    } finally { f.scope.stop() }
  })
  it('keeps the previous series labels when the final source check rejects the staged Stack',async()=>{
    const f=fixture()
    try {
      openMixed(f)
      const file=await f.access.save()
      f.tabs.value=[]
      f.seriesCornerInfoMap.value={beta:{...f.seriesCornerInfo,topRight:['Existing']}}
      const before=f.seriesCornerInfoMap.value
      const original=f.identify.getMockImplementation()!
      f.identify.mockImplementationOnce(original).mockImplementationOnce(async ids=>{
        expect(f.seriesCornerInfoMap.value).toBe(before)
        return (await original(ids)).map(r=>({...r,fingerprint:'e'.repeat(64)}))
      })
      await expect(f.access.restore(file)).rejects.toThrow('workspace-changed')
      expect(f.dispose).toHaveBeenCalledOnce()
      expect(f.seriesCornerInfoMap.value).toBe(before)
      expect(f.seriesCornerInfoMap.value.beta.topRight).toEqual(['Existing'])
      expect(f.tabs.value).toEqual([])
    } finally { f.scope.stop() }
  })
  it('discards the staged Stack labels if the registration changes during final verification',async()=>{
    const f=fixture()
    try {
      openMixed(f)
      const file=await f.access.save()
      f.tabs.value=[]
      const original=f.identify.getMockImplementation()!
      f.identify.mockImplementationOnce(original).mockImplementationOnce(async ids=>{
        f.lists.value[1].dataVersion='volume::'+'d'.repeat(64)
        return original(ids)
      })
      await expect(f.access.restore(file)).rejects.toThrow('workspace-changed')
      expect(f.dispose).toHaveBeenCalledOnce()
      expect(f.seriesCornerInfoMap.value).toEqual({})
      expect(f.tabs.value).toEqual([])
    } finally { f.scope.stop() }
  })
  it('disposes a Stack returned after cancellation',async()=>{
    const f=fixture()
    try {
      openMixed(f);const file=await f.access.save(); f.tabs.value=[]
      const stage=f.stageStack.getMockImplementation()!
      f.stageStack.mockImplementationOnce(async(...args)=>{f.access.cancel();return stage(...args)})
      await expect(f.access.restore(file)).rejects.toThrow('workspace-changed')
      expect(f.dispose).toHaveBeenCalledTimes(1)
      expect(f.seriesCornerInfoMap.value).toEqual({})
      expect(f.tags).not.toHaveBeenCalled()
    } finally { f.scope.stop() }
  })
  it('does not save stale display if local state changes during source verification',async()=>{
    const f=fixture()
    try {
      openMixed(f)
      const identify=f.identify.getMockImplementation()!
      f.identify.mockImplementationOnce(async ids=>{
        f.captureStack.mockResolvedValue({...stackState(),index:2})
        return identify(ids)
      })
      await expect(f.access.save()).rejects.toThrow('workspace-changed')
    } finally { f.scope.stop() }
  })
})

describe('workspace measurement publication',()=>{
  const measured=()=>({...stackState(),measurements:[{id:'d'.repeat(64),plane:'e'.repeat(64),index:0,
    tool:'line' as const,scope:'image' as const,patient:true,points:[[1,2,0],[4,6,0]] as [number,number,number][]}]})
  it('awaits geometry capture and includes its off-slice measurements in v3',async()=>{
    const f=fixture()
    try {
      openMixed(f);f.captureStack.mockResolvedValue(measured())
      const doc=JSON.parse(await f.access.save())
      expect(doc.version).toBe(3)
      expect(doc.tabs[0].measurements).toEqual(measured().measurements)
    } finally {f.scope.stop()}
  })
  it('exports v4 and passes the manual label position through to restore staging',async()=>{
    const f=fixture()
    try {
      openMixed(f)
      const state=measured()
      const manual={...state.measurements[0],labelAnchor:[0,-4,7] as const}
      f.captureStack.mockResolvedValue({...state,measurements:[manual]})
      const file=await f.access.save()
      expect(JSON.parse(file).version).toBe(4)
      f.tabs.value=[]
      f.stageStack.mockImplementationOnce(async s=>({tab:{...createTab(s,'Stack'),viewId:'restored'},
        seriesCornerInfo:f.seriesCornerInfo,dispose:f.dispose,edits:{commit:vi.fn(),rollback:vi.fn()}}))
      await f.access.restore(file)
      expect(f.stageStack.mock.calls[0][1].measurements).toEqual([manual])
    } finally {f.scope.stop()}
  })
  it('does not publish a measured tab without its prepared edits',async()=>{
    const f=fixture()
    try {
      openMixed(f);f.captureStack.mockResolvedValue(measured())
      const file=await f.access.save(); f.tabs.value=[]
      await expect(f.access.restore(file)).rejects.toThrow('workspace-changed')
      expect(f.tabs.value).toEqual([])
      expect(f.dispose).toHaveBeenCalledOnce()
    } finally {f.scope.stop()}
  })
  it('does not assign a local measurement store to two registrations with reused DICOM UIDs',async()=>{
    const f=fixture()
    try {
      openMixed(f);f.captureStack.mockResolvedValue(measured())
      Object.assign(f.lists.value[1],{studyInstanceUid:'1.2',seriesInstanceUid:'1.2.3'})
      const file=await f.access.save()
      Object.assign(f.lists.value[0],{studyInstanceUid:'1.2',seriesInstanceUid:'1.2.3'})
      await expect(f.access.save()).rejects.toThrow('workspace-measurement-source')
      f.tabs.value=[]
      await expect(f.access.restore(file)).rejects.toThrow('workspace-measurement-source')
      expect(f.stageStack).not.toHaveBeenCalled()
    } finally {f.scope.stop()}
  })
  it('rolls back earlier measurement stores when a later commit conflicts',async()=>{
    const f=fixture()
    try {
      f.tabs.value=f.lists.value.map(s=>({...createTab(s,'Stack'),viewId:s.seriesId,imageSrc:'slice:'+s.seriesId+':one'}))
      f.active.value=f.tabs.value[1].key;f.captureStack.mockResolvedValue(measured())
      const file=await f.access.save(); f.tabs.value=[]; f.active.value=''
      const writes:string[]=[]
      f.stageStack.mockImplementation(async s=>({
        tab:{...createTab(s,'Stack'),viewId:'new-'+s.seriesId},seriesCornerInfo:f.seriesCornerInfo,dispose:f.dispose,
        edits:{commit:()=>{
          expect(f.tabs.value).toHaveLength(0)
          writes.push(s.seriesId)
          if(s.seriesId==='beta')throw Error('workspace-measurement-conflict')
        },rollback:()=>{writes.splice(writes.indexOf(s.seriesId),1)}}
      }))
      await expect(f.access.restore(file)).rejects.toThrow('workspace-measurement-conflict')
      expect(f.seriesCornerInfoMap.value).toEqual({})
      expect(writes).toEqual([])
      expect(f.tabs.value).toEqual([])
      expect(f.active.value).toBe('')
      expect(f.dispose).toHaveBeenCalledTimes(2)
    } finally {f.scope.stop()}
  })
})

describe('TAG workspace snapshots',()=>{
  it.each(['different', 'absent', 'invalid', 'matching'])('checks %s version during TAG restore', async kind => {
    const f = fixture()
    try {
      f.open()
      const file = await f.access.save()
      f.tabs.value = []
      f.active.value = ''
      const version = 'volume::' + 'c'.repeat(64)
      f.lists.value[0].dataVersion = version
      f.tags.mockImplementation(async (seriesId,index) => ({
        seriesId,index,total:3,items:[],instanceNumber:3,
        dataVersion: kind === 'absent' ? undefined : kind === 'different' ? 'volume::' + 'd'.repeat(64)
          : kind === 'invalid' ? '' : version
      }))
      if (kind === 'matching') {
        await f.access.restore(file)
        expect(f.tabs.value[0]).toMatchObject({tagSourceStatus:'verified',tagDataVersion:version,tagSelectedIndex:2})
        f.lists.value[0].dataVersion = 'volume::'+'d'.repeat(64)
        expect(f.access.canSave.value).toBe(false)
      } else {
        await expect(f.access.restore(file)).rejects.toThrow('workspace-changed')
        expect(f.tabs.value).toEqual([])
      }
      expect(f.tags).toHaveBeenCalledWith('alpha',2,expect.any(AbortSignal),version)
    } finally { f.scope.stop() }
  })
  it('reports a dismissed originals picker without claiming to have located files',async()=>{
    const f=fixture()
    try {
      f.locate.mockResolvedValue(false)
      await expect(f.access.locate()).rejects.toThrow('workspace-cancelled')
      expect(f.identify).not.toHaveBeenCalled()
    } finally {f.scope.stop()}
  })
  it('rebinds ordered tabs to new registrations and stages tag data before publishing',async()=>{
    const f=fixture()
    try {
      f.open()
      const file=await f.access.save()
      expect(file).not.toMatch(/alpha|beta|private|not portable/)
      f.lists.value=[f.item('new-beta'),f.item('new-alpha')]; f.tabs.value=[]; f.active.value=''
      await f.access.restore(file)
      expect(f.lists.value.map(s=>s.seriesId)).toEqual(['new-alpha','new-beta'])
      expect(f.tabs.value.map(t=>[t.seriesId,t.tagIndex,t.tagInstanceNumber])).toEqual([['new-alpha',2,12],['new-beta',1,11]])
      expect(f.active.value).toBe(f.tabs.value[1].key)
      expect(f.selected.value).toBe('new-beta')
    } finally { f.scope.stop() }
  })
  it('refuses to overwrite open tabs or to save an unsupported tab',async()=>{
    const f=fixture()
    try {
      f.open()
      const file=await f.access.save()
      await expect(f.access.restore(file)).rejects.toThrow('workspace-tabs-open')
      f.tabs.value=[createTab(f.lists.value[0],'Stack')]
      expect(f.access.canSave.value).toBe(false)
      await expect(f.access.save()).rejects.toThrow()
      expect(f.tags).not.toHaveBeenCalled()
    } finally {f.scope.stop()}
  })
  it('publishes nothing when the second staged tag response identifies the wrong series',async()=>{
    const f=fixture()
    try {
      f.open(); const file=await f.access.save(); f.tabs.value=[]; f.active.value=''
      f.tags.mockImplementation(async(id,index)=>({seriesId:id==='beta'?'other':id,index,total:3,items:[],instanceNumber:3}))
      await expect(f.access.restore(file)).rejects.toThrow('workspace-changed')
      expect(f.tabs.value).toEqual([])
      expect(f.active.value).toBe('')
    } finally {f.scope.stop()}
  })
  it('rejects a stale capture even when selection returns to its original value',async()=>{
    const f=fixture()
    try {
      f.open()
      const pending=f.access.save()
      f.selected.value='alpha'; f.selected.value='beta'
      await expect(pending).rejects.toThrow('workspace-changed')
      expect(f.access.busy.value).toBe(false)
    } finally {f.scope.stop()}
  })
  it('accepts an immutable tab refresh with unchanged saved state during source verification',async()=>{
    const f=fixture()
    try {
      openMixed(f)
      const identify=f.identify.getMockImplementation()!
      f.identify.mockImplementationOnce(async ids=>{
        f.tabs.value=f.tabs.value.map(t=>({...t}))
        return identify(ids)
      })
      expect(JSON.parse(await f.access.save()).version).toBe(2)
    } finally {f.scope.stop()}
  })
  it('rejects a swap of two valid fingerprints after staging the TAG pages',async()=>{
    const f=fixture()
    try {
      f.open(); const file=await f.access.save(); f.tabs.value=[]; f.active.value=''
      const original=f.identify.getMockImplementation()!
      f.identify.mockImplementationOnce(original).mockImplementationOnce(async ids=>
        (await original(ids)).map(r=>({...r,fingerprint:(r.seriesId==='alpha'?'b':'a').repeat(64)})))
      await expect(f.access.restore(file)).rejects.toThrow('workspace-changed')
      expect(f.tabs.value).toEqual([])
    } finally {f.scope.stop()}
  })
  it('does not fingerprint unrelated series with incompatible instance counts during restore',async()=>{
    const f=fixture()
    try {
      f.open(); const file=await f.access.save(); f.tabs.value=[]
      f.lists.value.unshift({...f.item('unrelated-large-series'),instanceCount:12000})
      f.identify.mockClear()
      await f.access.restore(file)
      expect(f.identify.mock.calls.map(([ids])=>ids)).toEqual([['alpha','beta'],['alpha','beta']])
      expect(f.lists.value.map(s=>s.seriesId)).toEqual(['alpha','beta','unrelated-large-series'])
    } finally {f.scope.stop()}
  })
  it('cancels a staged restore before any stale TAG page can be published',async()=>{
    const f=fixture()
    try {
      f.open(); const file=await f.access.save(); f.tabs.value=[]; f.active.value=''
      f.tags.mockImplementationOnce(async(id,index)=>{
        f.access.cancel()
        return {seriesId:id,index,total:3,items:[],instanceNumber:1}
      })
      await expect(f.access.restore(file)).rejects.toThrow('workspace-changed')
      expect(f.tabs.value).toEqual([])
      expect(f.tags).toHaveBeenCalledTimes(1)
    } finally {f.scope.stop()}
  })
})
