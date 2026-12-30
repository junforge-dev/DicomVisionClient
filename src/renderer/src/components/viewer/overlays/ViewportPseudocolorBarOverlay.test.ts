import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import ViewportPseudocolorBarOverlay from './ViewportPseudocolorBarOverlay.vue'

describe('ViewportPseudocolorBarOverlay', () => {
  it.each([320, 390, 419, 420, 844, 1366])('keeps the ramp clear of the left orientation label at %ipx', stageWidth => {
    const wrapper = mount(ViewportPseudocolorBarOverlay, {
      props: { stageWidth, stageHeight: 420, pseudocolorPreset: 'bw' }
    })
    const host = wrapper.get<HTMLElement>('.pointer-events-none').element
    const ramp = wrapper.get<HTMLElement>('.viewport-pseudocolor-bar').element
    expect(parseFloat(host.style.left)).toBeGreaterThan(0)
    expect(parseFloat(host.style.left) + parseFloat(ramp.style.width)).toBeLessThanOrEqual(12)
    wrapper.unmount()
  })

  it.each([
    [135, 273, 164, 34],
    [145, 273, 164, 36],
    [161, 253, 144, 41],
    [184, 303, 194, 46],
    [135, 227, 118, 34]
  ])('keeps both window values clear of the ruler at %i × %i', async (stageWidth, stageHeight, top, left) => {
    const wrapper = mount(ViewportPseudocolorBarOverlay, {
      props: { stageWidth, stageHeight, pseudocolorPreset: 'bw', windowInfo: { ww: 1500, wl: -600 },
        scalePosition: { top, left }, leftOrientation: 'R' }
    })
    const host = wrapper.get<HTMLElement>('.pointer-events-none').element
    const ramp = wrapper.get<HTMLElement>('.viewport-pseudocolor-bar').element
    expect(wrapper.vm.upperLabel?.top).toBe(parseFloat(host.style.top) - 7)
    const end = () => parseFloat(host.style.top) + parseFloat(ramp.style.height)
    const bottom = Array.from(host.children).find(el => el.textContent?.trim() === '-1350') as HTMLElement
    expect(bottom).toBeDefined()
    expect(host.textContent).toContain('150')
    expect(end() + 7).toBeLessThan(top)
    expect(parseFloat(ramp.style.height)).toBeGreaterThanOrEqual(28)
    if (Math.abs(stageHeight / 2 - end()) < 20) expect(parseFloat(bottom.style.left)).toBeGreaterThan(28)
    const first = end()
    await wrapper.setProps({ windowInfo: { ww: 0.07, wl: 0.035 }, valueDecimalPlaces: 2 })
    expect(wrapper.text()).toContain('0.07')
    expect(wrapper.text()).toContain('0.00')
    expect(end()).toBe(first)
    await wrapper.setProps({ scalePosition: undefined })
    expect(end()).toBeGreaterThan(first)
    wrapper.unmount()
  })

  it('reserves more room for precise upper limits in a short viewport', async () => {
    const wrapper = mount(ViewportPseudocolorBarOverlay, {
      props: { stageWidth: 375, stageHeight: 321, pseudocolorPreset: 'bw', windowInfo: { ww: 512, wl: 0 } }
    })
    expect(wrapper.vm.upperLabel?.inset).toBe(72)
    await wrapper.setProps({ windowInfo: { ww: 0.00001234, wl: 310.335 } })
    expect(wrapper.text()).toContain('310.33500617')
    expect(wrapper.vm.upperLabel?.inset).toBeGreaterThan(104)
    wrapper.unmount()
  })

  it('renders a vertical preset gradient with current window bounds', () => {
    const wrapper = mount(ViewportPseudocolorBarOverlay, {
      props: {
        stageWidth: 400,
        stageHeight: 300,
        pseudocolorPreset: 'bw',
        windowInfo: {
          ww: 350,
          wl: 40
        }
      }
    })

    expect(wrapper.text()).toContain('215')
    expect(wrapper.text()).toContain('-135')
    const barStyle = wrapper.get('.rounded-\\[2px\\]').attributes('style')
    expect(barStyle).toContain('width: 6px')
    expect(barStyle).toContain('height: 126px')
    expect(wrapper.get('.pointer-events-none').attributes('style')).toContain('top: 97px')
    expect(barStyle).toContain('--viewport-pseudocolor-gradient: linear-gradient(0deg')
    wrapper.unmount()
  })

  it('uses the larger compact width on desktop-sized stages', () => {
    const wrapper = mount(ViewportPseudocolorBarOverlay, {
      props: {
        stageWidth: 500,
        stageHeight: 300,
        pseudocolorPreset: 'bw'
      }
    })

    expect(wrapper.get('.rounded-\\[2px\\]').attributes('style')).toContain('width: 8px')
    wrapper.unmount()
  })

  it.each([
    [0, 0.001, 2],
    [0.7501, 0.7502, 2],
    [0.7501, 0.7502, null],
    [0.750001, 0.750003, null],
    [-0.7502, -0.7501, 2],
    [10.00001, 10.00002, null]
  ] as const)('keeps distinct ramp limits %s and %s with precision %s', (low, high, valueDecimalPlaces) => {
    const wrapper = mount(ViewportPseudocolorBarOverlay, {
      props: {
        stageWidth: 320,
        stageHeight: 340,
        pseudocolorPreset: 'hotmetal',
        valueDecimalPlaces,
        windowInfo: { ww: high - low, wl: (high + low) / 2 }
      }
    })
    const lines = wrapper.findAll('.whitespace-nowrap').map(el => Number(el.text()))
    expect(lines).toEqual([high, low])
    wrapper.unmount()
  })

  it('keeps sub-unit PET display bounds legible', () => {
    const wrapper = mount(ViewportPseudocolorBarOverlay, {
      props: {
        stageWidth: 500,
        stageHeight: 300,
        pseudocolorPreset: 'hotmetal',
        windowInfo: {
          ww: 0.07,
          wl: 0.035
        },
        valueDecimalPlaces: 2
      }
    })

    expect(wrapper.text()).toContain('0.07')
    expect(wrapper.text()).toContain('0.00')
    wrapper.unmount()
  })

  it('keeps the bar visible without labels when window info is unavailable', () => {
    const wrapper = mount(ViewportPseudocolorBarOverlay, {
      props: {
        stageWidth: 400,
        stageHeight: 300,
        pseudocolorPreset: 'rainbow'
      }
    })

    expect(wrapper.find('.pointer-events-none').exists()).toBe(true)
    expect(wrapper.text()).toBe('')
    wrapper.unmount()
  })

  it('caps a tall MPR bar inside dynamic corner-information safe areas', () => {
    const wrapper = mount(ViewportPseudocolorBarOverlay, {
      props: {
        stageWidth: 900,
        stageHeight: 870,
        pseudocolorPreset: 'bw'
      }
    })

    expect(wrapper.get('.rounded-\\[2px\\]').attributes('style')).toContain('height: 360px')
    expect(wrapper.get('.pointer-events-none').attributes('style')).toContain('top: 285px')
    wrapper.unmount()
  })

  it('hides on tiny stages or missing presets', () => {
    const tiny = mount(ViewportPseudocolorBarOverlay, {
      props: {
        stageWidth: 80,
        stageHeight: 100,
        pseudocolorPreset: 'bw'
      }
    })
    expect(tiny.find('.pointer-events-none').exists()).toBe(false)
    tiny.unmount()

    const missingPreset = mount(ViewportPseudocolorBarOverlay, {
      props: {
        stageWidth: 400,
        stageHeight: 300
      }
    })
    expect(missingPreset.find('.pointer-events-none').exists()).toBe(false)
    missingPreset.unmount()
  })
})
