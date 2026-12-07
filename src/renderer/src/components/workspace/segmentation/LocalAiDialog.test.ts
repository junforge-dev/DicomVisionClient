import { flushPromises, mount } from '@vue/test-utils'
import { ref } from 'vue'
import { afterEach, describe, expect, it, vi } from 'vitest'
import LocalAiDialog from './LocalAiDialog.vue'
import { setCtAiEnabled } from '../../../composables/ui/ctAiPreference'
import type { LocalAiApi } from '../../../services/localAi'
import type { LocalAiJobResponse, RenalLesionSummary } from '@shared/generated/backendApi'

const source = { workspace_id: 'w', series_id: 'ct', phase_id: null, data_revision: 'r' }
const running: LocalAiJobResponse = { id: 'j', workspace_id: 'w', source_key: source, state: 'running', stage: 'running', error: null, result_summary: null, expires_at: null, cleanup_state: 'clear' }
function setup(enabled = true) {
  setCtAiEnabled(enabled)
  const api: LocalAiApi = {
    capabilities: vi.fn(async () => ({ config_generation: 1, engine_version: '2.18.0', devices: ['mps'], organs: ['liver', 'spleen', 'kidney_left', 'kidney_right', 'aorta'], model_ready: true, reason: null })),
    target: vi.fn(async () => ({ eligible: true, reason: null, source_key: source, collection_revision: 0, submission_epoch: 'epoch-1' })),
    start: vi.fn(), get: vi.fn(), cancel: vi.fn(), discard: vi.fn(), apply: vi.fn()
  }
  const wrapper = mount(LocalAiDialog, { props: { isOpen: true, target: { viewId: 'ax', seriesId: 'ct', phaseId: null, confirmed: true, editing: false }, api }, global: { stubs: { Teleport: true } } })
  return { wrapper, api }
}
afterEach(() => { setCtAiEnabled(false); vi.useRealTimers() })
describe('Automatic organ selection', () => {
  it('does not display or prepare when opened without CT AI permission', async () => {
    const {wrapper,api} = setup(false); await flushPromises()
    expect(wrapper.find('[role=dialog]').exists()).toBe(false)
    expect(api.capabilities).not.toHaveBeenCalled()
    wrapper.unmount()
  })
  it('defaults to four organs and retains checked selection through English and Chinese search', async () => {
    const { wrapper } = setup(); await flushPromises()
    expect(wrapper.findAll('input[type=checkbox]').filter(w => (w.element as HTMLInputElement).checked)).toHaveLength(4)
    await wrapper.get('[data-testid=ai-organ-search]').setValue('kidney')
    expect(wrapper.findAll('input[type=checkbox]')).toHaveLength(2)
    await wrapper.get('[data-testid=ai-organ-search]').setValue('肝')
    expect(wrapper.findAll('input[type=checkbox]')).toHaveLength(1)
    await wrapper.get('input[type=checkbox]').setValue(false)
    await wrapper.get('[data-testid=ai-organ-search]').setValue('')
    expect(wrapper.findAll('input[type=checkbox]').filter(w => (w.element as HTMLInputElement).checked)).toHaveLength(3)
    wrapper.unmount()
  })
  it('shows unsupported reason and keeps Start disabled without changing threshold mode', async () => {
    const { wrapper, api } = setup()
    vi.mocked(api.target).mockResolvedValue({ eligible: false, reason: 'unsupported-modality', source_key: null, collection_revision: null })
    await flushPromises()
    expect(wrapper.get('[data-testid=ai-start]').attributes('disabled')).toBeDefined()
    expect(wrapper.get('[role=status]').text()).toMatch(/CT|HU/)
    expect(wrapper.emitted('modeChange')).toBeUndefined(); wrapper.unmount()
  })
  it('retains job controls when hidden and cancels polling on workspace unmount', async () => {
    vi.useFakeTimers(); const { wrapper, api } = setup(); await flushPromises()
    vi.mocked(api.start).mockResolvedValue(running)
    await wrapper.get('[data-testid=ai-start]').trigger('click'); await flushPromises()
    await wrapper.setProps({ isOpen: false }); wrapper.unmount(); await vi.advanceTimersByTimeAsync(5000)
    expect(api.get).not.toHaveBeenCalled()
  })
  it('allows clicking Cancel again after a failed transport and a running poll, but keeps Start blocked', async () => {
    vi.useFakeTimers(); const { wrapper, api } = setup(); await flushPromises()
    vi.mocked(api.start).mockResolvedValue(running); vi.mocked(api.get).mockResolvedValue(running)
    vi.mocked(api.cancel).mockRejectedValueOnce(new Error('local_ai_request_failed')).mockResolvedValue({ ...running, state: 'cancelled', stage: 'cancelled' })
    await wrapper.get('[data-testid=ai-start]').trigger('click'); await flushPromises()
    const cancel = () => wrapper.findAll('button').find(b => /Cancel Job|取消任务/.test(b.text()))!
    await cancel().trigger('click'); await flushPromises(); await vi.advanceTimersByTimeAsync(1000)
    expect(wrapper.get('[data-testid=ai-start]').attributes('disabled')).toBeDefined()
    expect(cancel().attributes('disabled')).toBeUndefined()
    await cancel().trigger('click'); await flushPromises()
    expect(api.cancel).toHaveBeenCalledTimes(2); expect(wrapper.text()).toMatch(/Cancelled|已取消/)
    wrapper.unmount()
  })
  it('shows Imported and enables next Start with a refreshed collection after Apply', async () => {
    const { wrapper, api } = setup(); await flushPromises()
    vi.mocked(api.start).mockResolvedValue({ ...running, state: 'ready', stage: 'ready' })
    vi.mocked(api.apply).mockResolvedValue({ id: 'tx', source_key: source, mask_ids: ['mask'] })
    await wrapper.get('[data-testid=ai-start]').trigger('click'); await flushPromises()
    vi.mocked(api.target).mockResolvedValue({ eligible: true, reason: null, source_key: source, collection_revision: 1, submission_epoch: 'epoch-1' })
    await wrapper.get('[data-testid=ai-apply]').trigger('click'); await flushPromises()
    expect(wrapper.get('[role=status]').text()).toMatch(/Imported|已导入/)
    expect(wrapper.text()).not.toMatch(/Result retained|结果保留/)
    expect(wrapper.get('[data-testid=ai-start]').attributes('disabled')).toBeUndefined()
    expect(wrapper.emitted('applied')).toHaveLength(1); wrapper.unmount()
  })
  it('emits confirmed import before next-task preparation finishes and keeps its failure separate', async () => {
    const { wrapper, api } = setup(); await flushPromises()
    vi.mocked(api.start).mockResolvedValue({ ...running, state: 'ready', stage: 'ready' })
    vi.mocked(api.apply).mockResolvedValue({ id: 'tx', source_key: source, mask_ids: ['mask'] })
    await wrapper.get('[data-testid=ai-start]').trigger('click'); await flushPromises()
    let fail!: (reason: Error) => void
    vi.mocked(api.capabilities).mockReturnValueOnce(new Promise((_, reject) => { fail = reject }))
    await wrapper.get('[data-testid=ai-apply]').trigger('click'); await flushPromises()
    expect(wrapper.emitted('applied')).toHaveLength(1)
    expect(wrapper.get('[role=status]').text()).toMatch(/Imported|已导入/)
    expect(wrapper.get('[data-testid=ai-start]').attributes('disabled')).toBeDefined()
    fail(new Error('local_ai_request_failed')); await flushPromises()
    expect(wrapper.get('[role=status]').text()).toMatch(/Imported|已导入/)
    expect(wrapper.get('[data-testid=ai-preparation-error]').text()).toMatch(/Request failed|请求失败/)
    expect(wrapper.emitted('applied')).toHaveLength(1)
    expect(wrapper.get('[data-testid=ai-start]').attributes('disabled')).toBeDefined()
    wrapper.unmount()
  })
  it('offers explicit submission reconciliation after lost Start response', async () => {
    const { wrapper, api } = setup(); await flushPromises()
    vi.mocked(api.start).mockRejectedValueOnce(new Error('local_ai_request_failed')).mockResolvedValue(running)
    await wrapper.get('[data-testid=ai-start]').trigger('click'); await flushPromises()
    const command = vi.mocked(api.start).mock.calls[0]
    await wrapper.get('[data-testid=ai-recover-start]').trigger('click'); await flushPromises()
    expect(vi.mocked(api.start).mock.calls[1]).toEqual(command)
    expect(wrapper.findAll('button').some(b => /Cancel Job|取消任务/.test(b.text()))).toBe(true)
    wrapper.unmount()
  })
})

describe('Renal cyst candidate review', () => {
  const renalOrgans = ['kidney_cyst_left', 'kidney_cyst_right']
  const lesions: RenalLesionSummary[] = [
    { mask_id: 'm1', side: 'left', number: 1, volume_ml: 1.25, voxel_count: 1250, center_lps_mm: [10, -2, 18] },
    { mask_id: 'm2', side: 'right', number: 2, volume_ml: 0.078, voxel_count: 78, center_lps_mm: [-5, 11, 23] }
  ]
  async function renalSetup(empty = false) {
    const { wrapper, api } = setup()
    await flushPromises()
    vi.mocked(api.capabilities).mockResolvedValue({ config_generation: 1, engine_version: '2.18.0',
      devices: [], organs: ['liver','spleen','kidney_left','kidney_right', ...renalOrgans], model_ready: true, reason: null })
    await wrapper.get('[data-testid=ai-prepare]').trigger('click'); await flushPromises()
    const result_summary = { organs: renalOrgans, empty_organs: empty ? renalOrgans : [], renal_lesions: empty ? [] : lesions }
    vi.mocked(api.start).mockResolvedValue({ ...running, result_summary, state: 'ready', stage: 'ready' })
    vi.mocked(api.apply).mockResolvedValue({ id: 'tx', source_key: source, mask_ids: ['m1','m2'] })
    await wrapper.get('[data-testid=ai-task]').setValue('renal_cysts')
    return { wrapper, api }
  }
  it('keeps renal analysis separate from the ordinary organ selection', async () => {
    const { wrapper } = await renalSetup()
    try {
      expect(wrapper.find('[data-testid=ai-organ-search]').exists()).toBe(false)
      expect(wrapper.get('[data-testid=ai-renal-labels]').text()).toMatch(/left/i)
      expect(wrapper.get('[data-testid=ai-renal-labels]').text()).toMatch(/right/i)
      await wrapper.get('[data-testid=ai-task]').setValue('organs')
      expect(wrapper.findAll('input[type=checkbox]').filter(w => (w.element as HTMLInputElement).checked)).toHaveLength(4)
    } finally { wrapper.unmount() }
  })
  it('shows a validated empty run without suggesting a diagnosis or source mismatch; discard remains available', async () => {
    const { wrapper, api } = await renalSetup(true)
    try {
      await wrapper.get('[data-testid=ai-start]').trigger('click'); await flushPromises()
      expect(wrapper.get('[data-testid=ai-renal-empty]').text()).toMatch(/candidate|候选/i)
      expect(wrapper.get('[role=status]').text()).not.toMatch(/original source|原始源数据/)
      expect(wrapper.get('[data-testid=ai-apply]').attributes('disabled')).toBeDefined()
      expect(wrapper.get('[data-testid=ai-task]').attributes('disabled')).toBeDefined()
      vi.mocked(api.discard).mockResolvedValue({ ...running, state: 'discarded', stage: 'discarded' })
      await wrapper.get('[data-testid=ai-discard]').trigger('click'); await flushPromises()
      expect(api.discard).toHaveBeenCalledWith('j')
    } finally { wrapper.unmount() }
  })
  it('reviews imported masks by ID and delegates only the selected lesion on the confirmed source', async () => {
    const { wrapper, api } = await renalSetup()
    try {
      await wrapper.get('[data-testid=ai-start]').trigger('click'); await flushPromises()
      expect(api.start).toHaveBeenCalledWith(expect.objectContaining({ analysis_kind: 'renal_cysts' }))
      const rows = () => wrapper.findAll('[data-testid=ai-renal-lesion]')
      expect(rows()).toHaveLength(2)
      expect(wrapper.get('.renal-table thead').text()).toMatch(/Model volume|模型体积/)
      expect(rows()[0].text()).toMatch(/Left|左/)
      expect(rows()[0].text()).toContain('1.25')
      expect(rows()[1].text()).toMatch(/Right|右/)
      expect(rows()[1].text()).toContain('0.078')
      expect(rows()[0].get('select').attributes('disabled')).toBeDefined()
      await wrapper.get('[data-testid=ai-apply]').trigger('click'); await flushPromises()
      expect(wrapper.emitted('applied')).toHaveLength(1)
      const center = () => wrapper.get('[data-testid=ai-renal-model-center]').text()
      expect(center()).toContain('LPS (mm): 10.0, -2.0, 18.0')
      await rows()[1].get('input[type=radio]').setValue(true)
      expect(center()).toContain('LPS (mm): -5.0, 11.0, 23.0')
      await rows()[1].get('select').setValue('accepted')
      expect((rows()[0].get('select').element as HTMLSelectElement).value).toBe('pending')
      expect((rows()[1].get('select').element as HTMLSelectElement).value).toBe('accepted')
      const edit = () => wrapper.get('[data-testid=ai-renal-edit]')
      expect(edit().attributes('disabled')).toBeDefined()
      const renalAction = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true)
      await wrapper.setProps({ renalAction })
      await wrapper.get('[data-testid=ai-renal-locate]').trigger('click'); await flushPromises()
      expect(renalAction).toHaveBeenCalledWith('locate', source, lesions[1], expect.any(AbortSignal))
      expect(wrapper.emitted('close')).toBeUndefined()
      expect(edit().attributes('disabled')).toBeUndefined()
      await edit().trigger('click'); await flushPromises()
      expect(renalAction).toHaveBeenLastCalledWith('edit', source, lesions[1], expect.any(AbortSignal))
      expect(wrapper.emitted('close')).toHaveLength(1)
      await wrapper.setProps({ target: { viewId: 'other', seriesId: 'other', phaseId: null, confirmed: true, editing: false } })
      await flushPromises()
      expect(rows()).toHaveLength(0)
      expect(wrapper.find('[data-testid=ai-renal-model-center]').exists()).toBe(false)
    } finally { wrapper.unmount() }
  })
  it('gates each handoff on current workspace readiness without replaying a blocked click', async () => {
    const { wrapper } = await renalSetup()
    const locateReady = ref(false), editReady = ref(false)
    const renalActionReady = vi.fn((action: 'locate' | 'edit') => (action === 'locate' ? locateReady : editReady).value)
    const renalAction = vi.fn().mockResolvedValue(true)
    const button = (action: string) => wrapper.get(`[data-testid=ai-renal-${action}]`)
    try {
      await wrapper.setProps({ renalAction, renalActionReady })
      await wrapper.get('[data-testid=ai-start]').trigger('click'); await flushPromises()
      await wrapper.get('[data-testid=ai-apply]').trigger('click'); await flushPromises()
      for (const action of ['locate', 'edit']) {
        expect(renalActionReady).toHaveBeenCalledWith(action, source, lesions[0])
        expect(button(action).attributes('disabled')).toBeDefined()
        await button(action).trigger('click')
      }
      locateReady.value = true
      await wrapper.vm.$nextTick()
      expect(button('locate').attributes('disabled')).toBeUndefined()
      expect(button('edit').attributes('disabled')).toBeDefined()
      locateReady.value = false
      ;(button('locate').element as HTMLButtonElement).click()
      editReady.value = true
      await wrapper.vm.$nextTick()
      expect(renalAction).not.toHaveBeenCalled()
      expect(button('edit').attributes('disabled')).toBeUndefined()
      await button('edit').trigger('click')
      expect(renalAction).toHaveBeenCalledExactlyOnceWith('edit', source, lesions[0], expect.any(AbortSignal))
    } finally { wrapper.unmount() }
  })
  it('opens a prior applied report read-only without applying or controlling the next job', async () => {
    const { wrapper, api } = await renalSetup()
    try {
      const proof = ref(true)
      await wrapper.setProps({ matchesReportFrame: () => proof.value })
      await wrapper.get('[data-testid=ai-start]').trigger('click'); await flushPromises()
      await wrapper.get('[data-testid=ai-apply]').trigger('click'); await flushPromises()
      await wrapper.findAll('[data-testid=ai-renal-lesion]')[1].get('select').setValue('rejected')
      vi.mocked(api.start).mockResolvedValue({ ...running, id: 'second' })
      await wrapper.get('[data-testid=ai-start]').trigger('click'); await flushPromises()
      await wrapper.get('[data-testid=renal-history-select]').setValue('j')
      const report = wrapper.get('[data-testid=renal-history-report]')
      expect(report.text()).toMatch(/Rejected|已拒绝/)
      expect(report.text()).toContain('0.078')
      expect(report.find('button, input, select').exists()).toBe(false)
      expect(api.start).toHaveBeenCalledTimes(2)
      expect(api.apply).toHaveBeenCalledTimes(1)
      expect(api.cancel).not.toHaveBeenCalled()
      setCtAiEnabled(false); await flushPromises()
      wrapper.vm.openReport(); await flushPromises()
      expect(wrapper.get('[data-testid=renal-history-report]').isVisible()).toBe(true)
      expect(wrapper.find('[data-testid=ai-start]').exists()).toBe(false)
      proof.value = false; await flushPromises()
      expect(wrapper.find('[role=dialog]').exists()).toBe(false)
    } finally { wrapper.unmount() }
  })
  it('does not close a reopened dialog for an earlier workspace handoff', async () => {
    const { wrapper } = await renalSetup()
    try {
      let finish!: (accepted: boolean) => void
      const action = vi.fn((_action, _source, _lesion, _signal: AbortSignal) => new Promise<boolean>(resolve => { finish = resolve }))
      await wrapper.setProps({ renalAction: action })
      await wrapper.get('[data-testid=ai-start]').trigger('click'); await flushPromises()
      await wrapper.get('[data-testid=ai-apply]').trigger('click'); await flushPromises()
      await wrapper.get('[data-testid=ai-renal-edit]').trigger('click')
      await wrapper.setProps({ isOpen: false })
      expect(action.mock.calls[0][3].aborted).toBe(true)
      await wrapper.setProps({ isOpen: true }); await flushPromises()
      finish(true); await flushPromises()
      expect(wrapper.emitted('close')).toBeUndefined()
    } finally { wrapper.unmount() }
  })
})
