import { mount } from '@vue/test-utils'
import { describe, expect, it, vi } from 'vitest'
import ViewportScaleBarOverlay from './ViewportScaleBarOverlay.vue'

vi.mock('../../../composables/ui/useUiPreferences', () => ({
  useUiPreferences: () => ({
    scaleBarPreference: {
      value: {
        enabled: true,
        color: '#ffffff'
      }
    }
  })
}))

describe('ViewportScaleBarOverlay', () => {
  it('outlines the scale ink without changing the calibrated positions or foreground', async () => {
    const wrapper = mount(ViewportScaleBarOverlay, {
      props: { stageWidth: 400, stageHeight: 300, scaleBar: { lengthNorm: 0.25, label: '10 cm' } }
    })
    for (const [colorOverride, outline] of [[null, 'black'], ['#132033', 'white'], ['#000', 'white'], ['#5f5f5f', 'white'], ['#606060', 'black']] as const) {
      await wrapper.setProps({ colorOverride })
      const label = wrapper.get<HTMLElement>('[data-png-scale-label]').element
      const marks = wrapper.findAll<HTMLElement>('[data-png-scale-mark]').map(el => el.element)
      expect(label.style.textShadow.split(',')).toHaveLength(4)
      expect(label.style.textShadow).toContain(outline)
      expect(marks[0]!.style.backgroundColor).toBe(label.style.color)
      expect(marks.every(el => el.style.boxShadow.includes(outline))).toBe(true)
      expect(marks[11]!.style.left).toBe('100px')
    }
    wrapper.unmount()
  })

  it('uses the presented image width and hides an unconfirmed or too-small scale', async () => {
    const wrapper = mount(ViewportScaleBarOverlay, {
      props: { stageWidth: 844, stageHeight: 247, imageWidth: 150, scaleBar: { lengthNorm: 0.2, label: '2 cm' } }
    })
    expect(wrapper.get<HTMLElement>('[data-png-scale]').element.style.width).toBe('30px')
    for (const imageWidth of [0, 20, Number.NaN]) {
      await wrapper.setProps({ imageWidth })
      expect(wrapper.find('[data-png-scale]').exists()).toBe(false)
    }
    wrapper.unmount()
  })

  it('preserves calibrated width when direction labels and corner text share the bottom edge', async () => {
    const wrapper = mount(ViewportScaleBarOverlay, {
      props: {
        stageWidth: 265, stageHeight: 564, scaleBar: { lengthNorm: 0.2, label: '2 cm' },
        orientation: { top: 'A', bottom: 'P', left: 'R', right: 'L' }
      }
    })
    const scale = () => wrapper.get<HTMLElement>('[data-png-scale]').element
    expect(parseFloat(scale().style.top) + 34).toBeLessThanOrEqual(564 - 36)
    await wrapper.setProps({ cornerInsets: { top: 56, bottom: 89 } })
    expect(parseFloat(scale().style.top) + 34).toBeLessThanOrEqual(564 - 89)
    expect(scale().style.left).toBe('106px')
    const marks = wrapper.findAll<HTMLElement>('[data-png-scale-mark]')
    expect(marks).toHaveLength(12)
    expect(marks[0]!.element.parentElement!.style.width).toBe('53px')
    expect(wrapper.get('[data-png-scale-label]').text()).toBe('2 cm')
    await wrapper.setProps({ cornerInsets: undefined })
    expect(parseFloat(scale().style.top) + 34).toBeLessThanOrEqual(564 - 36)
    wrapper.unmount()
  })

  it('omits the whole ruler when it cannot fit and restores it after resizing', async () => {
    const wrapper = mount(ViewportScaleBarOverlay, {
      props: {
        stageWidth: 250, stageHeight: 120, scaleBar: { lengthNorm: 0.2, label: '5 cm' },
        cornerInsets: { top: 46, bottom: 53 }
      }
    })
    expect(wrapper.find('[data-png-scale]').exists()).toBe(false)
    await wrapper.setProps({ stageHeight: 190 })
    expect(wrapper.findAll('[data-png-scale-mark]')).toHaveLength(12)
    await wrapper.setProps({ stageHeight: 33, cornerInsets: undefined })
    expect(wrapper.find('[data-png-scale]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('keeps a wide viewport clear of the corners without raising the ruler into the image', () => {
    const wrapper = mount(ViewportScaleBarOverlay, {
      props: {
        stageWidth: 1200, stageHeight: 560, scaleBar: { lengthNorm: 0.2, label: '2 cm' },
        cornerInsets: { top: 60, bottom: 80 }
      }
    })
    expect(wrapper.get<HTMLElement>('[data-png-scale]').element.style.top).toBe('514px')
    wrapper.unmount()
  })

  it('anchors the scale bar to the viewport bottom instead of the image frame', async () => {
    const wrapper = mount(ViewportScaleBarOverlay, {
      props: {
        stageWidth: 400,
        stageHeight: 300,
        scaleBar: {
          lengthNorm: 0.25,
          label: '10 cm'
        }
      }
    })

    const scaleBar = wrapper.find('.pointer-events-none')
    expect(scaleBar.attributes('style')).toContain('left: 150px')
    expect(scaleBar.attributes('style')).toContain('top: 254px')

    await wrapper.setProps({
      imageFrame: {
        left: 120,
        top: 80,
        width: 160,
        height: 90
      }
    } as never)

    expect(scaleBar.attributes('style')).toContain('left: 150px')
    expect(scaleBar.attributes('style')).toContain('top: 254px')
    wrapper.unmount()
  })
})
