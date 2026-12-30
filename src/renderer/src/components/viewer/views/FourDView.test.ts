import ViewportVoiOverlay from '../overlays/ViewportVoiOverlay.vue'
import { mount } from '@vue/test-utils'
import { describe, expect, it, vi } from 'vitest'
import FourDView from './FourDView.vue'
import { createDefaultMprMipConfig, type FourDPhaseItem, type MprViewportKey, type ViewerTabItem } from '../../../types/viewer'
import type { StackTool } from '../../workspace/shell/toolbarTypes'

vi.mock('vuetify/components', () => ({
  VMenu: {
    name: 'VMenu',
    props: ['modelValue'],
    emits: ['update:modelValue'],
    template: '<div class="v-menu-stub"><slot name="activator" :props="{}" /><slot /></div>'
  }
}))

vi.mock('../../../composables/ui/useUiLocale', async () => {
  const { computed, ref } = await import('vue')
  const { uiMessages } = await import('../../../composables/ui/uiMessages')
  return {
    useUiLocale: () => ({
      locale: ref('en-US'),
      mprProjectionCopy: computed(() => uiMessages['en-US'].mprProjection),
      toolbarCopy: computed(() => uiMessages['en-US'].toolbar),
      viewerCopy: computed(() => uiMessages['en-US'].viewer)
    })
  }
})

const phaseItems: FourDPhaseItem[] = [
  {
    phaseIndex: 0,
    label: 'Phase 0%',
    seriesId: 'phase-0',
    imageSrc: 'ax-0',
    viewportImages: {
      'mpr-ax': 'ax-0',
      'mpr-cor': 'cor-0',
      'mpr-sag': 'sag-0'
    },
    status: 'ready'
  },
  {
    phaseIndex: 1,
    label: 'Phase 50%',
    seriesId: 'phase-50',
    imageSrc: 'ax-50',
    viewportImages: {
      'mpr-ax': 'ax-50',
      'mpr-cor': 'cor-50',
      'mpr-sag': 'sag-50'
    },
    status: 'ready'
  },
  {
    phaseIndex: 2,
    label: 'Phase 100%',
    seriesId: 'phase-100',
    imageSrc: 'ax-100',
    viewportImages: {
      'mpr-ax': 'ax-100',
      'mpr-cor': 'cor-100',
      'mpr-sag': 'sag-100'
    },
    status: 'ready'
  }
]

function createFourDTab(overrides: Partial<ViewerTabItem> = {}): ViewerTabItem {
  return {
    key: 'series-1::4D',
    seriesId: 'series-1',
    seriesTitle: 'Series 1',
    title: 'Series 1 / 4D',
    viewType: '4D',
    viewId: '',
    imageSrc: '',
    sliceLabel: '',
    windowLabel: '',
    cornerInfo: {
      topLeft: [],
      topRight: [],
      bottomLeft: [],
      bottomRight: []
    },
    orientation: {
      top: null,
      right: null,
      bottom: null,
      left: null,
      volumeQuaternion: null
    },
    transformState: {
      rotationDegrees: 0,
      horFlip: false,
      verFlip: false
    },
    pseudocolorPreset: 'bw',
    fourDPhaseIndex: 0,
    fourDPhaseCount: phaseItems.length,
    fourDPhaseItems: phaseItems,
    fourDPlaybackFps: 2,
    ...overrides
  }
}

const globalStubs = {
  AppIcon: {
    template: '<span />'
  },
  ViewerCanvasStage: {
    name: 'ViewerCanvasStage',
    props: ['voiOverlay', 'viewportKey', 'imageSrc', 'placeholder'],
    template: '<div class="viewer-stage-stub" :data-viewport-key="viewportKey">{{ imageSrc || placeholder }}</div>'
  }
}

function createFourDProps(overrides: Partial<InstanceType<typeof FourDView>['$props']> = {}) {
  const activeTools: StackTool[] = [
    { key: 'crosshair', label: 'Crosshair', icon: 'crosshair', kind: 'mode' },
    { key: 'pan', label: 'Pan', icon: 'pan', kind: 'mode' },
    { key: 'zoom', label: 'Zoom', icon: 'zoom', kind: 'mode' },
    { key: 'window', label: 'Window', icon: 'window', kind: 'mode' },
    { key: 'mprMip', label: 'MIP', icon: 'mip', kind: 'action' },
    { key: 'reset', label: 'Reset', icon: 'reset', kind: 'action' }
  ]

  return {
    activeTab: createFourDTab(),
    activeOperation: 'stack:pan',
    activeViewportKey: 'mpr-ax',
    activeTools,
    areToolbarActionsDisabled: false,
    getAnnotations: () => [],
    getCursorClass: () => '',
    getDraftAnnotation: () => null,
    getDraftMeasurementMode: () => null,
    getDraftMeasurement: () => null,
    getMeasurements: () => [],
    getMtfDraftMode: () => null,
    getMtfDraft: () => null,
    getMtfItems: () => [],
    selectedMtfId: null,
    getCornerInfo: (_viewportKey: MprViewportKey) => ({
      topLeft: [],
      topRight: [],
      bottomLeft: [],
      bottomRight: []
    }),
    isToolSelected: () => false,
    menuIconSize: 16,
    openMenuKey: null,
    stackToolSelections: {},
    toolbarIconSize: 20,
    ...overrides
  }
}

describe('FourDView', () => {
  const idsA = { 'mpr-ax': 'a1', 'mpr-cor': 'a2', 'mpr-sag': 'a3' }
  const idsB = { 'mpr-ax': 'b1', 'mpr-cor': 'b2', 'mpr-sag': 'b3' }

  it.each(['phase', 'source', 'binding'] as const)('retires a pending thickness draft on a cached %s change', async (change) => {
    vi.useFakeTimers()
    const a = createFourDTab({
      sourceRevision: 'original',
      viewportViewIds: idsA, viewportImages: phaseItems[0]!.viewportImages,
      fourDPhaseViewIds: { 0: idsA, 1: idsB },
      fourDPhaseCache: { 0: { status: 'ready' }, 1: { status: 'ready' } }
    })
    const config = { ...createDefaultMprMipConfig(), enabled: true }
    const wrapper = mount(FourDView, {
      props: createFourDProps({ activeTab: a, activeMprMipConfig: config, isMprMipPanelOpen: true }),
      global: { stubs: globalStubs }
    })
    try {
      const range = () => wrapper.get<HTMLInputElement>('input[type=range]')
      const old = range()
      await old.trigger('pointerdown')
      old.element.value = '28'
      await old.trigger('input')
      const b = change === 'phase'
        ? { ...a, fourDPhaseIndex: 1, viewportViewIds: idsB, viewportImages: phaseItems[1]!.viewportImages }
        : change === 'source'
          ? { ...a, sourceRevision: 'new registration' }
          : { ...a, viewportViewIds: idsB, fourDPhaseViewIds: { 0: idsB } }
      await wrapper.setProps({ activeTab: b })
      vi.advanceTimersByTime(500)
      expect(wrapper.emitted('mprMipConfigChange')).toBeUndefined()
      expect(range().element.value).toBe('10')
      expect(range().element).not.toBe(old.element)
      await wrapper.setProps({ activeTab: a })
      await old.trigger('change')
      expect(wrapper.emitted('mprMipConfigChange')).toBeUndefined()
      const current = range()
      await current.trigger('pointerdown')
      current.element.value = '17'
      await current.trigger('input')
      await wrapper.setProps({ activeTab: { ...a, viewportImages: { ...a.viewportImages, 'mpr-ax': 'new-draw' } } })
      expect(range().element).toBe(current.element)
      await current.trigger('change')
      expect(wrapper.emitted('mprMipConfigChange')?.at(-1)).toEqual([
        expect.objectContaining({ viewports: expect.objectContaining({ 'mpr-ax': { thickness: 17 } }) }), 'end'
      ])
    } finally {
      wrapper.unmount()
      vi.useRealTimers()
    }
  })

  it('distinguishes source phase values from frame order and does not invent percentages', async () => {
    const tab = createFourDTab({
      fourDPhaseItems: phaseItems.map((phase, i) => ({ ...phase, label: ['Phase 7.5%', 'Phase 241.25ms', 'Phase 12'][i]! }))
    })
    const wrapper = mount(FourDView, { props: createFourDProps({ activeTab: tab }), global: { stubs: globalStubs } })
    const buttons = () => wrapper.findAll('.four-d-phase-button')
    expect(buttons().map(b => b.text())).toEqual(['7.5%', '241.25ms', '12'])
    expect(buttons()[1]!.attributes('aria-label')).toBe('Select 4D frame 2: 241.25ms')
    expect(buttons()[0]!.attributes('aria-current')).toBe('true')
    await wrapper.setProps({ activeTab: { ...tab, fourDPhaseItems: undefined } })
    expect(buttons().map(b => b.text())).toEqual(['01', '02', '03'])
    wrapper.unmount()
  })

  it('uses runtime readiness before the manifest for phase buttons and counts', () => {
    const wrapper = mount(FourDView, {
      props: createFourDProps({ activeTab: createFourDTab({
        fourDPhaseCache: { 0: { status: 'loading' }, 1: { status: 'pending' } }
      }) }),
      global: { stubs: globalStubs }
    })
    const buttons = wrapper.findAll('.four-d-phase-button')
    expect(buttons[0]!.classes()).toContain('four-d-phase-button--loading')
    expect(buttons[1]!.classes()).toContain('four-d-phase-button--unloaded')
    expect(buttons[2]!.classes()).toContain('four-d-phase-button--loaded')
    expect(wrapper.get('.four-d-phase-runtime').attributes('aria-label')).toContain('1 loaded, 1 loading, 1 not loaded')
    wrapper.unmount()
  })

  it('keeps the displayed phase highlighted and editing locked until the request matches all three planes', async () => {
    const a = createFourDTab({
      viewportViewIds: idsA, viewportImages: phaseItems[0]!.viewportImages,
      fourDPhaseViewIds: { 0: idsA, 1: idsB },
      fourDPhaseCache: { 0: { status: 'ready' }, 1: { status: 'pending' } }
    })
    const wrapper = mount(FourDView, {
      props: createFourDProps({ activeTab: a, activeMprMipConfig: createDefaultMprMipConfig(), isMprMipPanelOpen: true }),
      global: { stubs: globalStubs }
    })
    const buttons = wrapper.findAll('.four-d-phase-button')
    const pan = wrapper.get('button[title="Pan"]')
    expect(pan.attributes('disabled')).toBeUndefined()
    await buttons[1]!.trigger('click')
    const b = { ...a, fourDPhaseIndex: 1, fourDPhaseCache: { ...a.fourDPhaseCache, 1: { status: 'loading' as const } } }
    await wrapper.setProps({ activeTab: b })
    expect(wrapper.get('.viewer-stage-stub[data-viewport-key="mpr-ax"]').text()).toBe('ax-0')
    expect(wrapper.text()).toContain('Showing phase 1; requested phase 2')
    expect(buttons[0]!.classes()).toContain('four-d-phase-button--active')
    expect(pan.attributes('disabled')).toBeDefined()
    expect(wrapper.get('button[aria-label="Play 4D playback"]').attributes('disabled')).toBeDefined()
    expect(wrapper.findComponent({ name: 'MprMipConfigPanel' }).exists()).toBe(false)
    const mpr = wrapper.getComponent({ name: 'MprView' })
    mpr.vm.$emit('viewportWheel', { viewportKey: 'mpr-ax', deltaY: 1 })
    expect(wrapper.emitted('viewportWheel')).toBeUndefined()
    await buttons[0]!.trigger('click')
    expect(wrapper.emitted('phaseChange')).toEqual([[1], [0]])
    await wrapper.setProps({ activeTab: a })
    expect(pan.attributes('disabled')).toBeUndefined()

    // Cache publication can precede the actual viewport binding.
    const readyB = { ...b, fourDPhaseCache: { ...b.fourDPhaseCache, 1: { status: 'ready' as const } } }
    await wrapper.setProps({ activeTab: { ...readyB, viewportViewIds: { ...idsB, 'mpr-sag': idsA['mpr-sag'] } } })
    expect(wrapper.find('.four-d-phase-button--active').exists()).toBe(false)
    expect(pan.attributes('disabled')).toBeDefined()
    await wrapper.setProps({ activeTab: { ...readyB, viewportViewIds: idsB, viewportImages: phaseItems[1]!.viewportImages } })
    expect(buttons[1]!.classes()).toContain('four-d-phase-button--active')
    expect(wrapper.get('.viewer-stage-stub[data-viewport-key="mpr-ax"]').text()).toBe('ax-50')
    expect(pan.attributes('disabled')).toBeUndefined()
    expect(wrapper.findComponent({ name: 'MprMipConfigPanel' }).exists()).toBe(true)
    wrapper.unmount()
  })

  it('does not claim a pending request is displayed without view IDs, or enable editing just because IDs match', async () => {
    const tab = createFourDTab({
      fourDPhaseIndex: 1, fourDPhaseCache: { 1: { status: 'pending' } }
    })
    const wrapper = mount(FourDView, { props: createFourDProps({ activeTab: tab }), global: { stubs: globalStubs } })
    expect(wrapper.find('.four-d-phase-button--active').exists()).toBe(false)
    expect(wrapper.text()).toContain('Requested phase 2; displayed phase unconfirmed')
    await wrapper.setProps({ activeTab: { ...tab, fourDPhaseViewIds: { 1: idsB }, viewportViewIds: idsB } })
    expect(wrapper.get('.four-d-phase-button--active').text()).toBe('50%')
    expect(wrapper.get('button[title="Pan"]').attributes('disabled')).toBeDefined()
    wrapper.unmount()
  })

  it('constrains only the imaging stage when window adaptation is disabled', () => {
    const wrapper = mount(FourDView, {
      props: {
        ...createFourDProps({
          viewportAutoFitEnabled: false,
          viewportAspectRatio: 3
        })
      },
      global: {
        stubs: globalStubs
      }
    })

    const stage = wrapper.find('[data-imaging-stage="true"]')
    expect(stage.classes()).toContain('four-d-viewport-frame--fixed')
    expect(stage.attributes('style')).toContain('--viewer-fixed-aspect-ratio: 3')
    expect(wrapper.find('.four-d-phase-runtime').exists()).toBe(true)
    expect(wrapper.find('.four-d-phase-runtime').element.closest('[data-imaging-stage="true"]')).toBeNull()
    wrapper.unmount()
  })

  it('requests backend playback start when play is toggled on', async () => {
    const wrapper = mount(FourDView, {
      props: {
        ...createFourDProps()
      },
      global: {
        stubs: globalStubs
      }
    })

    const phasePlayButton = wrapper.find('button[aria-label="Play 4D playback"]')
    expect(phasePlayButton.attributes('title')).toBe('Play 4D playback')

    await phasePlayButton.trigger('click')

    expect(wrapper.emitted('playbackChange')).toEqual([[true]])
    wrapper.unmount()
  })

  it('keeps playback controls locked while phases are preloading', async () => {
    const wrapper = mount(FourDView, {
      props: {
        ...createFourDProps({
          activeTab: createFourDTab({
            fourDIsPreloading: true
          })
        })
      },
      global: {
        stubs: globalStubs
      }
    })

    const playButton = wrapper.find('button[aria-label="Loading 4D playback"]')
    expect(playButton.attributes('disabled')).toBeDefined()
    expect(wrapper.find('.four-d-state-overlay').exists()).toBe(true)
    await playButton.trigger('click')

    expect(wrapper.emitted('playbackChange')).toBeUndefined()
    expect(wrapper.text()).toContain('Loading 4D phases')
    expect(wrapper.find('.four-d-phase-runtime__dot--loading').exists()).toBe(true)
    expect(wrapper.find('.four-d-phase-runtime__count').text()).toBe('03/03')
    expect(wrapper.find('.four-d-phase-runtime').attributes('aria-label')).toContain('Loading 4D phases')
    wrapper.unmount()
  })

  it('requests backend playback stop when play is toggled off', async () => {
    const wrapper = mount(FourDView, {
      props: {
        ...createFourDProps({
          activeTab: createFourDTab({
            fourDIsPlaying: true
          })
        })
      },
      global: {
        stubs: globalStubs
      }
    })

    await wrapper.find('button[aria-label="Pause 4D playback"]').trigger('click')

    expect(wrapper.emitted('playbackChange')).toEqual([[false]])
    wrapper.unmount()
  })

  it('shows playback state in the phase footer without covering the viewport', () => {
    const wrapper = mount(FourDView, {
      props: {
        ...createFourDProps({
          activeTab: createFourDTab({
            fourDIsPlaying: true,
            fourDPhaseIndex: 1,
            fourDPlaybackFps: 5
          })
        })
      },
      global: {
        stubs: globalStubs
      }
    })

    expect(wrapper.find('.four-d-state-overlay').exists()).toBe(false)
    expect(wrapper.find('.four-d-phase-runtime__dot--playing').exists()).toBe(true)
    expect(wrapper.find('.four-d-phase-runtime__count').text()).toBe('03/03')
    expect(wrapper.find('.four-d-phase-runtime').attributes('aria-label')).toContain('Playing 5 FPS')
    expect(wrapper.text()).not.toContain('02 / 03')
    wrapper.unmount()
  })

  it('emits phase change when a phase selector is clicked', async () => {
    const wrapper = mount(FourDView, {
      props: {
        ...createFourDProps()
      },
      global: {
        stubs: globalStubs
      }
    })

    await wrapper.findAll('.four-d-phase-button')[1]!.trigger('click')

    expect(wrapper.emitted('phaseChange')).toEqual([[1]])
    wrapper.unmount()
  })

  it('always uses the right dock for the normal MPR toolbar tools', async () => {
    const wrapper = mount(FourDView, {
      props: {
        ...createFourDProps({
          activeOperation: 'stack:crosshair'
        })
      },
      global: {
        stubs: globalStubs
      }
    })

    expect(wrapper.find('.viewer-toolbar-stub').exists()).toBe(false)
    expect(wrapper.find('.viewer-toolbar-dock').exists()).toBe(true)
    expect(wrapper.findAll('.viewer-toolbar-dock__button').map((button) => button.attributes('title'))).toEqual([
      'Crosshair',
      'Pan',
      'Zoom',
      'Window',
      'MIP',
      'Reset'
    ])

    await wrapper.findAll('.viewer-toolbar-dock__button')[1]!.trigger('click')
    expect(wrapper.emitted('applyTool')?.[0]?.[0]).toMatchObject({ key: 'pan' })
    wrapper.unmount()
  })

  it('places 4D status controls below the right dock toolbar', async () => {
    const wrapper = mount(FourDView, {
      props: {
        ...createFourDProps({
          activeMprMipConfig: createDefaultMprMipConfig(),
          isMprMipPanelOpen: true,
          isToolSelected: (tool: StackTool) => tool.key === 'pan'
        })
      },
      global: {
        stubs: globalStubs
      }
    })

    expect(wrapper.find('.viewer-toolbar-stub').exists()).toBe(false)
    expect(wrapper.find('.viewer-toolbar-dock').exists()).toBe(true)
    expect(wrapper.find('.viewer-toolbar-dock__status .four-d-phase-runtime').exists()).toBe(true)
    expect(wrapper.find('.viewer-toolbar-dock__status .four-d-tab-strip-toggle-button').exists()).toBe(false)
    const dockChildren = wrapper.find('.viewer-toolbar-dock__body').element.children
    expect(dockChildren[0]?.classList.contains('viewer-toolbar-dock__tools-region')).toBe(true)
    expect(dockChildren[1]?.classList.contains('viewer-toolbar-dock__status')).toBe(true)
    expect(dockChildren[2]?.classList.contains('viewer-toolbar-dock__panel')).toBe(true)
    expect(dockChildren).toHaveLength(3)
    const dockButtons = wrapper.findAll('.viewer-toolbar-dock__button')
    expect(wrapper.findAll('.viewer-toolbar-dock__button--active')).toHaveLength(1)
    expect(dockButtons[1]!.classes()).toContain('viewer-toolbar-dock__button--active')
    expect(dockButtons[4]!.classes()).not.toContain('viewer-toolbar-dock__button--active')
    expect(dockButtons[4]!.classes()).toContain('viewer-toolbar-dock__button--panel-open')

    await wrapper.findAll('.viewer-toolbar-dock__status .four-d-phase-button')[1]!.trigger('click')
    expect(wrapper.emitted('phaseChange')).toEqual([[1]])
    wrapper.unmount()
  })

  it('renders result content in the right dock below the 4D status controls', () => {
    const qaTool: StackTool = { key: 'qa', label: 'QA', icon: 'qa', kind: 'mode' }
    const props = createFourDProps({
      activeTools: [qaTool, ...createFourDProps().activeTools],
      resultPanelIcon: 'mtf',
      resultPanelOpen: true,
      resultPanelTitle: 'MTF Curve',
      resultPanelToolKey: 'qa'
    })
    const wrapper = mount(FourDView, {
      props,
      slots: {
        result: '<div data-testid="four-d-result">MTF result</div>'
      },
      global: {
        stubs: globalStubs
      }
    })

    expect(wrapper.find('.viewer-toolbar-dock__status .four-d-phase-runtime').exists()).toBe(true)
    expect(wrapper.find('.viewer-toolbar-dock__panel-title').text()).toContain('MTF Curve')
    expect(wrapper.find('[data-testid="four-d-result"]').text()).toBe('MTF result')
    expect(wrapper.findAll('.viewer-toolbar-dock__button--active')).toHaveLength(0)
    expect(wrapper.findAll('.viewer-toolbar-dock__button')[0]!.classes()).toContain(
      'viewer-toolbar-dock__button--panel-open'
    )
    wrapper.unmount()
  })

  it('renders compact frame selectors with not-loaded and loaded phase states', () => {
    const wrapper = mount(FourDView, {
      props: {
        ...createFourDProps({
          activeTab: createFourDTab({
            fourDPhaseItems: phaseItems.map((phase, index) => ({
              ...phase,
              status: index === 0 ? 'ready' : 'pending'
            }))
          })
        })
      },
      global: {
        stubs: globalStubs
      }
    })

    expect(wrapper.findAll('.four-d-phase-button')[0]!.text()).toBe('0%')
    expect(wrapper.findAll('.four-d-phase-button--unloaded').length).toBeGreaterThan(0)
    expect(wrapper.findAll('.four-d-phase-button--loaded').length).toBeGreaterThan(0)
    expect(wrapper.find('.four-d-phase-legend').exists()).toBe(true)
    expect(wrapper.text()).toContain('Not loaded')
    expect(wrapper.text()).not.toContain('Pending')
    expect(wrapper.text()).not.toContain('Preview')
    expect(wrapper.text()).not.toContain('Cached')
    expect(wrapper.text()).not.toContain('Caching')
    expect(wrapper.text()).not.toContain('Phase Control')
    expect(wrapper.text()).not.toContain('4D MPR')
    expect(wrapper.text()).not.toContain('Stack')
    expect(wrapper.text()).not.toContain('MPR')
    expect(wrapper.text()).not.toContain('3D')
    wrapper.unmount()
  })

  it('keeps phase load progress compact while playback is running', () => {
    const wrapper = mount(FourDView, {
      props: {
        ...createFourDProps({
          activeTab: createFourDTab({
            fourDIsPlaying: true,
            fourDPhaseIndex: 1,
            fourDPlaybackFps: 5,
            fourDPhaseItems: phaseItems.map((phase, index) => ({
              ...phase,
              status: index === 0 ? 'ready' : 'pending'
            }))
          })
        })
      },
      global: {
        stubs: globalStubs
      }
    })

    expect(wrapper.find('.four-d-phase-runtime__count').text()).toBe('01/03')
    expect(wrapper.find('.four-d-phase-runtime').attributes('aria-label')).toContain('1 loaded, 0 loading, 2 not loaded')
    expect(wrapper.text()).not.toContain('Pending')
    wrapper.unmount()
  })
})

it('passes a synchronous VOI entry to the three FourDView planes', () => {
  const wrapper = mount(FourDView, { props: createFourDProps(), global: { stubs: globalStubs } })
  try {
    const stages = wrapper.findAllComponents({ name: 'ViewerCanvasStage' })
    for (const key of ['mpr-ax', 'mpr-cor', 'mpr-sag']) {
      expect(stages.find(stage => stage.props('viewportKey') === key)?.props('voiOverlay')).toBe(ViewportVoiOverlay)
    }
  } finally {
    wrapper.unmount()
  }
})
