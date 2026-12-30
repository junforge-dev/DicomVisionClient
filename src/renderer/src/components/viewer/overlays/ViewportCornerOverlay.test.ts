import { mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ViewportCornerInfoPreference } from '../../../composables/ui/viewportCornerInfo'
import ViewportCornerOverlay from './ViewportCornerOverlay.vue'

const preferenceState = vi.hoisted(() => ({
  current: {
    topLeft: ['patientName'],
    topRight: [],
    bottomLeft: [],
    bottomRight: [],
    typographyPreset: 'comfortable',
    colorMode: 'auto',
    customDarkColor: '#f8fafc',
    customLightColor: '#182334'
  } as ViewportCornerInfoPreference
}))

vi.mock('../../../composables/ui/useUiPreferences', () => ({
  useUiPreferences: () => ({
    viewportCornerInfoPreference: {
      get value() {
        return preferenceState.current
      }
    }
  })
}))

describe('ViewportCornerOverlay', () => {
  beforeEach(() => {
    preferenceState.current = {
      topLeft: ['patientName'],
      topRight: [],
      bottomLeft: [],
      bottomRight: [],
      typographyPreset: 'comfortable',
      colorMode: 'auto',
      customDarkColor: '#f8fafc',
      customLightColor: '#182334'
    }
  })

  it('applies the selected typography preset and custom color to the overlay root', () => {
    preferenceState.current = {
      ...preferenceState.current,
      typographyPreset: 'standard',
      colorMode: 'custom',
      customDarkColor: '#22d3ee',
      customLightColor: '#182334'
    }

    const wrapper = mount(ViewportCornerOverlay, {
      props: {
        viewportKey: 'viewport-1',
        cornerInfo: {
          topLeft: [],
          topRight: ['ZHANG SAN'],
          bottomLeft: [],
          bottomRight: []
        }
      }
    })

    const overlay = wrapper.get('.viewer-corner-overlay')
    expect(overlay.classes()).toContain('viewer-corner-overlay--standard')
    expect(overlay.classes()).toContain('viewer-corner-overlay--custom-color')
    expect(overlay.attributes('style')).toContain('--viewer-corner-custom-dark-color: #22d3ee')
    expect(overlay.attributes('style')).toContain('--viewer-corner-custom-light-color: #182334')
    expect(wrapper.text()).toContain('ZHANG SAN')
    wrapper.unmount()
  })

  it.each([
    ['W: 0.0147 L: 700.00049', 'W: 0.0147', 'L: 700.00049'],
    ['WW 1.0000001  WL -0.50000002', 'WW 1.0000001', 'WL -0.50000002']
  ])('lets %s wrap between values without separating a sign from its level', (line, width, level) => {
    preferenceState.current = { ...preferenceState.current, bottomLeft: ['windowLevel'] }
    const wrapper = mount(ViewportCornerOverlay, {
      props: {
        viewportKey: 'single',
        cornerInfo: { topLeft: [], topRight: [], bottomLeft: [], bottomRight: [], tags: { windowLevel: [line] } }
      }
    })
    const row = wrapper.get('.viewer-corner-line--window')
    expect(row.findAll('span').map(part => part.text())).toEqual([width, level])
    expect(row.text()).toBe(line)
    wrapper.unmount()
  })

  it.each([140, 141])('can reveal the full caption when scrollWidth rounds to %i and digits are hidden', async scrollWidth => {
    preferenceState.current = { ...preferenceState.current, bottomLeft: ['windowLevel'] }
    const line = 'W: 0.01470000000001 L: -700.00049999123'
    const wrapper = mount(ViewportCornerOverlay, {
      props: {
        viewportKey: 'single',
        cornerInfo: { topLeft: [], topRight: [], bottomLeft: [line], bottomRight: [] }
      }
    })
    const row = wrapper.get('.viewer-corner-line--window')
    Object.defineProperties(row.element, { clientWidth: { value: 140 }, scrollWidth: { value: scrollWidth } })
    vi.spyOn(row.element, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 139.59, 33))
    vi.spyOn(row.get('span').element, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 140, 16))
    await row.trigger('click')
    expect(row.attributes('role')).toBe('button')
    expect(wrapper.get('.viewer-corner-detail').text()).toBe(line)
    wrapper.unmount()
  })

  it('keeps automatic color mode without custom color class', () => {
    preferenceState.current = {
      ...preferenceState.current,
      typographyPreset: 'compact'
    }

    const wrapper = mount(ViewportCornerOverlay, {
      props: {
        viewportKey: 'viewport-1',
        cornerInfo: {
          topLeft: [],
          topRight: ['ZHANG SAN'],
          bottomLeft: [],
          bottomRight: []
        }
      }
    })

    const overlay = wrapper.get('.viewer-corner-overlay')
    expect(overlay.classes()).toContain('viewer-corner-overlay--compact')
    expect(overlay.classes()).not.toContain('viewer-corner-overlay--custom-color')
    expect(overlay.classes()).not.toContain('viewer-corner-overlay--light-background')
    wrapper.unmount()
  })

  it('keeps PET adaptive red treatment even when a generic custom corner color is configured', () => {
    preferenceState.current = {
      ...preferenceState.current,
      colorMode: 'custom',
      customDarkColor: '#22d3ee',
      customLightColor: '#182334'
    }
    const wrapper = mount(ViewportCornerOverlay, {
      props: {
        viewportKey: 'pet-stack',
        pet: true,
        pseudocolorPreset: 'bwinverse',
        cornerInfo: {
          topLeft: ['PET_Animal'],
          topRight: [],
          bottomLeft: [],
          bottomRight: []
        }
      }
    })

    const overlay = wrapper.get('.viewer-corner-overlay')
    expect(overlay.classes()).toContain('viewer-corner-overlay--pet')
    expect(overlay.classes()).not.toContain('viewer-corner-overlay--custom-color')
    expect(overlay.attributes('style') ?? '').not.toContain('--viewer-corner-custom')
    wrapper.unmount()
  })

  it('uses a dark high-contrast treatment for a light LUT background in automatic mode', () => {
    const wrapper = mount(ViewportCornerOverlay, {
      props: {
        viewportKey: 'viewport-1',
        pseudocolorPreset: 'bwinverse',
        cornerInfo: {
          topLeft: ['ZHANG SAN'],
          topRight: [],
          bottomLeft: [],
          bottomRight: []
        }
      }
    })

    expect(wrapper.get('.viewer-corner-overlay').classes()).toContain('viewer-corner-overlay--light-background')
    wrapper.unmount()
  })

  it('reserves the coordinate row without showing empty axes, then reveals real zero values in place', async () => {
    preferenceState.current = { ...preferenceState.current, topLeft: [], bottomRight: ['coordinates'] }
    const info = (line: string) => ({
      topLeft: [], topRight: [], bottomLeft: [], bottomRight: [line], tags: { coordinates: [line] }
    })
    const wrapper = mount(ViewportCornerOverlay, {
      props: { viewportKey: 'viewport-1', cornerInfo: info('X:     Y:          ') }
    })
    const row = wrapper.get('[data-corner-line-key]').element
    expect(row.getAttribute('aria-hidden')).toBe('true')
    expect(row.classList.contains('invisible')).toBe(true)
    await wrapper.setProps({ cornerInfo: info('X:0 Y:0 0 HU') })
    expect(wrapper.get('.viewer-corner-line--coordinates').element).toBe(row)
    expect(row.getAttribute('aria-hidden')).not.toBe('true')
    expect(row.classList.contains('invisible')).toBe(false)
    expect(row.textContent).toContain('X:0 Y:0 0 HU')
    wrapper.unmount()
  })

  it('clears a wrapped window row with the opposite mobile reading until it fits again', async () => {
    preferenceState.current = {
      ...preferenceState.current, bottomLeft: ['sliceThickness', 'windowLevel'], bottomRight: ['coordinates']
    }
    const wrapper = mount(ViewportCornerOverlay, {
      props: {
        viewportKey: 'single',
        cornerInfo: {
          topLeft: [], topRight: [], bottomLeft: ['2mm', 'W: 0.0147 L: 700.00049'], bottomRight: ['X: 9 Y: 7  12 HU']
        }
      }
    })
    const [width, level] = wrapper.get('.viewer-corner-line--window').findAll('span')
    const spacer = () => wrapper.get('.viewer-corner-line--coordinates').attributes('style')
    Object.defineProperty(width.element, 'offsetTop', { value: 20 })
    Object.defineProperty(level.element, 'offsetTop', { value: 36, configurable: true })
    window.dispatchEvent(new Event('resize'))
    await wrapper.vm.$nextTick()
    expect(spacer()).toContain('--viewer-coordinate-spacer: 3')
    Object.defineProperty(level.element, 'offsetTop', { value: 20 })
    window.dispatchEvent(new Event('resize'))
    await wrapper.vm.$nextTick()
    expect(spacer()).toContain('--viewer-coordinate-spacer: 2')
    wrapper.unmount()
  })

  it('keeps the fixed-width coordinate line DOM node stable while hover text changes', async () => {
    preferenceState.current = {
      ...preferenceState.current,
      topLeft: [],
      bottomRight: ['coordinates']
    }
    const wrapper = mount(ViewportCornerOverlay, {
      props: {
        viewportKey: 'viewport-1',
        cornerInfo: {
          topLeft: [],
          topRight: [],
          bottomLeft: [],
          bottomRight: ['X:   9 Y:   7     12 HU'],
          tags: { coordinates: ['X:   9 Y:   7     12 HU'] }
        }
      }
    })

    const initialLine = wrapper.get('.viewer-corner-line--coordinates').element
    const block = wrapper.get('.viewer-corner-block--bottomRight').element
    const measure = vi.fn(() => 42)
    Object.defineProperty(block, 'offsetHeight', { configurable: true, get: measure })
    await wrapper.vm.$nextTick()
    expect(wrapper.vm.cornerInsets.bottom).toBe(42)
    measure.mockClear()
    await wrapper.setProps({
      cornerInfo: {
        topLeft: [],
        topRight: [],
        bottomLeft: [],
        bottomRight: ['X: 512 Y:1024  -1024 HU'],
        tags: { coordinates: ['X: 512 Y:1024  -1024 HU'] }
      }
    })

    expect(wrapper.get('.viewer-corner-line--coordinates').element).toBe(initialLine)
    expect(measure).not.toHaveBeenCalled()
    measure.mockReturnValue(58)
    window.dispatchEvent(new Event('resize'))
    expect(wrapper.vm.cornerInsets.bottom).toBe(58)
    expect(wrapper.get('.viewer-corner-line--coordinates').text()).toBe('X: 512 Y:1024  -1024 HU')
    wrapper.unmount()
  })

  it.each([
    ['X: 512 Y:1024  -1024 HU', ['X: 512 Y:1024', '  -1024 HU']],
    ['Cursor X:4 Y:8 0.000 kBq/ml', ['Cursor X:4 Y:8', ' 0.000 kBq/ml']],
    ['X:32 Y:25 CT -585.250 HU  PET 9294.742 g/ml (SUVbw)',
      ['X:32 Y:25', ' CT -585.250 HU', '  PET 9294.742 g/ml (SUVbw)']],
    ['X:1 Y:1 CT 0.000 HU  PET -- kBq/ml', ['X:1 Y:1', ' CT 0.000 HU', '  PET -- kBq/ml']]
  ] as const)('keeps the coordinates and each value with its unit in %s', (line, groups) => {
    preferenceState.current = { ...preferenceState.current, bottomRight: ['coordinates'] }
    const wrapper = mount(ViewportCornerOverlay, {
      props: {
        viewportKey: 'single',
        cornerInfo: { topLeft: [], topRight: [], bottomLeft: [], bottomRight: [line], tags: { coordinates: [line] } }
      }
    })
    const row = wrapper.get('.viewer-corner-line--coordinates')
    expect(row.element.textContent).toBe(line)
    expect(Array.from(row.element.children, part => part.textContent)).toEqual(groups)
    wrapper.unmount()
  })

  it('keeps every configured PET corner row and reveals only the truncated row', async () => {
    preferenceState.current = {
      ...preferenceState.current,
      topLeft: ['patientName', 'studyDate', 'seriesDescription']
    }
    const wrapper = mount(ViewportCornerOverlay, {
      props: {
        viewportKey: 'pet-mpr-ax',
        pet: true,
        cornerInfo: {
          topLeft: ['PET_Animal', 'Animal PET/SPECT/CT', 'PET TOMO[Recon]_L'],
          topRight: [],
          bottomLeft: [],
          bottomRight: [],
          tags: {
            patientName: ['PET_Animal'],
            studyDate: ['2026.04.21'],
            seriesDescription: ['PET TOMO[Recon]_L']
          }
        },
        pseudocolorPreset: 'hotiron'
      }
    })

    expect(wrapper.get('.viewer-corner-overlay').classes()).toContain('viewer-corner-overlay--pet')
    expect(wrapper.get('.viewer-corner-overlay').classes()).toContain('z-[6]')
    expect(wrapper.findAll('.viewer-corner-block--topLeft > .viewer-corner-line')).toHaveLength(3)
    expect(wrapper.findAll('.viewer-corner-block--topLeft > .viewer-corner-line').map((line) => line.text())).toEqual([
      'PET_Animal',
      '2026.04.21',
      'PET TOMO[Recon]_L'
    ])
    expect(wrapper.find('.viewer-corner-detail').exists()).toBe(false)

    const lines = wrapper.findAll('.viewer-corner-block--topLeft > .viewer-corner-line')
    Object.defineProperties(lines[2]!.element, {
      clientWidth: { configurable: true, value: 80 },
      scrollWidth: { configurable: true, value: 220 }
    })
    await lines[2]!.trigger('pointerenter')
    expect(lines[2]!.attributes('title')).toBeUndefined()
    expect(lines[2]!.attributes('role')).toBe('button')
    expect(wrapper.get('.viewer-corner-detail').text()).toBe('PET TOMO[Recon]_L')
    expect(wrapper.get('.viewer-corner-detail').text()).not.toContain('PET_Animal')

    await lines[2]!.trigger('pointerleave')
    expect(wrapper.find('.viewer-corner-detail').exists()).toBe(false)
    wrapper.unmount()
  })

  it('does not open details for a row that fits in non-PET views', async () => {
    preferenceState.current = {
      ...preferenceState.current,
      topLeft: ['patientName', 'studyDate']
    }
    const wrapper = mount(ViewportCornerOverlay, {
      props: {
        viewportKey: 'ct-stack',
        cornerInfo: {
          topLeft: ['A very long patient name', '2026.07.28'],
          topRight: [],
          bottomLeft: [],
          bottomRight: [],
          tags: {
            patientName: ['A very long patient name'],
            studyDate: ['2026.07.28']
          }
        }
      }
    })

    expect(wrapper.findAll('.viewer-corner-block--topLeft > .viewer-corner-line')).toHaveLength(2)
    const firstLine = wrapper.findAll('.viewer-corner-block--topLeft > .viewer-corner-line')[0]!
    Object.defineProperties(firstLine.element, {
      clientWidth: { configurable: true, value: 240 },
      scrollWidth: { configurable: true, value: 240 }
    })
    await firstLine.trigger('pointerenter')
    expect(firstLine.attributes('title')).toBeUndefined()
    expect(firstLine.attributes('role')).toBeUndefined()
    expect(wrapper.find('.viewer-corner-detail').exists()).toBe(false)
    wrapper.unmount()
  })

  it('renders every configured patient summary value on its own row', () => {
    preferenceState.current = {
      ...preferenceState.current,
      topLeft: [],
      topRight: ['patientName', 'patientSummary']
    }
    const wrapper = mount(ViewportCornerOverlay, {
      props: {
        viewportKey: 'mpr-axial',
        cornerInfo: {
          topLeft: [],
          topRight: ['ZHANG SAN', 'P000123', 'M / 058Y'],
          bottomLeft: [],
          bottomRight: [],
          tags: {
            patientName: ['ZHANG SAN'],
            patientSummary: ['P000123', 'M / 058Y']
          }
        }
      }
    })

    expect(
      wrapper.findAll('.viewer-corner-block--topRight > .viewer-corner-line').map((line) => line.text())
    ).toEqual(['ZHANG SAN', 'P000123', 'M / 058Y'])
    wrapper.unmount()
  })

  it('closes a revealed row when a resize makes the full line visible', async () => {
    const wrapper = mount(ViewportCornerOverlay, {
      props: {
        viewportKey: 'ct-stack',
        cornerInfo: {
          topLeft: ['A long series description'],
          topRight: [],
          bottomLeft: [],
          bottomRight: [],
          tags: { patientName: ['A long series description'] }
        }
      }
    })
    const line = wrapper.get('.viewer-corner-line')
    Object.defineProperties(line.element, {
      clientWidth: { configurable: true, value: 80 },
      scrollWidth: { configurable: true, value: 220 }
    })
    await line.trigger('pointerenter')
    expect(wrapper.find('.viewer-corner-detail').exists()).toBe(true)

    Object.defineProperties(line.element, {
      clientWidth: { configurable: true, value: 240 },
      scrollWidth: { configurable: true, value: 240 }
    })
    window.dispatchEvent(new Event('resize'))
    await wrapper.vm.$nextTick()

    expect(wrapper.find('.viewer-corner-detail').exists()).toBe(false)
    expect(line.attributes('role')).toBeUndefined()
    wrapper.unmount()
  })

  it('pins one truncated PET row on click and closes it when another area is clicked', async () => {
    const wrapper = mount(ViewportCornerOverlay, {
      attachTo: document.body,
      props: {
        viewportKey: 'pet-stack',
        pet: true,
        cornerInfo: {
          topLeft: ['PET_Animal'],
          topRight: [],
          bottomLeft: [],
          bottomRight: [],
          tags: {
            patientName: ['PET_Animal']
          }
        }
      }
    })

    const line = wrapper.get('.viewer-corner-block--topLeft > .viewer-corner-line')
    Object.defineProperties(line.element, {
      clientWidth: { configurable: true, value: 60 },
      scrollWidth: { configurable: true, value: 160 }
    })
    await line.trigger('click')
    expect(line.attributes('aria-expanded')).toBe('true')
    expect(wrapper.find('.viewer-corner-detail').exists()).toBe(true)

    document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))
    await wrapper.vm.$nextTick()
    expect(wrapper.find('.viewer-corner-detail').exists()).toBe(false)
    wrapper.unmount()
  })
})
