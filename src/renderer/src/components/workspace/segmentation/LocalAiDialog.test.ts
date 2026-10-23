import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, describe, expect, it, vi } from 'vitest'
import LocalAiDialog from './LocalAiDialog.vue'
import type { LocalAiApi } from '../../../services/localAi'
import type { LocalAiJobResponse } from '@shared/generated/backendApi'

const source = { workspace_id: 'w', series_id: 'ct', phase_id: null, data_revision: 'r' }
const running: LocalAiJobResponse = { id: 'j', workspace_id: 'w', source_key: source, state: 'running', stage: 'running', error: null, result_summary: null, expires_at: null, cleanup_state: 'clear' }
function setup() {
  const api: LocalAiApi = {
    capabilities: vi.fn(async () => ({ config_generation: 1, engine_version: '2.18.0', devices: ['mps'], organs: ['liver', 'spleen', 'kidney_left', 'kidney_right', 'aorta'], model_ready: true, reason: null })),
    target: vi.fn(async () => ({ eligible: true, reason: null, source_key: source, collection_revision: 0, submission_epoch: 'epoch-1' })),
    start: vi.fn(), get: vi.fn(), cancel: vi.fn(), discard: vi.fn(), apply: vi.fn()
  }
  const wrapper = mount(LocalAiDialog, { props: { isOpen: true, target: { viewId: 'ax', seriesId: 'ct', phaseId: null, confirmed: true, editing: false }, api }, global: { stubs: { Teleport: true } } })
  return { wrapper, api }
}
afterEach(() => vi.useRealTimers())
describe('Automatic organ selection', () => {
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
