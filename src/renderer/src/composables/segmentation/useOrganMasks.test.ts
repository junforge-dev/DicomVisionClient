import { effectScope, ref } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setCtAiEnabled } from '../ui/ctAiPreference'
import { ORGAN_MASKS, useOrganMasks } from './useOrganMasks'
import NoduleReviewPanel from '../../components/workspace/segmentation/NoduleReviewPanel.vue'
import type { OrganMaskApi } from '../../services/localAi'

export const source = { workspace_id: 'w', series_id: 's', phase_id: null, data_revision: 'r' }
const noduleReport: Awaited<ReturnType<OrganMaskApi['nodules']>> = {run_id:'test',source_key:source,source_fingerprint:'test',model:'lung_nodule_ct_detection',
        bundle_revision:'revision',bundle_version:'0.6.10',config_sha256:'config',checkpoint_sha256:'weights',
        coordinate_system:'LPS',units:'mm',score_threshold:.02,nms_threshold:.22,sliding_window_overlap:.25,
        device:'cpu',infer_patch_size_voxels:[16,16,8],sliding_window:false,torch_version:'test',monai_version:'test',candidates:[]}
export const mask = { id: 'm', organ_code: 'liver', label: 'Liver', color: '#ff0000', visible: true, revision: 1, provenance: {} }
export const plane = { viewId: 'ax', seriesId: 's', reference: { confirmationId: 'c', frameId: 'f', sampleId: 'p', geometryRevision: 1, maskEpoch: 1 } }
export const descriptor = { source_key: source, collection_revision: 1, mask_epoch: 1, masks: [mask], confirmation_id: 'c', frame_id: 'f', sample_id: 'p', geometry_revision: 1 }
export const sample = { ...descriptor, width: 2, height: 2, thickness_mm: 1, pixel_to_lps: [], layers: [{ mask_id: 'm', mask_revision: 1, dtype: 'uint8' as const, encoding: 'base64' as const, data_base64: 'AQAAAA==' }] }
const styleReceipt = { id: 'edit', source_key: source, collection_revision: 2, mask_epoch: 2, mask_ids: ['m'], masks: [{ ...mask, label: 'Renamed', revision: 2 }] }
function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: Error) => void
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}
export function fixture() {
  const api: OrganMaskApi = { authority: ref(1), scope: () => 'scope', descriptor: vi.fn(async () => descriptor), list: vi.fn(async () => descriptor), radiomics: vi.fn(), nodules: vi.fn(),
    candidateMask: vi.fn(), stroke: vi.fn(), moveHistory: vi.fn(), sample: vi.fn(async () => sample), style: vi.fn(async () => ({ id: 'edit', source_key: source, collection_revision: 2, mask_epoch: 2, mask_ids: ['m'], masks: [{ ...mask, label: 'Renamed', revision: 2 }] })) }
  const target = ref({ viewId: 'ax', seriesId: 's', phaseId: null as string | null, confirmed: true, editing: false,
    displayFrame:plane.reference.frameId as string | undefined })
  const scope = effectScope()
  const navigate = vi.fn(async () => true)
  const state = scope.run(() => useOrganMasks(target, api, navigate))!
  return { state, api, target, navigate, stop: () => scope.stop() }
}

describe('shared organ state', () => {
  it('revokes empty-history and mask handles after re-registering the same source', async () => {
    const { state, api, target, stop } = fixture()
    try {
      vi.mocked(api.descriptor).mockResolvedValue({ ...descriptor, can_undo: true })
      state.present(plane)
      await state.idle()
      expect(state.canUndo.value).toBe(true)
      vi.mocked(api.descriptor).mockResolvedValue({ ...descriptor, collection_revision: 2, masks: [], can_undo: false })
      Object.assign(target.value, { registration: 1 })
      expect(state.masks.value).toEqual([])
      expect(state.canUndo.value).toBe(false)
      await state.idle()
      expect(api.descriptor).toHaveBeenCalledTimes(2)
    } finally { stop() }
  })
  beforeEach(() => setCtAiEnabled(true))
  afterEach(() => setCtAiEnabled(false))
  async function candidateFixture(depth = 0) {
    const f = fixture()
    const candidate = { edit_ref:'signed', score:1, box_lps_mm:[], corners_lps_mm:[], center_lps_mm:[1,1,depth] }
    vi.mocked(f.api.nodules).mockResolvedValue({...noduleReport, candidates:[candidate, candidate]})
    vi.mocked(f.api.candidateMask).mockResolvedValue({source_key:source, mask_id:'m', collection_revision:1})
    vi.mocked(f.api.descriptor).mockImplementation(async (_, r) => ({...descriptor,
      confirmation_id:r.confirmationId, frame_id:r.frameId, sample_id:r.sampleId, geometry_revision:r.geometryRevision}))
    vi.mocked(f.api.sample).mockImplementation(async r => ({...sample, frame_id:r.frame_id,
      sample_id:r.frame_id === 'f' ? 'p' : r.frame_id, geometry_revision:r.expected_geometry_revision,
      pixel_to_lps:[[1,0,0,0],[0,1,0,0],[0,0,1,r.frame_id === 'f' ? 0 : depth],[0,0,0,1]]}))
    f.state.present(plane); await f.state.idle(); await f.state.detectNodules()
    return f
  }
  it('does not reserve the last sampled overlay after the displayed frame has changed', async () => {
    const {state,target,stop} = fixture()
    try {
      state.present(plane); await state.idle()
      target.value.displayFrame = undefined
      expect(state.batchSource()).toBeNull()
      target.value.displayFrame = 'newer-frame'
      expect(state.batchSource()).toBeNull()
      expect(state.reserveBatch()).toBeNull()
      target.value.displayFrame = plane.reference.frameId
      expect(state.batchSource()).toEqual(source)
    } finally {stop()}
  })
  it('runs only a reserved nodule task on its confirmed batch source and ignores its cancelled result', async () => {
    const {state,api,stop} = fixture()
    try {
      expect(state.batchSource()).toBeNull()
      expect(state.reserveBatch()).toBeNull()
      state.present(plane); await state.idle()
      expect(state.batchSource()).toEqual(source)
      const release = state.reserveBatch()!
      expect(state.reserveBatch()).toBeNull()
      await state.detectNodules()
      const ctrl = new AbortController()
      await expect(state.runNoduleBatchTask({...source,data_revision:'other'},ctrl.signal)).rejects.toThrow('source-not-current')
      expect(api.nodules).not.toHaveBeenCalled()
      const result = deferred<typeof noduleReport>()
      vi.mocked(api.nodules).mockReturnValueOnce(result.promise)
      const task = state.runNoduleBatchTask(source,ctrl.signal)
      ctrl.abort()
      expect(vi.mocked(api.nodules).mock.calls[0][1]?.aborted).toBe(true)
      result.resolve(noduleReport)
      await expect(task).rejects.toThrow()
      expect(state.detectionRuns.value).toEqual([])
      release()
      const secondRelease = state.reserveBatch()!
      release()
      expect(state.batchBusy.value).toBe(true)
      vi.mocked(api.nodules).mockResolvedValueOnce(noduleReport)
      expect(await state.runNoduleBatchTask(source,new AbortController().signal)).toBe(noduleReport.run_id)
      expect(state.detectionRuns.value).toEqual(['test'])
      secondRelease()
      expect(state.batchBusy.value).toBe(false)
    } finally {stop()}
  })
  it('steps or selects a candidate using its unrounded LPS center, without navigating on mount', async () => {
    const {state,api,navigate,target,stop} = fixture()
    const centers = [[0,1,-2],[4.56789,-3.14,6.7003],[9,8,7]]
    vi.mocked(api.nodules).mockResolvedValue({...noduleReport,candidates:centers.map(center_lps_mm =>
      ({center_lps_mm,box_lps_mm:[],corners_lps_mm:[],score:.75}))})
    state.present(plane); await state.idle(); await state.detectNodules()
    setCtAiEnabled(false)
    const panel = mount(NoduleReviewPanel,{global:{provide:{[ORGAN_MASKS as symbol]:state}}})
    const get = (id:string) => panel.get('[data-testid=nodule-'+id+']')
    try {
      expect(get('summary').text()).toContain(noduleReport.bundle_version)
      expect(get('summary').text()).toContain('CPU')
      expect(get('previous').attributes('disabled')).toBeDefined()
      expect(navigate).not.toHaveBeenCalled()
      const pending = deferred<boolean>(); navigate.mockReturnValueOnce(pending.promise)
      await get('next').trigger('click')
      expect(get('center').text()).toContain('4.6, -3.1, 6.7')
      expect(navigate).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
        coordinateSpace:'patient-lps',patientPoint:centers[1],confirmationId:'c',expectedMprSamplingRevision:1}))
      expect(get('candidates').attributes('disabled')).toBeDefined()
      pending.resolve(true); await flushPromises()
      await get('review').setValue('accepted')
      await get('candidates').setValue(2)
      expect(navigate).toHaveBeenLastCalledWith(expect.objectContaining({patientPoint:centers[2]}))
      expect(get('next').attributes('disabled')).toBeDefined()
      expect(state.candidateReview.value).toBe('pending')
      await get('previous').trigger('click'); await flushPromises()
      expect(state.candidateReview.value).toBe('accepted')
      target.value.displayFrame = 'still-loading'; await flushPromises()
      expect(get('locate').attributes('disabled')).toBeDefined()
      expect(get('previous').attributes('disabled')).toBeDefined()
      expect(get('candidates').attributes('disabled')).toBeDefined()
      expect(api.nodules).toHaveBeenCalledOnce()
      expect(navigate).toHaveBeenCalledTimes(3)
    } finally { panel.unmount(); stop() }
  })
  it('keeps each run receipt time when reselecting a previous source', async () => {
    const {api,state,target,stop} = fixture()
    const first = new Date(2025,10,18,12).getTime(), second = new Date(2026,10,25,12).getTime()
    const clock = vi.spyOn(Date, 'now').mockReturnValue(first)
    try {
      state.present(plane); await state.idle()
      vi.mocked(api.nodules).mockResolvedValueOnce({...noduleReport,run_id:'aaaaaaaa-old'})
      await state.detectNodules()
      target.value = {...target.value,seriesId:'another'}
      clock.mockReturnValue(second)
      target.value = {...target.value,seriesId:'s'}
      state.present(plane); await state.idle()
      vi.mocked(api.nodules).mockResolvedValueOnce({...noduleReport,run_id:'bbbbbbbb-new'})
      await state.detectNodules()
      const panel = mount(NoduleReviewPanel,{global:{provide:{[ORGAN_MASKS as symbol]:state}}})
      try {
        const labels = panel.findAll('[data-testid=nodule-run] option').map(o=>o.text())
        expect(labels).toEqual([expect.stringMatching(/2025.*aaaaaaaa/),expect.stringMatching(/2026.*bbbbbbbb/)])
      } finally {panel.unmount()}
    } finally {clock.mockRestore(); stop()}
  })
  it('requires the displayed phase manifest and sampled group to agree, even for the same registered CT member', async () => {
    const {state,api,target,stop}=fixture()
    const key='b'.repeat(64), other='c'.repeat(64)
    try {
      Object.assign(target.value,{phaseId:'0',fourDSourceSeriesId:'parent-A',expectedStablePhaseKey:key})
      vi.mocked(api.sample).mockResolvedValue({...sample,source_fingerprint:'a'.repeat(64),stable_phase_key:key})
      state.present(plane); await state.idle()
      expect(state.presentedReviewContext.value?.phaseKey).toBe(key)
      expect(state.canLoadReview.value).toBe(true)
      vi.mocked(api.nodules).mockResolvedValue(noduleReport)
      await state.detectNodules()
      expect(state.detectionRuns.value).toEqual(['test'])
      Object.assign(target.value,{fourDSourceSeriesId:'parent-B',expectedStablePhaseKey:other})
      state.present(plane); await state.idle()
      expect(state.matchesReportFrame(source, target.value)).toBe(false)
      expect(state.presentedReviewContext.value).toBeNull()
      expect(state.canLoadReview.value).toBe(false)
      expect(state.detectionRuns.value).toEqual([])
      vi.mocked(api.sample).mockResolvedValue({...sample,source_fingerprint:'a'.repeat(64),stable_phase_key:other})
      state.refresh(); await state.idle()
      expect(state.matchesReportFrame(source, target.value)).toBe(true)
      expect(state.canLoadReview.value).toBe(true)
    } finally {stop()}
  })
  it('binds renal review files to presented calibrated data without detection or an AI job', async () => {
    const {state,api,target,stop}=fixture()
    try {
      setCtAiEnabled(false)
      vi.mocked(api.sample).mockResolvedValue({...sample,source_fingerprint:'a'.repeat(64)})
      state.present(plane); await state.idle()
      expect(state.presentedReviewContext.value).toMatchObject({source,fingerprint:'a'.repeat(64),
        phase:null,phaseKey:null,view:plane.viewId,frame:plane.reference.frameId,sample:plane.reference.sampleId})
      target.value = {...target.value,displayFrame:'not-yet-presented'}
      expect(state.presentedReviewContext.value).toBeNull()
      expect(api.nodules).not.toHaveBeenCalled()
    } finally {stop()}
  })
  async function archiveFixture() {
    const f=fixture()
    setCtAiEnabled(false)
    f.api.importArchive=vi.fn()
    f.api.exportArchive=vi.fn(async()=>new Uint8Array([1,2]))
    vi.mocked(f.api.sample).mockResolvedValue({...sample,source_fingerprint:'d'.repeat(64)})
    f.state.present(plane); await f.state.idle()
    return f
  }
  it('exports all native masks against the presented collection and preserves selection with inference off',async()=>{
    const {state,api,stop}=await archiveFixture()
    try {
      expect(await state.exportMaskArchive()).toEqual(new Uint8Array([1,2]))
      expect(api.exportArchive).toHaveBeenCalledWith(expect.objectContaining({source_key:source,
        frame_id:'f',expected_collection_revision:1,selected_mask_id:'m'}),expect.any(AbortSignal))
      expect(api.nodules).not.toHaveBeenCalled()
    } finally {stop()}
  })
  it('does not submit after a file picker spans a frame bounce', async()=>{
    const {state,api,target,stop}=await archiveFixture()
    try {
      const apply=state.beginMaskArchiveImport()!
      target.value.displayFrame='other'; target.value.displayFrame='f'
      await expect(apply(new Blob(['archive']))).rejects.toThrow('source-not-current')
      expect(api.importArchive).not.toHaveBeenCalled()
    } finally {stop()}
  })
  it('refreshes voxels, retains previous masks, selects the restored mask, and never replays a file choice',async()=>{
    const {state,api,stop}=await archiveFixture(), fresh={...mask,id:'restored'}, file=new Blob(['file'])
    try {
      vi.mocked(api.importArchive!).mockResolvedValue({id:'t',collection_revision:2,source_key:source,
        mask_ids:['restored'],masks:[fresh],mask_epoch:2,selected_mask_id:'restored'})
      vi.mocked(api.descriptor).mockResolvedValue({...descriptor,masks:[mask,fresh],collection_revision:2,can_undo:true,mask_epoch:2})
      vi.mocked(api.sample).mockResolvedValue({...sample,collection_revision:2,mask_epoch:2,source_fingerprint:'d'.repeat(64),
        layers:[...sample.layers,{...sample.layers[0],mask_id:'restored'}]})
      const apply=state.beginMaskArchiveImport()!
      expect(await apply(file)).toBe(1)
      await state.idle()
      expect(state.selectedId.value).toBe('restored')
      expect(state.masks.value.map(m=>m.id)).toEqual(['m','restored'])
      expect(state.canUndo.value).toBe(true)
      await expect(apply(file)).rejects.toThrow()
      expect(api.importArchive).toHaveBeenCalledTimes(1)
    } finally {stop()}
  })
  it('rejects obsolete export bytes and does not allow concurrent mask edits during transfer',async()=>{
    const {state,api,target,stop}=await archiveFixture()
    try {
      const response=deferred<Uint8Array>()
      vi.mocked(api.exportArchive!).mockReturnValueOnce(response.promise)
      const save=state.exportMaskArchive()
      expect(state.canEdit.value).toBe(false)
      target.value.displayFrame='new'; response.resolve(new Uint8Array([1]))
      await expect(save).rejects.toThrow('source-not-current')
    } finally {stop()}
  })
  it('reloads authoritative masks after a lost import receipt without guessing a selection or replaying',async()=>{
    const {state,api,stop}=await archiveFixture(), fresh={...mask,id:'committed-on-server'}
    try {
      vi.mocked(api.importArchive!).mockRejectedValue(new Error('local_ai_request_failed'))
      vi.mocked(api.descriptor).mockResolvedValue({...descriptor,collection_revision:2,masks:[mask,fresh]})
      vi.mocked(api.sample).mockResolvedValue({...sample,collection_revision:2,source_fingerprint:'d'.repeat(64),
        layers:[...sample.layers,{...sample.layers[0],mask_id:fresh.id}]})
      const apply=state.beginMaskArchiveImport()!
      await expect(apply(new Blob(['archive']))).rejects.toThrow('local_ai_request_failed')
      await state.idle()
      expect(state.masks.value.map(m=>m.id)).toEqual(['m',fresh.id])
      expect(state.selectedId.value).toBe('m')
      expect(api.importArchive).toHaveBeenCalledTimes(1)
    } finally {stop()}
  })
  it('rejects an import receipt that points selection at a previous mask',async()=>{
    const {state,api,stop}=await archiveFixture(), fresh={...mask,id:'new-mask'}
    try {
      vi.mocked(api.importArchive!).mockResolvedValue({id:'t',collection_revision:2,source_key:source,
        mask_ids:[fresh.id],masks:[fresh],mask_epoch:2,selected_mask_id:'m'})
      await expect(state.beginMaskArchiveImport()!(new Blob(['file']))).rejects.toThrow('mask-not-current')
      await state.idle()
      expect(state.selectedId.value).toBe('m')
      expect(state.masks.value).toEqual([mask])
    } finally {stop()}
  })
  it('locates a saved LPS point only against the exact presented context, without a mask',async()=>{
    const {state,api,target,navigate,stop}=fixture()
    try {
      setCtAiEnabled(false)
      vi.mocked(api.descriptor).mockResolvedValue({...descriptor,masks:[]})
      vi.mocked(api.sample).mockResolvedValue({...sample,layers:[],source_fingerprint:'d'.repeat(64)})
      state.present(plane); await state.idle()
      const context=state.presentedReviewContext.value!
      expect(context).not.toBeNull()
      expect(await state.locateReviewPoint(context,[1,2,NaN])).toBe(false)
      expect(navigate).not.toHaveBeenCalled()
      expect(await state.locateReviewPoint(context,[1,-2,3])).toBe(true)
      expect(navigate).toHaveBeenCalledExactlyOnceWith({viewId:'ax',opType:'crosshair',subOpType:'locatePatient',
        coordinateSpace:'patient-lps',patientPoint:[1,-2,3],confirmationId:'c',expectedMprSamplingRevision:1})
      target.value={...target.value,displayFrame:'different'}
      expect(await state.locateReviewPoint(context,[1,-2,3])).toBe(false)
      expect(navigate).toHaveBeenCalledTimes(1)
      expect(state.brushMaskId.value).toBeNull()
      expect(api.candidateMask).not.toHaveBeenCalled()
    } finally {stop()}
  })
  it('requires a fingerprint-paired frame and invalidates an open file picker across a frame bounce', async () => {
    const {state,api,target,stop}=fixture()
    try {
      state.present(plane); await state.idle()
      expect(state.beginReviewImport()).toBeNull()
      vi.mocked(api.sample).mockResolvedValue({...sample,source_fingerprint:'a'.repeat(64)})
      state.refresh(); await state.idle()
      const restore=state.beginReviewImport()!
      expect(restore).toBeTypeOf('function')
      const presented = state.reviewPresentationVersion.value
      target.value.displayFrame='next'
      target.value.displayFrame='f'
      expect(state.reviewPresentationVersion.value).toBeGreaterThan(presented)
      expect(()=>restore('{}')).toThrow('source-not-current')
      target.value.phaseId='phase-0'
      state.present(plane); await state.idle()
      expect(state.beginReviewImport()).toBeNull()
      expect(state.detectionRuns.value).toEqual([])
      expect(api.nodules).not.toHaveBeenCalled()
    } finally {stop()}
  })
  it('disables only new detection, aborts its request, and keeps existing reviews editable', async () => {
    const {state, api, stop} = await candidateFixture()
    const panel = mount(NoduleReviewPanel, {global:{provide:{[ORGAN_MASKS as symbol]:state}}})
    try {
      state.reviewCandidate('accepted')
      const first = deferred<typeof noduleReport>(), next = deferred<typeof noduleReport>()
      vi.mocked(api.nodules).mockReturnValueOnce(first.promise).mockReturnValueOnce(next.promise)
      const late = state.detectNodules()
      const signal = vi.mocked(api.nodules).mock.calls[1][1]
      setCtAiEnabled(false)
      expect(signal?.aborted).toBe(true)
      expect(state.detecting.value).toBe(false)
      await state.detectNodules()
      expect(api.nodules).toHaveBeenCalledTimes(2)
      await flushPromises()
      expect(panel.find('[data-testid="nodule-detect"]').exists()).toBe(false)
      expect(panel.get('[data-testid="nodule-edit"]').attributes('disabled')).toBeUndefined()
      expect(state.candidateReview.value).toBe('accepted')
      await panel.get('[data-testid="nodule-review"]').setValue('dismissed')
      const enable = panel.get('button[data-testid="nodule-enable-ai"]')
      expect(enable.text()).toMatch(/启用 CT AI|Enable CT AI/)
      await enable.trigger('click')
      expect(panel.find('[data-testid="nodule-enable-ai"]').exists()).toBe(false)
      expect(panel.get('[data-testid="nodule-detect"]').attributes('disabled')).toBeUndefined()
      expect(api.nodules).toHaveBeenCalledTimes(2)
      expect(state.candidateReview.value).toBe('dismissed')
      const fresh = state.detectNodules()
      first.resolve({...noduleReport, run_id:'late'}); await late
      expect(state.detecting.value).toBe(true)
      expect(state.candidateReview.value).toBe('dismissed')
      expect(state.detectionRuns.value).toEqual(['test'])
      next.resolve({...noduleReport,run_id:'fresh'}); await fresh
      expect(state.detectionRuns.value).toEqual(['test','fresh'])
      expect(state.detectionError.value).toBeNull()
    } finally { panel.unmount(); stop() }
  })
  it('keeps an armed brush across slices but accepts only a new confirmed gesture', async () => {
    const {state,api,target,stop} = await candidateFixture()
    try {
      await state.editCandidate(); await state.idle()
      const old = state.frameFor('ax')!
      target.value.confirmed = false; state.present(null,'ax')
      expect(await state.stroke('ax',old,[[1,1,0]])).toBe(false)
      target.value.confirmed = true
      state.present({...plane,reference:{...plane.reference,frameId:'next',sampleId:'next',geometryRevision:2}})
      await state.idle()
      expect(state.brushMaskId.value).toBe('m')
      expect(await state.stroke('ax',old,[[1,1,0]])).toBe(false)
      vi.mocked(api.stroke).mockResolvedValue(styleReceipt)
      expect(await state.stroke('ax',state.frameFor('ax')!,[[1,1,0]])).toBe(true)
      expect(api.stroke).toHaveBeenCalledTimes(1)
    } finally { stop() }
  })
  it('arms a visible selection on the active plane without a detect/open/locate', async () => {
    const {state,api,target,navigate,stop} = fixture()
    try {
      state.present(plane); await state.idle()
      expect(state.startBrushOnSelection()).toBe(true)
      target.value.viewId = 'cor'
      expect(state.brushMaskId.value).toBeNull()
      expect(state.startBrushOnSelection()).toBe(false)
      state.present({...plane,viewId:'cor'}); await state.idle()
      expect(state.startBrushOnSelection()).toBe(true)
      expect(await state.stroke('ax',state.frameFor('ax')!,[[0,0,0]])).toBe(false)
      expect(api.candidateMask).not.toHaveBeenCalled()
      expect(navigate).not.toHaveBeenCalled()
    } finally { stop() }
  })
  it('undoes the whole source, confirms empty pixels, then restores selection on redo', async () => {
    const {state,api,stop} = fixture()
    try {
      vi.mocked(api.descriptor).mockResolvedValue({...descriptor,can_undo:true})
      state.present(plane); await state.idle()
      const pending = deferred<typeof styleReceipt>()
      vi.mocked(api.moveHistory).mockReturnValueOnce(pending.promise)
      expect(state.canUndo.value).toBe(true)
      const undo = state.moveHistory('undo')
      expect(api.moveHistory).toHaveBeenCalledWith('undo',expect.objectContaining({source_key:source,mask_ids:null,frame_id:'f',expected_collection_revision:1}))
      expect(state.canUndo.value).toBe(false)
      expect(state.startBrushOnSelection()).toBe(false)
      expect(await state.moveHistory('undo')).toBe(false)
      vi.mocked(api.descriptor).mockResolvedValue({...descriptor,collection_revision:2,masks:[],can_redo:true})
      vi.mocked(api.sample).mockResolvedValue({...sample,collection_revision:2,layers:[]})
      pending.resolve({...styleReceipt,masks:[]})
      expect(await undo).toBe(true); await state.idle()
      expect(state.selectedId.value).toBeNull()
      expect(state.canRedo.value).toBe(true)
      vi.mocked(api.moveHistory).mockResolvedValue({...styleReceipt,collection_revision:3})
      vi.mocked(api.descriptor).mockResolvedValue({...descriptor,collection_revision:3,can_undo:true})
      vi.mocked(api.sample).mockResolvedValue({...sample,collection_revision:3})
      expect(await state.moveHistory('redo')).toBe(true); await state.idle()
      expect(state.selectedId.value).toBe('m')
      expect(state.frameFor('ax')?.collectionRevision).toBe(3)
    } finally { stop() }
  })
  it('ignores a history receipt after leaving and returning to the original phase', async () => {
    const {state,api,target,stop} = fixture()
    try {
      vi.mocked(api.descriptor).mockResolvedValue({...descriptor,can_undo:true})
      state.present(plane); await state.idle()
      const pending = deferred<typeof styleReceipt>()
      vi.mocked(api.moveHistory).mockReturnValueOnce(pending.promise)
      const undo = state.moveHistory('undo')
      target.value.phaseId = 'other'; target.value.phaseId = null
      state.present(plane); await state.idle()
      const frame = state.frameFor('ax')
      pending.resolve(styleReceipt)
      expect(await undo).toBe(false); await state.idle()
      expect(state.frameFor('ax')).toBe(frame)
    } finally { stop() }
  })
  it('changes history flags on effective style edits only', async () => {
    const {state,api,stop} = fixture()
    try {
      vi.mocked(api.descriptor).mockResolvedValue({...descriptor,can_redo:true})
      state.present(plane); await state.idle()
      vi.mocked(api.style).mockResolvedValueOnce({...styleReceipt,collection_revision:1,masks:[],mask_ids:[]})
      await state.style('m',{visible:true})
      expect(state.canRedo.value).toBe(true)
      expect(state.canUndo.value).toBe(false)
      await state.style('m',{label:'Renamed'})
      expect(state.canRedo.value).toBe(false)
      expect(state.canUndo.value).toBe(true)
    } finally { stop() }
  })
  it('requires a physical diameter in relative mode and sends the selected brush shape', async () => {
    const {state,api,stop} = await candidateFixture()
    try {
      await state.editCandidate(); await state.idle()
      const frame = state.frameFor('ax')!
      expect([state.brushShape.value,state.brushRelative.value,state.brushPercent.value]).toEqual(['slice',false,3])
      state.brushRelative.value = true; state.brushShape.value = 'sphere'
      for (const size of [undefined,NaN,Infinity,0,-1,201])
        expect(await state.stroke('ax',frame,[[0,0,0]],size)).toBe(false)
      expect(api.stroke).not.toHaveBeenCalled()
      vi.mocked(api.stroke).mockResolvedValue(styleReceipt)
      expect(await state.stroke('ax',frame,[[0,0,0]],7.5)).toBe(true)
      expect(api.stroke).toHaveBeenCalledWith(expect.objectContaining({diameter_mm:7.5,brush_shape:'sphere'}))
    } finally { stop() }
  })
  it('gates strokes and history immediately on scroll until newer geometry is confirmed', async () => {
    const {state,api,target,stop} = await candidateFixture()
    try {
      vi.mocked(api.descriptor).mockImplementation(async (_, r) => ({...descriptor,can_undo:true,
        confirmation_id:r.confirmationId,frame_id:r.frameId,sample_id:r.sampleId,geometry_revision:r.geometryRevision}))
      expect(state.beginBrushScroll('ax')).toBe(true)
      await state.editCandidate(); await state.idle()
      const old = state.frameFor('ax')!
      expect(state.canUndo.value).toBe(true)
      expect(state.beginBrushScroll('ax')).toBe(true)
      expect(state.beginBrushScroll('ax')).toBe(false)
      expect(await state.stroke('ax',old,[[1,1,0]])).toBe(false)
      expect(state.canUndo.value).toBe(false)
      expect(await state.moveHistory('undo')).toBe(false)
      state.present({...plane,reference:{...plane.reference,frameId:'late',sampleId:'late'}})
      await state.idle()
      expect(state.beginBrushScroll('ax')).toBe(false)
      expect(await state.stroke('ax',state.frameFor('ax')!,[[1,1,0]])).toBe(false)
      target.value.confirmed = false; state.present(null,'ax')
      target.value.confirmed = true
      state.present({...plane,reference:{...plane.reference,frameId:'next',sampleId:'next',geometryRevision:2}})
      await state.idle()
      expect(state.canUndo.value).toBe(true)
      expect(await state.stroke('ax',old,[[1,1,0]])).toBe(false)
      vi.mocked(api.stroke).mockResolvedValue(styleReceipt)
      expect(await state.stroke('ax',state.frameFor('ax')!,[[1,1,0]])).toBe(true)
      expect(api.stroke).toHaveBeenCalledTimes(1)
    } finally { stop() }
  })
  it('allows ordinary scrolling before arming and invalidates an in-flight candidate open', async () => {
    const {state,api,navigate,stop} = await candidateFixture()
    try {
      const pending = deferred<Awaited<ReturnType<typeof api.candidateMask>>>()
      vi.mocked(api.candidateMask).mockReturnValueOnce(pending.promise)
      const opening = state.editCandidate()
      expect(state.beginBrushScroll('ax')).toBe(true)
      pending.resolve({source_key:source,mask_id:'m',collection_revision:1})
      expect(await opening).toBe(false)
      expect(navigate).not.toHaveBeenCalled()
    } finally { stop() }
  })
  it('does not reuse a pending candidate open after a confirmation round trip', async () => {
    const {state,api,navigate,stop} = await candidateFixture()
    try {
      const pending = deferred<Awaited<ReturnType<typeof api.candidateMask>>>()
      vi.mocked(api.candidateMask).mockReturnValueOnce(pending.promise)
      const opening = state.editCandidate()
      state.present({...plane,reference:{...plane.reference,confirmationId:'other'}})
      state.present(plane); await state.idle()
      pending.resolve({source_key:source,mask_id:'m',collection_revision:1})
      expect(await opening).toBe(false)
      expect(navigate).not.toHaveBeenCalled()
    } finally { stop() }
  })
  it('requires a fresh selection brush after the protected session reconnects during scroll', async () => {
    const {state,api,stop} = fixture()
    try {
      state.present(plane); await state.idle()
      expect(state.startBrushOnSelection()).toBe(true)
      const stale = state.frameFor('ax')!
      expect(state.beginBrushScroll('ax')).toBe(true)
      state.stopBrush()
      expect(state.beginBrushScroll('ax')).toBe(true)
      ;(api.authority as {value:number}).value++
      await state.idle()
      expect(state.startBrushOnSelection()).toBe(true)
      expect(await state.stroke('ax',stale,[[0,0,0]])).toBe(false)
    } finally { stop() }
  })
  it('reconciles source history on the new slice and preserves a still-visible brush', async () => {
    const {state,api,stop} = await candidateFixture()
    try {
      vi.mocked(api.descriptor).mockResolvedValueOnce({...descriptor,can_undo:true})
      state.refresh(); await state.idle()
      expect(state.startBrushOnSelection()).toBe(true)
      const old = state.frameFor('ax')!, receipt = deferred<typeof styleReceipt>()
      vi.mocked(api.moveHistory).mockReturnValueOnce(receipt.promise)
      const undo = state.moveHistory('undo')
      state.present({...plane,reference:{...plane.reference,frameId:'next',sampleId:'next',geometryRevision:2}})
      await state.idle()
      const pixels = deferred<typeof sample>()
      vi.mocked(api.descriptor).mockResolvedValue({...descriptor,frame_id:'next',sample_id:'next',geometry_revision:2,collection_revision:2,can_redo:true})
      vi.mocked(api.sample).mockReturnValueOnce(pixels.promise)
      receipt.resolve(styleReceipt); expect(await undo).toBe(true)
      expect(state.canRedo.value).toBe(false)
      expect(state.frameFor('ax')).toBeNull()
      pixels.resolve({...sample,frame_id:'next',sample_id:'next',geometry_revision:2,collection_revision:2})
      await state.idle()
      expect(state.canRedo.value).toBe(true)
      expect(state.brushMaskId.value).toBe('m')
      expect(await state.stroke('ax',old,[[0,0,0]])).toBe(false)
      expect(api.moveHistory).toHaveBeenCalledTimes(1)
    } finally { stop() }
  })
  it.each([0, 4])('edits only a validated located plane, including a no-op locate (depth %s)', async depth => {
    const {state,api,stop} = await candidateFixture(depth)
    try {
      const stale = state.frameFor('ax')!
      expect(await state.editCandidate()).toBe(true)
      await state.idle()
      expect(await state.stroke('ax',stale,[[1,1,depth]])).toBe(false)
      if (depth) {
        expect(state.brushMaskId.value).toBeNull()
        state.present({...plane,reference:{...plane.reference,frameId:'next',sampleId:'next',geometryRevision:2}})
        await state.idle()
      }
      expect(state.brushMaskId.value).toBe('m')
      const frame = state.frameFor('ax')!
      expect(await state.stroke('ax',frame,[[NaN,0,0]])).toBe(false)
      expect(api.stroke).not.toHaveBeenCalled()
      vi.mocked(api.stroke).mockResolvedValue(styleReceipt)
      expect(await state.stroke('ax',frame,[[1,1,depth]])).toBe(true)
      expect(api.stroke).toHaveBeenCalledWith(expect.objectContaining({mask_id:'m',expected_mask_revision:1,
        expected_collection_revision:1,frame_id:frame.frameId,points_lps:[[1,1,depth]]}))
      expect(await state.stroke('ax',frame,[[1,1,depth]])).toBe(false)
    } finally { stop() }
  })
  it.each([true,false])('hands off the desktop panel only for an accepted locate: %s', async accepted => {
    const {state,api,navigate,stop} = await candidateFixture()
    const panel = mount(NoduleReviewPanel,{props:{closable:true},global:{provide:{[ORGAN_MASKS as symbol]:state}}})
    try {
      const ack = deferred<boolean>()
      navigate.mockReturnValueOnce(ack.promise)
      await panel.get('[data-testid="nodule-edit"]').trigger('click')
      await flushPromises()
      expect(api.candidateMask).toHaveBeenCalledWith(expect.objectContaining({view_id:'ax', confirmation_id:'c',
        edit_ref:'signed', source_key:source, expected_geometry_revision:1, expected_collection_revision:1, label:'Nodule 1'}))
      expect(panel.emitted('close')).toBeUndefined()
      if (!accepted) panel.unmount()
      ack.resolve(true); await flushPromises()
      expect(!!panel.emitted('close')).toBe(accepted)
      if (accepted) panel.unmount()
      expect(state.brushMaskId.value).toBe(accepted ? 'm' : null)
    } finally { stop() }
  })
  it.each(['source','selection','invalid receipt'])('does not locate or arm after %s during candidate open', async reason => {
    const {state,api,navigate,target,stop} = await candidateFixture()
    try {
      const pending = deferred<Awaited<ReturnType<typeof api.candidateMask>>>()
      vi.mocked(api.candidateMask).mockReturnValueOnce(pending.promise)
      const opened = state.editCandidate()
      if (reason === 'source') target.value = {...target.value,seriesId:'replacement'}
      if (reason === 'selection') { state.candidateIndex.value = 1; state.candidateIndex.value = 0 }
      pending.resolve({source_key:source,mask_id:'m',collection_revision:reason === 'invalid receipt' ? 0 : 1})
      expect(await opened).toBe(false)
      await state.idle()
      expect(state.brushMaskId.value).toBeNull()
      expect(navigate).not.toHaveBeenCalled()
      expect(api.descriptor).toHaveBeenCalledTimes(reason === 'source' ? 1 : 2)
    } finally { stop() }
  })
  it.each(['intended move','selection','geometry','target','stop','authority'])('guards a pending edit locate ACK: %s', async reason => {
    const {state,api,navigate,target,stop} = await candidateFixture(4)
    try {
      const ack = deferred<boolean>(), started = deferred<void>()
      navigate.mockImplementationOnce(() => { started.resolve(); return ack.promise })
      const editing = state.editCandidate()
      await started.promise
      expect(await state.editCandidate()).toBe(false)
      target.value.confirmed = false
      state.present(null,'ax')
      if (reason === 'selection') { state.candidateIndex.value = 1; state.candidateIndex.value = 0 }
      if (reason === 'target') { target.value.viewId = 'cor'; target.value.viewId = 'ax' }
      if (reason === 'stop') state.stopBrush()
      if (reason === 'authority') (api.authority as {value:number}).value++
      target.value.confirmed = true
      state.present({...plane,reference:{...plane.reference,frameId:'next',sampleId:'next',geometryRevision:reason === 'geometry' ? 3 : 2}})
      await state.idle()
      expect(state.brushMaskId.value).toBeNull()
      ack.resolve(true)
      expect(await editing).toBe(reason === 'intended move')
      await state.idle()
      expect(state.brushMaskId.value).toBe(reason === 'intended move' ? 'm' : null)
    } finally { stop() }
  })
  it('does not select an unverified mask or rearm after validation fails', async () => {
    const {state,api,stop} = await candidateFixture()
    try {
      vi.mocked(api.candidateMask).mockResolvedValue({source_key:source, mask_id:'missing', collection_revision:1})
      await state.editCandidate(); await state.idle()
      expect(state.brushMaskId.value).toBeNull()
      expect(state.detectionError.value).toBe('mask-not-current')
      vi.mocked(api.descriptor).mockResolvedValue({...descriptor,masks:[mask,{...mask,id:'missing'}]})
      vi.mocked(api.sample).mockResolvedValue({...sample,layers:[sample.layers[0],{...sample.layers[0],mask_id:'missing'}]})
      state.present({...plane,reference:{...plane.reference,maskEpoch:2}}); await state.idle()
      expect(state.selectedId.value).toBe('m')
      expect(state.brushMaskId.value).toBeNull()
    } finally { stop() }
  })
  it.each(['plane','source','data revision'])('reconciles a pending stroke after changing %s without rearming', async reason => {
    const {state,api,target,stop} = await candidateFixture()
    try {
      await state.editCandidate(); await state.idle()
      const request = deferred<typeof styleReceipt>()
      vi.mocked(api.stroke).mockReturnValue(request.promise)
      const frame = state.frameFor('ax')!
      const committing = state.stroke('ax',frame,[[1,1,0]])
      expect(await state.stroke('ax',frame,[[1,1,0]])).toBe(false)
      if (reason === 'plane') state.present({...plane, reference:{...plane.reference,frameId:'next',sampleId:'next',geometryRevision:2}})
      if (reason === 'source') target.value.seriesId = 'other'
      if (reason === 'data revision') {
        vi.mocked(api.descriptor).mockResolvedValue({...descriptor,source_key:{...source,data_revision:'new'}})
        state.present({...plane,reference:{...plane.reference,maskEpoch:2}})
      }
      await state.idle()
      const calls = vi.mocked(api.descriptor).mock.calls.length
      request.resolve(styleReceipt)
      expect(await committing).toBe(false)
      await state.idle()
      expect(api.descriptor).toHaveBeenCalledTimes(calls + Number(reason === 'plane'))
      expect(state.brushMaskId.value).toBeNull()
      expect(api.stroke).toHaveBeenCalledTimes(1)
    } finally { stop() }
  })
  it.each([false,true])('locates once from the confirmed frame and ignores an obsolete reply: %s', async switched => {
    const {state,api,target,navigate,stop} = fixture()
    try {
      vi.mocked(api.descriptor).mockResolvedValue({...descriptor,masks:[]})
      vi.mocked(api.sample).mockResolvedValue({...sample,layers:[]})
      state.present(plane); await state.idle()
      vi.mocked(api.nodules).mockResolvedValue({...noduleReport,candidates:[
        {score:.75,box_lps_mm:[],corners_lps_mm:[],center_lps_mm:[45,22,43]}]})
      await state.detectNodules()
      state.showCandidate.value = false
      const ack = deferred<boolean>()
      navigate.mockReturnValueOnce(ack.promise)
      const done = state.locateCandidate()
      expect(await state.locateCandidate()).toBe(false)
      expect(navigate).toHaveBeenCalledTimes(1)
      expect(navigate).toHaveBeenCalledWith({viewId:'ax',opType:'crosshair',subOpType:'locatePatient',
        coordinateSpace:'patient-lps',patientPoint:[45,22,43],confirmationId:'c',expectedMprSamplingRevision:1})
      if (switched) target.value = {...target.value, phaseId:'other'}
      ack.resolve(!switched)
      expect(await done).toBe(!switched)
      expect(state.detectionError.value).toBeNull()
      expect(state.showCandidate.value).toBe(true)
      state.present(null,'ax'); expect(await state.locateCandidate()).toBe(false)
    } finally { stop() }
  })
  it('keeps decisions by run and restores only the reconfirmed source and display phase', async () => {
    const {state,target,api,stop} = fixture()
    try {
      const candidate = {score:.75,box_lps_mm:[],corners_lps_mm:[],center_lps_mm:[]}
      const report = {...noduleReport, run_id:'first', candidates:[candidate,candidate]}
      state.present(plane); await state.idle()
      vi.mocked(api.nodules).mockResolvedValueOnce(report)
      await state.detectNodules()
      state.reviewCandidate('accepted')
      state.candidateIndex.value = 1
      expect(state.candidateReview.value).toBe('pending')
      state.reviewCandidate('dismissed')
      state.candidateIndex.value = 0
      expect(state.candidateReview.value).toBe('accepted')
      state.showCandidate.value = false
      vi.mocked(api.nodules).mockResolvedValueOnce({...report,run_id:'second'})
      await state.detectNodules()
      expect(state.candidateReview.value).toBe('pending')
      expect(state.showCandidate.value).toBe(true)
      expect(state.detectionRuns.value).toEqual(['first','second'])
      state.refresh(); await state.idle()
      expect(state.detectionRuns.value).toEqual(['first','second'])
      state.selectDetection('first')
      expect(state.candidateReview.value).toBe('accepted')
      state.candidateIndex.value = 1
      expect(state.candidateReview.value).toBe('dismissed')
      target.value = {...target.value,phaseId:'another-phase'}
      expect(state.detectionRuns.value).toEqual([])
      expect(state.detection.value).toBeNull()
      state.present(plane); await state.idle()
      expect(state.detection.value).toBeNull()
      target.value = {...target.value,phaseId:null}
      expect(state.detection.value).toBeNull()
      setCtAiEnabled(false)
      state.present(plane); await state.idle()
      expect(state.detectionRuns.value).toEqual(['first','second'])
      expect(state.detection.value?.run_id).toBe('first')
      expect(state.candidateReview.value).toBe('dismissed')
      expect(api.nodules).toHaveBeenCalledTimes(2)
      const changed = {...source, data_revision:'replacement'}
      vi.mocked(api.descriptor).mockResolvedValueOnce({...descriptor, source_key:changed})
      vi.mocked(api.sample).mockResolvedValueOnce({...sample, source_key:changed})
      state.refresh(); await state.idle()
      expect(state.detection.value).toBeNull()
      state.refresh(); await state.idle()
      expect(state.candidateReview.value).toBe('dismissed')
      ;(api.authority as {value:number}).value++
      await state.idle()
      expect(state.detection.value).toBeNull()
    } finally { stop() }
  })

  it('shares the 32-run budget across sources and requires explicit removal to free it', async () => {
    const {state,target,api,stop} = fixture()
    try {
      state.present(plane); await state.idle()
      for (let i = 0; i < 32; i++) {
        vi.mocked(api.nodules).mockResolvedValueOnce({...noduleReport, run_id:String(i)})
        await state.detectNodules()
      }
      target.value = {...target.value,phaseId:'other'}
      expect(state.canClearInactiveDetections.value).toBe(false)
      state.clearInactiveDetections()
      state.present(plane); await state.idle()
      await state.detectNodules()
      expect(api.nodules).toHaveBeenCalledTimes(32)
      expect(state.detectionError.value).toBe('nodule-history-limit')
      expect(state.canClearInactiveDetections.value).toBe(true)
      state.clearInactiveDetections()
      vi.mocked(api.nodules).mockResolvedValueOnce({...noduleReport,run_id:'new'})
      await state.detectNodules()
      expect(state.detectionRuns.value).toEqual(['new'])
      target.value = {...target.value,phaseId:null}
      state.present(plane); await state.idle()
      expect(state.detectionRuns.value).toEqual([])
    } finally { stop() }
  })

  it('locates the applied renal mask on its source and arms only after its centroid plane arrives', async () => {
    const { state, api, navigate, stop } = fixture()
    const lesion = { mask_id:'m', side:'left' as const, number:1, center_lps_mm:[1,1,3] as [number,number,number], volume_ml:.02, voxel_count:2 }
    const affine = (z:number) => [[1,0,0,0],[0,1,0,0],[0,0,1,z],[0,0,0,1]]
    vi.mocked(api.sample).mockResolvedValue({...sample,pixel_to_lps:affine(0)})
    try {
      expect(state.canLocateRenalLesion(source,lesion,true)).toBe(false)
      state.present(plane); await state.idle()
      expect(state.canLocateRenalLesion(source,lesion,true)).toBe(true)
      expect(await state.locateRenalLesion({...source,phase_id:'other'},lesion,true)).toBe(false)
      expect(await state.locateRenalLesion(source,{...lesion,mask_id:'deleted'},true)).toBe(false)
      expect(navigate).not.toHaveBeenCalled()
      expect(await state.locateRenalLesion(source,lesion,true)).toBe(true)
      expect(navigate).toHaveBeenCalledWith(expect.objectContaining({confirmationId:'c',patientPoint:[1,1,3]}))
      expect(state.brushMaskId.value).toBeNull()
      const next = { ...plane.reference, frameId:'f2', geometryRevision:2, sampleId:'p2', confirmationId:'c2' }
      vi.mocked(api.sample).mockResolvedValue({...sample,frame_id:'f2',sample_id:'p2',confirmation_id:'c2',geometry_revision:2,pixel_to_lps:affine(3)})
      state.present({...plane,reference:next}); await state.idle()
      expect(state.brushMaskId.value).toBe('m')
      expect(api.candidateMask).not.toHaveBeenCalled()
    } finally { stop() }
  })
  it('does not arm a renal lesion when switching phase before navigation returns', async () => {
    const { state, target, navigate, stop } = fixture()
    const ack=deferred<boolean>()
    navigate.mockReturnValueOnce(ack.promise)
    try {
      state.present(plane); await state.idle()
      const done=state.locateRenalLesion(source,{mask_id:'m',center_lps_mm:[0,0,0],number:1,side:'right',volume_ml:.01,voxel_count:1},true)
      target.value={...target.value,phaseId:'other'}
      ack.resolve(true)
      expect(await done).toBe(false)
      expect(state.brushMaskId.value).toBeNull()
    } finally { stop() }
  })
  it.each([false,true])('detects without a mask and discards a switched phase: %s', async switched => {
    const {state,api,target,stop} = fixture()
    try {
      vi.mocked(api.descriptor).mockResolvedValue({...descriptor,masks:[]})
      vi.mocked(api.sample).mockResolvedValue({...sample,layers:[]})
      const pending = deferred<Awaited<ReturnType<typeof api.nodules>>>()
      vi.mocked(api.nodules).mockReturnValueOnce(pending.promise)
      state.present(plane); await state.idle()
      const done = state.detectNodules()
      await state.detectNodules()
      expect(api.nodules).toHaveBeenCalledTimes(1)
      expect(api.nodules).toHaveBeenCalledWith({source_key:source,view_id:'ax',confirmation_id:'c',frame_id:'f',expected_geometry_revision:1,expected_source_revision:'r'}, expect.any(AbortSignal))
      if(switched) target.value={...target.value,phaseId:'next'}
      pending.resolve(noduleReport)
      await done
      expect(state.detection.value?.candidates).toEqual(switched ? undefined : [])
    } finally { stop() }
  })
  it.each(['current', 'changed-mask', 'wrong-phase'])('binds CT features to the selected revision: %s', async situation => {
    const { state, api, stop } = fixture()
    try {
      state.present(plane); await state.idle()
      const pending = deferred<Awaited<ReturnType<typeof api.radiomics>>>()
      vi.mocked(api.radiomics).mockReturnValueOnce(pending.promise)
      const result = state.measure()
      await state.measure()
      expect(api.radiomics).toHaveBeenCalledTimes(1)
      expect(api.radiomics).toHaveBeenCalledWith(expect.objectContaining({ mask_id: 'm', expected_mask_revision: 1, source_key: source }))
      if (situation === 'changed-mask') {
        await state.style('m', { label: 'Renamed' })
        expect(state.measuring.value).toBe(true)
        expect(state.reserveBatch()).toBeNull()
        await state.measure()
        expect(api.radiomics).toHaveBeenCalledTimes(1)
      }
      pending.resolve({ source_key: situation === 'wrong-phase' ? {...source, phase_id: 'other'} : source,
        mask_id: 'm', mask_revision: 1 } as Awaited<ReturnType<typeof api.radiomics>>)
      await result
      expect(!!state.report.value).toBe(situation === 'current')
      expect(state.measuring.value).toBe(false)
      expect(api.sample).toHaveBeenCalledTimes(1)
    } finally { stop() }
  })
  it.each(['source-not-current', 'mask-plane-unconfirmed', 'collection-revision-conflict', 'local_ai_request_failed'])('retains confirmed planes after a style failure without retrying: %s', async code => {
    const { state, api, stop } = fixture()
    try {
      state.present(plane); await state.idle()
      const coronal = { ...plane, viewId: 'cor', reference: { ...plane.reference, frameId: 'cor', sampleId: 'cor' } }
      vi.mocked(api.sample).mockResolvedValue({ ...sample, frame_id: 'cor', sample_id: 'cor' })
      state.present(coronal); await state.idle()
      const axialFrame = state.frameFor('ax'), coronalFrame = state.frameFor('cor')
      const request = deferred<typeof styleReceipt>()
      vi.mocked(api.style).mockReturnValueOnce(request.promise)
      const edit = state.style('m', { label: 'Renamed' })
      request.reject(new Error(code)); await edit
      state.present(plane); state.present(coronal); await state.idle()
      expect(state.frameFor('ax')).toBe(axialFrame)
      expect(state.frameFor('cor')).toBe(coronalFrame)
      expect(state.masks.value).toEqual([mask])
      expect(state.error.value).toBe(code)
      expect(state.canEdit.value).toBe(true)
      expect(api.sample).toHaveBeenCalledTimes(2)
      expect(api.style).toHaveBeenCalledTimes(1)
    } finally { stop() }
  })

  it.each(['resolve', 'reject'])('resamples current planes once when a style receipt supersedes their pending samples: %s', async outcome => {
    const { state, api, stop } = fixture()
    try {
      state.present(plane); await state.idle()
      const editRequest = deferred<typeof styleReceipt>()
      vi.mocked(api.style).mockReturnValueOnce(editRequest.promise)
      const edit = state.style('m', { label: 'Renamed' })
      const coronal = { ...plane, viewId: 'cor', reference: { ...plane.reference, frameId: 'cor', sampleId: 'cor' } }
      const sagittal = { ...plane, viewId: 'sag', reference: { ...plane.reference, frameId: 'sag', sampleId: 'sag' } }
      const corRequest = deferred<typeof sample>(), sagRequest = deferred<typeof sample>()
      const started = deferred<void>()
      vi.mocked(api.sample)
        .mockImplementationOnce(() => corRequest.promise)
        .mockImplementationOnce(() => { started.resolve(); return sagRequest.promise })
        .mockImplementation(async request => ({ ...sample, frame_id: request.frame_id, sample_id: request.frame_id,
          collection_revision: 2, mask_epoch: 2, layers: [{ ...sample.layers[0], mask_revision: 2, data_base64: 'AAAAAA==' }] }))
      state.present(coronal); state.present(sagittal); await started.promise
      editRequest.resolve(styleReceipt); await edit
      expect(state.frameFor('ax')?.collectionRevision).toBe(2)
      expect(state.frameFor('cor')).toBeNull()
      expect(state.frameFor('sag')).toBeNull()
      if (outcome === 'resolve') {
        corRequest.resolve({ ...sample, frame_id: 'cor', sample_id: 'cor' })
        sagRequest.resolve({ ...sample, frame_id: 'sag', sample_id: 'sag' })
      } else {
        corRequest.reject(new Error('collection-revision-conflict'))
        sagRequest.reject(new Error('collection-revision-conflict'))
      }
      await state.idle()
      for (const id of ['cor', 'sag']) {
        expect(state.frameFor(id)).toMatchObject({ frameId: id, collectionRevision: 2 })
        expect(state.frameFor(id)?.layers[0].pixels[0]).toBe(0)
      }
      state.present(coronal); state.present(sagittal); await state.idle()
      expect(api.sample).toHaveBeenCalledTimes(5)
      expect(vi.mocked(api.sample).mock.calls.slice(3).map(([request]) => request.expected_collection_revision)).toEqual([2, 2])
      expect(state.error.value).toBeNull()
    } finally { stop() }
  })

  it.each(['error', 'stale-geometry'])('does not loop when the replacement sample fails: %s', async outcome => {
    const { state, api, stop } = fixture()
    try {
      state.present(plane); await state.idle()
      const pending = deferred<typeof sample>(), started = deferred<void>()
      const coronal = { ...plane, viewId: 'cor', reference: { ...plane.reference, frameId: 'cor', sampleId: 'cor' } }
      const currentSample = { ...sample, frame_id: 'cor', sample_id: 'cor', collection_revision: 2, mask_epoch: 2,
        layers: [{ ...sample.layers[0], mask_revision: 2 }] }
      vi.mocked(api.sample).mockImplementationOnce(() => { started.resolve(); return pending.promise })
      if (outcome === 'error') vi.mocked(api.sample).mockRejectedValueOnce(new Error('mask-plane-unconfirmed'))
      else vi.mocked(api.sample).mockResolvedValueOnce({ ...currentSample, geometry_revision: 99 })
      // Unexpected further retries succeed, making a retry loop fail assertions without hanging.
      vi.mocked(api.sample).mockResolvedValue(currentSample)
      state.present(coronal); await started.promise
      await state.style('m', { label: 'Renamed' })
      pending.resolve({ ...sample, frame_id: 'cor', sample_id: 'cor' }); await state.idle()
      state.present(coronal); await state.idle()
      expect(state.frameFor('cor')).toBeNull()
      expect(state.frameFor('ax')?.collectionRevision).toBe(2)
      expect(state.error.value).toBe(outcome === 'error' ? 'mask-plane-unconfirmed' : 'mask-not-current')
      expect(api.sample).toHaveBeenCalledTimes(3)
    } finally { stop() }
  })

  it.each(['source', 'authority', 'unregister', 'unconfirmed'])('drops a queued style replacement after %s invalidation', async invalidation => {
    const { state, api, target, stop } = fixture()
    try {
      state.present(plane); await state.idle()
      const pending = deferred<typeof sample>(), started = deferred<void>()
      const coronal = { ...plane, viewId: 'cor', reference: { ...plane.reference, frameId: 'cor', sampleId: 'cor' } }
      vi.mocked(api.sample).mockImplementationOnce(() => { started.resolve(); return pending.promise })
      state.present(coronal); await started.promise
      await state.style('m', { label: 'Renamed' })
      if (invalidation === 'source') target.value = { ...target.value, seriesId: 'replacement' }
      if (invalidation === 'authority') {
        vi.mocked(api.descriptor).mockRejectedValue(new Error('local_ai_unavailable'))
        ;(api.authority as { value: number }).value++
      }
      if (invalidation === 'unregister') state.present(null, 'cor')
      if (invalidation === 'unconfirmed') target.value = { ...target.value, confirmed: false }
      pending.resolve({ ...sample, frame_id: 'cor', sample_id: 'cor' }); await state.idle()
      expect(state.frameFor('cor')).toBeNull()
      expect(api.sample).toHaveBeenCalledTimes(2)
      if (invalidation !== 'unregister') expect(state.frameFor('ax')).toBeNull()
      else expect(state.frameFor('ax')?.collectionRevision).toBe(2)
    } finally { stop() }
  })

  it('releases refreshed style work without letting its completion clear a newer operation', async () => {
    const { state, api, stop } = fixture()
    try {
      state.present(plane); await state.idle()
      const receipt = styleReceipt
      let finishOld!: (value: typeof receipt) => void
      let finishNew!: (value: typeof receipt) => void
      vi.mocked(api.style)
        .mockImplementationOnce(() => new Promise(resolve => { finishOld = resolve }))
        .mockImplementationOnce(() => new Promise(resolve => { finishNew = resolve }))
      const oldEdit = state.style('m', { label: 'Old' })
      expect(state.working.value).toBe(true)
      state.refresh(); await state.idle()
      expect(state.working.value).toBe(false)
      expect(state.canEdit.value).toBe(true)
      const newEdit = state.style('m', { label: 'Renamed' })
      finishOld({ ...receipt, masks: [{ ...mask, label: 'Old', revision: 2 }] })
      await oldEdit
      expect(state.working.value).toBe(true)
      await state.idle()
      expect(state.masks.value[0].label).toBe('Liver')
      vi.mocked(api.descriptor).mockResolvedValue({ ...descriptor, masks: receipt.masks, collection_revision: 2, mask_epoch: 2 })
      vi.mocked(api.sample).mockResolvedValue({ ...sample, collection_revision: 2, mask_epoch: 2,
        layers: [{ ...sample.layers[0], mask_revision: 2 }] })
      finishNew(receipt); await newEdit
      await state.idle()
      expect(state.working.value).toBe(false)
      expect(state.masks.value[0].label).toBe('Renamed')
    } finally { stop() }
  })

  it('reloads after a style commits later than refresh without applying its stale receipt', async () => {
    const { state, api, stop } = fixture()
    try {
      state.present(plane); await state.idle()
      let finishEdit!: (value: typeof styleReceipt) => void
      vi.mocked(api.style).mockImplementationOnce(() => new Promise(resolve => { finishEdit = resolve }))
      const edit = state.style('m', { label: 'Renamed' })
      state.refresh(); await state.idle()
      expect(state.masks.value[0].revision).toBe(1)
      let finishReload!: (value: typeof descriptor) => void
      vi.mocked(api.descriptor).mockImplementationOnce(() => new Promise(resolve => { finishReload = resolve }))
      vi.mocked(api.sample).mockResolvedValue({ ...sample, collection_revision: 2, mask_epoch: 2,
        layers: [{ ...sample.layers[0], mask_revision: 2, data_base64: 'AAAAAA==' }] })
      finishEdit(styleReceipt); await edit
      expect(state.frameFor('ax')).toBeNull()
      expect(state.masks.value).toEqual([])
      expect(api.descriptor).toHaveBeenCalledTimes(3)
      finishReload({ ...descriptor, masks: [{ ...mask, label: 'From server', revision: 2 }], collection_revision: 2, mask_epoch: 2 })
      await state.idle()
      expect(state.masks.value[0]).toMatchObject({ label: 'From server', revision: 2 })
      expect(state.frameFor('ax')?.layers[0].pixels[0]).toBe(0)
      expect(state.canEdit.value).toBe(true)
      expect(api.descriptor).toHaveBeenCalledTimes(3)
      expect(api.sample).toHaveBeenCalledTimes(3)
    } finally { stop() }
  })

  it.each(['resolve', 'source-not-current', 'mask-plane-unconfirmed'])('retries a current plane when its shared descriptor owner is superseded: %s', async outcome => {
    const { state, api, stop } = fixture()
    try {
      let finish!: (value: typeof descriptor) => void
      let fail!: (error: Error) => void
      vi.mocked(api.descriptor)
        .mockImplementationOnce(() => new Promise((resolve, reject) => { finish = resolve; fail = reject }))
        .mockImplementation(async (_id, reference) => ({ ...descriptor, confirmation_id: reference.confirmationId,
          frame_id: reference.frameId, sample_id: reference.sampleId, geometry_revision: reference.geometryRevision }))
      vi.mocked(api.sample).mockImplementation(async request => ({ ...sample, confirmation_id: request.confirmation_id,
        frame_id: request.frame_id, sample_id: request.frame_id, geometry_revision: request.expected_geometry_revision }))
      const coronal = { ...plane, viewId: 'cor', reference: { ...plane.reference, frameId: 'cor', sampleId: 'cor' } }
      const nextAxial = { ...plane, reference: { ...plane.reference, frameId: 'ax2', sampleId: 'ax2' } }
      state.present(plane)
      state.present(coronal)
      state.present(nextAxial)
      if (outcome === 'resolve') finish(descriptor)
      else fail(new Error(outcome))
      await state.idle()
      expect(state.frameFor('ax')?.frameId).toBe('ax2')
      expect(state.frameFor('cor')?.frameId).toBe('cor')
      state.present(coronal); await state.idle()
      expect(state.frameFor('cor')?.layers[0].pixels[0]).toBe(1)
      expect(state.error.value).toBeNull()
      expect(api.descriptor).toHaveBeenCalledTimes(2)
      expect(api.sample).toHaveBeenCalledTimes(2)
    } finally { stop() }
  })

  it.each(['source-not-current', 'mask-plane-unconfirmed'])('does not retry a shared descriptor error from a current owner: %s', async code => {
    const { state, api, stop } = fixture()
    try {
      // A second call would succeed so an erroneous retry fails assertions rather than looping.
      vi.mocked(api.descriptor).mockRejectedValueOnce(new Error(code))
      state.present(plane)
      const coronal = { ...plane, viewId: 'cor', reference: { ...plane.reference, frameId: 'cor', sampleId: 'cor' } }
      state.present(coronal)
      await state.idle()
      expect(state.error.value).toBe(code)
      expect(state.frameFor('ax')).toBeNull()
      expect(state.frameFor('cor')).toBeNull()
      expect(api.descriptor).toHaveBeenCalledTimes(1)
      expect(api.sample).not.toHaveBeenCalled()
    } finally { stop() }
  })

  it('reconciles a style receipt after same-source plane navigation', async () => {
    const { state, api, stop } = fixture()
    try {
      state.present(plane); await state.idle()
      const receipt = { ...styleReceipt, masks: [{ ...styleReceipt.masks[0], color: '#00ff00', visible: false }] }
      let finish!: (value: typeof receipt) => void
      vi.mocked(api.style).mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
      const edit = state.style('m', { label: 'Renamed', color: '#00ff00', visible: false })
      vi.mocked(api.sample).mockResolvedValue({ ...sample, frame_id: 'next', sample_id: 'next' })
      state.present({ ...plane, reference: { ...plane.reference, frameId: 'next', sampleId: 'next' } })
      await state.idle()
      const pixels = state.frameFor('ax')!.layers[0].pixels
      finish(receipt); await edit
      expect(state.masks.value[0]).toMatchObject({ label: 'Renamed', color: '#00ff00', visible: false, revision: 2 })
      expect(state.frameFor('ax')).toMatchObject({ frameId: 'next', collectionRevision: 2, maskEpoch: 2 })
      expect(state.frameFor('ax')?.layers[0]).toMatchObject({ revision: 2, pixels })
      expect(state.frameFor('ax')?.layers[0].pixels).toBe(pixels)
      await state.style('m', { visible: false })
      expect(api.style).toHaveBeenLastCalledWith(expect.objectContaining({ frame_id: 'next', expected_mask_revision: 2, expected_collection_revision: 2 }))
    } finally { stop() }
  })

  it.each(['source', 'source-return', 'data', 'phase', 'authority', 'scope', 'dispose'] as const)('discards a style receipt without requery after %s invalidation', async invalidation => {
    const { state, api, target, stop } = fixture()
    try {
      state.present(plane); await state.idle()
      let finish!: (value: typeof styleReceipt) => void
      vi.mocked(api.style).mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
      const edit = state.style('m', { label: 'Renamed' })
      if (invalidation === 'source' || invalidation === 'source-return') target.value = { ...target.value, seriesId: 'replacement' }
      if (invalidation === 'source-return') {
        target.value = { ...target.value, seriesId: 's' }
        state.present(plane)
      }
      if (invalidation === 'phase') target.value = { ...target.value, phaseId: 'replacement' }
      if (invalidation === 'authority') (api.authority as { value: number }).value++
      if (invalidation === 'scope') { api.scope = () => 'replacement'; state.refresh() }
      if (invalidation === 'data') {
        const source_key = { ...source, data_revision: 'replacement' }
        vi.mocked(api.descriptor).mockResolvedValue({ ...descriptor, source_key })
        vi.mocked(api.sample).mockResolvedValue({ ...sample, source_key })
        state.refresh()
      }
      if (invalidation === 'dispose') stop()
      await state.idle()
      const metadata = state.masks.value
      const frame = state.frameFor('ax')
      const requests = vi.mocked(api.descriptor).mock.calls.length
      finish(styleReceipt); await edit
      await state.idle()
      expect(state.masks.value).toEqual(metadata)
      expect(state.frameFor('ax')).toBe(frame)
      expect(state.masks.value.some(m => m.label === 'Renamed')).toBe(false)
      expect(api.descriptor).toHaveBeenCalledTimes(requests)
    } finally { stop() }
  })

  it('loads without model readiness and reuses display frames and exact style receipt', async () => {
    const { state, api, stop } = fixture()
    state.present(plane); await state.idle()
    expect(state.masks.value).toEqual([mask]); expect(state.frameFor('ax')?.layers[0].pixels[0]).toBe(1)
    state.selectedId.value = 'm'
    for (let i = 0; i < 10; i++) state.present({ ...plane })
    await state.idle()
    expect(api.sample).toHaveBeenCalledTimes(1)
    await state.style('m', { label: 'Renamed' })
    expect(state.masks.value[0].label).toBe('Renamed')
    expect(state.frameFor('ax')?.layers[0].revision).toBe(2)
    expect(api.sample).toHaveBeenCalledTimes(1); expect(state.selectedId.value).toBe('m')
    stop()
  })
  it('hides mismatched planes synchronously and discards stale source completions', async () => {
    const { state, api, target, stop } = fixture()
    state.present(plane); await state.idle()
    let finish!: (value: typeof sample) => void
    vi.mocked(api.sample).mockImplementation(() => new Promise(r => { finish = r }))
    state.present({ ...plane, reference: { ...plane.reference, frameId: 'new', sampleId: 'new', geometryRevision: 2 } })
    expect(state.frameFor('ax')).toBeNull(); expect(state.canEdit.value).toBe(false)
    await Promise.resolve(); await Promise.resolve()
    target.value = { ...target.value, seriesId: 'replacement' }
    finish(sample); await state.idle()
    expect(state.masks.value).toEqual([]); expect(state.frameFor('ax')).toBeNull()
    stop()
  })
  it('revokes cached authority and never rebinds an unsolicited list revision', async () => {
    const { state, api, stop } = fixture()
    state.present(plane); await state.idle()
    vi.mocked(api.descriptor).mockResolvedValue({ ...descriptor, collection_revision: 3, mask_epoch: 3, masks: [{ ...mask, revision: 3 }] })
    vi.mocked(api.sample).mockResolvedValue({ ...sample, collection_revision: 3, mask_epoch: 3, layers: [{ ...sample.layers[0], mask_revision: 3, data_base64: 'AAAAAA==' }] })
    state.refresh(); await state.idle()
    expect(api.sample).toHaveBeenCalledTimes(2)
    expect(state.frameFor('ax')?.layers[0].pixels[0]).toBe(0)
    ;(api.authority as { value: number }).value++
    expect(state.frameFor('ax')).toBeNull(); expect(state.canEdit.value).toBe(false)
    stop()
  })
})
