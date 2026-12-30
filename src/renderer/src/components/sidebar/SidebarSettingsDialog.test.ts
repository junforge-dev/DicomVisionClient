import { mount } from '@vue/test-utils'
import { nextTick } from 'vue'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useUiPreferences } from '../../composables/ui/useUiPreferences'
import SidebarSettingsDialog from './SidebarSettingsDialog.vue'

const preferenceStorage = vi.hoisted(() => ({
  value: null as string | null
}))

vi.mock('../../platform/preferencesStorage', () => ({
  loadUiPreferencesFromStorage: () => Promise.resolve(preferenceStorage.value),
  saveUiPreferencesToStorage: (value: string) => {
    preferenceStorage.value = value
    return Promise.resolve()
  }
}))

vi.mock('../../platform/exporting', () => ({
  canChooseCustomExportDirectory: () => false,
  chooseCustomExportDirectory: vi.fn(),
  getDefaultExportLocationLabel: () => Promise.resolve('Default export location'),
  openExportLocation: vi.fn()
}))

vi.mock('../../platform/runtime', () => ({
  viewerRuntime: {
    platform: 'web',
    webAppMode: 'web'
  }
}))

vi.mock('./settings/ExportSettingsPanel.vue', () => ({
  default: {
    name: 'ExportSettingsPanel',
    template: '<div />'
  }
}))

vi.mock('./settings/PacsSettingsPanel.vue', () => ({
  default: {
    name: 'PacsSettingsPanel',
    template: '<div />'
  }
}))

vi.mock('../workspace/shell/MprLayoutMenuPanel.vue', () => ({
  default: {
    name: 'MprLayoutMenuPanel',
    template: '<div />'
  }
}))

function mountSettingsDialog() {
  return mount(SidebarSettingsDialog, {
    props: {
      isOpen: true
    },
    global: {
      stubs: {
        ExportSettingsPanel: true,
        MprLayoutMenuPanel: true,
        PacsSettingsPanel: true,
        Teleport: true
      }
    }
  })
}

it('routes the AI environment section through settings navigation', () => {
  const wrapper = mount(SidebarSettingsDialog, { props: { isOpen: true, initialSection: 'localAi' }, global: { stubs: { Teleport: true } } })
  expect(wrapper.find('[data-testid=local-ai-settings]').exists()).toBe(true)
  wrapper.unmount()
})

it.each(['zh-CN', 'en-US'] as const)('explains the limits of field selection beside its controls (%s)', locale => {
  const prefs = useUiPreferences()
  prefs.setLocale(locale)
  const wrapper = mount(SidebarSettingsDialog, { props: { isOpen: true, initialSection: 'deidentifyExport' },
    global: { stubs: { Teleport: true } } })
  try {
    const text = wrapper.text()
    expect(text).toContain(locale === 'en-US' ? 'Only selected metadata fields' : '仅处理选中的元数据字段')
    expect(text).toContain(locale === 'en-US' ? 'including embedded text' : '包括嵌入的文字')
    expect(text).toContain(locale === 'en-US' ? 'not an anonymous sharing mode' : '不是匿名分享模式')
    expect(wrapper.get<HTMLInputElement>('input[placeholder="ANON"]').element.value).toBe(prefs.dicomDeidentifyPreference.value.replacementPrefix)
    expect(wrapper.findAll('[aria-checked]').length).toBeGreaterThanOrEqual(9)
  } finally { wrapper.unmount() }
})

async function openViewportLayoutSection(
  wrapper: ReturnType<typeof mountSettingsDialog>,
  labels = { display: '显示', viewportLayout: '视口布局' }
): Promise<void> {
  const displayGroupButton = wrapper.findAll('.settings-nav-item').find((button) => button.text().includes(labels.display))
  expect(displayGroupButton).toBeTruthy()
  await displayGroupButton!.trigger('click')

  const viewportLayoutButton = wrapper.findAll('.settings-nav-subitem').find((button) => button.text().includes(labels.viewportLayout))
  expect(viewportLayoutButton).toBeTruthy()
  await viewportLayoutButton!.trigger('click')
  await nextTick()
}

async function openCornerInfoSection(wrapper: ReturnType<typeof mountSettingsDialog>): Promise<void> {
  const displayGroupButton = wrapper.findAll('.settings-nav-item').find((button) => button.text().includes('Display'))
  expect(displayGroupButton).toBeTruthy()
  await displayGroupButton!.trigger('click')

  const cornerInfoButton = wrapper.findAll('.settings-nav-subitem').find((button) => button.text().includes('Corner Info'))
  expect(cornerInfoButton).toBeTruthy()
  await cornerInfoButton!.trigger('click')
  await nextTick()
}

async function openMeasurementStyleSection(wrapper: ReturnType<typeof mountSettingsDialog>, zh = false): Promise<void> {
  const displayGroupButton = wrapper.findAll('.settings-nav-item').find((button) => button.text().includes(zh ? '显示' : 'Display'))
  expect(displayGroupButton).toBeTruthy()
  await displayGroupButton!.trigger('click')

  const measurementButton = wrapper.findAll('.settings-nav-subitem').find((button) => button.text().includes(zh ? '测量及标注' : 'Measurement & Annotation'))
  expect(measurementButton).toBeTruthy()
  await measurementButton!.trigger('click')
  await nextTick()
}

describe('SidebarSettingsDialog viewport layout settings', () => {
  beforeEach(() => {
    preferenceStorage.value = null
    const preferences = useUiPreferences()
    preferences.setLocale('zh-CN')
    preferences.viewportAutoFitEnabled.value = true
  })

  it('keeps the settings search outside the independently scrolling navigation list', () => {
    const wrapper = mountSettingsDialog()

    expect(wrapper.find('.settings-nav-search-wrap').exists()).toBe(true)
    expect(wrapper.find('.settings-nav-scroll').exists()).toBe(true)
    expect(wrapper.find('.settings-nav-scroll').find('.settings-nav-search-wrap').exists()).toBe(false)

    wrapper.unmount()
  })

  it('labels the dialog, search and close action in both languages', async () => {
    const preferences = useUiPreferences()
    const wrapper = mountSettingsDialog()
    expect(wrapper.get('[role="dialog"]').attributes('aria-modal')).toBe('true')
    expect(wrapper.get('.settings-nav-search__input').attributes('aria-label')).toBe('搜索设置')
    expect(wrapper.get('.settings-dialog-header button').attributes('aria-label')).toBe('关闭设置')

    preferences.setLocale('en-US')
    await nextTick()
    expect(wrapper.get('.settings-nav-search__input').attributes('aria-label')).toBe('Search settings')
    const close = wrapper.get('.settings-dialog-header button')
    expect(close.attributes('aria-label')).toBe('Close settings')
    await close.trigger('click')
    expect(wrapper.emitted('close')).toHaveLength(1)
    wrapper.unmount()
  })

  it('removes toolbar placement controls and keeps viewport adaptation', async () => {
    const preferences = useUiPreferences()
    const wrapper = mountSettingsDialog()

    await openViewportLayoutSection(wrapper)

    expect(wrapper.find('[data-testid="settings-toolbar-layout-top"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="settings-toolbar-layout-right"]').exists()).toBe(false)
    expect(wrapper.text()).not.toContain('顶部工具栏')
    expect(wrapper.find('[data-testid="settings-viewport-auto-fit"]').exists()).toBe(true)

    await wrapper.find('[data-testid="settings-viewport-auto-fit"]').trigger('click')
    expect(preferences.viewportAutoFitEnabled.value).toBe(false)

    wrapper.unmount()
  })

  it('shows English viewport layout copy without toolbar placement choices', async () => {
    const preferences = useUiPreferences()
    preferences.setLocale('en-US')
    const wrapper = mountSettingsDialog()

    await openViewportLayoutSection(wrapper, { display: 'Display', viewportLayout: 'Viewport Layout' })

    expect(wrapper.text()).toContain('Viewport Layout')
    expect(wrapper.text()).toContain('Adapt Viewports to Window')
    expect(wrapper.text()).not.toContain('Top Toolbar')
    expect(wrapper.text()).not.toContain('Right Dock')

    wrapper.unmount()
  })

  it('resets viewport adaptation to enabled', async () => {
    const preferences = useUiPreferences()
    preferences.viewportAutoFitEnabled.value = false
    const wrapper = mountSettingsDialog()

    await openViewportLayoutSection(wrapper)

    const resetButton = wrapper.findAll('button').find((button) => button.text().trim() === '恢复默认')
    expect(resetButton).toBeTruthy()
    await resetButton!.trigger('click')

    expect(preferences.viewportAutoFitEnabled.value).toBe(true)

    wrapper.unmount()
  })
})

describe('SidebarSettingsDialog corner info style settings', () => {
  beforeEach(() => {
    preferenceStorage.value = null
    const preferences = useUiPreferences()
    preferences.setLocale('en-US')
    preferences.setViewportCornerInfoPreference({
      ...preferences.viewportCornerInfoPreference.value,
      typographyPreset: 'comfortable',
      colorMode: 'auto',
      customDarkColor: '#f8fafc',
      customLightColor: '#182334'
    })
  })

  it('updates corner info typography and custom color from the settings panel', async () => {
    const preferences = useUiPreferences()
    const wrapper = mountSettingsDialog()

    await openCornerInfoSection(wrapper)

    expect(wrapper.find('[data-testid="settings-corner-typography-slider"]').exists()).toBe(true)
    expect(wrapper.findAll('.corner-info-style-preview-surface')).toHaveLength(2)

    await wrapper.get('[data-testid="settings-corner-typography-slider"]').setValue('1')
    await wrapper.get('[data-testid="settings-corner-color-mode-custom"]').trigger('click')
    await wrapper.findAll('[data-testid="settings-corner-dark-color-preset"]')[2].trigger('click')
    await wrapper.findAll('[data-testid="settings-corner-light-color-preset"]')[3].trigger('click')

    expect(preferences.viewportCornerInfoPreference.value).toMatchObject({
      typographyPreset: 'standard',
      colorMode: 'custom',
      customDarkColor: '#22d3ee',
      customLightColor: '#facc15'
    })

    wrapper.unmount()
  })
})

describe('SidebarSettingsDialog image transport settings', () => {
  beforeEach(() => {
    preferenceStorage.value = null
    const preferences = useUiPreferences()
    preferences.setLocale('en-US')
  })

  it('does not expose the server-controlled 3D transport as a user setting', async () => {
    const wrapper = mountSettingsDialog()

    expect(wrapper.find('[data-testid="settings-3d-transport-webp"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="settings-3d-transport-webrtc"]').exists()).toBe(false)

    wrapper.unmount()
  })
})

describe('SidebarSettingsDialog measurement and annotation settings', () => {
  it.each([false, true])('offers freeform perimeter in ROI Statistics and restores the default (zh=%s)', async zh => {
    const prefs = useUiPreferences()
    prefs.setLocale(zh ? 'zh-CN' : 'en-US')
    const wrapper = mount(SidebarSettingsDialog, { props: { isOpen: true, initialSection: 'displayRoi' },
      global: { stubs: { Teleport: true } } })
    try {
      const input = () => wrapper.get<HTMLInputElement>('[data-testid="settings-roi-stat-perimeter"]')
      expect(input().element.labels?.[0]?.textContent).toContain(zh ? '周长（自由手绘 ROI）' : 'Perimeter (freeform ROI)')
      expect(input().element.checked).toBe(true)
      await input().setValue(false)
      expect(prefs.roiStatOptions.value.find(item => item.key === 'perimeter')?.enabled).toBe(false)
      await wrapper.findAll('button').find(button => button.text().trim() === (zh ? '恢复默认' : 'Reset'))!.trigger('click')
      expect(input().element.checked).toBe(true)
    } finally { wrapper.unmount() }
  })
  beforeEach(() => {
    preferenceStorage.value = null
    const preferences = useUiPreferences()
    preferences.setLocale('en-US')
    preferences.setDrawingScopePreference({
      measurement: 'image',
      annotation: 'image',
      qaWater: 'image',
      mtf: 'image'
    })
  })

  it('shows drawing scope controls only for drawings that can span a series', async () => {
    const preferences = useUiPreferences()
    const wrapper = mountSettingsDialog()

    await openMeasurementStyleSection(wrapper)

    expect(wrapper.find('[data-testid="settings-drawing-scope-measurement-series"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="settings-drawing-scope-annotation-series"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="settings-drawing-scope-qaWater-series"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="settings-drawing-scope-mtf-series"]').exists()).toBe(false)
    expect(wrapper.text()).toContain('MTF analysis always remains bound to its source image.')

    await wrapper.get('[data-testid="settings-drawing-scope-annotation-series"]').trigger('click')

    expect(preferences.drawingScopePreference.value).toEqual({
      measurement: 'image',
      annotation: 'series',
      qaWater: 'image',
      mtf: 'image'
    })

    wrapper.unmount()
  })

  it.each([false, true])('labels and resets the numeric Stack/PET checkbox (zh=%s)', async zh => {
    const prefs = useUiPreferences()
    prefs.setLocale(zh ? 'zh-CN' : 'en-US')
    const wrapper = mountSettingsDialog()
    try {
      await openMeasurementStyleSection(wrapper, zh)
      const checkbox = () => wrapper.get<HTMLInputElement>('input[type="checkbox"][data-testid="settings-link-measurement-label"]')
      expect(checkbox().element.checked).toBe(false)
      expect(checkbox().element.labels?.[0]?.textContent).toContain(zh
        ? '将测量标签与图形联动（仅限数值 Stack/PET）' : 'Link measurement labels to their shapes (numeric Stack/PET only)')
      await checkbox().setValue(true)
      expect(prefs.linkMeasurementLabelToShape.value).toBe(true)

      const reset = wrapper.findAll('button').find(button => button.text().trim() === (zh ? '恢复默认' : 'Reset'))
      await reset!.trigger('click')
      expect(prefs.linkMeasurementLabelToShape.value).toBe(false)
      expect(checkbox().element.checked).toBe(false)
    } finally { wrapper.unmount() }
  })

  it.each([false, true])('selects numeric measurement decimal places and resets to automatic (zh=%s)', async zh => {
    const prefs = useUiPreferences()
    prefs.setLocale(zh ? 'zh-CN' : 'en-US')
    const wrapper = mountSettingsDialog()
    try {
      await openMeasurementStyleSection(wrapper, zh)
      const select = () => wrapper.get<HTMLSelectElement>('select[data-testid="settings-measurement-decimals"]')
      expect(select().element.labels?.[0]?.textContent).toContain(zh ? '数值测量和质控结果的小数位数' : 'Decimal places for numeric measurements and QA results')
      expect(Array.from(select().element.options, option => option.value)).toEqual(['auto', '0', '1', '2', '3'])
      expect(select().element.options[0].text).toBe(zh ? '自动' : 'Auto')
      await select().setValue('0')
      expect(prefs.measurementDecimalPlaces.value).toBe(0)
      await select().setValue('3')
      expect(prefs.measurementDecimalPlaces.value).toBe(3)
      await wrapper.findAll('button').find(button => button.text().trim() === (zh ? '恢复默认' : 'Reset'))!.trigger('click')
      expect(prefs.measurementDecimalPlaces.value).toBe('auto')
      expect(select().element.value).toBe('auto')
    } finally { wrapper.unmount() }
  })
})

it('saves positive fractional window widths and signed levels but leaves invalid drafts out of settings', async () => {
  const prefs = useUiPreferences()
  prefs.setLocale('en-US')
  const wrapper = mount(SidebarSettingsDialog, {
    props: { isOpen: true, initialSection: 'windowPresets' }, global: { stubs: { Teleport: true } }
  })
  const original = prefs.customWindowPresets.value.slice()
  try {
    await nextTick()
    const fields = () => wrapper.findAll<HTMLInputElement>('input[type="number"]')
    const add = () => wrapper.findAll<HTMLButtonElement>('button').find(button => button.text() === 'Add Template')!
    for (const [width, level] of [['0', '1'], ['-10', '2'], ['', '2'], ['1', '']]) {
      await fields()[0].setValue(width)
      await fields()[1].setValue(level)
      expect(add().element.disabled).toBe(true)
      await add().trigger('click')
      expect(prefs.customWindowPresets.value).toEqual(original)
    }
    await fields()[0].setValue('0.125')
    await fields()[1].setValue('-2.5')
    expect(fields().every(input => input.element.checkValidity())).toBe(true)
    expect(add().element.disabled).toBe(false)
    await add().trigger('click')
    expect(prefs.customWindowPresets.value.at(-1)).toMatchObject({ ww: 0.125, wl: -2.5 })
  } finally {
    wrapper.unmount()
    for (const item of prefs.customWindowPresets.value) {
      if (!original.some(previous => previous.id === item.id)) prefs.removeCustomWindowPreset(item.id)
    }
  }
})

it.each(['windowPresets', 'hangingProtocol'] as const)('confirms before resetting %s and preserves the other section', async section => {
  const prefs = useUiPreferences()
  prefs.setLocale('en-US')
  const preset = prefs.addCustomWindowPreset({ zhName: '自定义', enName: 'Custom', ww: 200, wl: 10 })
  prefs.setHangingProtocolRules([{ id: 'test', name: 'Example', modality: 'CT', enabled: true, seriesDescriptionKeyword: '', rows: 1, columns: 2 }])
  const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
  const wrapper = mount(SidebarSettingsDialog, {
    props: { isOpen: true, initialSection: section }, global: { stubs: { Teleport: true } }
  })
  try {
    const reset = wrapper.get('.settings-section-header button')
    await reset.trigger('click')
    expect(confirm).toHaveBeenCalledWith(expect.stringContaining(section === 'windowPresets' ? 'window preset' : 'hanging protocol'))
    expect(prefs.selectedWindowPresetId.value).toBe(preset)
    expect(prefs.customWindowPresets.value).toHaveLength(1)
    expect(prefs.hangingProtocolRules.value).toHaveLength(1)
    confirm.mockReturnValue(true)
    await reset.trigger('click')
    expect(prefs.customWindowPresets.value).toHaveLength(section === 'windowPresets' ? 0 : 1)
    expect(prefs.hangingProtocolRules.value).toHaveLength(section === 'hangingProtocol' ? 0 : 1)
  } finally {
    wrapper.unmount()
    confirm.mockRestore()
    prefs.removeCustomWindowPresets([preset])
    prefs.setHangingProtocolRules([])
  }
})
