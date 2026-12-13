import { mount } from '@vue/test-utils'
import { expect, it, vi } from 'vitest'
import { ref } from 'vue'
import OrganMaskPanel from './OrganMaskPanel.vue'
import { ORGAN_MASKS } from '../../../composables/segmentation/useOrganMasks'
import { SINGLE_CT_ACTIVITY } from '../../../composables/segmentation/singleCtActivity'
import { setCtAiEnabled } from '../../../composables/ui/ctAiPreference'
import { descriptor, fixture, plane } from '../../../composables/segmentation/useOrganMasks.test'

const locale = ref('zh-CN')
const panelHistory = () => ({ canUndo: ref(false), canRedo: ref(true), moveHistory: vi.fn(), startBrushOnSelection: vi.fn() })
vi.mock('../../../composables/ui/useUiLocale', () => ({ useUiLocale: () => ({ locale }) }))

it('opens local AI settings from a disconnected desktop mask panel', async () => {
  const { state, stop } = fixture()
  state.error.value = 'local_ai_unavailable'
  const wrapper = mount(OrganMaskPanel, { props: { closable: true }, global: {
    provide: { [ORGAN_MASKS as symbol]: state }
  } })
  try {
    await wrapper.get('[data-testid="organ-mask-open-ai-settings"]').trigger('click')
    expect(wrapper.emitted('openSettings')).toHaveLength(1)
  } finally { wrapper.unmount(); stop() }
})

it('localizes untouched organ codes without changing stored or custom names', async () => {
  const { state, api, stop } = fixture()
  vi.mocked(api.descriptor).mockResolvedValue({ ...descriptor, masks: descriptor.masks.map(mask => ({ ...mask, label: 'liver' })) })
  state.present(plane); await state.idle()
  const wrapper = mount(OrganMaskPanel, { global: { provide: { [ORGAN_MASKS as symbol]: state } } })
  try {
    const name = () => (wrapper.get('[data-testid="organ-mask-name-m"]').element as HTMLInputElement).value
    expect(name()).toBe('肝脏 / liver')
    expect(state.masks.value[0].label).toBe('liver')
    locale.value = 'en-US'; await wrapper.vm.$nextTick()
    expect(name()).toBe('liver')
    expect(api.style).not.toHaveBeenCalled()
    await state.style('m', { label: 'Renamed' })
    locale.value = 'zh-CN'; await wrapper.vm.$nextTick()
    expect(name()).toBe('Renamed')
  } finally { wrapper.unmount(); stop(); locale.value = 'zh-CN' }
})

it('shows revisioned organ selection, local opacity, and protected explicit-ID style', async () => {
  const { state, api, stop } = fixture()
  state.present(plane); await state.idle()
  const wrapper = mount(OrganMaskPanel, { global: { provide: { [ORGAN_MASKS as symbol]: state } } })
  await wrapper.get('[data-testid="organ-mask-select-m"]').trigger('click')
  await wrapper.get('[data-testid="organ-mask-opacity"]').setValue('60')
  expect(state.selectedId.value).toBe('m'); expect(state.opacity.value).toBe(.6)
  await wrapper.get('[data-testid="organ-mask-name-m"]').setValue('Renamed')
  await wrapper.get('[data-testid="organ-mask-name-m"]').trigger('change')
  await state.idle()
  expect(api.style).toHaveBeenCalledWith(expect.objectContaining({ mask_id: 'm', expected_mask_revision: 1, expected_collection_revision: 1, label: 'Renamed' }))
  expect(api.sample).toHaveBeenCalledTimes(1)
  state.present(null, 'ax'); await wrapper.vm.$nextTick()
  expect(wrapper.get('[data-testid="organ-mask-name-m"]').attributes('disabled')).toBeDefined()
  wrapper.unmount(); stop()
})

it('locks standalone detector and radiomics during another CT worker but preserves selection',async()=>{
  setCtAiEnabled(true)
  const {state,stop}=fixture(), active=ref(true)
  const detect=vi.spyOn(state,'detectNodules'), measure=vi.spyOn(state,'measure')
  const wrapper=mount(OrganMaskPanel,{global:{provide:{[ORGAN_MASKS as symbol]:state,[SINGLE_CT_ACTIVITY as symbol]:active}}})
  try {
    state.present(plane); await state.idle()
    await wrapper.get('[data-testid=organ-mask-select-m]').trigger('click')
    const radio=wrapper.findAll('button').find(b=>b.text().includes('影像组学'))!
    const lung=wrapper.get('[data-testid=nodule-detect]')
    for(const b of [radio,lung]) {expect(b.attributes('disabled')).toBeDefined(); await b.trigger('click')}
    expect(detect).not.toHaveBeenCalled(); expect(measure).not.toHaveBeenCalled()
    active.value=false; await wrapper.vm.$nextTick()
    for(const b of [radio,lung]) expect(b.attributes('disabled')).toBeUndefined()
  } finally {wrapper.unmount();stop();setCtAiEnabled(false)}
})

it('keeps source history available without masks and hands off only a successful desktop edit', async () => {
  const { state, api, stop } = fixture()
  const history = panelHistory()
  const wrapper = mount(OrganMaskPanel, { props: { closable: true }, global: {
    provide: { [ORGAN_MASKS as symbol]: { ...state, ...history } }
  } })
  try {
    expect(wrapper.get('[data-testid="organ-mask-undo"]').attributes('disabled')).toBeDefined()
    await wrapper.get('[data-testid="organ-mask-redo"]').trigger('click')
    expect(history.moveHistory).toHaveBeenCalledWith('redo')
    state.present(plane); await state.idle()
    await wrapper.get('[data-testid="organ-mask-select-m"]').trigger('click')
    const edit = wrapper.get('[data-testid="organ-mask-edit"]')
    await edit.trigger('click')
    expect(wrapper.emitted('close')).toBeUndefined()
    history.startBrushOnSelection.mockReturnValue(true)
    await edit.trigger('click')
    expect(wrapper.emitted('close')).toHaveLength(1)
    vi.mocked(api.style).mockResolvedValueOnce({ id: 'hide', source_key: descriptor.source_key,
      collection_revision: 2, mask_epoch: 2, mask_ids: ['m'], masks: [{ ...descriptor.masks[0], visible: false, revision: 2 }] })
    await state.style('m', { visible: false })
    await wrapper.vm.$nextTick()
    expect(edit.attributes('disabled')).toBeDefined()
  } finally { wrapper.unmount(); stop() }
})
