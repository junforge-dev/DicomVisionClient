import { registerPresentedExportPane } from '../../../rendering/presentedExportFrame'
import { mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'
import { useUiPreferences } from '../../../composables/ui/useUiPreferences'
import type { ViewerTabItem } from '../../../types/viewer'
import type { StackTool } from './toolbarTypes'
import ViewerToolbarDock from './ViewerToolbarDock.vue'
import { createFusionReading, FUSION_READING } from '../../../composables/workspace/views/fusionReading'

function ensureLocalStorage(): void {
  const store = new Map<string, string>()
  Object.defineProperty(window, 'localStorage', {
    configurable: true,
    value: {
      clear: () => store.clear(),
      getItem: (key: string) => store.get(key) ?? null,
      removeItem: (key: string) => store.delete(key),
      setItem: (key: string, value: string) => store.set(key, value)
    }
  })
}

const activeTab = {
  key: 'series-1::stack',
  seriesId: 'series-1',
  seriesTitle: 'Series 1',
  title: 'Series 1',
  viewType: 'Stack'
} as ViewerTabItem

const tools: StackTool[] = [
  { key: 'pan', label: 'Pan', icon: 'pan', kind: 'mode' },
  {
    key: 'window',
    label: 'Window',
    icon: 'window',
    kind: 'mode',
    options: [{ value: '400|40', label: 'Soft', icon: 'contrast', description: 'WW 400 / WL 40' }]
  }
]

function mountDock(overrides: Partial<InstanceType<typeof ViewerToolbarDock>['$props']> = {}, readings?: ReturnType<typeof createFusionReading>) {
  return mount(ViewerToolbarDock, {
    global: { provide: readings ? { [FUSION_READING]: readings } : {} },
    props: {
      activeTab,
      activeTools: tools,
      areToolbarActionsDisabled: false,
      isPlaying: false,
      isPlaybackPaused: false,
      isToolSelected: vi.fn((tool: StackTool) => tool.key === 'pan'),
      menuIconSize: 15,
      openMenuKey: null,
      stackToolSelections: {},
      toolbarIconSize: 18,
      ...overrides
    },
    slots: {
      panel: '<div data-testid="utility-panel">Utility panel</div>',
      result: '<div data-testid="result-panel">Result panel</div>',
      status: '<div data-testid="dock-status">4D status</div>'
    }
  })
}

describe('ViewerToolbarDock', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('collapses on narrow screens and opens details as an overlay without changing desktop preferences', async () => {
    const media = new EventTarget() as EventTarget & { matches: boolean }
    media.matches = false
    vi.stubGlobal('matchMedia', () => media)
    const wrapper = mountDock({ collapsed: false, utilityPanelOpen: true, utilityPanelToolKey: 'segmentation' })
    const panel = wrapper.get('[data-testid="utility-panel"]').element
    media.matches = true
    media.dispatchEvent(new Event('change'))
    await nextTick()
    expect(wrapper.classes()).toContain('viewer-toolbar-dock--collapsed')
    expect(wrapper.get<HTMLElement>('.viewer-toolbar-dock__panel').element.style.display).toBe('none')
    await wrapper.get('.viewer-toolbar-dock__collapse-button').trigger('click')
    expect(wrapper.classes()).toContain('viewer-toolbar-dock--overlay')
    expect(wrapper.get<HTMLElement>('.viewer-toolbar-dock__panel').element.style.display).not.toBe('none')
    expect(wrapper.get('[data-testid="utility-panel"]').element).toBe(panel)
    await wrapper.get('[data-testid="dock-overlay-close"]').trigger('click')
    expect(wrapper.classes()).toContain('viewer-toolbar-dock--collapsed')
    expect(wrapper.emitted('collapseChange')).toBeUndefined()
    media.matches = false
    media.dispatchEvent(new Event('change'))
    await nextTick()
    expect(wrapper.classes()).not.toContain('viewer-toolbar-dock--collapsed')
    expect(wrapper.get('[data-testid="utility-panel"]').element).toBe(panel)
    wrapper.unmount()
  })

  beforeEach(() => {
    ensureLocalStorage()
    window.localStorage.clear()
    const preferences = useUiPreferences()
    preferences.setLocale('en-US')
    preferences.setDrawingScopePreference({
      measurement: 'image',
      annotation: 'image',
      qaWater: 'image',
      mtf: 'image'
    })
  })

  it('renders a fixed dock shell with reserved panel space', () => {
    const wrapper = mountDock()

    expect(wrapper.find('.viewer-toolbar-dock').attributes('data-tool-menu-root')).toBeDefined()
    expect(wrapper.find('.viewer-toolbar-dock').classes()).not.toContain('viewer-toolbar-dock--wide')
    expect(wrapper.find('.viewer-toolbar-dock__tools-region').exists()).toBe(true)
    expect(wrapper.find('.viewer-toolbar-dock__panel').exists()).toBe(true)
    expect(wrapper.find('.viewer-toolbar-dock__panel-content-shell').exists()).toBe(true)
    expect(wrapper.find('.viewer-toolbar-dock__active-tool-panel').exists()).toBe(true)
    expect(wrapper.find('.viewer-toolbar-dock__active-tool-label').text()).toBe('Pan')
    expect(wrapper.find('.viewer-toolbar-dock__active-tool-description').exists()).toBe(false)
    expect(wrapper.text()).not.toContain('Active tool')
  })

  it('applies fusion pseudocolor to selected panes and follows the active pane', async () => {
    const fusionTab = {
      ...activeTab,
      viewType: 'PETCTFusion',
      fusionPseudocolorPresets: {
        'fusion-ct-ax': 'bw',
        'fusion-pet-ax': 'bwinverse',
        'fusion-overlay-ax': 'hotiron',
        'fusion-pet-cor-mip': 'bwinverse'
      },
      fusionInfo: {
        paneRole: 'fusion-pet-ax',
        ctSeriesId: 'ct',
        petSeriesId: 'pet',
        ctPseudocolorPreset: 'bw',
        petPanePseudocolorPreset: 'bwinverse',
        petPseudocolorPreset: 'hotiron',
        mipPseudocolorPreset: 'bwinverse',
        alpha: 0.52,
        revision: 0,
        registration: { translateRowMm: 0, translateColMm: 0, rotationDegrees: 0, saved: false }
      }
    } as ViewerTabItem
    const pseudocolorTool: StackTool = {
      key: 'petPseudocolor',
      label: 'Pseudocolor',
      icon: 'pseudocolor',
      kind: 'action',
      inlineKind: 'petPseudocolor',
      fusionPaneKey: 'fusion-pet-ax'
    }
    const wrapper = mountDock({
      activeTab: fusionTab,
      activeTools: [pseudocolorTool],
      isToolSelected: vi.fn(() => false),
      openMenuKey: 'petPseudocolor'
    })

    expect(wrapper.get('[data-testid="fusion-pseudocolor-target-fusion-pet-ax"]').attributes('aria-checked')).toBe('true')
    await wrapper.get('[data-testid="fusion-pseudocolor-target-fusion-ct-ax"]').trigger('click')
    const hotMetal = wrapper.findAll('.viewer-toolbar-dock-panel-content__pet-pseudocolor-option')
      .find((button) => button.text().includes('HotMetal'))
    await hotMetal!.trigger('click')
    expect(wrapper.emitted('selectToolOption')?.at(-1)).toEqual([
      expect.objectContaining({ key: 'petPseudocolor' }),
      'fusionPanePseudocolor:fusion-pet-ax,fusion-ct-ax:hotmetal',
      { keepMenuOpen: true }
    ])

    await wrapper.setProps({
      activeTools: [{ ...pseudocolorTool, fusionPaneKey: 'fusion-pet-cor-mip' }]
    })
    expect(wrapper.get('[data-testid="fusion-pseudocolor-target-fusion-pet-cor-mip"]').attributes('aria-checked')).toBe('true')
    expect(wrapper.get('[data-testid="fusion-pseudocolor-target-fusion-pet-ax"]').attributes('aria-checked')).toBe('false')
    expect(wrapper.find('.viewer-toolbar-dock-panel-content__pet-pseudocolor-option--active').text()).toContain('BWInverse')
  })

  it('shows true PET overlay transparency without a CT/PET window target selector', async () => {
    const fusionTab = {
      ...activeTab,
      viewType: 'PETCTFusion',
      petInfo: {
        seriesId: 'pet',
        petUnit: 'SUVbw',
        petUnitLabel: 'g/ml (SUVbw)',
        petWindowMin: 0,
        petWindowMax: 6,
        pseudocolorPreset: 'bwinverse'
      },
      fusionInfo: {
        paneRole: 'fusion-overlay-ax',
        ctSeriesId: 'ct',
        petSeriesId: 'pet',
        petPseudocolorPreset: 'hotiron',
        fusionWindowTarget: 'ct',
        alpha: 0.52,
        revision: 3,
        registration: { translateRowMm: 0, translateColMm: 0, rotationDegrees: 0, saved: false }
      }
    } as ViewerTabItem
    const petIntensityTool: StackTool = {
      key: 'petIntensity',
      label: 'PET Intensity',
      icon: 'pet-intensity',
      kind: 'mode',
      inlineKind: 'petIntensity',
      petScope: 'fusion-overlay'
    }
    const wrapper = mountDock({
      activeTab: fusionTab,
      activeTools: [petIntensityTool],
      openMenuKey: 'petIntensity'
    })

    expect(wrapper.text()).not.toContain('Fusion Window Target')
    const transparency = wrapper.get<HTMLInputElement>('input[aria-label="PET Overlay Transparency"]')
    expect(transparency.element.value).toBe('48')

    transparency.element.value = '100'
    await transparency.trigger('input')
    expect(wrapper.emitted('selectToolOption')?.at(-1)?.[1]).toBe('fusionAlpha:0')

    transparency.element.value = '0'
    await transparency.trigger('input')
    expect(wrapper.emitted('selectToolOption')?.at(-1)?.[1]).toBe('fusionAlpha:1')
    await transparency.trigger('change')
    expect(wrapper.emitted('selectToolOption')?.at(-1)?.[1]).toBe('fusionAlphaCommit:1')
  })

  it('does not render redundant empty-state copy or a footer collapse button', () => {
    useUiPreferences().setLocale('zh-CN')
    const wrapper = mountDock()

    expect(wrapper.text()).not.toContain('该工具没有额外设置。')
    expect(wrapper.find('.viewer-toolbar-dock__collapse-button').exists()).toBe(false)
  })

  it('renders option tools as single buttons and applies mode tools while opening panels', async () => {
    const wrapper = mountDock()

    expect(wrapper.findAll('.viewer-toolbar-dock__button')).toHaveLength(2)
    expect(wrapper.find('.viewer-toolbar-dock__menu-button').exists()).toBe(false)
    expect(wrapper.find('.viewer-toolbar-dock__tab-button').exists()).toBe(false)

    await wrapper.findAll('.viewer-toolbar-dock__button')[1]!.trigger('click')
    expect(wrapper.emitted('setMenuOpen')).toEqual([['window']])
    expect(wrapper.emitted('applyTool')?.[0]).toEqual([tools[1], { keepMenuOpen: true }])

    await wrapper.setProps({ openMenuKey: 'window' })

    expect(wrapper.find('.viewer-toolbar-dock').classes()).not.toContain('viewer-toolbar-dock--wide')
    expect(wrapper.find('.viewer-toolbar-dock__active-tool-panel').exists()).toBe(false)
    expect(wrapper.find('.viewer-toolbar-dock__panel-title').text()).toContain('Window')
    expect(wrapper.find('.viewer-toolbar-dock-panel-content').exists()).toBe(true)
    expect(wrapper.find('.viewer-toolbar-dock-panel-content__tool-guide').exists()).toBe(false)
    expect(wrapper.find('.viewer-toolbar-dock__panel-title .dock-info-popover__trigger').exists()).toBe(true)
    expect(wrapper.find('.viewer-toolbar-dock__panel-close').exists()).toBe(false)
    expect(wrapper.find('.toolbar-menu-option').exists()).toBe(false)
  })

  it('keeps regular dock icons fixed and reflects only explicitly stateful options', () => {
    const fixedTool: StackTool = {
      key: 'measure',
      label: 'Measure',
      icon: 'measure',
      options: [{ value: 'measure:line', label: 'Line', icon: 'measure-line' }]
    }
    const fixed = mountDock({
      activeTools: [fixedTool],
      stackToolSelections: { measure: 'measure:line' }
    })
    expect(fixed.get('.viewer-toolbar-dock__button svg').attributes('data-icon-name')).toBe('measure')
    fixed.unmount()

    const stateTool: StackTool = {
      key: 'render3dMode',
      label: 'Render',
      icon: 'render-volume',
      showSelectedOptionIcon: true,
      options: [
        { value: 'render3dMode:volume', label: 'VR', icon: 'render-volume' },
        { value: 'render3dMode:surface', label: 'Surface', icon: 'render-surface' }
      ]
    }
    const stateful = mountDock({
      activeTools: [stateTool],
      stackToolSelections: { render3dMode: 'render3dMode:surface' }
    })
    expect(stateful.get('.viewer-toolbar-dock__button svg').attributes('data-icon-name')).toBe('render-surface')
    stateful.unmount()
  })

  it('keeps the configured icon size independent from the compressed dock button chrome', () => {
    const wrapper = mountDock({
      toolbarIconSize: 23
    })

    const icon = wrapper.get('.viewer-toolbar-dock__button svg')
    expect(icon.attributes('width')).toBe('23')
    expect(icon.attributes('height')).toBe('23')
    expect(icon.attributes('data-icon-name')).toBe('pan')
  })

  it('keeps rotate active while the render-mode panel is open', () => {
    const rotateTool: StackTool = { key: 'rotate3d', label: 'Rotate', icon: 'rotate3d', kind: 'mode' }
    const renderTool: StackTool = {
      key: 'render3dMode',
      label: 'Render',
      icon: 'render-volume',
      kind: 'action',
      options: [
        { value: 'render3dMode:volume', label: 'VR', icon: 'render-volume' },
        { value: 'render3dMode:surface', label: 'Surface', icon: 'render-surface' }
      ]
    }
    const wrapper = mountDock({
      activeTools: [rotateTool, renderTool],
      isToolSelected: vi.fn((tool: StackTool) => tool.key === 'rotate3d'),
      openMenuKey: 'render3dMode',
      stackToolSelections: { render3dMode: 'render3dMode:volume' }
    })

    const buttons = wrapper.findAll('.viewer-toolbar-dock__button')
    expect(buttons[0]!.classes()).toContain('viewer-toolbar-dock__button--active')
    expect(buttons[1]!.classes()).not.toContain('viewer-toolbar-dock__button--active')
    expect(buttons[1]!.classes()).toContain('viewer-toolbar-dock__button--panel-open')
    expect(wrapper.findAll('.viewer-toolbar-dock__button--active')).toHaveLength(1)
  })

  it('renders enabled state controls separately from the active interaction', () => {
    const panTool: StackTool = { key: 'pan', label: 'Pan', icon: 'pan', kind: 'mode' }
    const removeBedTool: StackTool = {
      key: 'volumeRemoveBed',
      label: 'Bed Hidden',
      icon: 'bed-hidden',
      kind: 'action',
      stateControl: true,
      stateActive: true
    }
    const wrapper = mountDock({
      activeTools: [panTool, removeBedTool],
      isToolSelected: vi.fn((tool: StackTool) => tool.key === 'pan')
    })

    const buttons = wrapper.findAll('.viewer-toolbar-dock__button')
    expect(buttons[0]!.classes()).toContain('viewer-toolbar-dock__button--active')
    expect(buttons[1]!.classes()).toContain('viewer-toolbar-dock__button--state-on')
    expect(buttons[1]!.classes()).not.toContain('viewer-toolbar-dock__button--active')
    expect(buttons[1]!.attributes('aria-pressed')).toBe('true')
  })

  it('keeps the interaction active while presenting an opened option panel separately', async () => {
    const wrapper = mountDock()

    expect(wrapper.findAll('.viewer-toolbar-dock__button--active')).toHaveLength(1)
    expect(wrapper.findAll('.viewer-toolbar-dock__button')[0]!.classes()).toContain('viewer-toolbar-dock__button--active')

    await wrapper.findAll('.viewer-toolbar-dock__button')[1]!.trigger('click')
    await wrapper.setProps({ openMenuKey: 'window' })

    const activeButtons = wrapper.findAll('.viewer-toolbar-dock__button--active')
    expect(activeButtons).toHaveLength(1)
    expect(wrapper.findAll('.viewer-toolbar-dock__button')[0]!.classes()).toContain('viewer-toolbar-dock__button--active')
    expect(wrapper.findAll('.viewer-toolbar-dock__button')[1]!.classes()).not.toContain('viewer-toolbar-dock__button--active')
    expect(wrapper.findAll('.viewer-toolbar-dock__button')[1]!.classes()).toContain('viewer-toolbar-dock__button--panel-open')
  })

  it('keeps a clicked option panel distinct from the selected interaction', async () => {
    const layoutTool: StackTool = {
      key: 'mprLayout',
      label: 'MPR Layout',
      icon: 'layout',
      kind: 'action',
      options: [{ value: 'mpr:quad', label: 'Quad', icon: 'layout' }]
    }
    const rotateTool: StackTool = { key: 'rotate3d', label: '3D Rotate', icon: 'rotate-3d', kind: 'mode' }
    const wrapper = mountDock({
      activeTools: [layoutTool, rotateTool],
      isToolSelected: vi.fn((tool: StackTool) => tool.key === 'rotate3d')
    })

    await wrapper.findAll('.viewer-toolbar-dock__button')[0]!.trigger('click')
    await wrapper.setProps({ openMenuKey: 'mprLayout' })

    expect(wrapper.findAll('.viewer-toolbar-dock__button--active')).toHaveLength(1)
    expect(wrapper.findAll('.viewer-toolbar-dock__button')[0]!.classes()).toContain('viewer-toolbar-dock__button--panel-open')
    expect(wrapper.findAll('.viewer-toolbar-dock__button')[1]!.classes()).toContain('viewer-toolbar-dock__button--active')

    await wrapper.setProps({ openMenuKey: null })

    expect(wrapper.findAll('.viewer-toolbar-dock__button--active')).toHaveLength(1)
    expect(wrapper.findAll('.viewer-toolbar-dock__button')[0]!.classes()).toContain('viewer-toolbar-dock__button--panel-open')
    expect(wrapper.findAll('.viewer-toolbar-dock__button')[1]!.classes()).toContain('viewer-toolbar-dock__button--active')
    expect(wrapper.find('.viewer-toolbar-dock__panel-title').text()).toContain('MPR Layout')
    expect(wrapper.find('.viewer-toolbar-dock-panel-content').exists()).toBe(true)
  })

  it('shows the selected option tool panel on initial render without requiring a click', () => {
    const wrapper = mountDock({
      isToolSelected: vi.fn((tool: StackTool) => tool.key === 'window'),
      stackToolSelections: { window: '400|40' }
    })

    expect(wrapper.find('.viewer-toolbar-dock__active-tool-panel').exists()).toBe(false)
    expect(wrapper.find('.viewer-toolbar-dock__panel-title').text()).toContain('Window')
    expect(wrapper.find('.viewer-toolbar-dock-panel-content').exists()).toBe(true)
    expect(wrapper.find('.viewer-toolbar-dock-panel-content__option--active').exists()).toBe(true)
    expect(wrapper.findAll('.viewer-toolbar-dock__button--active')).toHaveLength(1)
    expect(wrapper.findAll('.viewer-toolbar-dock__button')[1]!.classes()).toContain('viewer-toolbar-dock__button--active')
  })

  it('emits selected option values from the dock panel content and keeps the panel open', async () => {
    const wrapper = mountDock({
      openMenuKey: 'window',
      stackToolSelections: { window: '400|40' }
    })

    expect(wrapper.find('.viewer-toolbar-dock__panel').exists()).toBe(true)
    await wrapper.find('.viewer-toolbar-dock-panel-content__option').trigger('click')

    expect(wrapper.emitted('selectToolOption')?.[0]).toEqual([tools[1], '400|40', { keepMenuOpen: true }])
  })

  it('separates the sync checkbox icon and label from its help button', async () => {
    const option = { value: 'compare-sync:view', label: 'Zoom / Pan', icon: 'pan', checked: true, description: 'Sync zoom and pan' }
    const tool: StackTool = {
      key: 'compareSync', label: 'Sync', icon: 'sync', kind: 'action',
      optionSelectionMode: 'multiple', options: [option]
    }
    const wrapper = mountDock({ activeTools: [tool], openMenuKey: tool.key })
    const checkbox = wrapper.get('[role="checkbox"]')
    const help = checkbox.get('.dock-info-popover__trigger')
    try {
      await help.get('svg path').trigger('click')
      expect(help.attributes('aria-expanded')).toBe('true')
      await help.trigger('keydown', { key: 'Enter' })
      expect(help.attributes('aria-expanded')).toBe('false')
      await help.trigger('keydown', { key: ' ' })
      expect(help.attributes('aria-expanded')).toBe('true')
      expect(wrapper.emitted('selectToolOption')).toBeUndefined()

      const icon = checkbox.get('[data-icon-name="pan"] path')
      const label = checkbox.get('.viewer-toolbar-dock-panel-content__option-label')
      const check = checkbox.get('[data-icon-name="check"] path')
      for (const target of [icon, label, check, checkbox]) {
        await target.trigger('click')
      }
      expect(wrapper.emitted('selectToolOption')).toEqual(
        [icon, label, check, checkbox].map(() => [tool, option.value, { keepMenuOpen: true }])
      )
    } finally {
      wrapper.unmount()
    }
  })

  it('keeps window values visible in the option row instead of an info popover', () => {
    const wrapper = mountDock({ openMenuKey: 'window' })
    const option = wrapper.get('.viewer-toolbar-dock-panel-content__option')

    expect(option.get('.viewer-toolbar-dock-panel-content__option-description').text()).toBe('WW 400 / WL 40')
    expect(option.find('.dock-info-popover__trigger').exists()).toBe(false)
  })

  it('leaves the existing presentation untouched when applying a prefilled custom window', async () => {
    const wrapper = mountDock({ openMenuKey: 'window', stackToolSelections: { window: '1|0.26' } })
    const form = wrapper.get('.viewer-toolbar-dock-panel-content__custom-window')
    await form.trigger('submit')
    expect.soft(wrapper.emitted('selectToolOption')).toBeUndefined()
    await form.findAll('input')[1]!.setValue('0.25')
    await form.trigger('submit')
    await form.findAll('input')[1]!.setValue('0.26')
    await form.trigger('submit')
    expect(wrapper.emitted('selectToolOption')).toEqual([
      [tools[1], '1|0.25', { keepMenuOpen: true }],
      [tools[1], '1|0.26', { keepMenuOpen: true }]
    ])
  })

  it('applies a temporary custom window value from the right dock window panel', async () => {
    const wrapper = mountDock({
      openMenuKey: 'window'
    })

    const fields = wrapper.findAll('.viewer-toolbar-dock-panel-content__custom-window-field input')
    expect(fields).toHaveLength(2)

    await fields[0]!.setValue('1500')
    await fields[1]!.setValue('-600')
    await wrapper.find('.viewer-toolbar-dock-panel-content__custom-window').trigger('submit')

    expect(wrapper.emitted('selectToolOption')?.[0]).toEqual([tools[1], '1500|-600', { keepMenuOpen: true }])
  })

  it('keeps a malformed dock value inactive and submits small positive widths with negative levels', async () => {
    const wrapper = mountDock({ openMenuKey: 'window', stackToolSelections: { window: '77tail|5' } })
    const [ww, wl] = wrapper.findAll<HTMLInputElement>('.viewer-toolbar-dock-panel-content__custom-window-field input')
    const form = wrapper.get<HTMLFormElement>('.viewer-toolbar-dock-panel-content__custom-window')
    await form.trigger('submit')
    expect.soft(wrapper.emitted('selectToolOption')).toBeUndefined()
    await ww.setValue('0.0000001')
    await wl.setValue('')
    await form.trigger('submit')
    expect.soft(wrapper.emitted('selectToolOption')).toBeUndefined()
    await wl.setValue('-2.5')
    expect(form.element.checkValidity()).toBe(true)
    await form.trigger('submit')
    expect(wrapper.emitted('selectToolOption')).toEqual([[tools[1], '1e-7|-2.5', { keepMenuOpen: true }]])
    wrapper.unmount()
  })

  it('shows current window values and preserves an unfinished custom draft on unrelated updates', async () => {
    const wrapper = mountDock({ openMenuKey: 'window', stackToolSelections: { window: '300|40' } })
    const fields = wrapper.findAll<HTMLInputElement>('.viewer-toolbar-dock-panel-content__custom-window-field input')
    expect(fields.map(field => field.element.value)).toEqual(['300', '40'])
    await fields[0].setValue('450')
    await wrapper.setProps({ activeTab: { ...activeTab, sliceLabel: '2 / 92' } })
    expect(fields[0].element.value).toBe('450')
    await wrapper.setProps({ stackToolSelections: { window: '0.4|0.2' } })
    expect(fields.map(field => field.element.value)).toEqual(['0.4', '0.2'])
    expect(wrapper.emitted('selectToolOption')).toBeUndefined()
    wrapper.unmount()
  })

  it('discards an unfinished draft after switching equal windows or replacing the source in one pane', async () => {
    const initial = () => ({ ww: 300, wl: 40 })
    const tab: ViewerTabItem = {
      ...activeTab, viewType: 'CompareStack',
      compareViewIds: { 'compare-a': 'a', 'compare-b': 'b' },
      compareInitialWindowInfos: { 'compare-a': initial(), 'compare-b': initial() }
    }
    const wrapper = mountDock({
      activeTab: tab, activeViewportKey: 'compare-a',
      openMenuKey: 'window', stackToolSelections: { window: '300|40' }
    })
    const [width, level] = wrapper.findAll<HTMLInputElement>('.viewer-toolbar-dock-panel-content__custom-window-field input')
    await width.setValue('450')
    await wrapper.setProps({ activeViewportKey: 'compare-b' })
    expect(width.element.value).toBe('300')
    await level.setValue('75')
    await wrapper.setProps({ activeTab: { ...tab, sliceLabel: '2 / 92' } })
    expect(level.element.value).toBe('75')
    await wrapper.setProps({ activeTab: {
      ...tab, compareInitialWindowInfos: { ...tab.compareInitialWindowInfos!, 'compare-b': initial() }
    } })
    expect(level.element.value).toBe('40')
    expect(wrapper.emitted('selectToolOption')).toBeUndefined()
    wrapper.unmount()
  })

  it('renders the window reset action at the bottom of the right dock panel', async () => {
    const wrapper = mountDock({
      openMenuKey: 'window',
      stackToolSelections: { window: '400|40' }
    })

    const actionZone = wrapper.find('.viewer-toolbar-dock-panel-content__action-zone')
    expect(actionZone.exists()).toBe(true)
    expect(wrapper.find('.viewer-toolbar-dock-panel-content__options-scroll--window').exists()).toBe(true)

    const reset = wrapper.get('[data-testid="viewer-toolbar-dock-window-window-reset"]')
    expect(reset.classes()).toContain('viewer-toolbar-dock-panel-content__danger-action--destructive')
    await reset.trigger('click')

    expect(wrapper.emitted('selectToolOption')?.at(-1)).toEqual([tools[1], 'window:reset', { keepMenuOpen: true }])
  })

  it('applies pan mode while showing a bottom transform reset action', async () => {
    const panTool: StackTool = {
      key: 'pan',
      label: 'Pan',
      icon: 'pan',
      kind: 'mode',
      dockOptions: [{ value: 'transform:reset', label: 'Reset Transform', icon: 'reset' }]
    }
    const wrapper = mountDock({
      activeTools: [panTool],
      isToolSelected: vi.fn(() => false)
    })

    await wrapper.find('.viewer-toolbar-dock__button').trigger('click')

    expect(wrapper.emitted('setMenuOpen')).toEqual([['pan']])
    expect(wrapper.emitted('applyTool')?.[0]).toEqual([panTool, { keepMenuOpen: true }])
    expect(wrapper.find('.viewer-toolbar-dock-panel-content__tool-guide').exists()).toBe(false)
    expect(wrapper.find('.viewer-toolbar-dock__panel-title .dock-info-popover__trigger').exists()).toBe(true)
    expect(wrapper.get('[data-testid="viewer-toolbar-dock-pan-transform-reset"]').text()).toContain('Reset Pan')

    await wrapper.find('[data-testid="viewer-toolbar-dock-pan-transform-reset"]').trigger('click')

    const selectEvent = wrapper.emitted('selectToolOption')?.[0]
    expect(selectEvent?.[0]).toMatchObject({ key: 'pan', options: [{ value: 'transform:reset' }] })
    expect(selectEvent?.[1]).toBe('transform:reset')
    expect(selectEvent?.[2]).toEqual({ keepMenuOpen: true })
  })

  it('shows zoom tool guidance in the right dock panel', async () => {
    const zoomTool: StackTool = {
      key: 'zoom',
      label: 'Zoom',
      icon: 'zoom',
      kind: 'mode',
      rangeControl: {
        kind: 'zoom',
        value: 5,
        min: 0.25,
        max: 10,
        step: 0.05,
        resetValue: 1,
        ticks: [
          { value: 1, label: '1x' },
          { value: 2, label: '2x' },
          { value: 5, label: '5x' },
          { value: 10, label: '10x' }
        ]
      },
      dockOptions: [
        { value: 'transform:reset', label: 'Reset Transform', icon: 'reset' }
      ]
    }
    const wrapper = mountDock({
      activeTools: [zoomTool],
      isToolSelected: vi.fn(() => false)
    })

    await wrapper.find('.viewer-toolbar-dock__button').trigger('click')

    expect(wrapper.find('.viewer-toolbar-dock-panel-content__tool-guide').exists()).toBe(false)
    expect(wrapper.find('.viewer-toolbar-dock__panel-title .dock-info-popover__trigger').exists()).toBe(true)
    expect(wrapper.find('.viewer-toolbar-dock-panel-content').text()).toContain('1x')
    expect(wrapper.find('.viewer-toolbar-dock-panel-content').text()).toContain('10x')
    expect(wrapper.find('.viewer-toolbar-dock-panel-content__zoom-header').text()).toContain('5x')
    expect(wrapper.find('.viewer-toolbar-dock-panel-content__zoom-tick--active').text()).toContain('5x')
    expect(wrapper.get('[data-testid="viewer-toolbar-dock-zoom-transform-reset"]').text()).toContain('Reset Zoom')

    await wrapper.findAll('.viewer-toolbar-dock-panel-content__zoom-tick')[2]!.trigger('click')
    const selectEvent = wrapper.emitted('selectToolOption')?.[0]
    expect(selectEvent?.[0]).toMatchObject({ key: 'zoom', options: zoomTool.dockOptions })
    expect(selectEvent?.[1]).toBe('transform:zoom:5')
    expect(selectEvent?.[2]).toEqual({ keepMenuOpen: true })
  })

  it('shows reset footer actions for MPR crosshair and 3D rotate tools', async () => {
    const crosshairTool: StackTool = {
      key: 'crosshair',
      label: 'Crosshair',
      icon: 'crosshair',
      kind: 'mode',
      options: [{ value: 'mprCrosshairMode:orthogonal', label: 'Orthogonal', icon: 'crosshair' }]
    }
    const rotate3dTool: StackTool = {
      key: 'rotate3d',
      label: '3D Rotate',
      icon: 'rotate3d',
      kind: 'mode',
      dockOptions: [{ value: 'rotate3d:reset', label: 'Reset 3D Rotation', icon: 'reset' }]
    }
    const wrapper = mountDock({
      activeTools: [crosshairTool, rotate3dTool],
      isToolSelected: vi.fn((tool: StackTool) => tool.key === 'crosshair')
    })

    expect(wrapper.find('[data-testid="viewer-toolbar-dock-crosshair-mprCrosshair-reset"]').exists()).toBe(true)
    await wrapper.find('[data-testid="viewer-toolbar-dock-crosshair-mprCrosshair-reset"]').trigger('click')
    expect(wrapper.emitted('selectToolOption')?.[0]).toEqual([crosshairTool, 'mprCrosshair:reset', { keepMenuOpen: true }])

    await wrapper.setProps({
      isToolSelected: (tool: StackTool) => tool.key === 'rotate3d'
    })
    await wrapper.findAll('.viewer-toolbar-dock__button')[1]!.trigger('click')
    expect(wrapper.emitted('applyTool')?.at(-1)).toEqual([rotate3dTool, { keepMenuOpen: true }])

    await wrapper.find('[data-testid="viewer-toolbar-dock-rotate3d-rotate3d-reset"]').trigger('click')
    const rotateEvent = wrapper.emitted('selectToolOption')?.[1]
    expect(rotateEvent?.[0]).toMatchObject({ key: 'rotate3d', options: rotate3dTool.dockOptions })
    expect(rotateEvent?.[1]).toBe('rotate3d:reset')
    expect(rotateEvent?.[2]).toEqual({ keepMenuOpen: true })
  })

  it('keeps reset clip as a fixed footer action in the 3D clip panel', async () => {
    const volumeClipTool: StackTool = {
      key: 'volumeClip',
      label: 'Clip',
      icon: 'volume-clip',
      kind: 'mode',
      options: [
        { value: 'volumeClip:inside', label: 'Clip Inside', icon: 'volume-clip' },
        { value: 'volumeClip:outside', label: 'Clip Outside', icon: 'volume-clip' },
        { value: 'volumeClip:reset', label: 'Reset Clip', icon: 'reset' }
      ]
    }
    const wrapper = mountDock({
      activeTools: [volumeClipTool],
      isToolSelected: vi.fn(() => true)
    })

    await wrapper.find('.viewer-toolbar-dock__button').trigger('click')
    expect(wrapper.emitted('applyTool')?.[0]).toEqual([
      volumeClipTool,
      { keepMenuOpen: true }
    ])
    expect(wrapper.find('[data-testid="viewer-toolbar-dock-volumeClip-volumeClip-inside"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="viewer-toolbar-dock-volumeClip-volumeClip-reset"]').exists()).toBe(true)

    await wrapper.find('[data-testid="viewer-toolbar-dock-volumeClip-volumeClip-reset"]').trigger('click')
    expect(wrapper.emitted('selectToolOption')?.[0]).toEqual([volumeClipTool, 'volumeClip:reset', { keepMenuOpen: true }])
  })

  it('applies the selected measurement mode when opening the right dock measure panel', async () => {
    const measureTool: StackTool = {
      key: 'measure',
      label: 'Measure',
      icon: 'measure',
      kind: 'mode',
      options: [
        { value: 'measure:line', label: 'Line', icon: 'measure-line' },
        { value: 'measure:rect', label: 'Rect', icon: 'measure-rect' }
      ]
    }
    const wrapper = mountDock({
      activeTools: [tools[0]!, measureTool],
      isToolSelected: vi.fn((tool: StackTool) => tool.key === 'zoom'),
      stackToolSelections: { measure: 'measure:line' }
    })

    await wrapper.findAll('.viewer-toolbar-dock__button')[1]!.trigger('click')

    expect(wrapper.emitted('setMenuOpen')).toEqual([['measure']])
    expect(wrapper.emitted('selectToolOption')?.[0]).toEqual([measureTool, 'measure:line', { keepMenuOpen: true }])
    expect(wrapper.emitted('applyTool')).toBeUndefined()
  })

  it('applies the selected QA mode when opening the right dock QA panel', async () => {
    const qaTool: StackTool = {
      key: 'qa',
      label: 'QA',
      icon: 'qa',
      kind: 'mode',
      options: [
        { value: 'qa:mtf', label: 'MTF', icon: 'mtf' },
        { value: 'qa:water-phantom', label: 'Water Phantom QA', icon: 'water-phantom' }
      ]
    }
    const wrapper = mountDock({
      activeTools: [tools[0]!, qaTool],
      isToolSelected: vi.fn((tool: StackTool) => tool.key === 'zoom'),
      stackToolSelections: { qa: 'qa:water-phantom' }
    })

    await wrapper.findAll('.viewer-toolbar-dock__button')[1]!.trigger('click')

    expect(wrapper.emitted('setMenuOpen')).toEqual([['qa']])
    expect(wrapper.emitted('selectToolOption')?.[0]).toEqual([qaTool, 'qa:water-phantom', { keepMenuOpen: true }])
    expect(wrapper.emitted('applyTool')).toBeUndefined()
    expect(wrapper.find('.viewer-toolbar-dock-panel-content__scope-card').text()).not.toContain('Switching clears existing QA results')
    expect(wrapper.find('.viewer-toolbar-dock-panel-content__scope-card .dock-info-popover__trigger').exists()).toBe(true)
  })

  it('opens segmentation and selects threshold by default from the right dock button', async () => {
    const segmentationTool: StackTool = {
      key: 'segmentation',
      label: 'Segmentation',
      icon: 'segmentation',
      kind: 'action',
      options: [
        { value: 'segmentation:threshold', label: 'Threshold', icon: 'segmentation-threshold' },
        { value: 'segmentation:voi', label: 'VOI', icon: 'segmentation-voi' }
      ]
    }
    const wrapper = mountDock({
      activeTools: [tools[0]!, segmentationTool],
      isToolSelected: vi.fn((tool: StackTool) => tool.key === 'pan')
    })

    await wrapper.findAll('.viewer-toolbar-dock__button')[1]!.trigger('click')

    expect(wrapper.emitted('setMenuOpen')).toEqual([['segmentation']])
    expect(wrapper.emitted('selectToolOption')?.[0]).toEqual([
      segmentationTool,
      'segmentation:threshold',
      { keepMenuOpen: true }
    ])
    expect(wrapper.emitted('applyTool')).toBeUndefined()
  })

  it('keeps an already open segmentation utility panel stable when clicked again', async () => {
    const segmentationTool: StackTool = {
      key: 'segmentation',
      label: 'Segmentation',
      icon: 'segmentation',
      kind: 'action',
      options: [{ value: 'segmentation:threshold', label: 'Threshold', icon: 'segmentation-threshold' }]
    }
    const wrapper = mountDock({
      activeTools: [segmentationTool],
      isToolSelected: vi.fn(() => false),
      openMenuKey: 'segmentation',
      utilityPanelOpen: true,
      utilityPanelTitle: 'Segmentation',
      utilityPanelToolKey: 'segmentation'
    })

    await wrapper.find('.viewer-toolbar-dock__button').trigger('click')

    expect(wrapper.emitted('closeUtilityPanel')).toBeUndefined()
    expect(wrapper.emitted('selectToolOption')).toBeUndefined()
    expect(wrapper.emitted('applyTool')).toBeUndefined()
  })

  it('keeps an already open layout panel stable when the layout button is clicked again', async () => {
    const layoutTool: StackTool = {
      key: 'layout',
      label: 'Layout',
      icon: 'layout',
      kind: 'action',
      menuKind: 'layout',
      options: [{ value: 'layout:1x1', label: '1x1', icon: 'layout', layoutRows: 1, layoutColumns: 1 }]
    }
    const wrapper = mountDock({
      activeTools: [layoutTool],
      isToolSelected: vi.fn(() => false),
      openMenuKey: 'layout'
    })

    await wrapper.find('.viewer-toolbar-dock__button').trigger('click')

    expect(wrapper.emitted('setMenuOpen')).toBeUndefined()
    expect(wrapper.find('.viewer-toolbar-dock__panel-title').text()).toContain('Layout')
  })

  it('does not preselect action-style secondary menu options in the right dock', () => {
    const actionTools: StackTool[] = [
      {
        key: 'rotate',
        label: 'Rotate',
        icon: 'rotate',
        kind: 'action',
        options: [{ value: 'rotate:cw90', label: 'CW 90', icon: 'rotate-cw90' }]
      },
      {
        key: 'export',
        label: 'Export',
        icon: 'export',
        kind: 'action',
        options: [{ value: 'png', label: 'PNG', icon: 'export' }]
      },
      {
        key: 'reset',
        label: 'Reset',
        icon: 'reset',
        kind: 'action',
        options: [{ value: 'reset:view', label: 'Reset View', icon: 'reset' }]
      }
    ]

    for (const tool of actionTools) {
      const wrapper = mountDock({
        activeTools: [tool],
        isToolSelected: vi.fn(() => false),
        openMenuKey: tool.key,
        stackToolSelections: { [tool.key]: tool.options![0]!.value }
      })

      expect(wrapper.findAll('.viewer-toolbar-dock-panel-content__option')).toHaveLength(1)
      if (tool.key === 'reset') {
        expect(wrapper.find('.viewer-toolbar-dock-panel-content__action-zone').exists()).toBe(false)
        expect(wrapper.find('.viewer-toolbar-dock-panel-content__danger-action').exists()).toBe(false)
        expect(wrapper.get('.viewer-toolbar-dock-panel-content__option').classes()).toContain(
          'viewer-toolbar-dock-panel-content__option--destructive'
        )
      }
      expect(wrapper.find('.viewer-toolbar-dock-panel-content__option--active').exists()).toBe(false)
      expect(wrapper.find('.viewer-toolbar-dock-panel-content__selected-icon').exists()).toBe(false)
      wrapper.unmount()
    }
  })

  it('shows the selected QA option while keeping the QA button icon semantic', () => {
    const qaTool: StackTool = {
      key: 'qa',
      label: 'QA',
      icon: 'qa',
      kind: 'mode',
      showSelectedOptionIcon: false,
      options: [
        { value: 'qa:mtf', label: 'MTF', icon: 'mtf', badge: 'MTF' },
        { value: 'qa:water-phantom', label: 'Water Phantom QA', icon: 'water-phantom' }
      ]
    }
    const wrapper = mountDock({
      activeTools: [qaTool],
      isToolSelected: vi.fn(() => true),
      openMenuKey: 'qa',
      stackToolSelections: { qa: 'qa:mtf' }
    })

    expect(wrapper.find('.viewer-toolbar-dock-panel-content__option--active').text()).toContain('MTF')
    expect(wrapper.find('.viewer-toolbar-dock-panel-content__selected-icon').exists()).toBe(true)
    expect(wrapper.find('.viewer-toolbar-dock-panel-content__group-label').exists()).toBe(false)
    expect(wrapper.find('.viewer-toolbar-dock-panel-content__badge').exists()).toBe(false)
    expect(wrapper.find('.viewer-toolbar-dock__button svg').exists()).toBe(true)
  })

  it('does not highlight stale 3D orientation selections while the model is oblique', () => {
    const orientationTool: StackTool = {
      key: 'volumeOrientation',
      label: 'Orientation',
      icon: 'orientation-face-oblique',
      kind: 'action',
      showSelectedOptionIcon: false,
      options: [
        { value: 'volumeOrientation:A', label: 'Anterior', description: 'Front-facing view' },
        { value: 'volumeOrientation:P', label: 'Posterior', description: 'Back-facing view' }
      ]
    }
    const wrapper = mountDock({
      activeTools: [orientationTool],
      isToolSelected: vi.fn(() => false),
      openMenuKey: 'volumeOrientation',
      stackToolSelections: { volumeOrientation: 'volumeOrientation:A' }
    })

    expect(wrapper.findAll('.viewer-toolbar-dock-panel-content__option')).toHaveLength(2)
    expect(wrapper.find('.viewer-toolbar-dock-panel-content__option--active').exists()).toBe(false)
    expect(wrapper.find('.viewer-toolbar-dock-panel-content__selected-icon').exists()).toBe(false)
    expect(wrapper.find('.volume-orientation-option-label__initial').text()).toBe('A')
    expect(wrapper.find('.volume-orientation-option-label__suffix').text()).toBe('nterior')
    expect(wrapper.findAll('.viewer-toolbar-dock-panel-content__option-description')[0]!.text()).toBe('Front-facing view')
    expect(wrapper.find('.viewer-toolbar-dock-panel-content__option .dock-info-popover__trigger').exists()).toBe(false)
  })

  it('renders page navigation actions as direct, evenly structured choices', async () => {
    const pageTool: StackTool = {
      key: 'page',
      label: 'Page',
      icon: 'page',
      kind: 'action',
      options: [
        { value: 'page:previous10', label: 'Previous 10', icon: 'chevron-left' },
        { value: 'page:next10', label: 'Next 10', icon: 'chevron-right' },
        { value: 'page:first', label: 'First Page', icon: 'chevron-left' },
        { value: 'page:last', label: 'Last Page', icon: 'chevron-right' }
      ]
    }
    const wrapper = mountDock({
      activeTools: [pageTool],
      isToolSelected: vi.fn(() => false),
      openMenuKey: 'page'
    })

    expect(wrapper.findAll('.viewer-toolbar-dock-panel-content__option')).toHaveLength(4)
    await wrapper.findAll('.viewer-toolbar-dock-panel-content__option')[1]!.trigger('click')
    expect(wrapper.emitted('selectToolOption')?.[0]).toEqual([pageTool, 'page:next10', { keepMenuOpen: true }])
  })

  it('renders reset pseudocolor as a fixed footer action', async () => {
    const pseudocolorTool: StackTool = {
      key: 'pseudocolor',
      label: 'Pseudocolor',
      icon: 'pseudocolor',
      kind: 'action',
      options: [{ value: 'pseudocolor:rainbow', label: 'Rainbow', swatchKey: 'rainbow' }],
      footerOptions: [{ value: 'pseudocolor:reset', label: 'Reset Pseudocolor', icon: 'reset' }]
    }
    const wrapper = mountDock({
      activeTools: [pseudocolorTool],
      isToolSelected: vi.fn(() => false),
      openMenuKey: 'pseudocolor'
    })

    const reset = wrapper.get('[data-testid="viewer-toolbar-dock-pseudocolor-pseudocolor-reset"]')
    expect(reset.text()).toContain('Reset Pseudocolor')
    expect(reset.classes()).toContain('viewer-toolbar-dock-panel-content__danger-action--destructive')
    await reset.trigger('click')
    expect(wrapper.emitted('selectToolOption')?.[0]).toEqual([
      pseudocolorTool,
      'pseudocolor:reset',
      { keepMenuOpen: true }
    ])
  })

  it('shows reset rotation in the rotate panel without preselecting it', () => {
    const rotateTool: StackTool = {
      key: 'rotate',
      label: 'Rotate',
      icon: 'rotate',
      kind: 'action',
      options: [
        { value: 'rotate:cw90', label: 'CW 90', icon: 'rotate-cw90' },
        { value: 'rotate:reset', label: 'Reset Rotation', icon: 'reset' }
      ]
    }
    const wrapper = mountDock({
      activeTools: [rotateTool],
      isToolSelected: vi.fn(() => false),
      openMenuKey: 'rotate',
      stackToolSelections: { rotate: 'rotate:reset' }
    })

    expect(wrapper.findAll('.viewer-toolbar-dock-panel-content__option')).toHaveLength(1)
    expect(wrapper.find('[data-testid="viewer-toolbar-dock-rotate-reset"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="viewer-toolbar-dock-rotate-reset"]').text()).toContain('Reset Rotation')
    expect(wrapper.find('[data-testid="viewer-toolbar-dock-rotate-reset"]').classes()).toContain('viewer-toolbar-dock-panel-content__danger-action')
    expect(wrapper.find('[data-testid="viewer-toolbar-dock-rotate-reset"]').classes()).toContain('viewer-toolbar-dock-panel-content__danger-action--destructive')
    expect(wrapper.find('.viewer-toolbar-dock-panel-content__option--active').exists()).toBe(false)
  })

  it('emits applyTool for tools without options', async () => {
    const wrapper = mountDock()

    await wrapper.findAll('.viewer-toolbar-dock__button')[0]!.trigger('click')

    expect(wrapper.emitted('applyTool')?.[0]).toEqual([tools[0]])
    expect(wrapper.emitted('setMenuOpen')).toEqual([[null]])
    expect(wrapper.emitted('closeUtilityPanel')).toEqual([[]])
  })

  it('renders measure reset as a dock-only action', async () => {
    const measureTool: StackTool = {
      key: 'measure',
      label: 'Measure',
      icon: 'measure',
      kind: 'mode',
      options: [{ value: 'measure:line', label: 'Line', icon: 'measure-line' }]
    }
    const wrapper = mountDock({
      activeTools: [measureTool],
      isToolSelected: vi.fn(() => false),
      openMenuKey: 'measure',
      stackToolSelections: { measure: 'measure:line' }
    })

    const reset = wrapper.get('[data-testid="viewer-toolbar-dock-measure-reset-measurements"]')
    expect(reset.classes()).toContain('viewer-toolbar-dock-panel-content__danger-action--destructive')
    expect(wrapper.find('.viewer-toolbar-dock-panel-content__options-scroll--measure').exists()).toBe(true)
    expect(wrapper.get('[data-testid="viewer-toolbar-dock-measure-options"]').attributes('data-testid')).toBe(
      'viewer-toolbar-dock-measure-options'
    )
    await reset.trigger('click')

    expect(wrapper.emitted('selectToolOption')?.[0]).toEqual([measureTool, 'reset:measurements', { keepMenuOpen: true }])
  })

  it('keeps measurement results out of the tool panel to avoid an empty embedded region', () => {
    const measureTool: StackTool = {
      key: 'measure',
      label: 'Measure',
      icon: 'measure',
      kind: 'mode',
      options: [{ value: 'measure:line', label: 'Line', icon: 'measure-line' }]
    }
    const wrapper = mountDock({
      activeTools: [measureTool],
      isToolSelected: vi.fn(() => true),
      openMenuKey: 'measure',
      resultPanelOpen: true,
      resultPanelTitle: 'Measurements',
      resultPanelToolKey: 'measure',
      stackToolSelections: { measure: 'measure:line' }
    })

    expect(wrapper.find('.viewer-toolbar-dock-panel-content--measure').exists()).toBe(true)
    expect(wrapper.find('.viewer-toolbar-dock__embedded-result-panel').exists()).toBe(false)
  })

  it('renders scope copy without the settings jump button and clears measurements when scope changes', async () => {
    const measureTool: StackTool = {
      key: 'measure',
      label: 'Measure',
      icon: 'measure',
      kind: 'mode',
      options: [{ value: 'measure:line', label: 'Line', icon: 'measure-line' }]
    }
    const wrapper = mountDock({
      activeTools: [measureTool],
      isToolSelected: vi.fn(() => false),
      openMenuKey: 'measure',
      stackToolSelections: { measure: 'measure:line' }
    })

    expect(wrapper.find('.viewer-toolbar-dock-panel-content__scope-card').text()).not.toContain('Switching clears existing measurements')
    expect(wrapper.find('.viewer-toolbar-dock-panel-content__scope-card .dock-info-popover__trigger').exists()).toBe(true)
    expect(wrapper.find('.viewer-toolbar-dock-panel-content__scope-actions').attributes('role')).toBe('radiogroup')
    expect(wrapper.text()).not.toContain('Measurement & Annotation Settings')

    await wrapper.findAll('.viewer-toolbar-dock-panel-content__scope-choice')[1]!.trigger('click')

    expect(wrapper.emitted('selectToolOption')?.at(-1)).toEqual([measureTool, 'reset:measurements', { keepMenuOpen: true }])
  })

  it('renders annotation clear as a right dock detail action', async () => {
    const annotateTool: StackTool = {
      key: 'annotate',
      label: 'Annotate',
      icon: 'annotate',
      kind: 'mode',
      dockOptions: [
        {
          value: 'reset:annotations',
          label: 'Clear Annotations',
          icon: 'reset',
          description: 'Remove annotations from the current target view.'
        }
      ]
    }
    const wrapper = mountDock({
      activeTools: [annotateTool],
      isToolSelected: vi.fn(() => true)
    })

    expect(wrapper.find('.viewer-toolbar-dock__active-tool-panel').exists()).toBe(false)
    expect(wrapper.find('.viewer-toolbar-dock__panel-title').text()).toContain('Annotate')
    expect(wrapper.find('.viewer-toolbar-dock-panel-content__action-zone').exists()).toBe(true)
    expect(wrapper.find('.viewer-toolbar-dock-panel-content__option').exists()).toBe(false)
    expect(wrapper.get('.viewer-toolbar-dock-panel-content__danger-action').classes()).toContain(
      'viewer-toolbar-dock-panel-content__danger-action--destructive'
    )

    await wrapper.find('[data-testid="viewer-toolbar-dock-annotate-reset-annotations"]').trigger('click')

    expect(wrapper.emitted('selectToolOption')?.[0]).toEqual([
      expect.objectContaining({
        key: 'annotate',
        options: [
          {
            value: 'reset:annotations',
            label: 'Clear Annotations',
            icon: 'reset',
            description: 'Remove annotations from the current target view.'
          }
        ]
      }),
      'reset:annotations',
      { keepMenuOpen: true }
    ])
  })

  function mountFusionIntensity(viewType: ViewerTabItem['viewType'] = 'PETCTFusion') {
    const petInfo = { seriesId: 'pt', petUnit: 'SUVbw', petWindowMin: 0, petWindowMax: 8 }
    const tab = {
      ...activeTab, viewType, petInfo,
      compareSeriesIds: { 'compare-a': 'pt', 'compare-b': 'pt' },
      compareViewIds: { 'compare-a': 'a', 'compare-b': 'b' },
      comparePetInfos: { 'compare-a': petInfo, 'compare-b': petInfo },
      layoutSlots: ['a', 'b'].map((viewId, column) => ({
        id: 'slot-' + viewId, viewId, seriesId: 'pt', viewType: 'PET', petInfo,
        row: 0, column, rowSpan: 1, columnSpan: 1
      }))
    } as ViewerTabItem
    const wrapper = mountDock({
      activeTab: tab,
      activeViewportKey: viewType === 'Layout' ? 'slot-a' : viewType === 'CompareStack' ? 'compare-a' : 'single',
      activeTools: [{
        key: 'petIntensity', label: 'PET Intensity', icon: 'window', kind: 'mode', inlineKind: 'petIntensity',
        dockOptions: [{ value: 'fusionPetDisplay:reset', label: 'Reset', icon: 'reset' }]
      }],
      openMenuKey: 'petIntensity'
    })
    return { tab, wrapper }
  }

  it.each(['CompareStack', 'Layout'] as const)(
    'cancels pending PET input when the %s view changes within the same series',
    async viewType => {
      vi.useFakeTimers()
      const { tab, wrapper } = mountFusionIntensity(viewType)
      try {
        const input = wrapper.get<HTMLInputElement>('.viewer-toolbar-dock-panel-content__pet-current-upper-input')
        await input.setValue('6.25')
        await wrapper.setProps({ activeViewportKey: viewType === 'Layout' ? 'slot-b' : 'compare-b' })
        await vi.advanceTimersByTimeAsync(380)
        expect(wrapper.emitted('selectToolOption')).toBeUndefined()
        const slider = wrapper.get<HTMLInputElement>('.viewer-toolbar-dock-panel-content__pet-range-track input')
        slider.element.value = '3'
        await slider.trigger('input')
        await wrapper.setProps({ activeTab: {
          ...tab,
          compareViewIds: { 'compare-a': 'a', 'compare-b': 'new' },
          layoutSlots: tab.layoutSlots!.map(slot => ({ ...slot, viewId: 'new' }))
        } })
        await vi.advanceTimersByTimeAsync(380)
        expect(wrapper.emitted('selectToolOption')).toBeUndefined()
        await wrapper.setProps({ activeViewportKey: 'missing' })
        expect(wrapper.get<HTMLInputElement>('.viewer-toolbar-dock-panel-content__pet-current-upper-input').element.disabled).toBe(true)
      } finally {
        wrapper.unmount()
        vi.useRealTimers()
      }
    }
  )

  it.each(['3D', 'PETCTFusion', 'PET', 'MPR', 'Montage', 'CompareStack', 'Layout'] as const)(
    'restores an invalid %s upper limit on Enter or blur without sending it',
    async (viewType) => {
      vi.useFakeTimers()
      const { wrapper } = mountFusionIntensity(viewType)
      try {
        const input = wrapper.get<HTMLInputElement>('.viewer-toolbar-dock-panel-content__pet-current-upper-input')
        const slider = wrapper.get<HTMLInputElement>('.viewer-toolbar-dock-panel-content__pet-range-track input')
        for (const value of ['0', '-2', '', '0.0000005', '31']) {
          await input.trigger('focus')
          await input.setValue(value)
          if (value === '0') {
            await vi.advanceTimersByTimeAsync(380)
            expect(input.element.value).toBe('0')
            await input.trigger('keydown', { key: 'Enter' })
            expect(input.element.value).toBe('8')
          }
          await input.trigger('blur')
          await vi.advanceTimersByTimeAsync(380)
          expect(input.element.value).toBe('8')
          expect(slider.element.value).toBe('8')
          expect(wrapper.emitted('selectToolOption')).toBeUndefined()
        }
      } finally {
        wrapper.unmount()
        vi.useRealTimers()
      }
    }
  )

  it('restores the latest confirmed limit if the PET frame changed while editing', async () => {
    const { wrapper, tab } = mountFusionIntensity('3D')
    try {
      const input = wrapper.get<HTMLInputElement>('.viewer-toolbar-dock-panel-content__pet-current-upper-input')
      await input.trigger('focus')
      await input.setValue('0')
      await wrapper.setProps({ activeTab: { ...tab, petInfo: { ...tab.petInfo!, petWindowMax: 0.00042 } } })
      expect(input.element.value).toBe('0')
      await input.trigger('blur')
      expect(Number(input.element.value)).toBe(0.00042)
      expect(wrapper.emitted('selectToolOption')).toBeUndefined()
    } finally {
      wrapper.unmount()
    }
  })

  it.each([0.000284, 0.000001])('keeps a typed PET limit of %d below the normal slider step', async (max) => {
    vi.useFakeTimers()
    const { wrapper } = mountFusionIntensity('3D')
    try {
      const input = wrapper.get<HTMLInputElement>('.viewer-toolbar-dock-panel-content__pet-current-upper-input')
      const slider = wrapper.get<HTMLInputElement>('.viewer-toolbar-dock-panel-content__pet-range-track input')
      await input.trigger('focus')
      await input.setValue('0')
      await vi.advanceTimersByTimeAsync(380)
      await input.setValue(String(max))
      await input.trigger('keydown', { key: 'Enter' })
      await input.trigger('blur')
      await vi.advanceTimersByTimeAsync(380)
      expect(wrapper.emitted('selectToolOption')?.map(event => event[1])).toEqual(['petWindow:0:' + max])
      expect(Number(input.element.value)).toBe(max)
      expect(Number(slider.element.value)).toBe(max)
    } finally {
      wrapper.unmount()
      vi.useRealTimers()
    }
  })

  it.each([[30, 0.01], [5, 0.005]])('sets a usable first slider value for PET control range %d', async (max, start) => {
    const { wrapper } = mountFusionIntensity()
    try {
      const limit = wrapper.get<HTMLInputElement>('.viewer-toolbar-dock-panel-content__pet-range-max-input')
      await limit.setValue(String(max))
      const slider = wrapper.get<HTMLInputElement>('.viewer-toolbar-dock-panel-content__pet-range-track input')
      expect(Number(slider.element.min)).toBe(start)
      await slider.setValue(slider.element.min)
      expect(wrapper.emitted('selectToolOption')?.at(-1)?.[1]).toBe('fusionPetWindow:0:' + start)
      expect(wrapper.get<HTMLInputElement>('.viewer-toolbar-dock-panel-content__pet-current-upper-input').element.value).toBe(String(start))
    } finally {
      wrapper.unmount()
    }
  })

  it.each([[5, 0.005], [0.000284, 0.000001]])(
    'keeps the confirmed PET control limit %d instead of replacing it with the unit preset',
    async (max, start) => {
      const { wrapper, tab } = mountFusionIntensity('3D')
      try {
        await wrapper.setProps({ activeTab: {
          ...tab, petInfo: { ...tab.petInfo!, petWindowMax: max / 2, controlWindowMax: max }
        } })
        const slider = wrapper.get<HTMLInputElement>('.viewer-toolbar-dock-panel-content__pet-range-track input')
        const control = wrapper.get<HTMLInputElement>('.viewer-toolbar-dock-panel-content__pet-range-max-input')
        expect(Number(control.element.value)).toBe(max)
        expect(Number(slider.element.max)).toBe(max)
        expect(Number(slider.element.min)).toBe(start)
        const upper = wrapper.get<HTMLInputElement>('.viewer-toolbar-dock-panel-content__pet-current-upper-input')
        await upper.setValue('6')
        await upper.trigger('blur')
        expect(Number(upper.element.value)).toBe(max / 2)
        expect(wrapper.emitted('selectToolOption')).toBeUndefined()
      } finally {
        wrapper.unmount()
      }
    }
  )

  it.each([12.5, 0.000284])('does not round a confirmed PET upper value of %d to an integer', async (max) => {
    const { tab, wrapper } = mountFusionIntensity()
    try {
      await wrapper.setProps({ activeTab: { ...tab, petInfo: { ...tab.petInfo!, petWindowMax: max } } })
      const input = wrapper.find<HTMLInputElement>('.viewer-toolbar-dock-panel-content__pet-current-upper-input')
      expect(Number(input.element.value)).toBe(max)
      await input.trigger('focus')
      await input.trigger('blur')
      expect(wrapper.emitted('selectToolOption')).toBeUndefined()
    } finally {
      wrapper.unmount()
    }
  })

  it('updates the PET input after editing ends and a later slider change is confirmed', async () => {
    vi.useFakeTimers()
    const { tab, wrapper } = mountFusionIntensity()
    try {
      const input = wrapper.find<HTMLInputElement>('.viewer-toolbar-dock-panel-content__pet-current-upper-input')
      const slider = wrapper.find<HTMLInputElement>('.viewer-toolbar-dock-panel-content__pet-range-track input')
      await input.trigger('focus')
      await input.setValue('3.25')
      await input.trigger('keydown', { key: 'Enter' })
      await input.trigger('blur')
      await wrapper.setProps({ activeTab: { ...tab, petInfo: { ...tab.petInfo!, petWindowMax: 3.25 } } })
      slider.element.value = '4.5'
      await slider.trigger('input')
      await vi.advanceTimersByTimeAsync(400)
      await wrapper.setProps({ activeTab: { ...tab, petInfo: { ...tab.petInfo!, petWindowMax: 4.5 } } })
      expect(Number(input.element.value)).toBe(4.5)
      expect(wrapper.emitted('selectToolOption')?.map(([, value]) => value)).toEqual([
        'fusionPetWindow:0:3.25', 'fusionPetWindow:0:4.5'
      ])
    } finally {
      wrapper.unmount()
      vi.useRealTimers()
    }
  })

  it.each(['unit', 'tab', 'pending', 'series'].flatMap(change =>
    ['slider', 'text'].map(control => ({ change, control }))
  ))('discards a queued PET $control edit on a $change change', async ({ change, control }) => {
    vi.useFakeTimers()
    const { tab, wrapper } = mountFusionIntensity()
    try {
      const input = wrapper.find<HTMLInputElement>('.viewer-toolbar-dock-panel-content__pet-current-upper-input')
      const slider = wrapper.find<HTMLInputElement>('.viewer-toolbar-dock-panel-content__pet-range-track input')
      if (control === 'slider') {
        slider.element.value = '12'
        await slider.trigger('input')
      } else {
        await input.setValue('6.25')
      }
      const next = { ...tab, petInfo: { ...tab.petInfo!, petWindowMax: 14 } }
      if (change === 'unit') next.petInfo.petUnit = 'kBqml'
      if (change === 'tab') next.key = 'new-tab'
      if (change === 'series') next.petInfo.seriesId = 'new-pt'
      if (change === 'pending') next.pendingFusionPetUnit = { unit: 'kBqml', views: ['ax'] }
      await wrapper.setProps({ activeTab: next })
      await vi.advanceTimersByTimeAsync(380)
      expect(wrapper.emitted('selectToolOption')).toBeUndefined()
      const updated = wrapper.find<HTMLInputElement>('.viewer-toolbar-dock-panel-content__pet-current-upper-input')
      expect(updated.element.disabled).toBe(change === 'pending')
      expect(Number(updated.element.value)).toBe(14)
    } finally {
      wrapper.unmount()
      vi.useRealTimers()
    }
  })

  it('offers a signed interval when the standalone PET server checks both the source and unit', async () => {
    const petTab = {
      ...activeTab, key: 'pet::PET', viewType: 'PET', viewId: 'pet-v',
      petInfo: { seriesId: 'pet', supportsPetWindowCheck: true, petUnit: 'SUVbw', petUnitLabel: 'g/ml',
        petWindowMin: -3, petWindowMax: 17 }
    } as ViewerTabItem
    const wrapper = mountDock({
      activeTab: petTab,
      activeTools: [{ key: 'petIntensity', label: 'PET', icon: 'window', kind: 'mode', inlineKind: 'petIntensity' }],
      isToolSelected: vi.fn(() => false), openMenuKey: 'petIntensity'
    })
    const low = wrapper.get<HTMLInputElement>('[data-testid="pet-range-low"]')
    expect(low.element.value).toBe('-3')
    await low.setValue('2')
    const unit = wrapper.get<HTMLButtonElement>('.viewer-toolbar-dock-panel-content__pet-unit-grid [role=radio]')
    const apply = wrapper.get<HTMLButtonElement>('[data-testid="pet-range-apply"]')
    expect(apply.element.disabled).toBe(true)
    expect(unit.element.disabled).toBe(true)
    const remove = registerPresentedExportPane({
      matches: (id, key) => id === 'pet-v' && key === 'single',
      readIdentity: () => ({ mode: 'remote', dataVersion: 'volume::' + 'e'.repeat(64), frameId: 'pet' }),
      read: () => null, readNumericCorners: () => null
    })
    try {
      await nextTick()
      expect(unit.element.disabled).toBe(false)
      expect(apply.element.disabled).toBe(false)
      await apply.trigger('click')
      expect(JSON.stringify(wrapper.emitted())).toContain('petWindow:2:17')
      const slider = wrapper.get<HTMLInputElement>('.viewer-toolbar-dock-panel-content__pet-range-track input')
      expect(Number(slider.element.min)).toBe(-2.99)
      await slider.setValue(slider.element.min)
      expect(wrapper.emitted('selectToolOption')?.at(-1)?.[1]).toBe('petWindow:-3:-2.99')
    } finally {
      remove()
    }
  })

  it('splits PET intensity, pseudocolor, and quantification from CT window templates', async () => {
    vi.useFakeTimers()
    const petIntensityTool: StackTool = {
      key: 'petIntensity',
      label: 'PET Intensity',
      icon: 'window',
      kind: 'mode',
      inlineKind: 'petIntensity',
      dockOptions: [
        {
          value: 'petDisplay:reset',
          label: 'Reset PET Display',
          icon: 'reset',
          description: 'Restore PET display range and unit.'
        }
      ]
    }
    const petTab = {
      ...activeTab,
      key: 'pet::PET',
      title: 'PET FDG SUV / PET',
      viewType: 'PET',
      petInfo: {
        seriesId: 'pet',
        petUnit: 'SUVbw',
        petUnitLabel: 'g/ml (SUVbw)',
        petWindowMin: 0,
        petWindowMax: 8,
        pseudocolorPreset: 'bwinverse',
        unitOptions: [
          { unit: 'SUVbw', label: 'g/ml (SUVbw)', available: true },
          { unit: 'kBqml', label: 'kBq/ml', available: true },
          {
            unit: 'SUL',
            label: 'g/ml* (SUL, Janmahasatian)',
            available: false,
            reason: 'Requires valid sex, height and weight'
          }
        ]
      }
    } as ViewerTabItem
    const wrapper = mountDock({
      activeTab: petTab,
      activeTools: [petIntensityTool],
      isToolSelected: vi.fn(() => false),
      openMenuKey: 'petIntensity'
    })

    expect(wrapper.find('.viewer-toolbar-dock-panel-content--petIntensity').exists()).toBe(true)
    expect(wrapper.find('.viewer-toolbar-dock-panel-content__custom-window').exists()).toBe(false)
    expect(wrapper.find('.viewer-toolbar-dock-panel-content__options-scroll--window').exists()).toBe(false)
    expect(wrapper.text()).not.toContain('Pseudocolor')
    expect(wrapper.find('.viewer-toolbar-dock-panel-content__pet-pseudocolor-option').exists()).toBe(false)
    expect(wrapper.text()).toContain('Current Display Upper')
    expect(wrapper.text()).toContain('Unit')

    const petRangeSlider = wrapper.find<HTMLInputElement>('.viewer-toolbar-dock-panel-content__pet-range-track input')
    petRangeSlider.element.value = '12.5'
    await petRangeSlider.trigger('input')
    expect(petRangeSlider.element.value).toBe('12.5')
    expect(wrapper.emitted('selectToolOption')).toBeUndefined()
    await vi.advanceTimersByTimeAsync(90)
    expect(wrapper.emitted('selectToolOption')?.at(-1)).toEqual([
      expect.objectContaining({ key: 'petIntensity' }),
      'petWindow:0:12.5',
      { keepMenuOpen: true }
    ])

    const currentUpperInput = wrapper.find<HTMLInputElement>('.viewer-toolbar-dock-panel-content__pet-current-upper-input')
    await currentUpperInput.setValue('6.25')
    expect(wrapper.emitted('selectToolOption')?.at(-1)).toEqual([
      expect.objectContaining({ key: 'petIntensity' }),
      'petWindow:0:12.5',
      { keepMenuOpen: true }
    ])
    await vi.advanceTimersByTimeAsync(300)
    expect(wrapper.emitted('selectToolOption')?.at(-1)).toEqual([
      expect.objectContaining({ key: 'petIntensity' }),
      'petWindow:0:6.25',
      { keepMenuOpen: true }
    ])
    expect(currentUpperInput.element.value).toBe('6.25')

    // Keep the user's editing text intact.  A PET display upper can be a
    // sub-unit SUV value, and rewriting `.08` to `0.08` while typing makes
    // decimal entry frustrating even though both represent the same value.
    await currentUpperInput.setValue('.08')
    await vi.advanceTimersByTimeAsync(300)
    expect(currentUpperInput.element.value).toBe('.08')
    expect(wrapper.emitted('selectToolOption')?.at(-1)).toEqual([
      expect.objectContaining({ key: 'petIntensity' }),
      'petWindow:0:0.08',
      { keepMenuOpen: true }
    ])

    const rangeMaxInput = wrapper.find<HTMLInputElement>('.viewer-toolbar-dock-panel-content__pet-range-max-input')
    await rangeMaxInput.setValue('40')
    await rangeMaxInput.trigger('change')
    expect(wrapper.find<HTMLInputElement>('.viewer-toolbar-dock-panel-content__pet-range-max-input').element.value).toBe('40')
    expect(wrapper.find<HTMLInputElement>('.viewer-toolbar-dock-panel-content__pet-range-track input').element.max).toBe('40')
    expect(wrapper.emitted('selectToolOption')?.at(-1)).toEqual([
      expect.objectContaining({ key: 'petIntensity' }),
      'petControlWindowMax:40',
      { keepMenuOpen: true }
    ])

    const rangeMaxTwentyButton = wrapper
      .findAll<HTMLButtonElement>('.viewer-toolbar-dock-panel-content__pet-range-max button')
      .find((button) => button.text().trim() === '20')
    await rangeMaxTwentyButton?.trigger('click')
    expect(wrapper.find<HTMLInputElement>('.viewer-toolbar-dock-panel-content__pet-range-max-input').element.value).toBe('20')
    expect(wrapper.find<HTMLInputElement>('.viewer-toolbar-dock-panel-content__pet-range-track input').element.max).toBe('20')
    expect(wrapper.find<HTMLInputElement>('.viewer-toolbar-dock-panel-content__pet-range-track input').element.value).toBe('0.08')
    expect(rangeMaxTwentyButton?.attributes('aria-checked')).toBe('true')
    expect(rangeMaxTwentyButton?.classes()).toContain('viewer-toolbar-dock-panel-content__pet-range-max-option--active')
    expect(wrapper.emitted('selectToolOption')?.at(-1)).toEqual([
      expect.objectContaining({ key: 'petIntensity' }),
      'petControlWindowMax:20',
      { keepMenuOpen: true }
    ])

    const intensityUnitButtons = wrapper.findAll('.viewer-toolbar-dock-panel-content__chip')
    const intensityKbqButton = intensityUnitButtons.find((button) => button.text().includes('kBq/ml'))
    expect(intensityKbqButton).toBeDefined()
    await intensityKbqButton!.trigger('click')
    expect(wrapper.emitted('selectToolOption')?.at(-1)).toEqual([
      expect.objectContaining({ key: 'petIntensity' }),
      'petUnit:kBqml',
      { keepMenuOpen: true }
    ])
    const unavailableSulButton = intensityUnitButtons.find((button) => button.text().includes('SUL'))
    expect(unavailableSulButton?.attributes('disabled')).toBeDefined()
    expect(unavailableSulButton?.attributes('title')).toBe('Requires valid sex, height and weight')
    const emissionsBeforeUnavailableClick = wrapper.emitted('selectToolOption')?.length ?? 0
    await unavailableSulButton?.trigger('click')
    expect(wrapper.emitted('selectToolOption')?.length ?? 0).toBe(emissionsBeforeUnavailableClick)

    const updatedRangeMaxInput = wrapper.find<HTMLInputElement>('.viewer-toolbar-dock-panel-content__pet-range-max-input')
    await updatedRangeMaxInput.setValue('1000000000001')
    await updatedRangeMaxInput.trigger('change')
    expect(wrapper.find<HTMLInputElement>('.viewer-toolbar-dock-panel-content__pet-range-max-input').element.value).toBe('30')
    expect(wrapper.find<HTMLInputElement>('.viewer-toolbar-dock-panel-content__pet-range-track input').element.max).toBe('30')
    expect(wrapper.emitted('selectToolOption')?.at(-1)).toEqual([
      expect.objectContaining({ key: 'petIntensity' }),
      'petControlWindowMax:30',
      { keepMenuOpen: true }
    ])

    const pseudocolorWrapper = mountDock({
      activeTab: petTab,
      activeTools: [{
        key: 'petPseudocolor',
        label: 'PET Pseudocolor',
        icon: 'pseudocolor',
        kind: 'action',
        inlineKind: 'petPseudocolor'
      }],
      isToolSelected: vi.fn(() => false),
      openMenuKey: 'petPseudocolor'
    })
    expect(pseudocolorWrapper.text()).toContain('Pseudocolor')
    expect(pseudocolorWrapper.find('.viewer-toolbar-dock-panel-content__pet-pseudocolor-option').exists()).toBe(true)
    expect(pseudocolorWrapper.text()).not.toContain('Intensity Range')
    expect(pseudocolorWrapper.text()).not.toContain('Unit')

    const quantificationWrapper = mountDock({
      activeTab: petTab,
      activeTools: [{
        key: 'petQuantification',
        label: 'PET Quantification',
        icon: 'pet-quantification',
        kind: 'action',
        inlineKind: 'petQuantification'
      }],
      isToolSelected: vi.fn(() => false),
      openMenuKey: 'petQuantification'
    })
    expect(quantificationWrapper.text()).toContain('Unit')
    expect(quantificationWrapper.text()).not.toContain('Intensity Range')
    const unitButtons = quantificationWrapper.findAll('.viewer-toolbar-dock-panel-content__chip')
    const kbqButton = unitButtons.find((button) => button.text().includes('kBq/ml'))
    expect(kbqButton).toBeDefined()
    await kbqButton!.trigger('click')
    expect(quantificationWrapper.emitted('selectToolOption')?.at(-1)).toEqual([
      expect.objectContaining({ key: 'petQuantification' }),
      'petUnit:kBqml',
      { keepMenuOpen: true }
    ])

    const resetPetDisplay = wrapper.get('[data-testid="viewer-toolbar-dock-pet-display-reset"]')
    expect(resetPetDisplay.classes()).toContain('viewer-toolbar-dock-panel-content__danger-action--destructive')
    await resetPetDisplay.trigger('click')
    expect(wrapper.emitted('selectToolOption')?.at(-1)).toEqual([
      expect.objectContaining({ key: 'petIntensity' }),
      'petDisplay:reset',
      { keepMenuOpen: true }
    ])
    vi.useRealTimers()
  })

  it('uses a discrete slider for playback FPS in the right dock panel', async () => {
    const playTool: StackTool = {
      key: 'play',
      label: 'Play',
      icon: 'play',
      kind: 'action',
      options: [1, 2, 5, 10, 15, 30].map((fps) => ({
        value: `playbackFps:${fps}`,
        label: `FPS ${fps}`,
        icon: 'play'
      }))
    }
    const wrapper = mountDock({
      activeTools: [playTool],
      isToolSelected: vi.fn(() => false),
      openMenuKey: 'play',
      stackToolSelections: { play: 'playbackFps:5' }
    })

    expect(wrapper.find('.viewer-toolbar-dock-panel-content__fps-grid').exists()).toBe(false)
    expect(wrapper.find('.viewer-toolbar-dock-panel-content__fps-slider input[type="range"]').exists()).toBe(true)

    await wrapper.find('.viewer-toolbar-dock-panel-content__fps-slider input[type="range"]').setValue('4')

    expect(wrapper.emitted('selectToolOption')?.[0]).toEqual([playTool, 'playbackFps:15', { keepMenuOpen: true }])
  })

  it('shows the last clicked tool name when the tool has no detail panel', async () => {
    const resetTool: StackTool = { key: 'reset', label: 'Reset', icon: 'reset', kind: 'action' }
    const wrapper = mountDock({
      activeTools: [...tools, resetTool],
      isToolSelected: vi.fn(() => false)
    })

    await wrapper.findAll('.viewer-toolbar-dock__button')[2]!.trigger('click')

    expect(wrapper.emitted('applyTool')?.[0]).toEqual([resetTool])
    expect(wrapper.find('.viewer-toolbar-dock__active-tool-label').text()).toBe('Reset')
  })

  it('shows a clicked option tool panel immediately while parent menu state catches up', async () => {
    const resetTool: StackTool = {
      key: 'reset',
      label: 'Reset',
      icon: 'reset',
      kind: 'action',
      options: [{ value: 'reset:view', label: 'Reset View', icon: 'reset' }]
    }
    const wrapper = mountDock({
      activeTools: [tools[0]!, resetTool],
      isToolSelected: vi.fn((tool: StackTool) => tool.key === 'pan')
    })

    await wrapper.findAll('.viewer-toolbar-dock__button')[1]!.trigger('click')

    expect(wrapper.emitted('setMenuOpen')).toEqual([['reset']])
    expect(wrapper.find('.viewer-toolbar-dock__active-tool-panel').exists()).toBe(false)
    expect(wrapper.find('.viewer-toolbar-dock__panel-title').text()).toContain('Reset')
    expect(wrapper.find('.viewer-toolbar-dock-panel-content').exists()).toBe(true)

    await wrapper.setProps({ openMenuKey: 'reset' })
    expect(wrapper.find('.viewer-toolbar-dock__active-tool-panel').exists()).toBe(false)
    expect(wrapper.find('.viewer-toolbar-dock__panel-title').text()).toContain('Reset')
  })

  it('applies page directly without opening a secondary menu', async () => {
    const pageTool: StackTool = { key: 'page', label: 'Page', icon: 'page', kind: 'action' }
    const wrapper = mountDock({
      activeTools: [tools[0]!, pageTool],
      isToolSelected: vi.fn(() => false)
    })

    await wrapper.findAll('.viewer-toolbar-dock__button')[1]!.trigger('click')

    expect(wrapper.emitted('setMenuOpen')).toEqual([[null]])
    expect(wrapper.emitted('applyTool')?.[0]).toEqual([pageTool])
  })

  it('keeps the measure panel visible after measurement interactions clear the menu key', () => {
    const measureTool: StackTool = {
      key: 'measure',
      label: 'Measure',
      icon: 'measure',
      kind: 'mode',
      options: [
        { value: 'measure:line', label: 'Line', icon: 'measure-line' },
        { value: 'measure:rect', label: 'Rect', icon: 'measure-rect' }
      ]
    }
    const wrapper = mountDock({
      activeTools: [tools[0]!, measureTool],
      isToolSelected: vi.fn((tool: StackTool) => tool.key === 'measure'),
      openMenuKey: null,
      stackToolSelections: { measure: 'measure:line' }
    })

    expect(wrapper.find('.viewer-toolbar-dock__active-tool-panel').exists()).toBe(false)
    expect(wrapper.find('.viewer-toolbar-dock__panel-title').text()).toContain('Measure')
    expect(wrapper.get('[data-testid="viewer-toolbar-dock-measure-reset-measurements"]').classes()).toContain(
      'viewer-toolbar-dock-panel-content__danger-action--destructive'
    )
    expect(wrapper.find('.viewer-toolbar-dock-panel-content__option--active').exists()).toBe(true)
    expect(wrapper.findAll('.viewer-toolbar-dock__button--active')).toHaveLength(1)
    expect(wrapper.findAll('.viewer-toolbar-dock__button')[1]!.classes()).toContain('viewer-toolbar-dock__button--active')
  })

  it('keeps the selected interaction active while a utility panel is open', () => {
    const mprMipTool: StackTool = { key: 'mprMip', label: 'MIP', icon: 'mip', kind: 'action' }
    const wrapper = mountDock({
      activeTools: [tools[0]!, mprMipTool],
      isToolSelected: vi.fn((tool: StackTool) => tool.key === 'pan'),
      utilityPanelOpen: true,
      utilityPanelTitle: 'MIP Params',
      utilityPanelToolKey: 'mprMip'
    })

    const buttons = wrapper.findAll('.viewer-toolbar-dock__button')
    expect(wrapper.findAll('.viewer-toolbar-dock__button--active')).toHaveLength(1)
    expect(buttons[0]!.classes()).toContain('viewer-toolbar-dock__button--active')
    expect(buttons[1]!.classes()).not.toContain('viewer-toolbar-dock__button--active')
    expect(buttons[1]!.classes()).toContain('viewer-toolbar-dock__button--panel-open')
    expect(wrapper.find('.viewer-toolbar-dock__panel-title').text()).toContain('MIP Params')
    expect(wrapper.find('[data-testid="utility-panel"]').exists()).toBe(true)
    expect(wrapper.find('.viewer-toolbar-dock__panel-close').exists()).toBe(false)
  })

  it('shows the MIP utility panel over the selected rotate3d mode panel', () => {
    const rotate3dTool: StackTool = {
      key: 'rotate3d',
      label: '3D Rotate',
      icon: 'rotate3d',
      kind: 'mode',
      dockOptions: [{ value: 'rotate3d:reset', label: 'Reset 3D Rotation', icon: 'reset' }]
    }
    const mprMipTool: StackTool = { key: 'mprMip', label: 'MIP', icon: 'mip', kind: 'action' }
    const wrapper = mountDock({
      activeTools: [rotate3dTool, mprMipTool],
      isToolSelected: vi.fn((tool: StackTool) => tool.key === 'rotate3d'),
      utilityPanelOpen: true,
      utilityPanelTitle: 'MIP Params',
      utilityPanelToolKey: 'mprMip'
    })

    const buttons = wrapper.findAll('.viewer-toolbar-dock__button')
    expect(wrapper.find('[data-testid="utility-panel"]').exists()).toBe(true)
    expect(wrapper.find('.viewer-toolbar-dock-panel-content').exists()).toBe(false)
    expect(wrapper.findAll('.viewer-toolbar-dock__button--active')).toHaveLength(1)
    expect(buttons[0]!.classes()).toContain('viewer-toolbar-dock__button--active')
    expect(buttons[1]!.classes()).not.toContain('viewer-toolbar-dock__button--active')
    expect(buttons[1]!.classes()).toContain('viewer-toolbar-dock__button--panel-open')
  })

  it('keeps the interaction active while the segmentation utility panel is open', () => {
    const segmentationTool: StackTool = {
      key: 'segmentation',
      label: 'Segmentation',
      icon: 'segmentation',
      kind: 'action',
      options: [
        { value: 'segmentation:threshold', label: 'Threshold', icon: 'segmentation-threshold' },
        { value: 'segmentation:voi', label: 'VOI', icon: 'segmentation-voi' }
      ]
    }
    const wrapper = mountDock({
      activeTools: [tools[0]!, segmentationTool],
      isToolSelected: vi.fn((tool: StackTool) => tool.key === 'pan'),
      openMenuKey: 'segmentation',
      utilityPanelOpen: true,
      utilityPanelTitle: 'Segmentation',
      utilityPanelToolKey: 'segmentation'
    })

    const buttons = wrapper.findAll('.viewer-toolbar-dock__button')
    expect(wrapper.findAll('.viewer-toolbar-dock__button--active')).toHaveLength(1)
    expect(buttons[0]!.classes()).toContain('viewer-toolbar-dock__button--active')
    expect(buttons[1]!.classes()).not.toContain('viewer-toolbar-dock__button--active')
    expect(buttons[1]!.classes()).toContain('viewer-toolbar-dock__button--panel-open')
    expect(wrapper.find('.viewer-toolbar-dock__panel-title').text()).toContain('Segmentation')
    expect(wrapper.find('[data-testid="utility-panel"]').exists()).toBe(true)
    expect(wrapper.find('.viewer-toolbar-dock-panel-content').exists()).toBe(false)
  })

  it('opens the PET/CT registration dock panel from dock-only options', async () => {
    const registrationTool: StackTool = {
      key: 'fusionRegistration',
      label: 'Registration',
      icon: 'crosshair',
      kind: 'action',
      inlineKind: 'fusionRegistration',
      dockOptions: [
        { value: 'fusionRegistration:toggle', label: 'Manual Registration', icon: 'crosshair' },
        { value: 'fusionRegistration:reset', label: 'Reset Registration', icon: 'reset' },
        { value: 'fusionRegistration:load', label: 'Load Registration', icon: 'folder-import' },
        { value: 'fusionRegistration:save', label: 'Save Registration', icon: 'save' },
        { value: 'fusionRegistration:exit', label: 'Exit Registration', icon: 'close' }
      ]
    }
    const fusionTab = {
      ...activeTab,
      key: 'fusion::ct::pet',
      title: 'CT + PET',
      viewType: 'PETCTFusion',
      fusionViewIds: { 'fusion-overlay-ax': 'overlay' },
      fusionManualRegistration: true
    } as ViewerTabItem
    const readings = createFusionReading(() => fusionTab, vi.fn())
    const wrapper = mountDock({
      activeTab: fusionTab,
      activeTools: [registrationTool],
      isToolSelected: vi.fn(() => false)
    }, readings)

    await wrapper.find('.viewer-toolbar-dock__button').trigger('click')

    expect(wrapper.emitted('setMenuOpen')).toEqual([['fusionRegistration']])
    expect(wrapper.emitted('applyTool')).toBeUndefined()

    await wrapper.setProps({ openMenuKey: 'fusionRegistration' })

    expect(wrapper.find('.viewer-toolbar-dock__panel-title').text()).toContain('Registration')
    expect(wrapper.find('[data-testid="fusion-registration-dock-toggle"]').exists()).toBe(true)
    expect(wrapper.find('.toolbar-menu-option').exists()).toBe(false)

    readings.disconnect([fusionTab])
    await nextTick()
    for (const action of ['toggle', 'action-save', 'action-load', 'action-reset']) {
      const item = wrapper.get('[data-testid="fusion-registration-dock-' + action + '"]')
      expect(item.attributes('disabled')).toBeDefined()
      await item.trigger('click')
    }
    expect(wrapper.emitted('selectToolOption')).toBeUndefined()
    readings.release('overlay')
    await nextTick()

    await wrapper.find('[data-testid="fusion-registration-dock-action-save"]').trigger('click')
    expect(wrapper.emitted('selectToolOption')?.at(-1)).toEqual([
      expect.objectContaining({ key: 'fusionRegistration' }),
      'fusionRegistration:save',
      { keepMenuOpen: true }
    ])
  })

  it('embeds QA result content below QA options and keeps the selected QA option visible', () => {
    const qaTool: StackTool = {
      key: 'qa',
      label: 'QA',
      icon: 'qa',
      kind: 'mode',
      showSelectedOptionIcon: false,
      options: [
        { value: 'qa:mtf', label: 'MTF', icon: 'mtf', badge: 'MTF' },
        { value: 'qa:water-phantom', label: 'Water Phantom QA', icon: 'water-phantom' }
      ]
    }
    const wrapper = mountDock({
      activeTools: [qaTool, tools[1]!, tools[0]!],
      isToolSelected: vi.fn((tool: StackTool) => tool.key === 'pan'),
      openMenuKey: 'qa',
      resultPanelIcon: 'water-phantom',
      resultPanelOpen: true,
      resultPanelTitle: 'Water Phantom QA',
      resultPanelToolKey: 'qa',
      stackToolSelections: { qa: 'qa:water-phantom' },
      utilityPanelOpen: true,
      utilityPanelTitle: 'MIP Params',
      utilityPanelToolKey: 'pan'
    })

    const buttons = wrapper.findAll('.viewer-toolbar-dock__button')
    expect(wrapper.find('.viewer-toolbar-dock__panel-title').text()).toContain('QA')
    expect(wrapper.find('.viewer-toolbar-dock-panel-content').exists()).toBe(true)
    expect(wrapper.find('.viewer-toolbar-dock-panel-content__option--active').text()).toContain('Water Phantom QA')
    expect(wrapper.find('.viewer-toolbar-dock-panel-content__selected-icon').exists()).toBe(true)
    expect(wrapper.find('.viewer-toolbar-dock__embedded-result-panel').exists()).toBe(true)
    expect(wrapper.find('[data-testid="result-panel"]').exists()).toBe(true)
    expect(wrapper.find('.viewer-toolbar-dock__result-panel').exists()).toBe(false)
    expect(wrapper.find('[data-testid="utility-panel"]').exists()).toBe(false)
    expect(wrapper.findAll('.viewer-toolbar-dock__button--active')).toHaveLength(1)
    expect(buttons[0]!.classes()).toContain('viewer-toolbar-dock__button--panel-open')
    expect(buttons[0]!.classes()).not.toContain('viewer-toolbar-dock__button--active')
    expect(buttons[1]!.classes()).not.toContain('viewer-toolbar-dock__button--active')
    expect(buttons[2]!.classes()).toContain('viewer-toolbar-dock__button--active')
  })

  it('does not let a non-current result panel override the current tool panel', () => {
    const qaTool: StackTool = { key: 'qa', label: 'QA', icon: 'qa', kind: 'mode' }
    const wrapper = mountDock({
      activeTools: [qaTool, tools[1]!, tools[0]!],
      isToolSelected: vi.fn((tool: StackTool) => tool.key === 'pan'),
      openMenuKey: 'window',
      resultPanelIcon: 'mtf',
      resultPanelOpen: true,
      resultPanelTitle: 'MTF Curve',
      resultPanelToolKey: 'qa'
    })

    const buttons = wrapper.findAll('.viewer-toolbar-dock__button')
    expect(wrapper.find('.viewer-toolbar-dock__panel-title').text()).toContain('Window')
    expect(wrapper.find('.viewer-toolbar-dock-panel-content').exists()).toBe(true)
    expect(wrapper.find('[data-testid="result-panel"]').exists()).toBe(false)
    expect(wrapper.findAll('.viewer-toolbar-dock__button--active')).toHaveLength(1)
    expect(buttons[1]!.classes()).toContain('viewer-toolbar-dock__button--panel-open')
    expect(buttons[1]!.classes()).not.toContain('viewer-toolbar-dock__button--active')
    expect(buttons[2]!.classes()).toContain('viewer-toolbar-dock__button--active')
  })

  it('emits closeResultPanel when a dock tool is clicked', async () => {
    const wrapper = mountDock({
      resultPanelIcon: 'mtf',
      resultPanelOpen: true,
      resultPanelTitle: 'MTF Curve',
      resultPanelToolKey: 'window'
    })

    await wrapper.findAll('.viewer-toolbar-dock__button')[0]!.trigger('click')

    expect(wrapper.emitted('closeResultPanel')).toEqual([[]])
    expect(wrapper.emitted('applyTool')?.[0]).toEqual([tools[0]])
  })

  it('keeps a water QA result open when the QA tool is clicked again', async () => {
    const qaTool: StackTool = {
      key: 'qa',
      label: 'QA',
      icon: 'qa',
      kind: 'mode',
      options: [{ value: 'qa:water-phantom', label: 'Water Phantom QA', icon: 'water-phantom' }]
    }
    const wrapper = mountDock({
      activeTools: [qaTool],
      isToolSelected: vi.fn(() => true),
      resultPanelIcon: 'water-phantom',
      resultPanelOpen: true,
      resultPanelTitle: 'Water Phantom QA',
      resultPanelToolKey: 'qa',
      stackToolSelections: { qa: 'qa:water-phantom' }
    })

    await wrapper.find('.viewer-toolbar-dock__button').trigger('click')

    expect(wrapper.emitted('closeResultPanel')).toBeUndefined()
    expect(wrapper.emitted('selectToolOption')?.[0]).toEqual([qaTool, 'qa:water-phantom', { keepMenuOpen: true }])
  })

  it('switches from a utility panel to an option panel when an option tool is clicked', async () => {
    const mprMipTool: StackTool = { key: 'mprMip', label: 'MIP', icon: 'mip', kind: 'action' }
    const displayTool: StackTool = {
      key: 'display',
      label: 'Display',
      icon: 'eye',
      kind: 'action',
      options: [{ value: 'display:cornerInfo', label: 'Corner info', icon: 'info', checked: true }]
    }
    const wrapper = mountDock({
      activeTools: [mprMipTool, displayTool, tools[0]!],
      isToolSelected: vi.fn((tool: StackTool) => tool.key === 'pan'),
      utilityPanelOpen: true,
      utilityPanelTitle: 'MIP Params',
      utilityPanelToolKey: 'mprMip'
    })

    await wrapper.findAll('.viewer-toolbar-dock__button')[1]!.trigger('click')
    expect(wrapper.emitted('closeUtilityPanel')).toEqual([[]])
    expect(wrapper.emitted('setMenuOpen')).toEqual([['display']])
    expect(wrapper.emitted('applyTool')).toBeUndefined()

    await wrapper.setProps({ openMenuKey: 'display', utilityPanelOpen: false })
    expect(wrapper.find('.viewer-toolbar-dock__panel-title').text()).toContain('Display')
    expect(wrapper.find('[data-testid="utility-panel"]').exists()).toBe(false)
    expect(wrapper.find('.viewer-toolbar-dock-panel-content').exists()).toBe(true)
  })

  it('clears a utility panel when a plain tool is clicked', async () => {
    const mprMipTool: StackTool = { key: 'mprMip', label: 'MIP', icon: 'mip', kind: 'action' }
    const wrapper = mountDock({
      activeTools: [mprMipTool, tools[0]!],
      isToolSelected: vi.fn(() => false),
      utilityPanelOpen: true,
      utilityPanelTitle: 'MIP Params',
      utilityPanelToolKey: 'mprMip'
    })

    await wrapper.findAll('.viewer-toolbar-dock__button')[1]!.trigger('click')
    expect(wrapper.emitted('setMenuOpen')).toEqual([[null]])
    expect(wrapper.emitted('closeUtilityPanel')).toEqual([[]])
    expect(wrapper.emitted('applyTool')?.[0]).toEqual([tools[0]])

    await wrapper.setProps({ utilityPanelOpen: false })
    expect(wrapper.find('[data-testid="utility-panel"]').exists()).toBe(false)
    expect(wrapper.find('.viewer-toolbar-dock__active-tool-label').text()).toBe('Pan')
  })

  it('renders status content below the operation buttons', () => {
    const wrapper = mountDock()
    const bodyChildren = wrapper.find('.viewer-toolbar-dock__body').element.children

    expect(wrapper.find('.viewer-toolbar-dock__status [data-testid="dock-status"]').text()).toBe('4D status')
    expect(bodyChildren[0]?.classList.contains('viewer-toolbar-dock__tools-region')).toBe(true)
    expect(bodyChildren[1]?.classList.contains('viewer-toolbar-dock__status')).toBe(true)
    expect(bodyChildren[2]?.classList.contains('viewer-toolbar-dock__panel')).toBe(true)
    expect(bodyChildren).toHaveLength(3)
  })

  it('renders a narrow icon rail when controlled as collapsed', async () => {
    const wrapper = mountDock({ collapsed: true })

    expect(wrapper.find('.viewer-toolbar-dock').classes()).toContain('viewer-toolbar-dock--collapsed')
    expect(wrapper.get<HTMLElement>('.viewer-toolbar-dock__status').element.style.display).toBe('none')
    expect(wrapper.get<HTMLElement>('.viewer-toolbar-dock__panel').element.style.display).toBe('none')
    expect(wrapper.findAll('.viewer-toolbar-dock__button')).toHaveLength(2)
    expect(wrapper.find('.viewer-toolbar-dock__collapse-button').exists()).toBe(true)
    await wrapper.find('.viewer-toolbar-dock__collapse-button').trigger('click')
    expect(wrapper.emitted('collapseChange')).toEqual([[false]])
    expect(wrapper.emitted('dockResize')).toHaveLength(1)
    await wrapper.setProps({ collapsed: false })
    expect(wrapper.find('.viewer-toolbar-dock').classes()).not.toContain('viewer-toolbar-dock--collapsed')
  })

  it('collapses immediately while a utility panel is visible', async () => {
    const mprMipTool: StackTool = { key: 'mprMip', label: 'MIP', icon: 'mip', kind: 'action' }
    const wrapper = mountDock({
      activeTools: [mprMipTool],
      isToolSelected: vi.fn(() => false),
      utilityPanelOpen: true,
      utilityPanelTitle: 'MIP Params',
      utilityPanelToolKey: 'mprMip',
      collapsed: true
    })

    expect(wrapper.find('.viewer-toolbar-dock').classes()).toContain('viewer-toolbar-dock--collapsed')
    expect(wrapper.get<HTMLElement>('.viewer-toolbar-dock__panel').element.style.display).toBe('none')
    expect(wrapper.get<HTMLElement>('.viewer-toolbar-dock__status').element.style.display).toBe('none')
    expect(wrapper.find('.viewer-toolbar-dock__footer').exists()).toBe(true)
  })

  it('expands the dock when a collapsed option tool is clicked', async () => {
    const wrapper = mountDock({ collapsed: true })
    await wrapper.findAll('.viewer-toolbar-dock__button')[1]!.trigger('click')

    expect(wrapper.find('.viewer-toolbar-dock').classes()).not.toContain('viewer-toolbar-dock--collapsed')
    expect(wrapper.emitted('dockResize')).toHaveLength(1)
    expect(wrapper.emitted('setMenuOpen')).toEqual([['window']])
  })

  it('expands the dock when a collapsed utility panel tool is clicked', async () => {
    const mprMipTool: StackTool = { key: 'mprMip', label: 'MIP', icon: 'mip', kind: 'action' }
    const wrapper = mountDock({
      activeTools: [mprMipTool],
      isToolSelected: vi.fn(() => false),
      collapsed: true
    })
    await wrapper.find('.viewer-toolbar-dock__button').trigger('click')

    expect(wrapper.find('.viewer-toolbar-dock').classes()).not.toContain('viewer-toolbar-dock--collapsed')
    expect(wrapper.emitted('dockResize')).toHaveLength(1)
    expect(wrapper.emitted('applyTool')?.[0]).toEqual([mprMipTool])
  })

  it('keeps disabled tools from opening their option panels', async () => {
    const wrapper = mountDock({
      areToolbarActionsDisabled: true
    })

    const optionToolButton = wrapper.findAll('.viewer-toolbar-dock__button')[1]!
    expect(optionToolButton.attributes('disabled')).toBeDefined()

    await optionToolButton.trigger('click')
    expect(wrapper.emitted('setMenuOpen')).toBeUndefined()
  })
})
