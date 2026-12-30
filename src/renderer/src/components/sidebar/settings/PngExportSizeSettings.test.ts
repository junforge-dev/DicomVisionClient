import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import MobileSettingsOverlay from '../../../apps/mobile/MobileSettingsOverlay.vue'
import { useUiPreferences } from '../../../composables/ui/useUiPreferences'
import SidebarSettingsDialog from '../SidebarSettingsDialog.vue'
import PngExportOverlaySettings from './PngExportOverlaySettings.vue'
import { viewerRuntime } from '../../../platform/runtime'

vi.mock('./PacsSettingsPanel.vue', () => ({ default: { template: '<div />' } }))
vi.mock('../../../platform/preferencesStorage', () => ({
  loadUiPreferencesFromStorage: async () => null, saveUiPreferencesToStorage: async () => {}
}))
vi.mock('../../../platform/exporting', () => ({
  canChooseCustomExportDirectory: () => true, getDefaultExportLocationLabel: async () => 'Downloads',
  clearStoredWebExportDirectory: async () => {}, chooseCustomExportDirectory: vi.fn(), openExportLocation: vi.fn()
}))

const prefs = useUiPreferences()
const original = { ...prefs.exportPreference.value }
const stubs = { Teleport: true, AppIcon: true }
beforeEach(() => {
  prefs.setExportPreference({ ...original, includePngMeasurements: false, useDefaultFileName: false,
    pngSizePreset: 'current', pngCustomLongEdge: 2048 })
})
afterEach(() => prefs.setExportPreference(original))

it.each([false, true])('exposes PNG reveal only with a native file manager bridge (mobile layout=%s)', async mobile => {
  prefs.setLocale(mobile ? 'zh-CN' : 'en-US')
  const previousPlatform = viewerRuntime.platform
  const open = vi.fn()
  const selector = `input[type=checkbox][data-testid="${mobile ? 'mobile-' : ''}settings-reveal-png-after-save"]`
  try {
    for (const [platform, bridge, available] of [
      ['web', undefined, false], ['web', open, false], ['desktop', undefined, false],
      ['desktop', 'unavailable', false], ['desktop', open, true]
    ] as const) {
      viewerRuntime.platform = platform
      vi.stubGlobal('viewerApi', bridge === undefined ? undefined : { openExportLocation: bridge })
      const wrapper = mobile
        ? mount(MobileSettingsOverlay, { props: { isOpen: true }, global: { stubs } })
        : mount(SidebarSettingsDialog, { props: { isOpen: true, initialSection: 'dicomExport' }, global: { stubs } })
      try {
        if (mobile) await wrapper.get('[data-testid=mobile-settings-nav-dicom-export]').trigger('click')
        expect(wrapper.find(selector).exists()).toBe(available)
        if (!available) continue
        const box = wrapper.get<HTMLInputElement>(selector)
        expect(box.element.labels?.[0]?.textContent).toContain(mobile ? '保存 PNG 后在文件管理器中显示' : 'Show PNG in file manager after saving')
        expect(box.element.checked).toBe(false)
        const previous = { ...prefs.exportPreference.value }
        await box.setValue(true)
        expect(prefs.exportPreference.value).toEqual({ ...previous, revealPngAfterSave: true })
        expect(open).not.toHaveBeenCalled()
      } finally { wrapper.unmount() }
    }
  } finally { viewerRuntime.platform = previousPlatform; vi.unstubAllGlobals() }
})

it('treats absent PNG overlay flags as on and emits only the flag the user changes', async () => {
  const wrapper = mount(PngExportOverlaySettings, { props: { preference: {}, zh: false } })
  try {
    const box = (key: string) => wrapper.get<HTMLInputElement>(`[data-testid=settings-export-png-${key}]`)
    expect(box('directions').element.checked).toBe(true)
    expect(box('scale').element.checked).toBe(true)
    await box('directions').setValue(false)
    await wrapper.setProps({ preference: { includePngDirections: false } })
    expect(box('scale').element.checked).toBe(true)
    await box('scale').setValue(false)
    expect(wrapper.emitted('patch')).toEqual([[{ includePngDirections: false }], [{ includePngScale: false }]])
  } finally { wrapper.unmount() }
})

it.each([false, true])('changes only the requested PNG overlay from Export settings (mobile=%s)', async mobile => {
  prefs.setLocale(mobile ? 'zh-CN' : 'en-US')
  prefs.setExportPreference({ ...prefs.exportPreference.value, pngSizePreset: 'custom', pngCustomLongEdge: 3017,
    includeDicomAnnotations: false, includePngCornerInfo: false, includePngDirections: undefined, includePngScale: undefined })
  const starting = { ...prefs.exportPreference.value }
  const wrapper = mobile
    ? mount(MobileSettingsOverlay, { props: { isOpen: true }, global: { stubs } })
    : mount(SidebarSettingsDialog, { props: { isOpen: true, initialSection: 'dicomExport' }, global: { stubs } })
  const checkbox = (name: string) => wrapper.get<HTMLInputElement>(
    `input[type="checkbox"][data-testid="${mobile ? 'mobile-' : ''}settings-export-png-${name}"]`)
  try {
    if (mobile) await wrapper.get('[data-testid=mobile-settings-nav-dicom-export]').trigger('click')
    expect(checkbox('directions').element.labels?.[0]?.textContent).toContain(mobile ? 'PNG 包含方位标记' : 'Include PNG directions')
    expect(checkbox('scale').element.labels?.[0]?.textContent).toContain(mobile ? 'PNG 包含比例尺' : 'Include PNG scale bar')
    expect(checkbox('directions').element.checked).toBe(true)
    expect(checkbox('scale').element.checked).toBe(true)
    for (const [name, enabled, directions, scale] of [
      ['directions', false, false, true], ['scale', false, false, false],
      ['directions', true, true, false], ['scale', true, true, true]
    ] as const) {
      await checkbox(name).setValue(enabled)
      expect(checkbox('directions').element.checked).toBe(directions)
      expect(checkbox('scale').element.checked).toBe(scale)
      expect(prefs.exportPreference.value).toEqual({ ...starting, includePngDirections: directions, includePngScale: scale })
    }
  } finally { wrapper.unmount() }
})

it.each([false, true])('updates only the chosen PNG size preference from the real settings panel (mobile=%s)', async mobile => {
  prefs.setLocale(mobile ? 'zh-CN' : 'en-US')
  const wrapper = mobile
    ? mount(MobileSettingsOverlay, { props: { isOpen: true }, global: { stubs } })
    : mount(SidebarSettingsDialog, { props: { isOpen: true, initialSection: 'dicomExport' }, global: { stubs } })
  const selector = (key: string) => `[data-testid="${mobile ? 'mobile-' : ''}settings-png-${key}"]`
  try {
    if (mobile) await wrapper.get('[data-testid=mobile-settings-nav-dicom-export]').trigger('click')
    const preset = () => wrapper.get<HTMLSelectElement>(selector('size-preset'))
    expect(preset().element.labels?.[0]?.textContent).toContain(mobile ? 'PNG 导出尺寸' : 'PNG export size')
    expect(preset().element.value).toBe('current')
    expect(preset().findAll('option').map(o => o.element.value)).toEqual(['current', 'hd', '2k', '4k', 'custom'])
    for (const [key, width] of [['hd', 1920], ['2k', 2560], ['4k', 3840]] as const) {
      expect(preset().get('option[value="' + key + '"]').text()).toContain(String(width))
      await preset().setValue(key)
      expect(prefs.exportPreference.value.pngSizePreset).toBe(key)
    }
    expect(wrapper.text()).toContain(mobile ? '保持宽高比' : 'Aspect ratio is preserved')
    expect(wrapper.text()).toContain(mobile ? '放大不会增加细节' : 'Enlarging does not add detail')
    await preset().setValue('custom')
    const custom = () => wrapper.get<HTMLInputElement>(selector('custom-long-edge'))
    expect(custom().element.labels?.[0]?.textContent).toContain(mobile ? '自定义长边' : 'Custom long edge')
    expect(custom().element.value).toBe('2048')
    for (const value of ['512', '8192', '3017']) {
      await custom().setValue(value)
      await custom().trigger('keydown.enter')
      expect(prefs.exportPreference.value.pngCustomLongEdge).toBe(Number(value))
    }
    await preset().setValue('hd')
    expect(wrapper.find(selector('custom-long-edge')).exists()).toBe(false)
    await preset().setValue('custom')
    expect(custom().element.value).toBe('3017')
    for (const value of ['', '511', '8193', '702.5', 'not a number']) {
      await custom().setValue(value)
      expect(custom().attributes('aria-invalid')).toBe('true')
      expect(wrapper.get(selector('size-feedback')).text()).toContain('3017')
      expect(prefs.exportPreference.value.pngCustomLongEdge).toBe(3017)
      await custom().trigger('blur')
      expect(custom().element.value).toBe('3017')
      expect(custom().attributes('aria-invalid')).not.toBe('true')
      expect(wrapper.get(selector('size-feedback')).text()).toContain(mobile ? '已恢复' : 'Restored')
    }
    expect(prefs.exportPreference.value).toMatchObject({ includePngMeasurements: false, useDefaultFileName: false, pngSizePreset: 'custom', pngCustomLongEdge: 3017 })
  } finally { wrapper.unmount() }
})

it('resets PNG sizing with desktop section reset, but not when clearing the selected directory', async () => {
  prefs.setLocale('en-US')
  prefs.setExportPreference({ ...prefs.exportPreference.value, locationMode: 'custom', desktopDirectory: '/chosen', pngSizePreset: 'custom', pngCustomLongEdge: 3000,
    includePngDirections: false, includePngScale: false, revealPngAfterSave: true })
  const wrapper = mount(SidebarSettingsDialog, { props: { isOpen: true, initialSection: 'dicomExport' }, global: { stubs } })
  try {
    const byText = (text: string) => wrapper.findAll('button').find(b => b.text().trim() === text)!
    await byText('Clear Custom Location').trigger('click')
    expect(prefs.exportPreference.value).toMatchObject({ locationMode: 'default', pngSizePreset: 'custom', pngCustomLongEdge: 3000, includePngDirections: false, includePngScale: false, revealPngAfterSave: true })
    await byText('Reset').trigger('click')
    expect(prefs.exportPreference.value).toMatchObject({ pngSizePreset: 'current', pngCustomLongEdge: 2048, includePngDirections: true, includePngScale: true, revealPngAfterSave: false })
  } finally { wrapper.unmount() }
})

it.each(['zh-CN', 'en-US'] as const)('exposes independent PNG and DICOM content in desktop settings (%s)', async locale => {
  prefs.setLocale(locale)
  const wrapper = mount(SidebarSettingsDialog, {
    props: { isOpen: true, initialSection: 'dicomExport' }, global: { stubs }
  })
  try {
    const labels = locale === 'zh-CN'
      ? ['导出测量', '导出标注', '导出四角信息']
      : ['Export measurements', 'Export annotations', 'Export corner info']
    const formats = [
      ['PNG', ['includePngMeasurements', 'includePngAnnotations', 'includePngCornerInfo']],
      ['DICOM', ['includeDicomMeasurements', 'includeDicomAnnotations']]
    ] as const
    for (const [format, keys] of formats) {
      const group = wrapper.get(`[role=group][aria-label="${format}"]`)
      const fields = group.findAll<HTMLInputElement>('input[type=checkbox]')
      expect(fields).toHaveLength(keys.length)
      for (const [index, key] of keys.entries()) {
        const field = fields[index]!
        expect(field.element.labels?.[0]?.textContent).toContain(labels[index])
        const before = { ...prefs.exportPreference.value }
        expect(field.element.checked).toBe(before[key])
        await field.setValue(!before[key])
        expect(prefs.exportPreference.value).toEqual({ ...before, [key]: !before[key] })
      }
    }
  } finally { wrapper.unmount() }
})

it.each(['web', 'desktop'] as const)('distinguishes the default destination from the selected custom directory (%s)', async platform => {
  const previousPlatform = viewerRuntime.platform
  viewerRuntime.platform = platform
  prefs.setLocale('zh-CN')
  prefs.setExportPreference({ ...prefs.exportPreference.value, locationMode: 'custom',
    desktopDirectory: '/chosen', webDirectoryName: 'chosen' })
  const wrapper = mount(SidebarSettingsDialog, {
    props: { isOpen: true, initialSection: 'dicomExport' }, global: { stubs }
  })
  try {
    await flushPromises()
    const card = wrapper.findAll('button').find(item => item.text().includes('默认位置'))!
    const custom = wrapper.findAll('button').find(item => item.text().startsWith('自定义位置'))!
    const current = () => wrapper.get('[data-testid=settings-current-export-location]').text()
    expect(card.text()).not.toContain('chosen')
    expect(card.text()).toContain(platform === 'desktop' ? 'Downloads' : '浏览器默认下载位置')
    expect(custom.text()).toContain('chosen')
    expect(current()).toBe(platform === 'desktop' ? '/chosen' : 'chosen')
    await card.trigger('click')
    expect(current()).toBe(platform === 'desktop' ? 'Downloads' : '浏览器默认下载位置')
    prefs.setLocale('en-US')
    await flushPromises()
    expect(current()).toBe(platform === 'desktop' ? 'Downloads' : 'Browser default downloads')
    expect(custom.text()).toContain('chosen')
  } finally {
    wrapper.unmount()
    viewerRuntime.platform = previousPlatform
  }
})
