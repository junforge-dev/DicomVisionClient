import { mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import MprMipConfigPanel from './MprMipConfigPanel.vue'
import { createDefaultMprMipConfig, type MprMipConfig } from '../../types/viewer'
import { useUiPreferences } from '../../composables/ui/useUiPreferences'
import { createMprSlabReading, MPR_SLAB_READING } from '../../composables/workspace/views/mprSlabReading'
import type { ViewerTabItem } from '../../types/viewer'

function createEnabledMipConfig(thickness = 12): MprMipConfig {
  const config = createDefaultMprMipConfig()
  return {
    ...config,
    enabled: true,
    viewports: {
      'mpr-ax': { thickness },
      'mpr-cor': { thickness },
      'mpr-sag': { thickness }
    }
  }
}

describe('MprMipConfigPanel', () => {
  beforeEach(() => {
    useUiPreferences().setLocale('en-US')
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  function dragFixture(embedded = false) {
    vi.useFakeTimers()
    const onConfigChange = vi.fn<(config: MprMipConfig, phase?: string) => void>()
    const wrapper = mount(MprMipConfigPanel, {
      attachTo: document.body,
      props: { config: createEnabledMipConfig(10), embedded, onConfigChange },
      global: { stubs: { AppIcon: true, DockInfoPopover: true } }
    })
    const range = () => wrapper.findAll<HTMLInputElement>('input[type="range"]')[2]!
    const move = async (value: number) => {
      range().element.value = String(value)
      await range().trigger('input')
    }
    const calls = () => onConfigChange.mock.calls
      .map(([config, phase]) => [phase, config.viewports['mpr-sag'].thickness])
    return { wrapper, range, move, calls }
  }

  it('closes the reading gate during local debounce without sending another operation, including cancel and unmount', async () => {
    vi.useFakeTimers()
    const config = createEnabledMipConfig(10)
    const tab = { key: 'a', seriesId: 'ct', viewType: 'MPR', mprMipConfig: config,
      viewportViewIds: { 'mpr-ax': 'ax', 'mpr-sag': 'sag' } } as ViewerTabItem
    const slabs = createMprSlabReading(() => tab, vi.fn(), () => tab)
    const onConfigChange = vi.fn()
    const wrapper = mount(MprMipConfigPanel, {
      props: { config, onConfigChange },
      global: { provide: { [MPR_SLAB_READING]: slabs }, stubs: { AppIcon: true, DockInfoPopover: true } }
    })
    const drag = async (mm: number) => {
      const input = wrapper.findAll<HTMLInputElement>('input[type="range"]')[2]!
      await input.trigger('pointerdown', { pointerId: 6 })
      input.element.value = String(mm)
      await input.trigger('input')
      vi.advanceTimersByTime(35)
      expect(slabs.pending('sag')).toBe(mm)
      expect(slabs.pending('ax')).toBeNull()
    }
    try {
      await drag(22)
      window.dispatchEvent(Object.assign(new Event('pointercancel'), { pointerId: 6 }))
      expect(slabs.pending('sag')).toBeNull()
      await wrapper.vm.$nextTick()
      await drag(40)
    } finally { wrapper.unmount() }
    vi.advanceTimersByTime(100)
    expect(slabs.pending('sag')).toBeNull()
    expect(onConfigChange).not.toHaveBeenCalled()
  })

  it('keeps the existing debounce and final move when releasing outside the panel', async () => {
    const { wrapper, range, move, calls } = dragFixture()
    try {
      await range().trigger('pointerdown', { pointerId: 8 })
      for (const value of [16, 17, 18, 19]) {
        await move(value)
        vi.advanceTimersByTime(35)
      }
      expect(calls()).toEqual([])
      window.dispatchEvent(Object.assign(new Event('pointerup'), {pointerId: 9}))
      expect(calls()).toEqual([])
      window.dispatchEvent(Object.assign(new Event('pointerup'), {pointerId: 8}))
      await range().trigger('change')
      vi.advanceTimersByTime(500)
      expect(calls()).toEqual([['move', 19], ['end', 19]])
    } finally { wrapper.unmount() }
  })

  it.each(['pointercancel', 'blur', 'hidden'] as const)('restores the previous target after %s and isolates a late change', async kind => {
    const { wrapper, range, move, calls } = dragFixture()
    try {
      const old = range()
      await old.trigger('pointerdown', { pointerId: 6 })
      await move(17)
      vi.advanceTimersByTime(55)
      await move(29)
      if (kind === 'hidden') {
        const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
        document.dispatchEvent(new Event('visibilitychange'))
        hidden.mockRestore()
      } else {
        window.dispatchEvent(Object.assign(new Event(kind), { pointerId: 6 }))
      }
      await wrapper.vm.$nextTick()
      old.element.value = '29'
      await old.trigger('change')
      vi.advanceTimersByTime(1000)
      expect(calls()).toEqual([['move', 17], ['end', 10]])
      expect(range().element.value).toBe('10')
      await range().trigger('pointerdown')
      await move(21)
      await range().trigger('change')
      expect(calls().at(-1)).toEqual(['end', 21])
    } finally { wrapper.unmount() }
  })

  it('drops an unsubmitted cancellation and accepts a keyboard or assistive change without a press', async () => {
    const { wrapper, range, move, calls } = dragFixture()
    try {
      await range().trigger('pointerdown')
      await move(23)
      await range().trigger('pointercancel')
      vi.advanceTimersByTime(500)
      expect(calls()).toEqual([])
      expect(range().element.value).toBe('10')
      await move(11)
      await range().trigger('change')
      vi.advanceTimersByTime(500)
      expect(calls()).toEqual([['move', 11], ['end', 11]])
    } finally { wrapper.unmount() }
  })

  it.each([true, false])('holds the cancel target while waiting for restoration, embedded=%s', async embedded => {
    const { wrapper, range, move, calls } = dragFixture(embedded)
    try {
      await range().trigger('pointerdown')
      await move(32)
      vi.advanceTimersByTime(60)
      await range().trigger('pointercancel')
      expect(calls()).toEqual([['move', 32], ['end', 10]])
      const late = createEnabledMipConfig(10)
      late.viewports['mpr-sag'].thickness = 32
      await wrapper.setProps({ config: late })
      expect(range().element.value).toBe('10')
      await wrapper.setProps({ config: createEnabledMipConfig(10) })
      await wrapper.setProps({ config: createEnabledMipConfig(18) })
      expect(range().element.value).toBe('18')
    } finally { wrapper.unmount() }
  })

  it.each([true, false])('ignores delayed input from the cancelled range, embedded=%s', async embedded => {
    const { wrapper, range, move, calls } = dragFixture(embedded)
    try {
      const old = range()
      await old.trigger('pointerdown')
      await move(16)
      await old.trigger('pointercancel')
      await range().trigger('pointerdown')
      await move(29)
      old.element.value = '16'
      await old.trigger('input')
      await old.trigger('change')
      expect(calls()).toEqual([])
      expect(range().element.value).toBe('29')
      await range().trigger('change')
      expect(calls()).toEqual([['move', 29], ['end', 29]])
    } finally { wrapper.unmount() }
  })

  it('uses one end for a number field and cleans up pending work on unmount', async () => {
    const { wrapper, range, move, calls } = dragFixture()
    const field = wrapper.findAll<HTMLInputElement>('input[type=number]')[2]!
    await field.trigger('focus')
    field.element.value = '12'
    await field.trigger('input')
    await field.trigger('change')
    await field.trigger('blur')
    await range().trigger('pointerdown')
    await move(19)
    wrapper.unmount()
    window.dispatchEvent(new Event('blur'))
    vi.advanceTimersByTime(500)
    expect(calls()).toEqual([['move', 12], ['end', 12]])
  })

  it('preserves an unconfirmed previous endpoint on a no-op press without leaking a draft', async () => {
    const { wrapper, range, move, calls } = dragFixture()
    try {
      await move(22)
      await range().trigger('change')
      await range().trigger('pointerdown')
      await range().trigger('pointerup')
      expect(range().element.value).toBe('22')
      expect(calls()).toEqual([['move', 22], ['end', 22]])
      await wrapper.setProps({ config: createEnabledMipConfig(10) })
      expect(range().element.value).toBe('22')
    } finally { wrapper.unmount() }
  })

  it('keeps the local slider draft while stale backend config props arrive', async () => {
    vi.useFakeTimers()
    const wrapper = mount(MprMipConfigPanel, {
      props: {
        config: createEnabledMipConfig(12)
      },
      global: {
        stubs: {
          AppIcon: true
        }
      }
    })

    const slider = wrapper.find<HTMLInputElement>('input[type="range"]')
    expect(slider.attributes('min')).toBe('0')
    expect(slider.attributes('max')).toBe('100')
    await slider.trigger('pointerdown')
    slider.element.value = '24'
    await slider.trigger('input')

    expect(wrapper.emitted('configChange')).toBeUndefined()
    expect(slider.element.value).toBe('24')

    vi.advanceTimersByTime(50)

    expect(wrapper.emitted('configChange')?.at(-1)).toEqual([
      expect.objectContaining({
        viewports: expect.objectContaining({
          'mpr-ax': { thickness: 24 }
        })
      }),
      'move'
    ])

    await wrapper.setProps({
      config: createEnabledMipConfig(12)
    })

    expect(slider.element.value).toBe('24')

    slider.element.value = '30'
    await slider.trigger('change')

    expect(wrapper.emitted('configChange')?.at(-1)).toEqual([
      expect.objectContaining({
        viewports: expect.objectContaining({
          'mpr-ax': { thickness: 30 }
        })
      }),
      'end'
    ])
  })

  it('starts the next thickness drag from the submitted local value while backend props are stale', async () => {
    vi.useFakeTimers()
    const wrapper = mount(MprMipConfigPanel, {
      props: {
        config: createEnabledMipConfig(12)
      },
      global: {
        stubs: {
          AppIcon: true
        }
      }
    })

    const slider = wrapper.find<HTMLInputElement>('input[type="range"]')
    await slider.trigger('pointerdown')
    slider.element.value = '24'
    await slider.trigger('input')
    slider.element.value = '24'
    await slider.trigger('change')

    expect(wrapper.emitted('configChange')?.at(-1)).toEqual([
      expect.objectContaining({
        viewports: expect.objectContaining({
          'mpr-ax': { thickness: 24 }
        })
      }),
      'end'
    ])

    await wrapper.setProps({
      config: createEnabledMipConfig(12)
    })

    expect(slider.element.value).toBe('24')

    await slider.trigger('pointerdown')
    expect(slider.element.value).toBe('24')

    slider.element.value = '36'
    await slider.trigger('input')
    vi.advanceTimersByTime(50)

    expect(wrapper.emitted('configChange')?.at(-1)).toEqual([
      expect.objectContaining({
        viewports: expect.objectContaining({
          'mpr-ax': { thickness: 36 }
        })
      }),
      'move'
    ])
  })

  it('resets all viewport thickness values to the default 10mm', async () => {
    const wrapper = mount(MprMipConfigPanel, {
      props: {
        config: createEnabledMipConfig(42)
      },
      global: {
        stubs: {
          AppIcon: true
        }
      }
    })

    await wrapper.find('[data-testid="mpr-mip-reset"]').trigger('click')

    expect(wrapper.emitted('configChange')?.at(-1)).toEqual([
      expect.objectContaining({
        viewports: {
          'mpr-ax': { thickness: 10 },
          'mpr-cor': { thickness: 10 },
          'mpr-sag': { thickness: 10 }
        }
      }),
      'end'
    ])
  })

  it('uses a full embedded layout without the compact collapse control', async () => {
    const wrapper = mount(MprMipConfigPanel, {
      props: {
        config: createEnabledMipConfig(42),
        embedded: true
      },
      global: {
        stubs: {
          AppIcon: true
        }
      }
    })

    expect(wrapper.classes()).toContain('mpr-mip-config-panel--embedded')
    expect(wrapper.findAll('[data-testid="mpr-mip-reset"]')).toHaveLength(1)
    expect(wrapper.findAll('button').some((button) => /Collapse|Expand/.test(button.attributes('title') ?? ''))).toBe(false)

    await wrapper.find('[data-testid="mpr-mip-reset"]').trigger('click')

    expect(wrapper.emitted('configChange')?.at(-1)).toEqual([
      expect.objectContaining({
        viewports: {
          'mpr-ax': { thickness: 10 },
          'mpr-cor': { thickness: 10 },
          'mpr-sag': { thickness: 10 }
        }
      }),
      'end'
    ])
  })

  it('exposes the enable switch before reset and algorithm radio choices above the sliders', async () => {
    const wrapper = mount(MprMipConfigPanel, {
      props: {
        config: createEnabledMipConfig(10)
      },
      global: {
        stubs: {
          AppIcon: true
        }
      }
    })

    const toggle = wrapper.find('[data-testid="mpr-mip-enable-toggle"]')
    const reset = wrapper.find('[data-testid="mpr-mip-reset"]')
    const radios = wrapper.findAll<HTMLInputElement>('input[type="radio"]')
    const sliders = wrapper.findAll<HTMLInputElement>('input[type="range"]')

    expect(toggle.exists()).toBe(true)
    expect(reset.exists()).toBe(true)
    expect(toggle.classes()).not.toContain('border')
    expect(toggle.element.compareDocumentPosition(reset.element) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(radios).toHaveLength(4)
    expect(sliders).toHaveLength(3)
    expect(wrapper.text()).toContain('MaxIP')
    expect(wrapper.text()).toContain('MinIP')
    expect(wrapper.text()).toContain('Average')
    expect(wrapper.text()).toContain('Sum')
    expect(wrapper.text()).not.toContain('算法')
    expect(radios[0]!.element.compareDocumentPosition(sliders[0]!.element) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()

    await toggle.trigger('click')

    expect(wrapper.emitted('configChange')?.at(-1)).toEqual([
      expect.objectContaining({
        enabled: false
      }),
      'end'
    ])
  })

  it('hides the MIP text from the switch in collapsed mode', async () => {
    const wrapper = mount(MprMipConfigPanel, {
      props: {
        config: createEnabledMipConfig(10)
      },
      global: {
        stubs: {
          AppIcon: true
        }
      }
    })

    const buttons = wrapper.findAll('button')
    await buttons[buttons.length - 1]!.trigger('click')

    expect(wrapper.find('[data-testid="mpr-mip-enable-toggle"]').text()).toBe('')
  })

  it('uses localized projection algorithm labels and exposes the responsive algorithm grid', () => {
    const preferences = useUiPreferences()
    preferences.setLocale('zh-CN')
    const wrapper = mount(MprMipConfigPanel, {
      props: {
        config: createEnabledMipConfig(10),
        embedded: true
      },
      global: {
        stubs: {
          AppIcon: true,
          DockInfoPopover: true
        }
      }
    })

    expect(wrapper.find('.mpr-mip-config-panel__algorithm-grid').exists()).toBe(true)
    expect(wrapper.findAll('.mpr-mip-config-panel__algorithm-option')).toHaveLength(4)
    expect(wrapper.text()).toContain('最大密度')
    expect(wrapper.text()).toContain('最小密度')
    expect(wrapper.text()).toContain('平均密度')
    expect(wrapper.text()).toContain('累加投影')
  })
})
