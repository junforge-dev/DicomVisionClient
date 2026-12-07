import { flushPromises, mount } from '@vue/test-utils'
import { ref } from 'vue'
import { afterEach, expect, it, vi } from 'vitest'
import LocalAiDialog from './LocalAiDialog.vue'
import { ORGAN_MASKS } from '../../../composables/segmentation/useOrganMasks'
import { setCtAiEnabled } from '../../../composables/ui/ctAiPreference'
import type { LocalAiApi } from '../../../services/localAi'

afterEach(() => setCtAiEnabled(false))
function setup() {
  setCtAiEnabled(true)
  const source = {workspace_id:'w',series_id:'ct',data_revision:'r',phase_id:null}
  const target = {viewId:'ax',seriesId:'ct',phaseId:null,confirmed:true,editing:false}
  const authority = ref(1), organs = ['kidney_cyst_left','kidney_cyst_right']
  const api:LocalAiApi = {
    authority, scope:()=>'w',
    capabilities:vi.fn(async()=>({config_generation:1,engine_version:'2',devices:['cpu'],organs,model_ready:true,reason:null})),
    target:vi.fn(async()=>({eligible:true,source_key:source,collection_revision:1,submission_epoch:'e',reason:null})),
    start:vi.fn(async()=>({id:'renal',workspace_id:'w',source_key:source,state:'ready' as const,stage:'ready',error:null,
      expires_at:null,cleanup_state:'clear' as const,result_summary:{organs,empty_organs:organs,renal_lesions:[]}})),
    apply:vi.fn(),get:vi.fn(),discard:vi.fn(),cancel:vi.fn()
  }
  let finish!:(id:string)=>void
  const displayed = ref({...source})
  const masks = { batchSource:()=>displayed.value, canReserveBatch:ref(true), batchBusy:ref(false), detecting:ref(false), measuring:ref(false),
    detection:ref<{source_key:typeof source;run_id:string}|null>(null), detectionRuns:ref<string[]>([]),
    restoredIds:ref<string[]>([]),
    hasLiveDetection:(id:string):boolean=>masks.detectionRuns.value.includes(id) && !masks.restoredIds.value.includes(id),
    selectDetection:vi.fn((run_id:string)=>{ masks.detection.value={source_key:displayed.value,run_id} }),
    reserveBatch:vi.fn(()=>{if(masks.batchBusy.value || masks.detecting.value) return null
      masks.batchBusy.value=true;return ()=>{masks.batchBusy.value=false}}),
    runNoduleBatchTask:vi.fn((_source:typeof source,_signal:AbortSignal)=>new Promise<string>(r=>{finish=r})) }
  const wrapper = mount(LocalAiDialog,{props:{api,isOpen:true,batchMode:true,target},
    global:{provide:{[ORGAN_MASKS as symbol]:masks},stubs:{Teleport:true}}})
  return {wrapper,api,masks,target,displayed,authority,finish:()=>finish('batch-lung')}
}

it('keeps the run button disabled while the current mask is being edited',async()=>{
  const {wrapper,masks} = setup()
  try {
    masks.canReserveBatch.value = false
    await wrapper.get('[data-testid=batch-task-nodules]').setValue(true)
    expect(wrapper.get('[data-testid=batch-run]').attributes('disabled')).toBeDefined()
    masks.canReserveBatch.value = true; await flushPromises()
    expect(wrapper.get('[data-testid=batch-run]').attributes('disabled')).toBeUndefined()
  } finally {wrapper.unmount()}
})

it('runs renal to ready, then nodules, without implicit import; keeps the reservation while hidden', async()=>{
  const {wrapper,api,masks,finish} = setup()
  try {
    expect(wrapper.get('[data-testid=batch-run]').attributes('disabled')).toBeDefined()
    await wrapper.get('[data-testid=batch-task-renal_cysts]').setValue(true)
    await wrapper.get('[data-testid=batch-task-nodules]').setValue(true)
    await wrapper.get('[data-testid=batch-run]').trigger('click'); await flushPromises()
    expect(api.start).toHaveBeenCalledOnce()
    expect(masks.runNoduleBatchTask).toHaveBeenCalledOnce()
    expect(wrapper.get('[data-testid=batch-state-renal_cysts]').attributes('data-state')).toBe('completed')
    expect(masks.batchBusy.value).toBe(true)
    await wrapper.setProps({isOpen:false})
    await wrapper.setProps({batchMode:false,isOpen:true})
    expect(wrapper.get('[data-testid=ai-apply]').attributes('disabled')).toBeDefined()
    expect(masks.runNoduleBatchTask.mock.calls[0][1].aborted).toBe(false)
    await wrapper.setProps({batchMode:true}); finish(); await flushPromises()
    expect(wrapper.get('[data-testid=batch-state-nodules]').attributes('data-state')).toBe('completed')
    expect(wrapper.find('[data-testid=batch-renal-result]').exists()).toBe(true)
    expect(wrapper.find('[data-testid=batch-nodule-result]').exists()).toBe(false)
    masks.detection.value={source_key:{...masks.batchSource()},run_id:'single-lung'}
    masks.detectionRuns.value=['batch-lung','single-lung']
    await flushPromises()
    expect(wrapper.find('[data-testid=batch-nodule-result]').exists()).toBe(true)
    await wrapper.get('[data-testid=batch-nodule-result]').trigger('click')
    expect(masks.selectDetection).toHaveBeenCalledExactlyOnceWith('batch-lung')
    expect(wrapper.emitted('nodules')).toHaveLength(1)
    await wrapper.get('[data-testid=batch-nodule-result]').trigger('click')
    expect(masks.selectDetection).toHaveBeenCalledTimes(1)
    expect(wrapper.emitted('nodules')).toHaveLength(2)
    masks.restoredIds.value=['batch-lung']; await flushPromises()
    expect(wrapper.find('[data-testid=batch-nodule-result]').exists()).toBe(false)
    masks.detectionRuns.value=['single-lung']
    masks.selectDetection('single-lung'); await flushPromises()
    expect(wrapper.find('[data-testid=batch-nodule-result]').exists()).toBe(false)
    expect(masks.batchBusy.value).toBe(false)
    expect(api.apply).not.toHaveBeenCalled()
  } finally {wrapper.unmount()}
})

it('retries only a failed detector while a completed renal result awaits import',async()=>{
  const {wrapper,api,masks,finish} = setup()
  try {
    masks.runNoduleBatchTask.mockRejectedValueOnce(new Error('nodule-worker-failed'))
    await wrapper.get('[data-testid=batch-task-renal_cysts]').setValue(true)
    await wrapper.get('[data-testid=batch-task-nodules]').setValue(true)
    await wrapper.get('[data-testid=batch-run]').trigger('click'); await flushPromises()
    const run=wrapper.get('[data-testid=batch-run]')
    expect(run.text()).toMatch(/重试|Retry/)
    expect(run.attributes('disabled')).toBeUndefined()
    await run.trigger('click'); finish(); await flushPromises()
    expect(api.start).toHaveBeenCalledOnce()
    expect(masks.runNoduleBatchTask).toHaveBeenCalledTimes(2)
    expect(wrapper.find('[data-testid=batch-renal-result]').exists()).toBe(true)
    expect(wrapper.get('[data-testid=batch-run]').text()).toMatch(/重新运行|Rerun/)
  } finally {wrapper.unmount()}
})

it('does not link a later single renal job on the same source',async()=>{
  const {wrapper,api} = setup()
  try {
    await wrapper.get('[data-testid=batch-task-renal_cysts]').setValue(true)
    await wrapper.get('[data-testid=batch-run]').trigger('click'); await flushPromises()
    const old = await vi.mocked(api.start).mock.results[0].value
    vi.mocked(api.discard).mockResolvedValue({...old,state:'discarded',stage:'discarded'})
    await wrapper.setProps({batchMode:false}); await flushPromises()
    await wrapper.get('[data-testid=ai-discard]').trigger('click'); await flushPromises()
    vi.mocked(api.start).mockResolvedValue({...old,id:'single-renal'})
    await wrapper.get('[data-testid=ai-start]').trigger('click'); await flushPromises()
    expect(api.start).toHaveBeenCalledTimes(2)
    await wrapper.setProps({batchMode:true})
    expect(wrapper.get('[data-testid=batch-state-renal_cysts]').attributes('data-state')).toBe('completed')
    expect(wrapper.find('[data-testid=batch-renal-result]').exists()).toBe(false)
  } finally {wrapper.unmount()}
})

it('does not offer a completed batch from another manifest at the same local phase', async () => {
  const {wrapper,target} = setup()
  try {
    const member = {...target,phaseId:'0',fourDSourceSeriesId:'same-parent',expectedStablePhaseKey:'a'.repeat(64)}
    await wrapper.setProps({target:member})
    await wrapper.get('[data-testid=batch-task-renal_cysts]').setValue(true)
    await wrapper.get('[data-testid=batch-run]').trigger('click'); await flushPromises()
    expect(wrapper.find('[data-testid=batch-renal-result]').exists()).toBe(true)
    await wrapper.setProps({target:{...member,expectedStablePhaseKey:'b'.repeat(64)}})
    expect(wrapper.find('[data-testid=batch-state-renal_cysts]').exists()).toBe(false)
  } finally {wrapper.unmount()}
})

it('links an applied batch to its own archived report, not the next renal job',async()=>{
  const {wrapper,api,displayed} = setup()
  try {
    const source = displayed.value, lesion = {mask_id:'old',side:'right' as const,number:1,voxel_count:600,
      volume_ml:0.6,center_lps_mm:[0,1,2] as [number,number,number]}
    const previous = {id:'batch-job',workspace_id:'w',source_key:source,state:'ready' as const,stage:'ready',
      error:null,expires_at:null,cleanup_state:'clear' as const,result_summary:{organs:['kidney_cyst_right'],empty_organs:[],renal_lesions:[lesion]}}
    vi.mocked(api.start).mockResolvedValueOnce(previous)
    vi.mocked(api.apply).mockResolvedValue({id:'tx',source_key:source,mask_ids:['old']})
    await wrapper.setProps({matchesReportFrame:()=>true})
    await wrapper.get('[data-testid=batch-task-renal_cysts]').setValue(true)
    await wrapper.get('[data-testid=batch-run]').trigger('click'); await flushPromises()
    await wrapper.setProps({batchMode:false}); await flushPromises()
    await wrapper.get('[data-testid=ai-apply]').trigger('click'); await flushPromises()
    await wrapper.get('[data-testid=ai-start]').trigger('click'); await flushPromises()
    await wrapper.setProps({batchMode:true}); await flushPromises()
    await wrapper.get('[data-testid=batch-renal-result]').trigger('click')
    expect(wrapper.get('[data-testid=renal-history-report]').text()).toContain('0.6')
    expect(wrapper.find('[data-testid=ai-apply]').exists()).toBe(false)
    expect(wrapper.emitted('single')).toBeUndefined()
    await wrapper.get('[data-testid=batch-history-back]').trigger('click')
    expect(wrapper.get('[data-testid=batch-state-renal_cysts]').attributes('data-state')).toBe('completed')
    expect(api.start).toHaveBeenCalledTimes(2)
  } finally {wrapper.unmount()}
})

it('restores completed history on A without exposing the job now held for B',async()=>{
  const {wrapper,api,masks,displayed,target} = setup()
  try {
    const a = {...displayed.value}, b={...a,series_id:'second'}
    await wrapper.get('[data-testid=batch-task-renal_cysts]').setValue(true)
    await wrapper.get('[data-testid=batch-run]').trigger('click'); await flushPromises()
    const old = await vi.mocked(api.start).mock.results[0].value
    vi.mocked(api.discard).mockResolvedValue({...old,state:'discarded',stage:'discarded'})
    await wrapper.setProps({batchMode:false}); await flushPromises()
    await wrapper.get('[data-testid=ai-discard]').trigger('click'); await flushPromises()
    vi.mocked(api.target).mockResolvedValue({eligible:true,source_key:b,collection_revision:1,submission_epoch:'e',reason:null})
    vi.mocked(api.start).mockResolvedValue({...old,id:'jobB',source_key:b})
    displayed.value=b
    await wrapper.setProps({batchMode:true,target:{...target,seriesId:'second'}})
    await flushPromises()
    expect(wrapper.get('[data-testid=batch-run]').attributes('disabled')).toBeUndefined()
    await wrapper.get('[data-testid=batch-run]').trigger('click'); await flushPromises()
    expect(wrapper.find('[data-testid=batch-renal-result]').exists()).toBe(true)
    displayed.value=a; await wrapper.setProps({target}); await flushPromises()
    expect(wrapper.get('[data-testid=batch-state-renal_cysts]').attributes('data-state')).toBe('completed')
    expect(wrapper.find('[data-testid=batch-renal-result]').exists()).toBe(false)
    expect(masks.reserveBatch).toHaveBeenCalledTimes(2)
  } finally {wrapper.unmount()}
})

it('runs in click order and cancels without submitting the queued renal job',async()=>{
  const {wrapper,api,masks,finish} = setup()
  try {
    await wrapper.get('[data-testid=batch-task-nodules]').setValue(true)
    await wrapper.get('[data-testid=batch-task-renal_cysts]').setValue(true)
    await wrapper.get('[data-testid=batch-run]').trigger('click')
    expect(wrapper.get('[data-testid=batch-state-renal_cysts]').attributes('data-state')).toBe('queued')
    await wrapper.get('[data-testid=batch-cancel]').trigger('click')
    expect(masks.runNoduleBatchTask.mock.calls[0][1].aborted).toBe(true)
    expect(masks.batchBusy.value).toBe(true)
    finish(); await flushPromises()
    for (const task of ['nodules','renal_cysts']) {
      expect(wrapper.get(`[data-testid=batch-state-${task}]`).attributes('data-state')).toBe('cancelled')
    }
    expect(api.capabilities).not.toHaveBeenCalled()
    expect(masks.batchBusy.value).toBe(false)
  } finally {wrapper.unmount()}
})

it.each(['view','phase','authority','off'])('aborts and hides even a late nodule-only completion on %s change',async change=>{
  const {wrapper,api,masks,target,authority,finish} = setup()
  try {
    await wrapper.get('[data-testid=batch-task-nodules]').setValue(true)
    await wrapper.get('[data-testid=batch-run]').trigger('click'); await flushPromises()
    expect(api.capabilities).not.toHaveBeenCalled()
    const signal=masks.runNoduleBatchTask.mock.calls[0][1]
    if(change==='authority') authority.value++
    else if(change==='off') setCtAiEnabled(false)
    else await wrapper.setProps({target:{...target,...(change==='phase'?{phaseId:'p2'}:{viewId:'other'})}})
    expect(signal.aborted).toBe(true)
    finish(); await flushPromises()
    expect(wrapper.find('[data-state]').exists()).toBe(false)
    expect(masks.batchBusy.value).toBe(false)
    expect(api.start).not.toHaveBeenCalled()
  } finally {wrapper.unmount()}
})
