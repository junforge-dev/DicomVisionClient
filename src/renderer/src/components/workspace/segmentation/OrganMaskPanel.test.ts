import { mount } from '@vue/test-utils'
import { expect, it, vi } from 'vitest'
import { ref } from 'vue'
import OrganMaskPanel from './OrganMaskPanel.vue'
import { ORGAN_MASKS } from '../../../composables/segmentation/useOrganMasks'
import { descriptor, fixture, plane } from '../../../composables/segmentation/useOrganMasks.test'

const locale = ref('zh-CN')
vi.mock('../../../composables/ui/useUiLocale', () => ({ useUiLocale: () => ({ locale }) }))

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
