import { effectScope, nextTick, ref } from 'vue'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useLocalAi, type LocalAiTarget } from './useLocalAi'
import type { LocalAiApi } from '../../services/localAi'
import type { LocalAiApplyRequest, LocalAiJobResponse, LocalAiTargetResponse } from '@shared/generated/backendApi'

const source = { workspace_id: 'w', series_id: 'ct', phase_id: '0', data_revision: 'authoritative-hash' }
const descriptor: LocalAiTargetResponse = { eligible: true, reason: null, source_key: source, collection_revision: 2, submission_epoch: 'epoch-1' }
const ready: LocalAiJobResponse = { id: 'j', workspace_id: 'w', source_key: source, state: 'ready', stage: 'ready', error: null, result_summary: { organs: ['liver'], empty_organs: [] }, expires_at: 9999999999, cleanup_state: 'clear' }
function deferred<T>() { let resolve!: (v: T) => void; const promise = new Promise<T>(r => { resolve = r }); return { promise, resolve } }
const scopes: ReturnType<typeof effectScope>[] = []
function setup() {
  const target = ref<LocalAiTarget | null>({ viewId: 'ax0', seriesId: 'ct', phaseId: '0', confirmed: true, editing: false })
  const api = {
    authority: ref(1), readiness: ref(1), scope: vi.fn(() => 'backend-workspace-1'),
    capabilities: vi.fn(async () => ({ config_generation: 7, engine_version: '2.18', devices: ['mps'], organs: ['liver', 'spleen', 'kidney_left', 'kidney_right'], model_ready: true, reason: null })),
    target: vi.fn(async () => descriptor), start: vi.fn(async (): Promise<LocalAiJobResponse> => ({ ...ready, state: 'running' })),
    get: vi.fn(async () => ready), cancel: vi.fn(async () => ({ ...ready, state: 'running' as const })),
    discard: vi.fn(async (): Promise<LocalAiJobResponse> => ({ ...ready, state: 'discarded' })),
    apply: vi.fn(async (_id: string, _command: LocalAiApplyRequest) => ({ id: 'tx', source_key: source, mask_ids: ['m'] }))
  } satisfies LocalAiApi
  const scope = effectScope(); scopes.push(scope)
  const ai = scope.run(() => useLocalAi({ target, api }))!
  return { target, api, ai, scope }
}
afterEach(() => { scopes.splice(0).forEach(s => s.stop()); vi.useRealTimers() })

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
