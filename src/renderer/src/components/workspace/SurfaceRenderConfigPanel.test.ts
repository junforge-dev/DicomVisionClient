import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import { createDefaultSurfaceRenderConfig } from '../../composables/workspace/volume/surfaceRenderConfig'
import SurfaceRenderConfigPanel from './SurfaceRenderConfigPanel.vue'

function panel(isoValue: number) {
  const config = { ...createDefaultSurfaceRenderConfig(), isoValue }
  return mount(SurfaceRenderConfigPanel, { props: { config, sourceViewId: 'volume-A' } })
}

describe('surface threshold in confirmed source units', () => {
  it('retains CT range, step and optional unit independently of the table control', async () => {
    const wrapper = panel(520)
    try {
      const unverified = wrapper.get<HTMLInputElement>('input[type=number]')
      expect(unverified.attributes('aria-label')).not.toContain('HU')
      await wrapper.setProps({ volumeValueUnit: 'HU' })
      const range = wrapper.get<HTMLInputElement>('input[type=range]')
      expect(range.attributes('aria-label')).toContain('(HU)')
      expect([range.element.min, range.element.max, range.element.step]).toEqual(['-2000', '4000', '1'])
      await range.setValue('519')
      expect(wrapper.emitted('configChange')).toEqual([[expect.objectContaining({ isoValue: 519 }), 'volume-A']])
      await wrapper.setProps({ volumeValueUnit: null })
      expect(wrapper.text()).not.toContain('HU')
    } finally { wrapper.unmount() }
  })

  it.each([
    [7677.405, '7676.405', 'Enter'],
    [150, '6001', 'blur'],
    [-2876.25, '-2875.875', 'blur'],
    [0.0018119637686759235, '0.00000021', 'Enter']
  ] as const)('commits %f once and keeps the displayed value until the reply', async (start, text, action) => {
    const wrapper = panel(start)
    try {
      const input = wrapper.find<HTMLInputElement>('input[type=number]')
      expect(input.element.valueAsNumber).toBe(start)
      expect(input.attributes('inputmode')).toBe('decimal')
      input.element.value = text
      await input.trigger('input')
      expect(wrapper.emitted('configChange')).toBeUndefined()
      if (action === 'Enter') await input.trigger('keydown', { key: 'Enter' })
      await input.trigger('blur')
      await input.trigger('change')
      expect(wrapper.emitted('configChange')).toEqual([[
        expect.objectContaining({ isoValue: Number(text) }), 'volume-A'
      ]])
      expect(input.element.valueAsNumber).toBe(start)
      await wrapper.setProps({ config: { ...createDefaultSurfaceRenderConfig(), isoValue: Number(text) } })
      expect(input.element.valueAsNumber).toBe(Number(text))
      expect(wrapper.text()).not.toContain('HU')
    } finally { wrapper.unmount() }
  })

  it.each(['escape', 'view', 'preset', 'updated', 'rejected'] as const)(
    'discards the draft on %s without writing to another source',
    async reason => {
      const start = 7677.405
      const wrapper = panel(start)
      try {
        const input = wrapper.find<HTMLInputElement>('input[type=number]')
        input.element.value = reason === 'rejected' ? '1e90' : '7521.450'
        await input.trigger('input')
        if (reason === 'escape') await input.trigger('keydown', { key: 'Escape' })
        if (reason === 'view') await wrapper.setProps({ sourceViewId: 'volume-B' })
        if (reason === 'preset') await wrapper.setProps({
          config: { ...createDefaultSurfaceRenderConfig(), preset: 'highDensity', isoValue: start }
        })
        if (reason === 'updated') await wrapper.setProps({
          config: { ...createDefaultSurfaceRenderConfig(), isoValue: start + 2 }
        })
        await input.trigger('change')
        await input.trigger('blur')
        expect(wrapper.emitted('configChange')).toBeUndefined()
        expect(input.element.valueAsNumber).toBe(reason === 'updated' ? start + 2 : start)
        expect(wrapper.find('[role=alert]').exists()).toBe(reason === 'rejected')
      } finally { wrapper.unmount() }
    }
  )
})
