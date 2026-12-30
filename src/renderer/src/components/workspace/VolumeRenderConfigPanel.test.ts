import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import { createDefaultVolumeRenderConfig } from '../../composables/workspace/volume/volumeRenderConfig'
import type { VolumeRenderConfig } from '../../types/viewer'
import VolumeRenderConfigPanel from './VolumeRenderConfigPanel.vue'

function render(preset: string, ww: number, wl: number) {
  const config = createDefaultVolumeRenderConfig(preset)
  config.layers = [{ ...config.layers.find(layer => layer.enabled)!, ww, wl }]
  const wrapper = mount(VolumeRenderConfigPanel, { props: { config } })
  const [width, level] = wrapper.findAll<HTMLInputElement>('input[type=range]')
  return { wrapper, config, width, level }
}

describe('3D transfer controls', () => {
  it.each([
    ['mrDefault', .029832, .006215],
    ['mrMip', .00001234, -.0000028],
    ['mrAngio', 20882.4, 10750.625]
  ] as const)('keeps %s in source units with a stable fine-grained scale', async (preset, ww, wl) => {
    const { wrapper, width, level } = render(preset, ww, wl)
    try {
      expect(width.element.valueAsNumber).toBeCloseTo(ww, 8)
      expect(level.element.valueAsNumber).toBeCloseTo(wl, 8)
      const bounds = [level.element.min, level.element.max]
      const step = Number(level.element.step)
      expect(step).toBeGreaterThan(0)
      expect(step).toBeLessThan(ww / 100)
      expect(level.attributes('aria-valuetext')).toBe(String(wl))
      await level.setValue(String(wl + step))
      const next = wrapper.emitted<[VolumeRenderConfig]>('configChange')![0][0]
      expect(next.layers[0].ww).toBe(ww)
      expect(next.layers[0].wl).toBeCloseTo(wl + step, 9)
      await wrapper.setProps({ config: next })
      expect([level.element.min, level.element.max]).toEqual(bounds)
      const moved = { ...next, layers: [{ ...next.layers[0], wl: wl + 20 * ww }] }
      await wrapper.setProps({ config: moved })
      expect(level.element.valueAsNumber).toBeCloseTo(wl + 20 * ww, 8)
    } finally { wrapper.unmount() }
  })

  it('keeps the existing CT ranges and integer steps', async () => {
    const { wrapper, width, level } = render('bone', 650, 913)
    try {
      expect([width.element.min, width.element.max, width.element.value]).toEqual(['-4000', '6000', '1300'])
      expect([level.element.min, level.element.max, level.element.value]).toEqual(['-2000', '6000', '1826'])
      expect(width.attributes('aria-valuetext')).toBe('650')
      expect(wrapper.text()).not.toContain('HU')
      await wrapper.setProps({ volumeValueUnit: 'HU' })
      expect(width.attributes('aria-label')).toContain('(HU)')
      expect(level.attributes('aria-label')).toContain('(HU)')
      await wrapper.setProps({ volumeValueUnit: null })
      expect(wrapper.text()).not.toContain('HU')
      expect(width.attributes('aria-label')).not.toContain('HU')
      await level.setValue('1828')
      expect(wrapper.emitted<[VolumeRenderConfig]>('configChange')![0][0].layers[0].wl).toBe(914)
    } finally { wrapper.unmount() }
  })
})
