import { effectScope, nextTick, ref, watch } from 'vue'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useLocalAi, type LocalAiTarget } from './useLocalAi'
import { useCtTaskBatch } from './useCtTaskBatch'
import { setCtAiEnabled } from '../ui/ctAiPreference'
import type { LocalAiApi } from '../../services/localAi'
import type { LocalAiApplyRequest, LocalAiCapabilitiesResponse, LocalAiJobResponse, LocalAiStartRequest, LocalAiTargetResponse } from '@shared/generated/backendApi'

const source = { workspace_id: 'w', series_id: 'ct', phase_id: '0', data_revision: 'authoritative-hash' }
const descriptor: LocalAiTargetResponse = { eligible: true, reason: null, source_key: source, collection_revision: 2, submission_epoch: 'epoch-1' }
const ready: LocalAiJobResponse = { id: 'j', workspace_id: 'w', source_key: source, state: 'ready', stage: 'ready', error: null, result_summary: { organs: ['liver'], empty_organs: [] }, expires_at: 9999999999, cleanup_state: 'clear' }
function deferred<T>() { let resolve!: (v: T) => void; const promise = new Promise<T>(r => { resolve = r }); return { promise, resolve } }
it('requires a new job when the same source images are registered again', async () => {
  const { ai, api, target } = setup()
  api.start.mockResolvedValue(ready)
  await ai.refresh()
  await ai.start()
  expect(ai.canApply.value).toBe(true)
  Object.assign(target.value!, { registration: 1 })
  await ai.refresh()
  expect(ai.canApply.value).toBe(false)
  await ai.applyReady()
  expect(api.apply).not.toHaveBeenCalled()
})
const scopes: ReturnType<typeof effectScope>[] = []
function setup(enabled = true, matchesReportFrame?: (source: typeof descriptor.source_key, target: LocalAiTarget) => boolean | null) {
  setCtAiEnabled(enabled)
  const target = ref<LocalAiTarget | null>({ viewId: 'ax0', seriesId: 'ct', phaseId: '0', confirmed: true, editing: false })
  const backendScope = ref('backend-workspace-1')
  const api = {
    authority: ref(1), readiness: ref(1), scope: vi.fn(() => backendScope.value),
    capabilities: vi.fn(async ():Promise<LocalAiCapabilitiesResponse> => ({ config_generation: 7, engine_version: '2.18', devices: ['mps'], organs: ['liver', 'spleen', 'kidney_left', 'kidney_right'], model_ready: true, reason: null })),
    target: vi.fn(async () => descriptor), start: vi.fn(async (_command:LocalAiStartRequest): Promise<LocalAiJobResponse> => ({ ...ready, state: 'running' })),
    get: vi.fn(async () => ready), cancel: vi.fn(async () => ({ ...ready, state: 'running' as const })),
    discard: vi.fn(async (): Promise<LocalAiJobResponse> => ({ ...ready, state: 'discarded' })),
    apply: vi.fn(async (_id: string, _command: LocalAiApplyRequest) => ({ id: 'tx', source_key: source, mask_ids: ['m'] }))
  } satisfies LocalAiApi
  const scope = effectScope(); scopes.push(scope)
  const ai = scope.run(() => useLocalAi({ target, api, matchesReportFrame }))!
  return { target, api, ai, scope, backendScope }
}
afterEach(() => { scopes.splice(0).forEach(s => s.stop()); setCtAiEnabled(false); vi.useRealTimers() })

describe('CT AI permission', () => {
  it('does no preflight or submission while off, including readiness changes', async () => {
    const {ai,api,target} = setup(false)
    await ai.refresh(); api.readiness.value++; target.value!.viewId = 'other'
    await ai.start(); await ai.recoverStart()
    expect(api.capabilities).not.toHaveBeenCalled()
    expect(api.target).not.toHaveBeenCalled()
    expect(api.start).not.toHaveBeenCalled()
    expect(ai.canStart.value).toBe(false)
  })
  it('drops old preparation even after re-enabling and waits for an explicit open', async () => {
    const {ai,api} = setup()
    const slow = deferred<Awaited<ReturnType<typeof api.capabilities>>>()
    const caps = await api.capabilities()
    api.capabilities.mockReturnValueOnce(slow.promise)
    const preparing = ai.refresh()
    setCtAiEnabled(false); setCtAiEnabled(true)
    slow.resolve(caps); await preparing; await ai.start()
    expect(api.target).not.toHaveBeenCalled(); expect(api.start).not.toHaveBeenCalled()
    await ai.refresh(); expect(ai.canStart.value).toBe(true)
  })
  it.each(['owned','authority','scope','wrong-source'] as const)('handles delayed admission after disabling: %s', async change => {
    const {ai,api} = setup(); await ai.refresh()
    const late = deferred<LocalAiJobResponse>()
    api.start.mockReturnValueOnce(late.promise)
    const starting = ai.start()
    setCtAiEnabled(false); setCtAiEnabled(true)
    if (change === 'authority') api.authority.value++
    if (change === 'scope') api.scope.mockReturnValue('another')
    late.resolve({...ready,source_key:change === 'wrong-source' ? {...source,data_revision:'replacement'} : source})
    await starting
    if (change === 'owned') expect(api.cancel.mock.calls).toEqual([['j']])
    else expect(api.cancel).not.toHaveBeenCalled()
    expect(ai.job.value).toBeNull(); expect(ai.canApply.value).toBe(false)
    expect(api.start).toHaveBeenCalledTimes(1)
  })
  it.each([true,false])('invalidates pending polls and cancels only under original authority (%s)', async owned => {
    vi.useFakeTimers()
    const {ai,api} = setup(); await ai.refresh(); await ai.start()
    const poll = deferred<LocalAiJobResponse>(); api.get.mockReturnValueOnce(poll.promise)
    await vi.advanceTimersByTimeAsync(1000)
    if (!owned) api.authority.value++
    setCtAiEnabled(false); poll.resolve(ready); await vi.advanceTimersByTimeAsync(5000)
    expect(api.cancel).toHaveBeenCalledTimes(Number(owned))
    expect(ai.job.value).toBeNull(); await ai.applyReady(); expect(api.apply).not.toHaveBeenCalled()
    expect(api.get).toHaveBeenCalledTimes(1)
  })
  it('keeps the verified applied report when opt-out interrupts next-task preparation', async () => {
    const {ai,api,target} = renalSetup([lesion])
    await ai.refresh(); await ai.start()
    const caps = await api.capabilities()
    const preparing = deferred<typeof caps>(); api.capabilities.mockReturnValueOnce(preparing.promise)
    await ai.applyReady(); expect(ai.preparing.value).toBe(true)
    setCtAiEnabled(false)
    expect(ai.hasCurrentRenalReport()).toBe(true)
    expect(ai.reviewRenalLesion('m','accepted')).toBe(true)
    preparing.resolve(caps); await Promise.resolve()
    target.value!.phaseId = '1'; target.value!.phaseId = '0'
    expect(ai.hasCurrentRenalReport()).toBe(false); expect(ai.renalLesions.value).toBeNull()
  })
  it('retains published masks and renal review across disable and explicit reopen', async () => {
    const {ai,api} = renalSetup([lesion])
    await ai.refresh(); await ai.start(); await ai.applyReady(); await ai.refresh()
    ai.reviewRenalLesion('m','accepted'); setCtAiEnabled(false)
    expect(ai.job.value?.state).toBe('applied')
    expect(api.cancel).not.toHaveBeenCalled(); expect(api.discard).not.toHaveBeenCalled()
    setCtAiEnabled(true); await ai.refresh()
    expect(ai.renalReviewStatus('m')).toBe('accepted')
  })
  it('withdraws the exact uncertain admission after a lost start reply without resubmitting', async () => {
    const {ai,api} = setup()
    const withdraw = vi.fn(async () => true); Object.assign(api,{withdraw})
    await ai.refresh(); api.start.mockRejectedValueOnce(new Error('local_ai_request_failed')); await ai.start()
    expect(ai.startUncertain.value).toBe(true)
    ai.selectedOrgans.value = ['other']; setCtAiEnabled(false)
    expect(withdraw.mock.calls).toEqual(api.start.mock.calls)
    expect(api.start).toHaveBeenCalledTimes(1); expect(api.cancel).not.toHaveBeenCalled()
  })
  it.each(['success','failure','throw','revoked'] as const)('waits for %s withdrawal before handling a late ID', async outcome => {
    const {ai,api} = setup(); await ai.refresh()
    const withdrawn = deferred<boolean>(), receipt = deferred<LocalAiJobResponse>()
    const withdraw = vi.fn(() => withdrawn.promise.then(ok => { if (outcome === 'throw') throw Error(); return ok }))
    Object.assign(api,{withdraw})
    api.start.mockReturnValueOnce(receipt.promise)
    const starting = ai.start(); setCtAiEnabled(false)
    expect(withdraw.mock.calls).toEqual(api.start.mock.calls)
    receipt.resolve(ready); await Promise.resolve()
    expect(api.cancel).not.toHaveBeenCalled()
    if (outcome === 'revoked') api.authority.value++
    withdrawn.resolve(outcome === 'success'); await starting
    expect(api.cancel).toHaveBeenCalledTimes(Number(outcome === 'failure' || outcome === 'throw'))
    expect(ai.job.value).toBeNull(); expect(api.start).toHaveBeenCalledTimes(1)
  })
  it('does not withdraw an uncertain admission in another session', async () => {
    const {ai,api} = setup(); await ai.refresh()
    const withdraw = vi.fn(async () => true); Object.assign(api,{withdraw})
    api.start.mockRejectedValueOnce(new Error('local_ai_request_failed')); await ai.start()
    api.authority.value++; setCtAiEnabled(false)
    expect(withdraw).not.toHaveBeenCalled(); expect(api.cancel).not.toHaveBeenCalled()
  })
  it.each(['pending','failed'] as const)('retires a job with a %s manual cancellation', async state => {
    const {ai,api} = setup(); await ai.refresh(); await ai.start()
    const late = deferred<Awaited<ReturnType<typeof api.cancel>>>()
    if (state === 'pending') api.cancel.mockReturnValueOnce(late.promise)
    else api.cancel.mockRejectedValueOnce(new Error('local_ai_request_failed'))
    const cancelling = ai.cancel()
    if (state === 'failed') await cancelling
    setCtAiEnabled(false)
    expect(api.cancel).toHaveBeenCalledTimes(state === 'pending' ? 1 : 2)
    late.resolve({...ready,state:'running'}); await cancelling
    expect(ai.job.value).toBeNull()
  })
  it('never starts in a workspace different from the one that prepared the submission', async () => {
    const {ai,api} = setup(); await ai.refresh()
    api.scope.mockReturnValue('other-workspace')
    await ai.start(); expect(api.start).not.toHaveBeenCalled()
  })
  it('retires a pending admission when its workspace is unmounted before the switch is turned off', async () => {
    const {ai,api,scope} = setup(); await ai.refresh()
    const late = deferred<LocalAiJobResponse>(); api.start.mockReturnValueOnce(late.promise)
    const starting = ai.start(); scope.stop(); setCtAiEnabled(false)
    late.resolve(ready); await starting
    expect(api.cancel.mock.calls).toEqual([['j']]); expect(ai.job.value).toBeNull()
  })
})

const cystOrgans = ['kidney_cyst_left','kidney_cyst_right']
const lesion = { mask_id:'m', side:'left' as const, number:1, center_lps_mm:[2,3,4] as [number,number,number], volume_ml:0.5, voxel_count:50 }
function renalSetup(lesions: unknown, matchesReportFrame?: Parameters<typeof setup>[1]) {
  const f = setup(true, matchesReportFrame)
  f.ai.analysisKind.value = 'renal_cysts'
  f.api.capabilities.mockResolvedValue({config_generation:7,engine_version:'2.18',devices:['cpu'],organs:cystOrgans,model_ready:true,reason:null})
  const summary = {organs:cystOrgans,empty_organs:[],renal_lesions:lesions}
  f.api.start.mockResolvedValue({...ready,result_summary:summary} as LocalAiJobResponse)
  return f
}

describe('renal queue adapter', () => {
  it('handles synchronous abort as soon as a previously available queue slot is reserved', async () => {
    vi.useFakeTimers()
    const {ai,api,scope}=renalSetup([])
    const controller=new AbortController()
    scope.run(()=>watch(ai.canQueueRenal,available=>{ if (!available) controller.abort() },{flush:'sync'}))
    const failed=vi.fn()
    const task=ai.runRenalBatchTask(source,controller.signal).catch(failed)
    await vi.advanceTimersByTimeAsync(0)
    expect(failed).toHaveBeenCalledWith(expect.objectContaining({name:'AbortError'}))
    await task; expect(api.capabilities).not.toHaveBeenCalled(); expect(api.start).not.toHaveBeenCalled()
  })
  it.each(['missing-model','unknown-poll'] as const)('advances the outer queue only on a definite local failure: %s', async mode => {
    vi.useFakeTimers()
    const {ai,api,scope}=renalSetup([])
    const nodules=vi.fn(async()=>'nodule-run')
    if (mode==='missing-model')
      api.capabilities.mockResolvedValue({...await api.capabilities(),model_ready:false,reason:'not-configured'})
    else {
      api.start.mockResolvedValue({...ready,state:'running',result_summary:null})
      api.get.mockRejectedValue(new Error('job-not-found'))
    }
    const queue=scope.run(()=>useCtTaskBatch({source:()=>source,run:(kind,key,signal)=>
      kind==='renal_cysts' ? ai.runRenalBatchTask(key,signal) : nodules()}))!
    const running=queue.start(['renal_cysts','nodules'])
    await vi.advanceTimersByTimeAsync(1100); await running
    expect(queue.states.value).toEqual({renal_cysts:'failed',nodules:mode==='missing-model'?'completed':'cancelled'})
    expect(nodules).toHaveBeenCalledTimes(Number(mode==='missing-model'))
  })
  it.each([[],[lesion]].map(lesions=>({lesions})))('waits on the existing poller for validated ready (%#), without applying', async ({lesions}) => {
    vi.useFakeTimers()
    const {ai,api}=renalSetup(lesions)
    ai.analysisKind.value='organs'
    api.start.mockResolvedValue({...ready,state:'running',result_summary:null})
    api.get.mockResolvedValue({...ready,result_summary:{...ready.result_summary!,renal_lesions:lesions}})
    const done=vi.fn(), signal=new AbortController().signal
    expect(ai.canQueueRenal.value).toBe(true)
    const task=ai.runRenalBatchTask(source,signal).then(done)
    await vi.advanceTimersByTimeAsync(0)
    expect(api.start).toHaveBeenCalledWith(expect.objectContaining({analysis_kind:'renal_cysts',organs:cystOrgans}))
    await ai.start()
    await expect(ai.runRenalBatchTask(source,signal)).rejects.toThrow()
    expect(done).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1000); await task
    expect(done.mock.calls).toEqual([[ready.id]])
    expect(api.get).toHaveBeenCalledTimes(1)
    expect(ai.renalLesions.value).toEqual(lesions); expect(ai.canApply.value).toBe(!!lesions.length)
    expect(ai.canQueueRenal.value).toBe(false)
    await expect(ai.runRenalBatchTask(source,signal)).rejects.toThrow()
    expect(api.start).toHaveBeenCalledTimes(1); expect(api.apply).not.toHaveBeenCalled()
  })
  it('keeps the immediate ready job ID after a later single task on the same source', async () => {
    const {ai,api}=renalSetup([])
    const batchRun: Promise<string> = ai.runRenalBatchTask(source,new AbortController().signal)
    await batchRun
    await ai.discard()
    api.start.mockResolvedValueOnce({...ready,id:'later-job',result_summary:{...ready.result_summary!,renal_lesions:[]}})
    await ai.start()
    expect(ai.job.value?.id).toBe('later-job')
    expect(await batchRun).toBe(ready.id)
    expect(api.get).not.toHaveBeenCalled()
    expect(api.start).toHaveBeenCalledTimes(2)
  })
  it.each(['workspace_id','series_id','phase_id','data_revision'] as const)('requires matching preflight %s', async field => {
    const {ai,api}=renalSetup([])
    await expect(ai.runRenalBatchTask({...source,[field]:'other'},new AbortController().signal)).rejects.toThrow()
    expect(api.start).not.toHaveBeenCalled()
  })
  it('rejects invalid ready and uncertain Start without consuming a new admission', async () => {
    const {ai,api}=renalSetup(null)
    const signal=new AbortController().signal
    await expect(ai.runRenalBatchTask(source,signal)).rejects.toThrow('invalid_result')
    expect(ai.job.value?.state).toBe('ready')
    await ai.discard()
    api.start.mockRejectedValueOnce(Error('local_ai_request_failed'))
    await expect(ai.runRenalBatchTask(source,signal)).rejects.toThrow('start-uncertain')
    expect(ai.canRecoverStart.value).toBe(true)
    await expect(ai.runRenalBatchTask(source,signal)).rejects.toThrow()
    expect(api.start).toHaveBeenCalledTimes(2)
  })
  it.each(['abort','phase','authority','disable','scope','dispose'] as const)('rejects a running task on %s without crossing authority', async change=>{
    vi.useFakeTimers()
    const {ai,api,target,scope}=renalSetup([])
    api.start.mockResolvedValue({...ready,state:'running',result_summary:null})
    const controller=new AbortController()
    const rejected=expect(ai.runRenalBatchTask(source,controller.signal)).rejects.toThrow()
    await vi.advanceTimersByTimeAsync(0)
    if(change==='abort') controller.abort()
    if(change==='phase') target.value!.phaseId='other'
    if(change==='authority') api.authority.value++
    if(change==='disable') setCtAiEnabled(false)
    if(change==='dispose') scope.stop()
    if(change==='scope') { api.scope.mockReturnValue('other'); await vi.advanceTimersByTimeAsync(1000) }
    await rejected
    expect(api.cancel).toHaveBeenCalledTimes(Number(!['authority','scope'].includes(change)))
    if(change==='scope') expect(api.get).not.toHaveBeenCalled()
  })
  it('interrupts a running batch when only the stable 4D phase key changes', async () => {
    vi.useFakeTimers()
    const {ai,api,target} = renalSetup([], () => true)
    Object.assign(target.value!, {fourDSourceSeriesId:'parent',expectedStablePhaseKey:'a'.repeat(64)})
    api.start.mockResolvedValue({...ready,state:'running',result_summary:null})
    const failed = vi.fn()
    const task = ai.runRenalBatchTask(source,new AbortController().signal).catch(failed)
    await vi.advanceTimersByTimeAsync(0)
    target.value!.expectedStablePhaseKey = 'b'.repeat(64)
    await vi.advanceTimersByTimeAsync(0)
    expect(failed).toHaveBeenCalledWith(new Error('source-not-current'))
    await task
    expect(api.cancel).toHaveBeenCalledTimes(1)
  })
  it('withdraws an aborted in-flight submission, not its successor, even if Start arrives late', async () => {
    vi.useFakeTimers()
    const {ai,api}=renalSetup([])
    const receipt=deferred<LocalAiJobResponse>(), withdrawal=deferred<{submission_id:string;job_id:null;settled:true}>()
    const withdraw=vi.fn(()=>withdrawal.promise); Object.assign(api,{withdrawReceipt:withdraw})
    api.target.mockResolvedValue({...descriptor,withdrawal_idle:true})
    api.start.mockReturnValueOnce(receipt.promise)
    const first=new AbortController(), rejected=expect(ai.runRenalBatchTask(source,first.signal)).rejects.toThrow()
    await vi.advanceTimersByTimeAsync(0)
    first.abort(); await rejected
    expect(withdraw.mock.calls).toEqual(api.start.mock.calls)
    expect(ai.canQueueRenal.value).toBe(false)
    withdrawal.resolve({submission_id:vi.mocked(api.start).mock.lastCall![0].submission_id!,job_id:null,settled:true})
    await vi.advanceTimersByTimeAsync(0)
    await ai.runRenalBatchTask(source,new AbortController().signal)
    receipt.resolve({...ready,id:'old'}); await vi.advanceTimersByTimeAsync(0)
    expect(ai.job.value?.id).toBe('j'); expect(api.cancel).not.toHaveBeenCalled()
  })
  it.each(['abort','disable'])('keeps a withdrawn job locked across %s and retries a lost status without replaying Start', async action => {
    vi.useFakeTimers()
    const {ai,api}=renalSetup([])
    api.target.mockResolvedValue({...descriptor,withdrawal_idle:true})
    const start=deferred<LocalAiJobResponse>()
    api.start.mockReturnValueOnce(start.promise)
    let settled=false
    const status=vi.fn(async (cmd:LocalAiStartRequest)=>({submission_id:cmd.submission_id!,job_id:'old',settled}))
    Object.assign(api,{withdrawReceipt:status})
    const controller=new AbortController()
    const stopped=expect(ai.runRenalBatchTask(source,controller.signal)).rejects.toThrow()
    await vi.advanceTimersByTimeAsync(0)
    if (action==='disable') setCtAiEnabled(false); else controller.abort()
    await stopped
    start.resolve({...ready,id:'old',state:'running'})
    if (action==='disable') setCtAiEnabled(true)
    await vi.advanceTimersByTimeAsync(0)
    expect(ai.canQueueRenal.value).toBe(false)
    await ai.start(); expect(api.start).toHaveBeenCalledTimes(1)
    status.mockRejectedValueOnce(new Error('local_ai_request_failed'))
    await ai.recoverStart(); expect(ai.canQueueRenal.value).toBe(false)
    expect(ai.canRecoverStart.value).toBe(true)
    status.mockResolvedValueOnce({submission_id:api.start.mock.calls[0][0].submission_id!,job_id:'different',settled:true})
    await ai.recoverStart(); expect(ai.canQueueRenal.value).toBe(false)
    settled=true
    await ai.recoverStart()
    expect(ai.canQueueRenal.value).toBe(true)
    expect(status.mock.calls.every(([cmd])=>cmd===api.start.mock.calls[0][0])).toBe(true)
    expect(api.start).toHaveBeenCalledTimes(1)
  })
  it('does not attach an old signal to a new job or submit after preflight cancellation', async () => {
    const {ai,api}=renalSetup([])
    const a=new AbortController()
    await ai.runRenalBatchTask(source,a.signal); await ai.discard()
    const slow=deferred<LocalAiTargetResponse>(); api.target.mockReturnValueOnce(slow.promise)
    const b=new AbortController(), rejected=expect(ai.runRenalBatchTask(source,b.signal)).rejects.toThrow()
    await nextTick(); b.abort(); await rejected
    slow.resolve(descriptor); await nextTick()
    await ai.runRenalBatchTask(source,new AbortController().signal)
    a.abort(); expect(api.cancel).not.toHaveBeenCalled(); expect(api.start).toHaveBeenCalledTimes(2)
  })
  it('polls the original withdrawal through worker exit, never exposing its late ready report', async () => {
    vi.useFakeTimers()
    const {ai,api}=renalSetup([])
    api.target.mockResolvedValue({...descriptor,withdrawal_idle:true})
    const delayed=deferred<LocalAiJobResponse>()
    api.start.mockReturnValueOnce(delayed.promise)
    let settled=false
    const status=vi.fn(async (cmd:LocalAiStartRequest)=>({submission_id:cmd.submission_id!,job_id:'old',settled}))
    Object.assign(api,{withdrawReceipt:status})
    const controller=new AbortController()
    const done=expect(ai.runRenalBatchTask(source,controller.signal)).rejects.toThrow()
    await vi.advanceTimersByTimeAsync(0); controller.abort(); await done
    delayed.resolve({...ready,id:'old'})
    await vi.advanceTimersByTimeAsync(1000)
    expect(status).toHaveBeenCalledTimes(2)
    expect(ai.canQueueRenal.value).toBe(false); expect(ai.job.value).toBeNull()
    settled=true
    await vi.advanceTimersByTimeAsync(4000)
    expect(status).toHaveBeenCalledTimes(3); expect(ai.canQueueRenal.value).toBe(true)
  })
  it.each([true, false])('prepares the reopened dialog after an acknowledged withdrawal (already settled: %s)', async alreadySettled => {
    vi.useFakeTimers()
    const { ai, api } = setup()
    api.target.mockResolvedValue({ ...descriptor, withdrawal_idle: true })
    const acknowledgement = deferred<LocalAiJobResponse>()
    api.start.mockReturnValueOnce(acknowledgement.promise)
    let settled = false
    const withdrawReceipt = vi.fn(async (command: LocalAiStartRequest) => ({
      submission_id: command.submission_id!, job_id: ready.id, settled
    }))
    Object.assign(api, { withdrawReceipt })
    await ai.refresh()
    const starting = ai.start()
    setCtAiEnabled(false)
    acknowledgement.resolve({ ...ready, state: 'running' })
    await starting
    settled = alreadySettled
    await vi.advanceTimersByTimeAsync(2000)
    expect(withdrawReceipt).toHaveBeenCalledTimes(1)
    expect(api.capabilities).toHaveBeenCalledTimes(1)

    setCtAiEnabled(true)
    await ai.refresh()
    if (!alreadySettled) {
      expect(ai.canStart.value).toBe(false)
      settled = true
      await vi.advanceTimersByTimeAsync(1000)
    }
    await vi.advanceTimersByTimeAsync(0)
    expect(ai.canStart.value).toBe(true)
    expect(withdrawReceipt.mock.calls).toEqual(Array(alreadySettled ? 2 : 3).fill(api.start.mock.calls[0]))
    expect(api.start).toHaveBeenCalledTimes(1)
    expect(api.get).not.toHaveBeenCalled()
    expect(ai.job.value).toBeNull()
  })
  it('does not replay Start after a grant change; only a fenced idle workspace can release a stranded receipt', async () => {
    vi.useFakeTimers()
    const {ai,api}=renalSetup([])
    api.target.mockResolvedValue({...descriptor,withdrawal_idle:true})
    const delayed=deferred<LocalAiJobResponse>(); api.start.mockReturnValueOnce(delayed.promise)
    const status=vi.fn(async()=>{throw Error('unexpected withdrawal into replacement grant')})
    Object.assign(api,{withdrawReceipt:status})
    const done=expect(ai.runRenalBatchTask(source,new AbortController().signal)).rejects.toThrow()
    await vi.advanceTimersByTimeAsync(0)
    api.authority.value++; await done
    delayed.resolve(ready)
    for (const idle of [false,true]) {
      api.target.mockResolvedValue({...descriptor,submission_epoch:'new-epoch',withdrawal_idle:idle})
      await ai.recoverStart()
      expect(ai.canQueueRenal.value).toBe(idle)
    }
    expect(api.start).toHaveBeenCalledTimes(1); expect(status).not.toHaveBeenCalled()
  })
  it('does not admit a batch to a legacy HTTP server that cannot distinguish acknowledged cancellation from exit', async () => {
    const {ai,api}=renalSetup([])
    Object.assign(api,{withdrawReceipt:vi.fn()})
    await expect(ai.runRenalBatchTask(source,new AbortController().signal)).rejects.toThrow('incompatible_api')
    expect(api.start).not.toHaveBeenCalled()
  })
  it.each(['quarantined','pending'] as const)('does not report an independent model failure during %s cleanup', async cleanup_state => {
    const {ai,api}=renalSetup([])
    api.start.mockResolvedValue({...ready,state:'failed',error:'inference_failed',cleanup_state})
    await expect(ai.runRenalBatchTask(source,new AbortController().signal)).rejects.toThrow('cleanup-pending')
    expect(ai.canQueueRenal.value).toBe(false)
  })
  it.each([false,true])('reports a definite model failure without a descriptor (cached=%s)', async cached => {
    const {ai,api}=renalSetup([])
    const reason=cached?'not-configured':'not_probed'
    api.capabilities.mockResolvedValue({...await api.capabilities(),model_ready:false,reason})
    if (cached) await ai.refresh()
    expect(ai.canQueueRenal.value).toBe(true)
    await expect(ai.runRenalBatchTask(source,new AbortController().signal)).rejects.toThrow(reason)
    expect(api.target).not.toHaveBeenCalled(); expect(api.start).not.toHaveBeenCalled()
  })
  it.each(['job-not-found','local_ai_unavailable','invalid_result'])('stops batch polling on %s while retaining the known running job for explicit recovery', async reason => {
    vi.useFakeTimers()
    const {ai,api}=renalSetup([])
    api.start.mockResolvedValue({...ready,state:'running',result_summary:null})
    api.get.mockRejectedValueOnce(new Error(reason))
    const failure=vi.fn()
    const task=ai.runRenalBatchTask(source,new AbortController().signal).catch(failure)
    await vi.advanceTimersByTimeAsync(5000)
    expect(failure).toHaveBeenCalledWith(new Error('local_ai_request_failed'))
    await task; expect(api.get).toHaveBeenCalledTimes(1)
    expect(ai.job.value?.id).toBe('j'); expect(ai.canQueueRenal.value).toBe(false)
    await ai.refresh(); await vi.advanceTimersByTimeAsync(1000)
    expect(api.get).toHaveBeenCalledTimes(2)
  })
  it('does not authorize the next worker on an unverifiable poll receipt', async () => {
    vi.useFakeTimers()
    const {ai,api}=renalSetup([])
    api.start.mockResolvedValue({...ready,state:'running',result_summary:null})
    api.get.mockResolvedValue({...ready,id:'other'})
    const failure=vi.fn()
    const task=ai.runRenalBatchTask(source,new AbortController().signal).catch(failure)
    await vi.advanceTimersByTimeAsync(1100)
    expect(failure).toHaveBeenCalledWith(new Error('local_ai_request_failed'))
    await task; expect(ai.job.value?.id).toBe('j')
    expect(api.cancel).not.toHaveBeenCalledWith('other')
  })
  it('rejects confirmation of a replacement data revision even on the same display phase', async () => {
    vi.useFakeTimers()
    const proof=ref(true)
    const {ai,api}=renalSetup([],()=>proof.value)
    api.start.mockResolvedValue({...ready,state:'running',result_summary:null})
    const failed=vi.fn()
    const task=ai.runRenalBatchTask(source,new AbortController().signal).catch(failed)
    await vi.advanceTimersByTimeAsync(0); proof.value=false; await vi.advanceTimersByTimeAsync(0)
    expect(failed).toHaveBeenCalledWith(new Error('source-not-current'))
    await task; expect(api.cancel).toHaveBeenCalledWith('j')
  })
})

describe('archived renal runs', () => {
  const phaseKey = 'a'.repeat(64)
  async function replaceApplied(matches?: Parameters<typeof setup>[1],
    keys: {start?: string; replacement?: string} = {start:phaseKey,replacement:phaseKey}) {
    vi.useFakeTimers()
    const other = {...lesion, mask_id:'other'}
    const f = renalSetup([lesion, other], matches)
    const {ai,api,target} = f
    target.value!.fourDSourceSeriesId = 'parent-A'
    target.value!.expectedStablePhaseKey = keys.start
    api.apply.mockResolvedValueOnce({id:'tx',source_key:source,mask_ids:['m','other']})
    await ai.refresh(); await ai.start()
    const appliedAt = Date.now()
    await ai.applyReady()
    vi.setSystemTime(appliedAt + 60000)
    await ai.refresh()
    expect(ai.selectRenalLesion('other')).toBe(true)
    expect(ai.reviewRenalLesion('other','accepted')).toBe(true)
    expect(ai.archivedRenalRuns.value).toEqual([])
    target.value!.expectedStablePhaseKey = keys.replacement
    await ai.refresh()
    api.start.mockResolvedValueOnce({...ready,id:'second',result_summary:{...ready.result_summary!,renal_lesions:[lesion]}})
    await ai.start()
    return {...f,other,appliedAt}
  }
  it('snapshots the replaced job, its first apply time and its final review without activating it', async () => {
    const {ai,api,other,appliedAt} = await replaceApplied(() => true)
    await ai.applyReady(); await ai.refresh()
    expect(ai.job.value?.id).toBe('second')
    expect(ai.archivedRenalRuns.value).toEqual([{id:'j',appliedAt,lesions:[lesion,other],
      reviews:new Map([['other','accepted']]),selectedLesion:'other'}])
    expect(ai.selectRenalLesion('other')).toBe(false)
    expect(ai.reviewRenalLesion('other','rejected')).toBe(false)
    await ai.applyReady(); await vi.advanceTimersByTimeAsync(2000)
    expect(api.apply.mock.calls.map(([id]) => id)).toEqual(['j','second'])
    expect(api.get).not.toHaveBeenCalled()
  })
  it('requires a confirmed matching phase, 4D parent and positive source proof', async () => {
    const proof = ref<boolean | null>(true)
    const matches = vi.fn(() => proof.value)
    const {ai,target} = await replaceApplied(matches)
    expect(ai.archivedRenalRuns.value).toHaveLength(1)
    expect(matches).toHaveBeenLastCalledWith(source,target.value)
    for (const change of [{confirmed:false},{phaseId:'1'},{seriesId:'other'},{fourDSourceSeriesId:'parent-B'}]) {
      const original = target.value
      target.value = {...original!, ...change}
      expect(ai.archivedRenalRuns.value).toEqual([])
      target.value = original
      expect(ai.archivedRenalRuns.value).toHaveLength(1)
    }
    for (const result of [null,false]) {
      proof.value = result
      expect(ai.archivedRenalRuns.value).toEqual([])
    }
  })
  it('requires the stable phase key captured at Start despite identical parent and phase IDs', async () => {
    const {ai,target} = await replaceApplied(() => true, {start:phaseKey,replacement:'b'.repeat(64)})
    expect(ai.archivedRenalRuns.value).toEqual([])
    target.value!.expectedStablePhaseKey = phaseKey
    expect(ai.archivedRenalRuns.value.map(run => run.id)).toEqual(['j'])
    delete target.value!.expectedStablePhaseKey
    expect(ai.archivedRenalRuns.value).toEqual([])
  })
  it.each([undefined,'a'.repeat(63),'g'.repeat(64)])('fails closed for an unproved 4D Start key: %s', async key => {
    const {ai,target} = await replaceApplied(() => true, {start:key,replacement:key})
    expect(ai.archivedRenalRuns.value).toEqual([])
    target.value!.expectedStablePhaseKey = phaseKey
    expect(ai.archivedRenalRuns.value).toEqual([])
  })
  it.each(['authority','scope','dispose'])('invalidates retained runs on %s', async reset => {
    const {ai,api,backendScope,scope} = await replaceApplied(() => true)
    expect(ai.archivedRenalRuns.value).toHaveLength(1)
    if (reset === 'authority') api.authority.value++
    if (reset === 'scope') { backendScope.value = 'new'; backendScope.value = 'backend-workspace-1' }
    if (reset === 'dispose') scope.stop()
    expect(ai.archivedRenalRuns.value).toEqual([])
  })
  it.each([true,false])('does not record reviews from an aliased 4D parent (enabled=%s)', async enabled => {
    const {ai,target} = renalSetup([lesion], () => true)
    target.value!.fourDSourceSeriesId = 'original'
    await ai.refresh(); await ai.start(); await ai.applyReady(); await ai.refresh()
    setCtAiEnabled(enabled)
    target.value!.fourDSourceSeriesId = 'alias'
    await ai.refresh()
    expect(ai.reviewRenalLesion('m','accepted')).toBe(false)
    expect(ai.selectedRenalMaskId.value).toBeNull()
  })
  it.each([true,false])('invalidates the applied receipt on a stable 4D key change (enabled=%s)', async enabled => {
    const {ai,target} = renalSetup([lesion], () => true)
    Object.assign(target.value!, {fourDSourceSeriesId:'parent',expectedStablePhaseKey:phaseKey})
    await ai.refresh(); await ai.start(); await ai.applyReady(); await ai.refresh()
    setCtAiEnabled(enabled)
    expect(ai.reviewRenalLesion('m','accepted')).toBe(true)
    target.value!.expectedStablePhaseKey = 'b'.repeat(64)
    expect(ai.reportFrameProof.value).toBeNull()
    await ai.refresh()
    expect(ai.hasCurrentRenalReport()).toBe(false)
    expect(ai.reviewRenalLesion('m','rejected')).toBe(false)
    expect(ai.selectRenalLesion('m')).toBe(false)
    target.value!.expectedStablePhaseKey = phaseKey
    expect(ai.hasCurrentRenalReport()).toBe(false)
    setCtAiEnabled(true); await ai.refresh()
    expect(ai.renalReviewStatus('m')).toBe('accepted')
  })
  it.each(['workspace_id','data_revision'] as const)('proves the archived %s, not the active job source', async field => {
    const displayed = ref<typeof source>({...source})
    const {ai,api} = renalSetup([lesion], key => key?.[field] === displayed.value[field])
    await ai.refresh(); await ai.start(); await ai.applyReady()
    const changed = {...source,[field]:'changed'}
    api.target.mockResolvedValue({...descriptor,source_key:changed})
    api.start.mockResolvedValue({...ready,id:'new-job',workspace_id:changed.workspace_id,source_key:changed})
    displayed.value = changed
    await ai.refresh(); await ai.start()
    expect(ai.job.value?.id).toBe('new-job')
    expect(ai.archivedRenalRuns.value).toEqual([])
    displayed.value = source
    expect(ai.archivedRenalRuns.value.map(run => run.id)).toEqual(['j'])
  })
  it('keeps only the newest 32 replaced applied jobs, newest first', async () => {
    const {ai,api} = renalSetup([lesion], () => true)
    await ai.refresh()
    for (let i=0; i<34; i++) {
      api.start.mockResolvedValueOnce({...ready,id:String(i),result_summary:{...ready.result_summary!,renal_lesions:[lesion]}})
      await ai.start(); await ai.applyReady(); await ai.refresh()
    }
    expect(ai.archivedRenalRuns.value.map(run => run.id)).toEqual(Array.from({length:32}, (_,i) => String(32-i)))
    expect(ai.exportableRenalRuns.value.map(run => run.id)).toEqual(Array.from({length:33}, (_,i) => String(33-i)))
  })
})

describe('exportable renal runs', () => {
  it('snapshots the current decisions with the receipt time only after Apply confirms', async () => {
    vi.useFakeTimers()
    const other = {...lesion,mask_id:'other'}
    const {ai,api} = renalSetup([lesion,other], () => true)
    await ai.refresh(); await ai.start()
    const late = deferred<Awaited<ReturnType<typeof api.apply>>>()
    api.apply.mockReturnValueOnce(late.promise)
    const applying = ai.applyReady()
    expect(ai.exportableRenalRuns.value).toEqual([])
    vi.setSystemTime(Date.now() + 5000)
    const appliedAt = Date.now()
    late.resolve({id:'tx',source_key:source,mask_ids:['m','other']})
    await applying; await ai.refresh()
    const first = ai.exportableRenalRuns.value[0]
    expect(first).toEqual({id:'j',appliedAt,lesions:[lesion,other],reviews:new Map(),selectedLesion:'m'})
    vi.setSystemTime(appliedAt + 10000)
    ai.selectRenalLesion('other'); ai.reviewRenalLesion('other','accepted')
    const latest = ai.exportableRenalRuns.value[0]
    expect(latest).toEqual({...first,selectedLesion:'other',reviews:new Map([['other','accepted']])})
    expect(first.reviews.size).toBe(0)
    api.start.mockResolvedValue({...ready,id:'next'})
    await ai.start()
    expect(ai.exportableRenalRuns.value).toEqual([latest])
  })
  it('does not export or archive an applied job status without an explicit Apply receipt', async () => {
    const {ai,api} = renalSetup([lesion], () => true)
    api.start.mockResolvedValueOnce({...ready,state:'applied',result_summary:{...ready.result_summary!,renal_lesions:[lesion]}})
    await ai.refresh(); await ai.start(); await ai.refresh()
    expect(ai.exportableRenalRuns.value).toEqual([])
    api.start.mockResolvedValueOnce({...ready,id:'next'})
    await ai.start()
    expect(ai.exportableRenalRuns.value).toEqual([])
  })
  it.each([undefined,'bad','a'.repeat(64)])('requires confirmed frame proof and a valid captured 4D manifest: %s', async key => {
    const proof = ref<boolean | null>(null)
    const {ai,target} = renalSetup([lesion], candidate => candidate?.data_revision === source.data_revision && proof.value)
    Object.assign(target.value!, {fourDSourceSeriesId:'parent',expectedStablePhaseKey:key})
    await ai.refresh(); await ai.start(); await ai.applyReady(); await ai.refresh()
    setCtAiEnabled(false)
    expect(ai.hasCurrentRenalReport()).toBe(true)
    expect(ai.exportableRenalRuns.value).toEqual([])
    proof.value = true
    expect(ai.exportableRenalRuns.value.map(run => run.id)).toEqual(key?.length === 64 ? ['j'] : [])
    target.value!.confirmed = false
    expect(ai.exportableRenalRuns.value).toEqual([])
    target.value!.confirmed = true
    target.value!.expectedStablePhaseKey = 'b'.repeat(64)
    expect(ai.exportableRenalRuns.value).toEqual([])
  })
  it('does not revive an in-flight Apply receipt after a scope round trip', async () => {
    const {ai,api,backendScope} = renalSetup([lesion], () => true)
    await ai.refresh(); await ai.start()
    const late = deferred<Awaited<ReturnType<typeof api.apply>>>()
    api.apply.mockReturnValueOnce(late.promise)
    const applying = ai.applyReady()
    backendScope.value = 'new'; backendScope.value = 'backend-workspace-1'
    late.resolve({id:'tx',source_key:source,mask_ids:['m']})
    expect(await applying).toBeUndefined()
    expect(ai.exportableRenalRuns.value).toEqual([])
  })
})

describe('renal cyst jobs', () => {
  it.each(['revision', 'phase', 'series', 'authority'])('uses presented-frame proof after scrolling and retires a %s mismatch', async mismatch => {
    const proof = ref<boolean | null>(null)
    const matches = vi.fn(() => proof.value)
    const {ai, api, target} = renalSetup([lesion], matches)
    target.value!.displayFrame = 'first'
    await ai.refresh(); await ai.start(); await ai.applyReady(); await ai.refresh()
    setCtAiEnabled(false)
    expect(ai.reviewRenalLesion('m','accepted')).toBe(true)
    api.target.mockClear(); api.capabilities.mockClear()
    target.value!.confirmed = false
    target.value!.displayFrame = 'next'
    expect(ai.hasCurrentRenalReport()).toBe(false)
    target.value!.confirmed = true
    expect(ai.hasCurrentRenalReport()).toBe(false)
    proof.value = true
    expect(ai.hasCurrentRenalReport()).toBe(true)
    expect(matches).toHaveBeenLastCalledWith(source,target.value)
    expect(ai.renalReviewStatus('m')).toBe('accepted')
    if (mismatch === 'revision') proof.value = false
    else if (mismatch === 'authority') api.authority.value++
    else if (mismatch === 'series') target.value!.seriesId = 'other'
    else target.value!.phaseId = 'other'
    expect(ai.hasCurrentRenalReport()).toBe(false)
    proof.value = true; target.value!.seriesId = 'ct'; target.value!.phaseId = '0'
    expect(ai.hasCurrentRenalReport()).toBe(false)
    expect(api.target).not.toHaveBeenCalled(); expect(api.capabilities).not.toHaveBeenCalled()
  })
  it('uses both named cyst outputs without changing ordinary organ preferences', async () => {
    const {ai,api} = renalSetup([])
    ai.selectedOrgans.value = ['liver']
    await ai.refresh(); expect(ai.canStart.value).toBe(true)
    await ai.start()
    expect(api.start).toHaveBeenCalledWith(expect.objectContaining({analysis_kind:'renal_cysts',organs:cystOrgans}))
    expect(ai.selectedOrgans.value).toEqual(['liver'])
    ai.analysisKind.value = 'organs'
    expect(ai.renalLesions.value).toEqual([])
    expect(ai.canApply.value).toBe(false)
    await ai.applyReady(); expect(api.apply).not.toHaveBeenCalled()
    await ai.discard(); expect(api.discard).toHaveBeenCalledWith('j')
    expect(ai.renalLesions.value).toBeNull()
  })
  it('requires backend support for both cyst organs', async () => {
    const {ai,api} = renalSetup([])
    const caps = await api.capabilities()
    api.capabilities.mockResolvedValue({...caps,organs:[cystOrgans[0],'liver']})
    ai.selectedOrgans.value = ['liver']
    await ai.refresh(); await ai.start(); expect(api.start).not.toHaveBeenCalled()
  })
  it.each([{lesions:null},{lesions:[lesion,lesion]},{lesions:[{...lesion,center_lps_mm:[NaN,1,2]}]},
    {lesions:[{...lesion,volume_ml:0}]}])('does not import an unvalidated summary (%#)', async ({lesions}) => {
    const {ai,api} = renalSetup(lesions)
    await ai.refresh(); await ai.start(); await ai.applyReady()
    expect(ai.renalLesions.value).toBeNull()
    expect(api.apply).not.toHaveBeenCalled()
  })
  it('shows findings before apply, but reviews only published masks on their confirmed source', async () => {
    const other = {...lesion,mask_id:'other',side:'right' as const}
    const {ai,api,target} = renalSetup([lesion,other])
    api.apply.mockResolvedValue({id:'tx',source_key:source,mask_ids:['other','m']})
    await ai.refresh(); await ai.start()
    expect(ai.renalLesions.value).toEqual([lesion,other])
    expect(ai.reviewRenalLesion('m','accepted')).toBe(false)
    await ai.applyReady(); await ai.refresh()
    expect(ai.selectedRenalMaskId.value).toBe('m')
    expect(ai.selectRenalLesion('other')).toBe(true)
    expect(ai.reviewRenalLesion('other','rejected')).toBe(true)
    expect(ai.reviewRenalLesion('missing','accepted')).toBe(false)
    expect(ai.renalReviewStatus('m')).toBe('pending')
    target.value!.phaseId = 'other'; await ai.refresh()
    expect(ai.renalLesions.value).toBeNull(); expect(ai.job.value?.result_summary).toBeNull()
    expect(ai.selectedRenalMaskId.value).toBeNull(); expect(ai.renalReviewStatus('other')).toBe('pending')
    target.value!.phaseId = '0'; await ai.refresh()
    expect(ai.selectedRenalMaskId.value).toBe('other'); expect(ai.renalReviewStatus('other')).toBe('rejected')
    api.authority.value++; await ai.refresh()
    expect(ai.renalLesions.value).toBeNull(); expect(ai.reviewRenalLesion('other','accepted')).toBe(false)
  })
  it.each(['mask','source'])('rejects a publication receipt for a different %s', async mismatch => {
    const {ai,api} = renalSetup([lesion], () => true)
    await ai.refresh(); await ai.start()
    api.apply.mockResolvedValue({id:'bad',source_key:mismatch === 'source' ? {...source,data_revision:'other'} : source,
      mask_ids:[mismatch === 'mask' ? 'wrong' : lesion.mask_id]})
    expect(await ai.applyReady()).toBeUndefined(); expect(ai.selectedRenalMaskId.value).toBeNull()
    expect(ai.reviewRenalLesion('m','accepted')).toBe(false)
    expect(ai.exportableRenalRuns.value).toEqual([])
  })
  it('records a completed apply on its original job without handing masks to another phase', async () => {
    const {ai,api,target} = renalSetup([lesion], () => true)
    await ai.refresh(); await ai.start()
    const late = deferred<Awaited<ReturnType<typeof api.apply>>>()
    api.apply.mockReturnValueOnce(late.promise)
    const applying = ai.applyReady()
    target.value!.phaseId = 'other'; await ai.refresh()
    late.resolve({id:'tx',source_key:source,mask_ids:['m']})
    expect(await applying).toBeUndefined()
    expect(ai.job.value?.state).toBe('applied')
    expect(ai.renalLesions.value).toBeNull()
    expect(ai.selectRenalLesion('m')).toBe(false)
    expect(ai.exportableRenalRuns.value).toEqual([])
    target.value!.phaseId = '0'; await ai.refresh()
    expect(ai.exportableRenalRuns.value.map(run => run.id)).toEqual(['j'])
  })
  it('recovers a ready renal job after reconnect only from a fresh protected response', async () => {
    const {ai,api} = renalSetup([lesion])
    await ai.refresh(); await ai.start()
    api.authority.value++
    expect(ai.renalLesions.value).toBeNull()
    const fresh = {...lesion,mask_id:'fresh'}
    const summary = {...ready.result_summary!,renal_lesions:[fresh]}
    api.get.mockResolvedValue({...ready,result_summary:summary})
    await ai.refresh()
    expect(api.get).toHaveBeenCalledWith('j')
    expect(ai.renalLesions.value).toEqual([fresh])
    expect(ai.canApply.value).toBe(true)
  })
  it('never replaces a running renal job with a poll result for another ID', async () => {
    vi.useFakeTimers()
    const {ai,api} = renalSetup([lesion])
    api.start.mockResolvedValue({...ready,state:'running',result_summary:null})
    await ai.refresh(); await ai.start()
    const summary = {...ready.result_summary!,renal_lesions:[lesion]}
    api.get.mockResolvedValue({...ready,id:'unrelated',result_summary:summary})
    await vi.advanceTimersByTimeAsync(1000)
    expect(ai.job.value?.id).toBe('j'); expect(ai.renalLesions.value).toBeNull()
    expect(ai.canApply.value).toBe(false)
  })
  it('ignores an apply completion after revocation and resets decisions for a new job', async () => {
    const {ai,api} = renalSetup([lesion])
    await ai.refresh(); await ai.start(); await ai.applyReady(); await ai.refresh()
    expect(ai.reviewRenalLesion('m','accepted')).toBe(true)
    await ai.start()
    expect(ai.renalReviewStatus('m')).toBe('pending')
    const late = deferred<Awaited<ReturnType<typeof api.apply>>>()
    api.apply.mockReturnValueOnce(late.promise)
    const applying = ai.applyReady(); api.authority.value++
    late.resolve({id:'old',source_key:source,mask_ids:['m']})
    expect(await applying).toBeUndefined(); await ai.refresh()
    expect(ai.renalLesions.value).toBeNull()
    expect(ai.selectRenalLesion('m')).toBe(false)
  })
})

describe('local AI lifecycle', () => {
  it('starts four default organs with authoritative revision, never display dataVersion', async () => {
    const { ai, api } = setup(); await ai.refresh(); await ai.start()
    expect(api.start).toHaveBeenCalledWith({ view_id: 'ax0', series_id: 'ct', phase_id: '0', data_revision: 'authoritative-hash', organs: ['liver', 'spleen', 'kidney_left', 'kidney_right'], device: 'auto', config_generation: 7, submission_epoch: 'epoch-1', submission_id: expect.any(String) })
    expect(ai.canStart.value).toBe(false)
  })
  it('rejects unsupported targets with a reason', async () => {
    const { ai, api } = setup(); api.target.mockResolvedValue({ eligible: false, reason: 'unsupported-modality', source_key: null, collection_revision: null })
    await ai.refresh(); await ai.start(); expect(ai.canStart.value).toBe(false); expect(ai.reason.value).toBe('unsupported-modality'); expect(api.start).not.toHaveBeenCalled()
  })
  it('uses backend phase identity instead of treating a displayed phase index as an API phase ID', async () => {
    const { ai, api } = setup()
    api.target.mockResolvedValue({ ...descriptor, source_key: { ...source, phase_id: 'ct' } })
    await ai.refresh(); await ai.start()
    expect(api.start).toHaveBeenCalledWith(expect.objectContaining({ phase_id: 'ct' }))
  })
  it('ignores out-of-order target preparation', async () => {
    const { ai, api, target } = setup(); const slow = deferred<LocalAiTargetResponse>()
    api.target.mockReturnValueOnce(slow.promise)
    const old = ai.refresh(); await nextTick(); await Promise.resolve()
    target.value = { ...target.value!, viewId: 'ax1', seriesId: 'ct1', phaseId: '1' }; await nextTick()
    await ai.refresh(); slow.resolve(descriptor); await old
    expect(ai.canStart.value).toBe(false)
  })
  it('holds ready results across phase changes and active edits, using original apply revisions', async () => {
    vi.useFakeTimers(); const { ai, target, api } = setup(); await ai.refresh(); await ai.start(); await vi.advanceTimersByTimeAsync(1000)
    expect(ai.job.value?.state).toBe('ready')
    target.value = { ...target.value!, phaseId: '1', viewId: 'ax1' }; await nextTick(); await ai.applyReady()
    expect(api.apply).not.toHaveBeenCalled(); expect(ai.job.value?.state).toBe('ready')
    target.value = { ...target.value!, phaseId: '0', viewId: 'ax0', editing: true }; await nextTick(); await ai.refresh(); await ai.applyReady(); expect(api.apply).not.toHaveBeenCalled()
    target.value.editing = false; await nextTick(); await ai.applyReady()
    expect(api.apply).toHaveBeenCalledWith('j', expect.objectContaining({ view_id: 'ax0', expected_source_revision: 'authoritative-hash', expected_collection_revision: 2, idempotency_key: expect.any(String) }))
  })
  it('retains the exact apply command for ambiguous retry, even after refresh', async () => {
    vi.useFakeTimers(); const { ai, api } = setup(); await ai.refresh(); await ai.start(); await vi.advanceTimersByTimeAsync(1000)
    api.apply.mockRejectedValueOnce(new Error('local_ai_request_failed'))
    await ai.applyReady(); const first = api.apply.mock.calls[0]
    api.target.mockResolvedValue({ ...descriptor, collection_revision: 3 }); await ai.refresh(); await ai.applyReady()
    expect(api.apply.mock.calls[1]).toEqual(first)
  })
  it.each(['local_ai_request_failed', 'local_ai_unavailable'])('reconciles %s Apply after cached expiry using only the exact command', async failure => {
    vi.useFakeTimers(); const { ai, api } = setup()
    api.start.mockResolvedValue({ ...ready, expires_at: Date.now() / 1000 + 2 })
    await ai.refresh(); await ai.start()
    api.apply.mockRejectedValueOnce(new Error(failure))
    await ai.applyReady(); const command = { ...api.apply.mock.calls[0][1] }
    await vi.advanceTimersByTimeAsync(3000)
    api.target.mockResolvedValue({ ...descriptor, collection_revision: 9 }); await ai.refresh()
    expect(ai.canApply.value).toBe(true); expect(ai.reason.value).not.toBe('result-expired')
    expect(api.apply).toHaveBeenCalledTimes(1); expect(api.get).not.toHaveBeenCalled()
    expect(await ai.applyReady()).toEqual({ id: 'tx', source_key: source, mask_ids: ['m'] })
    expect(api.apply.mock.calls[1]).toEqual(['j', command]); expect(ai.job.value?.state).toBe('applied')
  })
  it.each(['result-expired', 'job-not-ready'])('stops expiry reconciliation after a definitive %s rejection', async rejection => {
    vi.useFakeTimers(); const { ai, api } = setup()
    api.start.mockResolvedValue({ ...ready, expires_at: Date.now() / 1000 + 2 })
    await ai.refresh(); await ai.start()
    api.apply.mockRejectedValueOnce(new Error('local_ai_request_failed')).mockRejectedValueOnce(new Error(rejection))
    await ai.applyReady(); await vi.advanceTimersByTimeAsync(3000); await ai.refresh()
    await ai.applyReady()
    expect(api.apply).toHaveBeenCalledTimes(2)
    expect(ai.reason.value).toBe(rejection); expect(ai.canApply.value).toBe(false)
    await ai.refresh(); await ai.applyReady(); expect(api.apply).toHaveBeenCalledTimes(2)
  })
  it('does not create a fresh command after a definitive collection rejection and expiry', async () => {
    vi.useFakeTimers(); const { ai, api } = setup()
    api.start.mockResolvedValue({ ...ready, expires_at: Date.now() / 1000 + 2 })
    await ai.refresh(); await ai.start()
    api.apply.mockRejectedValueOnce(new Error('collection-revision-conflict'))
    await ai.applyReady(); await vi.advanceTimersByTimeAsync(3000); await ai.refresh(); await ai.applyReady()
    expect(ai.canApply.value).toBe(false); expect(api.apply).toHaveBeenCalledTimes(1)
  })
  it.each(['phase', 'source', 'scope', 'editing', 'dispose'] as const)('retains the %s guard for expired uncertain Apply', async change => {
    vi.useFakeTimers(); const { ai, api, target, scope } = setup()
    api.start.mockResolvedValue({ ...ready, expires_at: Date.now() / 1000 + 2 })
    await ai.refresh(); await ai.start()
    api.apply.mockRejectedValueOnce(new Error('local_ai_request_failed')); await ai.applyReady()
    await vi.advanceTimersByTimeAsync(3000)
    if (change === 'phase') target.value = { ...target.value!, phaseId: '1' }
    else if (change === 'source') api.target.mockResolvedValue({ ...descriptor, source_key: { ...source, data_revision: 'other' } })
    else if (change === 'scope') { api.scope.mockReturnValue('other'); api.authority.value++ }
    else if (change === 'editing') target.value = { ...target.value!, editing: true }
    else scope.stop()
    await ai.refresh(); await ai.applyReady()
    expect(ai.canApply.value).toBe(false); expect(api.apply).toHaveBeenCalledTimes(1)
  })
  it('reconciles the exact expired Apply after authority invalidates its in-flight reply', async () => {
    vi.useFakeTimers(); const { ai, api } = setup()
    api.start.mockResolvedValue({ ...ready, expires_at: Date.now() / 1000 + 2 })
    await ai.refresh(); await ai.start()
    const slow = deferred<{ id: string; source_key: typeof source; mask_ids: string[] }>()
    api.apply.mockReturnValueOnce(slow.promise)
    const pending = ai.applyReady(); const command = { ...api.apply.mock.calls[0][1] }
    api.authority.value++; await vi.advanceTimersByTimeAsync(3000)
    slow.resolve({ id: 'tx', source_key: source, mask_ids: ['m'] }); expect(await pending).toBeUndefined()
    await ai.refresh(); expect(ai.canApply.value).toBe(true)
    await ai.applyReady(); expect(api.apply.mock.calls[1]).toEqual(['j', command])
  })
  it('refreshes a definitively rejected collection and creates a new command only on explicit retry', async () => {
    vi.useFakeTimers(); const { ai, api } = setup(); await ai.refresh(); await ai.start(); await vi.advanceTimersByTimeAsync(1000)
    api.target.mockResolvedValue({ ...descriptor, collection_revision: 3 })
    api.apply.mockRejectedValueOnce(new Error('collection-revision-conflict'))
    await ai.applyReady()
    expect(ai.descriptor.value?.collection_revision).toBe(3)
    expect(ai.error.value).toBe('collection-revision-conflict')
    expect(ai.canApply.value).toBe(true)
    await vi.advanceTimersByTimeAsync(5000)
    expect(api.apply).toHaveBeenCalledTimes(1)
    const first = api.apply.mock.calls[0][1]
    await ai.applyReady()
    expect(api.apply.mock.calls[1][1]).toEqual({ ...first, expected_collection_revision: 3, idempotency_key: expect.any(String) })
    expect(api.apply.mock.calls[1][1].idempotency_key).not.toBe(first.idempotency_key)
    expect(ai.job.value?.state).toBe('applied')
  })
  it('defers reopen preparation until ready instead of making busy preflight requests', async () => {
    vi.useFakeTimers(); const { ai, api } = setup(); await ai.refresh(); await ai.start()
    api.get.mockResolvedValueOnce({ ...ready, state: 'running' })
    await ai.refresh(); await ai.refresh(); await vi.advanceTimersByTimeAsync(1000)
    expect(api.target).toHaveBeenCalledTimes(1)
    expect(api.capabilities).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1000)
    expect(ai.job.value?.state).toBe('ready'); expect(ai.canApply.value).toBe(true)
    expect(api.target).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(5000)
    expect(api.target).toHaveBeenCalledTimes(2); expect(api.get).toHaveBeenCalledTimes(2)
  })
  it('restores preflight once after a lost poll reply recovers to ready', async () => {
    vi.useFakeTimers(); const { ai, api } = setup(); await ai.refresh(); await ai.start()
    api.get.mockRejectedValueOnce(new Error('local_ai_request_failed'))
    await vi.advanceTimersByTimeAsync(1000)
    expect(ai.descriptor.value).toBeNull()
    expect(api.target).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1000)
    expect(ai.job.value?.state).toBe('ready'); expect(ai.canApply.value).toBe(true)
    expect(ai.error.value).toBeNull()
    await vi.advanceTimersByTimeAsync(5000)
    expect(api.target).toHaveBeenCalledTimes(2)
  })
  it('does not loop when automatic ready preparation fails', async () => {
    vi.useFakeTimers(); const { ai, api } = setup(); await ai.refresh(); await ai.start()
    api.get.mockRejectedValueOnce(new Error('local_ai_request_failed'))
    api.target.mockRejectedValueOnce(new Error('local_ai_busy'))
    await vi.advanceTimersByTimeAsync(2000)
    expect(ai.reason.value).toBe('local_ai_busy'); expect(ai.canApply.value).toBe(false)
    await vi.advanceTimersByTimeAsync(10000)
    expect(api.target).toHaveBeenCalledTimes(2); expect(api.get).toHaveBeenCalledTimes(2)
  })
  it.each(['target', 'authority', 'dispose'] as const)('ignores late ready recovery preflight after %s changes', async change => {
    vi.useFakeTimers(); const { ai, api, target, scope } = setup(); await ai.refresh(); await ai.start()
    await ai.refresh()
    const slow = deferred<LocalAiTargetResponse>(); api.target.mockReturnValueOnce(slow.promise)
    await vi.advanceTimersByTimeAsync(1000)
    expect(ai.preparing.value).toBe(true)
    if (change === 'target') target.value = { ...target.value!, seriesId: 'other', viewId: 'other', phaseId: '1' }
    else if (change === 'authority') { api.scope.mockReturnValue('other'); api.authority.value++ }
    else scope.stop()
    slow.resolve(descriptor); await nextTick(); await Promise.resolve()
    expect(ai.canApply.value).toBe(false)
    await ai.applyReady(); expect(api.apply).not.toHaveBeenCalled()
  })
  it('keeps conflict retry blocked after failed preparation and refreshes on a later explicit preparation', async () => {
    vi.useFakeTimers(); const { ai, api } = setup(); await ai.refresh(); await ai.start(); await vi.advanceTimersByTimeAsync(1000)
    api.apply.mockRejectedValueOnce(new Error('collection-revision-conflict'))
    api.target.mockRejectedValueOnce(new Error('local_ai_request_failed'))
    await ai.applyReady(); await ai.applyReady()
    expect(ai.canApply.value).toBe(false); expect(api.apply).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(10000); expect(api.target).toHaveBeenCalledTimes(2)
    api.target.mockResolvedValue({ ...descriptor, collection_revision: 4 }); await ai.refresh()
    expect(ai.canApply.value).toBe(true); expect(api.apply).toHaveBeenCalledTimes(1)
    await ai.applyReady()
    expect(api.apply.mock.calls[1][1].expected_collection_revision).toBe(4)
  })
  it('does not rebase a rejected result onto a changed source revision', async () => {
    vi.useFakeTimers(); const { ai, api } = setup(); await ai.refresh(); await ai.start(); await vi.advanceTimersByTimeAsync(1000)
    api.apply.mockRejectedValueOnce(new Error('collection-revision-conflict'))
    api.target.mockResolvedValue({ ...descriptor, source_key: { ...source, data_revision: 'replacement' }, collection_revision: 4 })
    await ai.applyReady(); await ai.applyReady()
    expect(ai.canApply.value).toBe(false); expect(api.apply).toHaveBeenCalledTimes(1)
  })
  it('clears stale authority errors when preparing a definitively rejected import after reconnect', async () => {
    vi.useFakeTimers(); const { ai, api } = setup(); await ai.refresh(); await ai.start(); await vi.advanceTimersByTimeAsync(1000)
    api.apply.mockRejectedValueOnce(new Error('collection-revision-conflict'))
    await ai.applyReady(); api.authority.value++
    api.target.mockResolvedValue({ ...descriptor, collection_revision: 4 }); await ai.refresh()
    expect(ai.reason.value).toBe('collection-revision-conflict')
    expect(ai.canApply.value).toBe(true); expect(api.apply).toHaveBeenCalledTimes(1)
  })
  it('keeps the exact uncertain command after reconnect and a change of view on the same source', async () => {
    vi.useFakeTimers(); const { ai, api, target } = setup(); await ai.refresh(); await ai.start(); await vi.advanceTimersByTimeAsync(1000)
    api.apply.mockRejectedValueOnce(new Error('local_ai_request_failed'))
    await ai.applyReady(); const first = { ...api.apply.mock.calls[0][1] }
    api.authority.value++; target.value = { ...target.value!, viewId: 'ax1' }
    api.target.mockResolvedValue({ ...descriptor, collection_revision: 9 }); await ai.refresh()
    await ai.applyReady()
    expect(api.apply.mock.calls[1][1]).toEqual(first)
    expect(ai.job.value?.state).toBe('applied')
  })
  it('busy and stale failures revoke start readiness until explicit successful refresh', async () => {
    const { ai, api } = setup(); await ai.refresh(); api.start.mockRejectedValueOnce(new Error('local_ai_busy')); await ai.start()
    expect(ai.canStart.value).toBe(false); expect(ai.reason.value).toBe('local_ai_busy')
    await ai.refresh(); expect(ai.canStart.value).toBe(true)
    api.capabilities.mockRejectedValueOnce(new Error('/private/secret')); await ai.refresh()
    expect(ai.canStart.value).toBe(false); expect(ai.reason.value).not.toContain('/private')
  })
  it('keeps cancellation pending until backend terminal confirmation, then stops polling', async () => {
    vi.useFakeTimers(); const { ai, api } = setup(); await ai.refresh(); await ai.start(); await ai.cancel()
    expect(ai.job.value?.state).toBe('running'); expect(ai.cancelPending.value).toBe(true)
    api.get.mockResolvedValue({ ...ready, state: 'cancelled' }); await vi.advanceTimersByTimeAsync(1000)
    expect(ai.cancelPending.value).toBe(false); const count = api.get.mock.calls.length
    await vi.advanceTimersByTimeAsync(10000); expect(api.get).toHaveBeenCalledTimes(count)
  })
  it('polls jobs despite unavailable target and exposes cancel/discard after errors', async () => {
    vi.useFakeTimers(); const { ai, api, target } = setup(); await ai.refresh(); await ai.start()
    target.value = null; api.get.mockRejectedValueOnce(new Error('local_ai_request_failed')); await vi.advanceTimersByTimeAsync(1000)
    expect(ai.job.value?.id).toBe('j'); await ai.discard(); expect(ai.job.value?.state).toBe('discarded')
  })
  it('stops polling and ignores late responses when the owning workspace is disposed', async () => {
    vi.useFakeTimers(); const { ai, api, scope } = setup(); await ai.refresh(); await ai.start()
    const slow = deferred<LocalAiJobResponse>(); api.get.mockReturnValueOnce(slow.promise)
    await vi.advanceTimersByTimeAsync(1000); scope.stop(); slow.resolve(ready); await Promise.resolve()
    await vi.advanceTimersByTimeAsync(10000); expect(api.get).toHaveBeenCalledTimes(1); expect(ai.job.value?.state).toBe('running')
  })
  it('revokes cached readiness immediately when another environment probe starts', async () => {
    const { ai, api } = setup(); await ai.refresh(); expect(ai.canStart.value).toBe(true)
    api.readiness.value++; expect(ai.canStart.value).toBe(false)
  })
  it('resumes retained running-job polling after session reconnect and preparation', async () => {
    vi.useFakeTimers(); const { ai, api } = setup(); await ai.refresh(); await ai.start()
    api.authority.value++; await vi.advanceTimersByTimeAsync(2000); expect(api.get).not.toHaveBeenCalled()
    await ai.refresh(); await vi.advanceTimersByTimeAsync(1000); expect(ai.job.value?.state).toBe('ready')
  })
  it('never submits a retained job into a replacement backend/workspace scope', async () => {
    vi.useFakeTimers(); const { ai, api } = setup(); await ai.refresh(); await ai.start()
    api.scope.mockReturnValue('backend-workspace-2'); api.authority.value++
    await ai.refresh(); await ai.cancel(); await ai.discard(); await vi.advanceTimersByTimeAsync(2000)
    expect(api.cancel).not.toHaveBeenCalled(); expect(api.discard).not.toHaveBeenCalled(); expect(api.get).not.toHaveBeenCalled()
  })
  it.each(['clear', 'pending', 'quarantined'] as const)('uses authoritative live cleanup state %s, not historical error', async cleanup_state => {
    const { ai, api } = setup()
    const failed: LocalAiJobResponse = { ...ready, state: 'failed', stage: 'failed', error: 'cleanup-failed', cleanup_state: 'pending' }
    api.start.mockResolvedValue(failed)
    await ai.refresh(); await ai.start(); await ai.refresh(); expect(ai.canStart.value).toBe(false)
    api.discard.mockResolvedValue({ ...failed, cleanup_state })
    await ai.discard(); await ai.refresh()
    expect(ai.job.value?.state).toBe('failed'); expect(ai.job.value?.error).toBe('cleanup-failed')
    expect(ai.canStart.value).toBe(cleanup_state === 'clear')
  })
  it('expires ready Apply without polling a terminal result', async () => {
    vi.useFakeTimers(); const { ai, api } = setup()
    api.get.mockResolvedValue({ ...ready, expires_at: Date.now() / 1000 + 3 })
    await ai.refresh(); await ai.start(); await vi.advanceTimersByTimeAsync(1000); expect(ai.canApply.value).toBe(true)
    await vi.advanceTimersByTimeAsync(3000); expect(ai.canApply.value).toBe(false); expect(ai.reason.value).toBe('result-expired')
    expect(api.get).toHaveBeenCalledTimes(1)
  })
  it('fails closed after an uncertain Start response, including explicit preparation retry', async () => {
    const { ai, api } = setup(); await ai.refresh()
    api.start.mockRejectedValueOnce(new Error('local_ai_request_failed')); await ai.start(); await ai.refresh(); await ai.start()
    expect(ai.canStart.value).toBe(false); expect(ai.reason.value).toBe('start-uncertain'); expect(api.start).toHaveBeenCalledTimes(1)
  })
  it('latches uncertain admission when authority changes while Start is awaiting its response', async () => {
    const { ai, api } = setup(); await ai.refresh(); const slow = deferred<LocalAiJobResponse>()
    api.start.mockReturnValueOnce(slow.promise); const pending = ai.start(); api.authority.value++
    slow.resolve(ready); await pending; await ai.refresh()
    expect(ai.canStart.value).toBe(false); expect(ai.reason.value).toBe('start-uncertain')
  })
  it('explicitly reconciles uncertain Start with the identical command after reconnect and changed selection', async () => {
    const { ai, api } = setup(); await ai.refresh()
    api.start.mockRejectedValueOnce(new Error('local_ai_request_failed')); await ai.start()
    const command = api.start.mock.calls[0]
    api.authority.value++; ai.selectedOrgans.value = ['liver']; await ai.refresh()
    api.start.mockResolvedValue(ready)
    await ai.recoverStart()
    expect(api.start.mock.calls[1]).toEqual(command)
    expect(ai.job.value?.id).toBe('j'); expect(ai.canApply.value).toBe(true)
  })
  it('never reconciles into another workspace/backend or accepts late recovery after disposal', async () => {
    const { ai, api, scope } = setup(); await ai.refresh()
    api.start.mockRejectedValueOnce(new Error('local_ai_request_failed')); await ai.start()
    api.scope.mockReturnValue('other'); await ai.recoverStart(); expect(api.start).toHaveBeenCalledTimes(1)
    api.scope.mockReturnValue('backend-workspace-1')
    const slow = deferred<LocalAiJobResponse>(); api.start.mockReturnValueOnce(slow.promise)
    const pending = ai.recoverStart(); scope.stop(); slow.resolve(ready); await pending
    expect(ai.job.value).toBeNull()
  })
  it('prepares the current target and advanced collection after confirmed Apply', async () => {
    vi.useFakeTimers(); const { ai, api } = setup(); await ai.refresh(); await ai.start(); await vi.advanceTimersByTimeAsync(1000)
    api.target.mockResolvedValue({ ...descriptor, collection_revision: 3 })
    await ai.applyReady()
    await nextTick(); await Promise.resolve()
    expect(ai.job.value?.state).toBe('applied'); expect(ai.descriptor.value?.collection_revision).toBe(3)
    expect(ai.reason.value).toBeNull(); expect(ai.canStart.value).toBe(true)
  })
  it('orders post-Apply preparation against a new confirmed target and disposal', async () => {
    vi.useFakeTimers(); const { ai, api, target, scope } = setup(); await ai.refresh(); await ai.start(); await vi.advanceTimersByTimeAsync(1000)
    const slow = deferred<LocalAiTargetResponse>(); api.target.mockReturnValueOnce(slow.promise)
    const pending = ai.applyReady(); await nextTick(); await Promise.resolve()
    target.value = { ...target.value!, viewId: 'ax1', seriesId: 'ct1', phaseId: '1' }
    const next = { ...descriptor, source_key: { ...source, series_id: 'ct1', phase_id: '1' }, collection_revision: 9 }
    api.target.mockResolvedValue(next); await ai.refresh()
    expect(ai.descriptor.value).toEqual(next)
    scope.stop(); slow.resolve(descriptor)
    expect(await pending).toEqual({ id: 'tx', source_key: source, mask_ids: ['m'] })
    expect(ai.descriptor.value).toEqual(next)
  })
  it('does not let an old Start completion clear a newer in-flight admission guard', async () => {
    const { ai, api } = setup(); await ai.refresh()
    const old = deferred<LocalAiJobResponse>(); api.start.mockReturnValueOnce(old.promise)
    const first = ai.start(); api.authority.value++
    api.start.mockResolvedValue({ ...ready, state: 'cancelled' }); await ai.recoverStart(); await ai.refresh()
    const current = deferred<LocalAiJobResponse>(); api.start.mockReturnValueOnce(current.promise)
    const second = ai.start()
    old.resolve(ready); await first
    api.authority.value++; current.resolve(ready); await second; await ai.refresh()
    expect(ai.reason.value).toBe('start-uncertain'); expect(ai.canRecoverStart.value).toBe(true)
  })
  it('does not reinterpret a ready result as another display phase even if preflight repeats a source', async () => {
    vi.useFakeTimers(); const { ai, target } = setup(); await ai.refresh(); await ai.start(); await vi.advanceTimersByTimeAsync(1000)
    target.value = { ...target.value!, phaseId: '1', viewId: 'ax1' }; await ai.refresh()
    expect(ai.canApply.value).toBe(false); expect(ai.job.value?.state).toBe('ready')
  })
})
