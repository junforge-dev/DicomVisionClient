import { mount } from '@vue/test-utils'
import { nextTick } from 'vue'
import { describe, expect, it, vi } from 'vitest'
import MeasurementLabelBox from './MeasurementLabelBox.vue'
import ViewportMeasurementOverlay from './ViewportMeasurementOverlay.vue'

import { useUiPreferences } from '../../../composables/ui/useUiPreferences'

vi.mock('../../../composables/ui/useUiPreferences', async () => {
  const { ref } = await import('vue')
  const perimeterOptions = ref([{ key: 'perimeter', label: 'Perimeter', enabled: true }])
  return {
    useUiPreferences: () => ({
      locale: ref('zh-CN'),
      roiStatOptions: perimeterOptions,
      measurementStylePreference: ref({
        completedColor: '#38bdf8',
        completedLineStyle: 'solid',
        editingColor: '#f59e0b',
        editingLineStyle: 'solid',
        lineWidth: 2
      })
    })
  }
})

describe('ViewportMeasurementOverlay', () => {
  it('localizes the perimeter token and obeys the toggle for raw committed and draft labels', async () => {
    const { roiStatOptions: perimeterOptions } = useUiPreferences()
    const row = { measurementId: 'f', toolType: 'freeform' as const, points: [{x:0,y:0},{x:.1,y:.3},{x:.4,y:.1}],
      labelLines: ['Perimeter 7.125 mm'] }
    const wrapper = mount(ViewportMeasurementOverlay, { props: {
      imageFrame: { left: 0, top: 0, width: 320, height: 240 }, measurements: [row] } })
    try {
      expect(wrapper.text()).toContain('周长')
      expect(wrapper.get('.text-right').text()).toBe('7.125 mm')
      perimeterOptions.value[0].enabled = false
      await nextTick()
      expect(wrapper.text()).not.toContain('7.125 mm')
      await wrapper.setProps({ draftMeasurement: { ...row, labelLines: ['Perimeter 7.0 px'] }, draftMeasurementMode: 'moving' })
      expect(wrapper.text()).not.toContain('7.0 px')
      perimeterOptions.value[0].enabled = true
      await nextTick()
      expect(wrapper.get('.text-right').text()).toBe('7.0 px')
    } finally { wrapper.unmount(); perimeterOptions.value[0].enabled = true }
  })
  it('prints the supplied live and committed label values without a second rounding pass', async () => {
    const row = { measurementId: 'pet-roi', toolType: 'rect' as const,
      points: [{ x: .1, y: .1 }, { x: .4, y: .5 }],
      labelLines: ['Width 2.000 mm', 'Height 0.010 mm', 'PET Mean 2.375 kBq/ml', 'N 7', 'PET SD —'] }
    const wrapper = mount(ViewportMeasurementOverlay, { props: {
      imageFrame: { left: 0, top: 0, width: 320, height: 240 }, measurements: [row] } })
    try {
      const values = () => wrapper.findAll('.text-right').map(node => node.text())
      expect(values()).toEqual(['2.000 mm', '0.010 mm', '2.375 kBq/ml', '7', '—'])
      await wrapper.setProps({ draftMeasurement: { ...row, labelLines: ['PET Mean 0.125 kBq/ml'] }, draftMeasurementMode: 'moving' })
      expect(values()).toEqual(['0.125 kBq/ml'])
      await wrapper.setProps({ draftMeasurement: null })
      expect(values()).toContain('2.375 kBq/ml')
    } finally { wrapper.unmount() }
  })
  it('keeps PET values and units in a compact card for narrow ROIs, including after moving the label', async () => {
    const row = { measurementId: 'pet', toolType: 'rect' as const,
      points: [{ x: .44, y: .42 }, { x: .57, y: .62 }],
      labelLines: ['Width 42.9 mm', 'Height 60.5 mm', 'Area 2594.8 mm2',
        'Mean 7.5e-07 g/ml (SUVbw)', 'Min 7.5e-07 g/ml (SUVbw)', 'Max 7.5e-07 g/ml (SUVbw)', 'SD 0 g/ml (SUVbw)'] }
    const wrapper = mount(ViewportMeasurementOverlay, { props: {
      imageFrame: { left: 0, top: 0, width: 305, height: 354 }, measurements: [row] } })
    try {
      expect(wrapper.find('.compact-roi').exists()).toBe(true)
      expect(wrapper.get('.roi-stat-unit').text()).toBe('g/ml (SUVbw)')
      expect(wrapper.findAll('.text-right').map(node => node.text())).toEqual([
        '42.9 mm', '60.5 mm', '2594.8 mm2', ...Array(3).fill('7.5e-07 g/ml (SUVbw)'), '0 g/ml (SUVbw)'
      ])
      await wrapper.setProps({ labelViewId: 'stack',
        measurements: [{ ...row, labelPosition: { x: .2, y: .6 }, labelMoveToken: 'saved' }] })
      expect(wrapper.find('.compact-roi').exists()).toBe(true)
      expect(wrapper.findAll('.roi-stat-unit')).toHaveLength(1)
      await wrapper.setProps({ measurements: [{ ...row, labelLines: [...row.labelLines.slice(0, -1), 'SD 0 kBq/ml'] }] })
      expect(wrapper.find('.roi-stat-unit').exists()).toBe(false)
      expect(wrapper.findAll('.text-right').at(-1)?.text()).toBe('0 kBq/ml')
      await wrapper.setProps({ measurements: [row], viewportSize: { width: 850, height: 710 } })
      expect(wrapper.find('.roi-stat-unit').exists()).toBe(false)
      expect(wrapper.find('.compact-roi').exists()).toBe(false)
    } finally { wrapper.unmount() }
  })

  it('preserves offscreen line geometry instead of clamping it to the viewport edge', () => {
    const wrapper = mount(ViewportMeasurementOverlay, {
      props: {
        imageFrame: { left: 0, top: 0, width: 200, height: 100 },
        measurements: [
          {
            measurementId: 'offscreen-line',
            toolType: 'alignment-horizontal',
            points: [
              { x: -0.25, y: 0.2 },
              { x: 1.25, y: 0.8 }
            ],
            labelLines: ['ΔH 12.4°']
          }
        ]
      }
    })

    const line = wrapper.findAll('line').find((candidate) => !candidate.classes().includes('alignment-reference-line'))!
    expect(line.attributes('x1')).toBe('-50')
    expect(line.attributes('y1')).toBe('20')
    expect(line.attributes('x2')).toBe('250')
    expect(line.attributes('y2')).toBe('80')
    wrapper.unmount()
  })

  it('renders the physical reference axis and angle arc with the current display transform', () => {
    const wrapper = mount(ViewportMeasurementOverlay, {
      props: {
        imageFrame: { left: 0, top: 0, width: 200, height: 100 },
        viewportTransform: { rotationDegrees: 90, horFlip: false, verFlip: false },
        measurements: [
          {
            measurementId: 'rotated-alignment',
            toolType: 'alignment-horizontal',
            points: [{ x: 0.2, y: 0.2 }, { x: 0.5, y: 0.7 }],
            labelLines: ['ΔH 39.8°', '63.2 mm']
          }
        ]
      }
    })

    const reference = wrapper.get('.alignment-reference-line')
    expect(Number(reference.attributes('x1'))).toBeCloseTo(40)
    expect(Number(reference.attributes('x2'))).toBeCloseTo(40)
    expect(wrapper.find('.alignment-angle-arc').exists()).toBe(true)
    expect(wrapper.text()).toContain('ΔH 39.8°')
  })

  it('renders committed measurement and selected draft together', () => {
    const wrapper = mount(ViewportMeasurementOverlay, {
      props: {
        imageFrame: {
          left: 10,
          top: 20,
          width: 200,
          height: 100
        },
        measurements: [
          {
            measurementId: 'committed-1',
            toolType: 'line',
            points: [
              { x: 0.1, y: 0.1 },
              { x: 0.7, y: 0.5 }
            ],
            labelLines: ['12.4 mm']
          }
        ],
        draftMeasurement: {
          measurementId: 'draft-1',
          toolType: 'rect',
          points: [
            { x: 0.2, y: 0.2 },
            { x: 0.6, y: 0.7 }
          ],
          labelLines: ['ROI']
        },
        draftMeasurementMode: 'selected'
      }
    })

    const measurementSvg = wrapper.find('svg.absolute')
    expect(wrapper.get('[data-measurement-handles]').findAll('[data-measurement-handle]')).toHaveLength(4)
    expect(measurementSvg.findAll('line')).toHaveLength(2)
    expect(measurementSvg.findAll('rect')).toHaveLength(2)
    expect(wrapper.text()).toContain('12.4 mm')
    expect(wrapper.text()).toContain('ROI')
  })

  it('keeps action buttons fixed while the copied outline receives its first result', async () => {
    const draft = {
      measurementId: 'copy',
      toolType: 'freeform' as const,
      points: [
        { x: .32, y: .32 }, { x: .68, y: .32 }, { x: .68, y: .68 },
        { x: .59, y: .42 }, { x: .32, y: .68 }
      ]
    }
    const wrapper = mount(ViewportMeasurementOverlay, {
      props: {
        imageFrame: { left: 0, top: 0, width: 390, height: 360 },
        draftMeasurementMode: 'selected',
        draftMeasurement: { ...draft, labelLines: [] }
      }
    })
    const buttons = wrapper.get('button').element.parentElement!
    const before = [buttons.style.left, buttons.style.top]
    await wrapper.setProps({ draftMeasurement: { ...draft, labelLines: ['Area: 105 mm²'] } })
    expect([buttons.style.left, buttons.style.top]).toEqual(before)
    wrapper.unmount()
  })

  it('keeps all eight mobile MPR readouts compact when reopening reference panes', async () => {
    const row = { measurementId: 'short-cor', toolType: 'freeform' as const,
      points: [{ x: .32, y: .32 }, { x: .68, y: .32 }, { x: .68, y: .68 }, { x: .59, y: .42 }, { x: .32, y: .68 }],
      labelLines: ['Size 22.9 * 16.0 mm', 'Area 230.6 mm2', 'Perimeter 79.7 mm',
        'Mean 68 HU', 'Min 68 HU', 'Max 68 HU', 'SD 0 HU', 'N 241'] }
    const wrapper = mount(ViewportMeasurementOverlay, { props: {
      mobileMpr: true, viewportSize: { width: 375, height: 279 },
      imageFrame: { left: 0, top: 0, width: 375, height: 279 }, measurements: [row]
    } })
    try {
      const readouts = () => wrapper.findAll('.text-right').map(node => node.text())
      const initial = readouts()
      expect(initial).toEqual(['22.9 * 16.0 mm', '230.6 mm2', '79.7 mm', '68 HU', '68 HU', '68 HU', '0 HU', '241'])
      expect(wrapper.find('.shallow-mpr-roi').exists()).toBe(false)
      for (const viewportSize of [{ width: 375, height: 206 }, { width: 320, height: 220 }]) {
        await wrapper.setProps({ viewportSize })
        expect(wrapper.find('.compact-roi.short-mpr-roi.shallow-mpr-roi').exists()).toBe(true)
        expect(readouts()).toEqual(initial)
      }
      await wrapper.setProps({ viewportSize: { width: 162, height: 320 } })
      expect(wrapper.find('.compact-roi.split-mpr-roi').exists()).toBe(true)
      expect(readouts()).toEqual(initial)
      await wrapper.setProps({ viewportSize: { width: 243, height: 375 } })
      expect(wrapper.find('.split-mpr-roi').exists()).toBe(false)
      expect(readouts()).toEqual(initial)
      await wrapper.setProps({ mobileMpr: false, viewportSize: { width: 375, height: 206 } })
      expect(wrapper.find('.compact-roi').exists()).toBe(false)
    } finally { wrapper.unmount() }
  })

  it('fits the edit buttons between the orientation marker and the handles on a short MPR pane', () => {
    const viewportSize = { width: 375, height: 206 }
    const wrapper = mount(ViewportMeasurementOverlay, { props: {
      mobileMpr: true, viewportSize, imageFrame: { left: 0, top: 0, ...viewportSize },
      labelGuides: [
        { left: 7, top: 6, width: 118, height: 51 },
        { left: 257, top: 6, width: 111, height: 34 },
        { left: 202, top: 183, width: 166, height: 16 },
        { left: 14, top: 94, width: 13, height: 18 }
      ],
      draftMeasurementMode: 'selected',
      draftMeasurement: { measurementId: 'short', toolType: 'freeform',
        points: [{ x: .367, y: .32 }, { x: .633, y: .32 }, { x: .633, y: .68 }, { x: .367, y: .68 }],
        labelLines: ['Area 230.6 mm2', 'Mean 68 HU', 'Min 68 HU', 'Max 68 HU'] }
    } })
    try {
      const menu = wrapper.getComponent(MeasurementLabelBox).props('labelGuides')![0]
      expect(menu.left).toBeGreaterThanOrEqual(29)
      expect(menu.left + menu.width).toBeLessThan(.367 * viewportSize.width - 24)
      expect(menu.top + menu.height).toBeLessThan(viewportSize.height)
    } finally { wrapper.unmount() }
  })

  it('keeps the space above the ROI available for all readings on a narrow landscape MPR pane', () => {
    const viewportSize = { width: 162, height: 320 }
    const wrapper = mount(ViewportMeasurementOverlay, { props: {
      mobileMpr: true, viewportSize, imageFrame: { left: 0, top: 0, ...viewportSize },
      labelGuides: [
        { left: 5, top: 4, width: 68, height: 51 },
        { left: 89, top: 4, width: 68, height: 34 },
        { left: 46, top: 202, width: 71, height: 34 },
        { left: 5, top: 266, width: 68, height: 50 },
        { left: 89, top: 300, width: 68, height: 16 }
      ],
      draftMeasurementMode: 'selected',
      draftMeasurement: { measurementId: 'landscape', toolType: 'freeform',
        points: [{ x: .29, y: .42 }, { x: .71, y: .42 }, { x: .71, y: .58 }, { x: .29, y: .58 }],
        labelLines: ['Area 230.6 mm2', 'Mean 68 HU', 'Min 68 HU', 'Max 68 HU'] }
    } })
    try {
      const menu = wrapper.getComponent(MeasurementLabelBox).props('labelGuides')![0]
      expect(menu.left).toBeGreaterThan(73)
      expect(menu.left + menu.width).toBeLessThanOrEqual(viewportSize.width)
      expect(menu.top).toBeGreaterThan(236)
      expect(menu.top + menu.height).toBeLessThan(300)
    } finally { wrapper.unmount() }
  })

  it('keeps the selected mobile MPR menu and reference toggle out of the ROI readout', async () => {
    const toggle = { left: 348, top: 98, width: 36, height: 36 }
    const wrapper = mount(ViewportMeasurementOverlay, { props: {
      mobileMpr: true,
      viewportSize: { width: 390, height: 394 },
      imageFrame: { left: 0, top: 0, width: 390, height: 394 },
      labelGuides: [toggle], draftMeasurementMode: 'selected',
      draftMeasurement: {
        measurementId: 'selection', toolType: 'freeform',
        points: [{ x: .32, y: .32 }, { x: .68, y: .32 }, { x: .68, y: .68 }, { x: .32, y: .68 }],
        labelLines: ['Area 231.3 mm2', 'Mean 68 HU', 'Min 68 HU', 'Max 68 HU']
      }
    } })
    const menu = wrapper.get('button').element.parentElement!
    const guides = () => wrapper.getComponent(MeasurementLabelBox).props('labelGuides')
    expect(guides()?.slice(0, 2)).toEqual([
      { left: parseFloat(menu.style.left), top: parseFloat(menu.style.top), width: 82, height: 42 }, toggle
    ])
    await wrapper.setProps({ draftMeasurementMode: 'moving' })
    expect(guides()).toEqual([toggle])
    wrapper.unmount()
  })

  it('shows copy and delete actions for selected draft measurement', async () => {
    const wrapper = mount(ViewportMeasurementOverlay, {
      props: {
        imageFrame: {
          left: 0,
          top: 0,
          width: 300,
          height: 200
        },
        draftMeasurementMode: 'selected',
        draftMeasurement: {
          measurementId: 'm-selected',
          toolType: 'line',
          points: [
            { x: 0.2, y: 0.2 },
            { x: 0.5, y: 0.4 }
          ],
          labelLines: ['12.3 mm']
        },
        measurements: []
      }
    })

    const buttons = wrapper.findAll('button')
    expect(buttons).toHaveLength(2)
    expect(buttons[0]?.attributes('aria-label')).toBe('复制测量')
    expect(buttons[1]?.attributes('aria-label')).toBe('删除测量')

    for (const button of buttons) {
      // WebKit does not synthesize a touch click after a cancelled pointerdown.
      const pressed = new Event('pointerdown', { bubbles: true, cancelable: true })
      expect(button.element.dispatchEvent(pressed)).toBe(true)
      await button.trigger('pointercancel')
    }
    expect(wrapper.emitted('copySelectedMeasurement')).toBeUndefined()
    expect(wrapper.emitted('deleteSelectedMeasurement')).toBeUndefined()
    await buttons[0]!.trigger('click')
    await buttons[1]!.trigger('click')

    expect(wrapper.emitted('copySelectedMeasurement')).toHaveLength(1)
    expect(wrapper.emitted('deleteSelectedMeasurement')).toHaveLength(1)
    expect(wrapper.emitted('deleteSelectedMeasurement')?.[0]).toEqual(['m-selected'])

    // Replacing a selection while pressed must also replace the target button.
    const oldButton = buttons[1]!.element
    await wrapper.setProps({ draftMeasurement: { ...wrapper.props('draftMeasurement')!, measurementId: 'second' } })
    expect(wrapper.findAll('button')[1]?.element).not.toBe(oldButton)
    wrapper.unmount()
  })

  it('shows handles for a moving draft measurement', () => {
    const wrapper = mount(ViewportMeasurementOverlay, {
      props: {
        imageFrame: {
          left: 0,
          top: 0,
          width: 300,
          height: 300
        },
        measurements: [],
        draftMeasurement: {
          measurementId: 'draft-moving',
          toolType: 'ellipse',
          points: [
            { x: 0.2, y: 0.3 },
            { x: 0.8, y: 0.9 }
          ],
          labelLines: []
        },
        draftMeasurementMode: 'moving'
      }
    })

    expect(wrapper.findAll('ellipse').length).toBe(2)
    expect(wrapper.findAll('circle').length).toBe(4)
  })

  it('keeps a freehand crop outline without editable handle points when requested', () => {
    const wrapper = mount(ViewportMeasurementOverlay, {
      props: {
        imageFrame: {
          left: 0,
          top: 0,
          width: 300,
          height: 300
        },
        hideDraftHandles: true,
        measurements: [],
        draftMeasurement: {
          toolType: 'freeform',
          points: [
            { x: 0.2, y: 0.2 },
            { x: 0.7, y: 0.25 },
            { x: 0.55, y: 0.7 }
          ],
          labelLines: []
        },
        draftMeasurementMode: 'draft'
      }
    })

    expect(wrapper.findAll('path')).toHaveLength(2)
    expect(wrapper.findAll('circle')).toHaveLength(0)
  })

  it('renders keyed roi labels in aligned key-value columns', () => {
    const wrapper = mount(ViewportMeasurementOverlay, {
      props: {
        imageFrame: {
          left: 0,
          top: 0,
          width: 320,
          height: 240
        },
        measurements: [
          {
            measurementId: 'rect-1',
            toolType: 'rect',
            points: [
              { x: 0.1, y: 0.1 },
              { x: 0.5, y: 0.5 }
            ],
            labelLines: ['Size 120.0 * 120.0 mm', 'Area 2400.0 mm2', 'Mean 42.0']
          }
        ]
      }
    })

    const labelRows = wrapper.findAll('[class*="grid-cols-[2.8rem_minmax(0,1fr)]"]')
    expect(labelRows).toHaveLength(3)
    expect(wrapper.text()).toContain('Size')
    expect(wrapper.text()).toContain('120.0 * 120.0 mm')
    expect(wrapper.text()).toContain('Area')
    expect(wrapper.text()).toContain('2400.0 mm2')
  })

  it('renders curve and freeform measurements', () => {
    const wrapper = mount(ViewportMeasurementOverlay, {
      props: {
        imageFrame: {
          left: 0,
          top: 0,
          width: 320,
          height: 240
        },
        measurements: [
          {
            measurementId: 'curve-1',
            toolType: 'curve',
            points: [
              { x: 0.1, y: 0.1 },
              { x: 0.35, y: 0.4 },
              { x: 0.7, y: 0.2 }
            ],
            labelLines: ['42.0 mm']
          },
          {
            measurementId: 'freeform-1',
            toolType: 'freeform',
            points: [
              { x: 0.2, y: 0.2 },
              { x: 0.6, y: 0.2 },
              { x: 0.5, y: 0.6 },
              { x: 0.2, y: 0.5 }
            ],
            labelLines: ['Area 1200.0 px2']
          }
        ]
      }
    })

    expect(wrapper.findAll('polyline')).toHaveLength(0)
    expect(wrapper.findAll('polygon')).toHaveLength(0)
    expect(wrapper.findAll('path')).toHaveLength(4)
    expect(wrapper.text()).toContain('42.0 mm')
    expect(wrapper.text()).toContain('Area')
  })

  it('replaces a committed measurement with its active draft', () => {
    const wrapper = mount(ViewportMeasurementOverlay, {
      props: {
        imageFrame: {
          left: 0,
          top: 0,
          width: 320,
          height: 240
        },
        measurements: [
          {
            measurementId: 'curve-1',
            toolType: 'curve',
            points: [
              { x: 0.1, y: 0.1 },
              { x: 0.35, y: 0.4 },
              { x: 0.7, y: 0.2 }
            ],
            labelLines: ['Committed']
          }
        ],
        draftMeasurement: {
          measurementId: 'curve-1',
          toolType: 'curve',
          points: [
            { x: 0.1, y: 0.1 },
            { x: 0.4, y: 0.45 },
            { x: 0.75, y: 0.25 }
          ],
          labelLines: ['Draft']
        },
        draftMeasurementMode: 'selected'
      }
    })

    expect(wrapper.find('svg.absolute').findAll('path')).toHaveLength(2)
    expect(wrapper.text()).toContain('Draft')
    expect(wrapper.text()).not.toContain('Committed')
  })

  it('keeps freeform drafts open until the third confirmed point', () => {
    const wrapper = mount(ViewportMeasurementOverlay, {
      props: {
        imageFrame: {
          left: 0,
          top: 0,
          width: 320,
          height: 240
        },
        measurements: [],
        draftMeasurement: {
          toolType: 'freeform',
          points: [
            { x: 0.2, y: 0.2 },
            { x: 0.6, y: 0.2 },
            { x: 0.6, y: 0.2 }
          ],
          labelLines: ['Area 1200.0 px2']
        },
        draftMeasurementMode: 'draft'
      }
    })

    expect(wrapper.find('path').attributes('d')).not.toContain(' Z')
    expect(wrapper.text()).toContain('Area')
  })

  it('closes freeform drafts after the third confirmed point', () => {
    const wrapper = mount(ViewportMeasurementOverlay, {
      props: {
        imageFrame: {
          left: 0,
          top: 0,
          width: 320,
          height: 240
        },
        measurements: [],
        draftMeasurement: {
          toolType: 'freeform',
          points: [
            { x: 0.2, y: 0.2 },
            { x: 0.6, y: 0.2 },
            { x: 0.5, y: 0.6 },
            { x: 0.5, y: 0.6 }
          ],
          labelLines: ['Area 1200.0 px2']
        },
        draftMeasurementMode: 'draft'
      }
    })

    expect(wrapper.find('path').attributes('d')).toContain(' Z')
    expect(wrapper.text()).toContain('Area')
  })

  it('hides matching committed point-sequence overlays while the draft is unfinished', () => {
    const wrapper = mount(ViewportMeasurementOverlay, {
      props: {
        imageFrame: {
          left: 0,
          top: 0,
          width: 320,
          height: 240
        },
        measurements: [
          {
            measurementId: 'premature-curve',
            toolType: 'curve',
            points: [
              { x: 0.1, y: 0.1 },
              { x: 0.35, y: 0.4 },
              { x: 0.7, y: 0.2 }
            ],
            labelLines: ['Committed']
          }
        ],
        draftMeasurement: {
          toolType: 'curve',
          points: [
            { x: 0.1, y: 0.1 },
            { x: 0.35, y: 0.4 },
            { x: 0.7, y: 0.2 },
            { x: 0.7, y: 0.2 }
          ],
          labelLines: ['Draft']
        },
        draftMeasurementMode: 'draft'
      }
    })

    expect(wrapper.findAll('path')).toHaveLength(2)
    expect(wrapper.text()).not.toContain('Committed')
    expect(wrapper.text()).toContain('Draft')
  })
})
