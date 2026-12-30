import { mount } from '@vue/test-utils'
import { describe, expect, it, vi } from 'vitest'
import { defineComponent, h } from 'vue'
import ViewUnavailableDialog from './ViewUnavailableDialog.vue'

vi.mock('vuetify/components', () => ({
  VBtn: defineComponent({
    name: 'VBtn',
    emits: ['click'],
    setup(_, { attrs, emit, slots }) {
      return () => h('button', { ...attrs, type: 'button', onClick: () => emit('click') }, slots.default?.())
    }
  }),
  VCard: defineComponent({
    name: 'VCard',
    setup(_, { attrs, slots }) {
      return () => h('section', attrs, slots.default?.())
    }
  }),
  VDialog: defineComponent({
    name: 'VDialog',
    props: ['modelValue'],
    emits: ['update:modelValue'],
    setup(props, { attrs, slots }) {
      return () => props.modelValue ? h('div', attrs, slots.default?.()) : null
    }
  })
}))

vi.mock('../../composables/ui/useUiLocale', async () => {
  const { ref } = await import('vue')
  return {
    useUiLocale: () => ({ locale: ref('zh-CN') })
  }
})

describe('ViewUnavailableDialog', () => {
  it('explains a conflicting phase without reflecting any server identifiers', async () => {
    const wrapper = mount(ViewUnavailableDialog, {
      props: {
        notice: { viewType: '4D', blockedCode: 'phase-source-conflict', detail: 'issued /private/123' },
        web: true
      },
      global: { stubs: { AppIcon: { template: '<span />' } } }
    })
    expect(wrapper.text()).toContain('4D 时相来源冲突')
    expect(wrapper.text()).toContain('同一影像标识')
    expect(wrapper.text()).toContain('新标签页')
    expect(wrapper.html()).not.toContain('private')
    expect(wrapper.get('a').attributes()).toMatchObject({
      href: location.origin + location.pathname, target: '_blank', rel: 'noopener noreferrer', referrerpolicy: 'no-referrer'
    })
    await wrapper.setProps({ web: false })
    expect(wrapper.text()).toContain('核对来源')
    expect(wrapper.text()).not.toContain('新标签页')
    expect(wrapper.find('a').exists()).toBe(false)
    await wrapper.setProps({ web: true, notice: { viewType: '4D', blockedCode: 'not-four-d-series' } })
    expect(wrapper.find('a').exists()).toBe(false)
    expect(wrapper.text()).not.toContain('同一影像标识')
    wrapper.unmount()
  })

  it('shows a localized geometry reason and backend technical detail', () => {
    const wrapper = mount(ViewUnavailableDialog, {
      props: {
        notice: {
          viewType: '4D',
          blockedCode: 'phase-mpr-unavailable',
          detail: 'Phase 25%: irregular slice spacing.'
        }
      },
      global: {
        stubs: {
          AppIcon: { template: '<span />' }
        }
      }
    })

    expect(wrapper.get('[data-testid="view-unavailable-dialog"]').text()).toContain('无法打开 4D 视图')
    expect(wrapper.text()).toContain('每个相位都能构建 MPR')
    expect(wrapper.text()).toContain('Phase 25%: irregular slice spacing.')
  })

  it('can be dismissed from the close and acknowledge buttons', async () => {
    const wrapper = mount(ViewUnavailableDialog, {
      props: {
        notice: { viewType: 'MPR', blockedCode: 'irregular-slice-spacing' }
      },
      global: {
        stubs: {
          AppIcon: { template: '<span />' }
        }
      }
    })

    await wrapper.get('[data-testid="view-unavailable-close"]').trigger('click')
    await wrapper.get('[data-testid="view-unavailable-acknowledge"]').trigger('click')

    expect(wrapper.emitted('close')).toHaveLength(2)
  })

  it.each([
    ['phase-geometry-mismatch', '时相之间的空间几何不匹配'],
    ['non-hu-ct', '可在 2D 视图中查看源数值'],
    ['missing-sop-instance-uid', '缺少有效的 SOPInstanceUID'],
    ['missing-image-size', '缺少有效的行列尺寸'],
    ['mixed-image-size', '切片行列尺寸不一致'],
    ['mixed-frame-of-reference', '参考坐标系不一致'],
    ['missing-pixel-spacing', '缺少有效的 PixelSpacing'],
    ['mixed-pixel-spacing', 'PixelSpacing 不一致'],
    ['invalid-spatial-geometry', '无效的空间坐标或方向信息']
  ])('localizes the volume geometry block code %s', (blockedCode, message) => {
    const wrapper = mount(ViewUnavailableDialog, {
      props: {
        notice: { viewType: 'MPR', blockedCode }
      },
      global: {
        stubs: {
          AppIcon: { template: '<span />' }
        }
      }
    })

    expect(wrapper.text()).toContain(message)
  })
})
