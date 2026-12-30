import { computed, nextTick, reactive, ref } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import MobileSettingsOverlay from './MobileSettingsOverlay.vue'

const postApiMock = vi.hoisted(() => vi.fn())
const linkLabel = ref(false)
const decimals = ref<'auto' | 0 | 1 | 2 | 3>('auto')
const settingsState = vi.hoisted(() => ({
  crosshairConfigs: [
    { key: 'mpr-ax', label: 'AX', color: '#ef4444', thickness: 2 },
    { key: 'mpr-cor', label: 'COR', color: '#22c55e', thickness: 2 },
    { key: 'mpr-sag', label: 'SAG', color: '#3b82f6', thickness: 2 }
  ],
  defaultShowCornerInfo: true,
  defaultShowPseudocolorBar: true,
  defaultShowScaleBar: true,
  dicomTagDisplayMode: 'tree',
  drawingScopePreference: {
    measurement: 'image',
    annotation: 'image',
    qaWater: 'image',
    mtf: 'image'
  },
  exportPreference: {
    desktopDirectory: null,
    includeDicomAnnotations: true,
    includeDicomMeasurements: true,
    includePngAnnotations: true,
    includePngCornerInfo: true,
    includePngMeasurements: true,
    locationMode: 'default',
    useDefaultFileName: true,
    webDirectoryName: null
  },
  gestureSensitivity: 'normal',
  locale: 'zh-CN',
  measurementStylePreference: {
    completedColor: '#55e7ff',
    completedLineStyle: 'solid',
    annotationColor: '#ffd166',
    annotationSize: 'md',
    editingColor: '#ffb84d',
    editingLineStyle: 'dash',
    lineWidth: 2.5
  },
  mprDefaultTool: 'crosshair',
  mprDefaultViewport: 'mpr-ax',
  mprShowReferenceThumbnails: true,
  orientationLock: 'unlocked',
  pacsPreference: {
    activeProfileId: 'orthanc-local',
    enabled: false,
    localSourceEnabled: true,
    profiles: [
      {
        authType: 'none',
        baseUrl: 'http://127.0.0.1:8042',
        bearerToken: '',
        calledAeTitle: 'ORTHANC',
        clientAeTitle: 'DICOMVISION',
        enabled: true,
        host: '127.0.0.1',
        id: 'orthanc-local',
        name: 'Orthanc Local',
        password: '',
        port: 4242,
        preset: 'orthanc',
        protocol: 'dicomweb',
        qidoPath: '/dicom-web',
        queryModel: 'study-root',
        timeoutSeconds: 8,
        username: '',
        wadoPath: '/dicom-web'
      }
    ]
  },
  roiStatOptions: [
    { key: 'mean', label: 'Mean', enabled: true },
    { key: 'max', label: 'Max', enabled: true },
    { key: 'min', label: 'Min', enabled: true },
    { key: 'area', label: 'Area', enabled: true },
    { key: 'stddev', label: 'StdDev', enabled: true },
    { key: 'width', label: 'Width', enabled: true },
    { key: 'height', label: 'Height', enabled: true }
  ],
  scaleBarPreference: {
    color: '#f8fafc',
    enabled: true
  },
  selectedPseudocolorKey: 'bw',
  selectedWindowPresetId: 'lung',
  viewportCornerInfoPreference: {
    topLeft: ['patientName'],
    topRight: ['patientSummary'],
    bottomLeft: ['windowLevel'],
    bottomRight: ['zoom'],
    typographyPreset: 'comfortable',
    colorMode: 'auto',
    customDarkColor: '#f8fafc',
    customLightColor: '#182334'
  },
  setCrosshairConfigsMock: vi.fn(),
  setDefaultShowCornerInfoMock: vi.fn(),
  setDefaultShowPseudocolorBarMock: vi.fn(),
  setDefaultShowScaleBarMock: vi.fn(),
  setDrawingScopePreferenceMock: vi.fn(),
  setExportPreferenceMock: vi.fn(),
  setGestureSensitivityMock: vi.fn(),
  setLocaleMock: vi.fn(),
  setMeasurementStylePreferenceMock: vi.fn(),
  setMprDefaultToolMock: vi.fn(),
  setMprDefaultViewportMock: vi.fn(),
  setMprShowReferenceThumbnailsMock: vi.fn(),
  setOrientationLockMock: vi.fn(),
  setPacsPreferenceMock: vi.fn(),
  setRoiStatOptionsMock: vi.fn(),
  setScaleBarPreferenceMock: vi.fn(),
  setViewportCornerInfoPreferenceMock: vi.fn(),
  setStackDefaultToolMock: vi.fn(),
  setStackPlaybackFpsMock: vi.fn(),
  setVolumeDefaultToolMock: vi.fn(),
  stackDefaultTool: 'scroll',
  stackPlaybackFps: 5,
  themeId: 'industrial-utility',
  volumeDefaultTool: 'rotate3d'
}))

vi.mock('../../services/typedApi', () => ({
  postApi: postApiMock
}))

vi.mock('../../composables/ui/useUiPreferences', () => ({
  useUiPreferences: () => ({
    crosshairConfigs: computed(() => settingsState.crosshairConfigs),
    dicomTagDisplayMode: computed({
      get: () => settingsState.dicomTagDisplayMode,
      set: (value: string) => {
        settingsState.dicomTagDisplayMode = value
      }
    }),
    exportPreference: computed(() => settingsState.exportPreference),
    drawingScopePreference: computed(() => settingsState.drawingScopePreference),
    getWindowPresetLabel: (preset: { labels: Record<string, string> }) => preset.labels['zh-CN'],
    locale: computed({
      get: () => settingsState.locale,
      set: (value: string) => {
        settingsState.locale = value
      }
    }),
    measurementStylePreference: computed(() => settingsState.measurementStylePreference),
    linkMeasurementLabelToShape: linkLabel,
    measurementDecimalPlaces: decimals,
    pacsPreference: computed(() => settingsState.pacsPreference),
    roiStatOptions: computed(() => settingsState.roiStatOptions),
    scaleBarPreference: computed(() => settingsState.scaleBarPreference),
    viewportCornerInfoPreference: computed(() => settingsState.viewportCornerInfoPreference),
    selectedPseudocolorKey: computed({
      get: () => settingsState.selectedPseudocolorKey,
      set: (value: string) => {
        settingsState.selectedPseudocolorKey = value
      }
    }),
    selectedWindowPresetId: computed({
      get: () => settingsState.selectedWindowPresetId,
      set: (value: string) => {
        settingsState.selectedWindowPresetId = value
      }
    }),
    setCrosshairConfigs: (value: typeof settingsState.crosshairConfigs) => {
      settingsState.crosshairConfigs.splice(0, settingsState.crosshairConfigs.length, ...value)
      settingsState.setCrosshairConfigsMock(value)
    },
    setDrawingScopePreference: (value: typeof settingsState.drawingScopePreference) => {
      Object.assign(settingsState.drawingScopePreference, value)
      settingsState.setDrawingScopePreferenceMock(value)
    },
    setExportPreference: (value: typeof settingsState.exportPreference) => {
      Object.assign(settingsState.exportPreference, value)
      settingsState.setExportPreferenceMock(value)
    },
    setLocale: (value: string, options?: { markInitialSelection?: boolean }) => {
      settingsState.locale = value
      settingsState.setLocaleMock(value, options)
    },
    setMeasurementStylePreference: (value: typeof settingsState.measurementStylePreference) => {
      Object.assign(settingsState.measurementStylePreference, value)
      settingsState.setMeasurementStylePreferenceMock(value)
    },
    setPacsPreference: (value: typeof settingsState.pacsPreference) => {
      Object.assign(settingsState.pacsPreference, value)
      settingsState.setPacsPreferenceMock(value)
    },
    setRoiStatOptions: (value: typeof settingsState.roiStatOptions) => {
      settingsState.roiStatOptions.splice(0, settingsState.roiStatOptions.length, ...value)
      settingsState.setRoiStatOptionsMock(value)
    },
    setScaleBarPreference: (value: typeof settingsState.scaleBarPreference) => {
      Object.assign(settingsState.scaleBarPreference, value)
      settingsState.setScaleBarPreferenceMock(value)
    },
    setViewportCornerInfoPreference: (value: typeof settingsState.viewportCornerInfoPreference) => {
      Object.assign(settingsState.viewportCornerInfoPreference, value)
      settingsState.setViewportCornerInfoPreferenceMock(value)
    },
    themeId: computed({
      get: () => settingsState.themeId,
      set: (value: string) => {
        settingsState.themeId = value
      }
    }),
    windowPresets: computed(() => [
      {
        accent: 'linear-gradient(90deg,#111,#fff)',
        id: 'lung',
        labels: { 'en-US': 'Lung', 'zh-CN': 'Lung CN' },
        source: 'system',
        wl: -600,
        ww: 1500
      },
      {
        accent: 'linear-gradient(90deg,#222,#eee)',
        id: 'soft',
        labels: { 'en-US': 'Soft', 'zh-CN': 'Soft CN' },
        source: 'system',
        wl: 40,
        ww: 400
      },
      ...[700.00049, 699.99951].map(wl => ({
        id: String(wl), source: 'custom', labels: { 'en-US': 'Narrow', 'zh-CN': '窄窗' },
        accent: '#fff', ww: 0.0147, wl
      }))
    ])
  })
}))

vi.mock('./useMobileViewerPreferences', () => ({
  MOBILE_GESTURE_SENSITIVITY_OPTIONS: ['low', 'normal', 'high'],
  MOBILE_ORIENTATION_LOCK_OPTIONS: ['unlocked', 'portrait', 'landscape'],
  MOBILE_STACK_PLAYBACK_FPS_OPTIONS: [1, 2, 5, 10, 15, 30],
  useMobileViewerPreferences: () => ({
    defaultShowCornerInfo: computed(() => settingsState.defaultShowCornerInfo),
    defaultShowPseudocolorBar: computed(() => settingsState.defaultShowPseudocolorBar),
    defaultShowScaleBar: computed(() => settingsState.defaultShowScaleBar),
    gestureSensitivity: computed(() => settingsState.gestureSensitivity),
    mprDefaultTool: computed(() => settingsState.mprDefaultTool),
    mprDefaultViewport: computed(() => settingsState.mprDefaultViewport),
    mprShowReferenceThumbnails: computed(() => settingsState.mprShowReferenceThumbnails),
    orientationLock: computed(() => settingsState.orientationLock),
    stackDefaultTool: computed(() => settingsState.stackDefaultTool),
    stackPlaybackFps: computed(() => settingsState.stackPlaybackFps),
    volumeDefaultTool: computed(() => settingsState.volumeDefaultTool),
    setDefaultShowCornerInfo: (value: boolean) => {
      settingsState.defaultShowCornerInfo = value
      settingsState.setDefaultShowCornerInfoMock(value)
    },
    setDefaultShowPseudocolorBar: (value: boolean) => {
      settingsState.defaultShowPseudocolorBar = value
      settingsState.setDefaultShowPseudocolorBarMock(value)
    },
    setDefaultShowScaleBar: (value: boolean) => {
      settingsState.defaultShowScaleBar = value
      settingsState.setDefaultShowScaleBarMock(value)
    },
    setGestureSensitivity: (value: string) => {
      settingsState.gestureSensitivity = value
      settingsState.setGestureSensitivityMock(value)
    },
    setMprDefaultTool: (value: string) => {
      settingsState.mprDefaultTool = value
      settingsState.setMprDefaultToolMock(value)
    },
    setMprDefaultViewport: (value: string) => {
      settingsState.mprDefaultViewport = value
      settingsState.setMprDefaultViewportMock(value)
    },
    setMprShowReferenceThumbnails: (value: boolean) => {
      settingsState.mprShowReferenceThumbnails = value
      settingsState.setMprShowReferenceThumbnailsMock(value)
    },
    setOrientationLock: (value: string) => {
      settingsState.orientationLock = value
      settingsState.setOrientationLockMock(value)
    },
    setStackDefaultTool: (value: string) => {
      settingsState.stackDefaultTool = value
      settingsState.setStackDefaultToolMock(value)
    },
    setStackPlaybackFps: (value: number) => {
      settingsState.stackPlaybackFps = value
      settingsState.setStackPlaybackFpsMock(value)
    },
    setVolumeDefaultTool: (value: string) => {
      settingsState.volumeDefaultTool = value
      settingsState.setVolumeDefaultToolMock(value)
    }
  })
}))

function mountSettings() {
  return mount(MobileSettingsOverlay, {
    props: { isOpen: true },
    global: {
      stubs: {
        AppIcon: { props: ['name'], template: '<span class="app-icon-stub">{{ name }}</span>' },
        Teleport: true
      }
    }
  })
}

beforeEach(() => {
  linkLabel.value = false
  decimals.value = 'auto'
  settingsState.crosshairConfigs = [
    { key: 'mpr-ax', label: 'AX', color: '#ef4444', thickness: 2 },
    { key: 'mpr-cor', label: 'COR', color: '#22c55e', thickness: 2 },
    { key: 'mpr-sag', label: 'SAG', color: '#3b82f6', thickness: 2 }
  ]
  settingsState.defaultShowCornerInfo = true
  settingsState.defaultShowPseudocolorBar = true
  settingsState.defaultShowScaleBar = true
  settingsState.dicomTagDisplayMode = 'tree'
  settingsState.drawingScopePreference = {
    measurement: 'image',
    annotation: 'image',
    qaWater: 'image',
    mtf: 'image'
  }
  settingsState.exportPreference = {
    desktopDirectory: null,
    includeDicomAnnotations: true,
    includeDicomMeasurements: true,
    includePngAnnotations: true,
    includePngCornerInfo: true,
    includePngMeasurements: true,
    locationMode: 'default',
    useDefaultFileName: true,
    webDirectoryName: null
  }
  settingsState.gestureSensitivity = 'normal'
  settingsState.locale = 'zh-CN'
  settingsState.measurementStylePreference = {
    completedColor: '#55e7ff',
    completedLineStyle: 'solid',
    annotationColor: '#ffd166',
    annotationSize: 'md',
    editingColor: '#ffb84d',
    editingLineStyle: 'dash',
    lineWidth: 2.5
  }
  settingsState.mprDefaultTool = 'crosshair'
  settingsState.mprDefaultViewport = 'mpr-ax'
  settingsState.mprShowReferenceThumbnails = true
  settingsState.orientationLock = 'unlocked'
  settingsState.pacsPreference = reactive({
    activeProfileId: 'orthanc-local',
    enabled: false,
    localSourceEnabled: true,
    profiles: [
      {
        authType: 'none',
        baseUrl: 'http://127.0.0.1:8042',
        bearerToken: '',
        calledAeTitle: 'ORTHANC',
        clientAeTitle: 'DICOMVISION',
        enabled: true,
        host: '127.0.0.1',
        id: 'orthanc-local',
        name: 'Orthanc Local',
        password: '',
        port: 4242,
        preset: 'orthanc',
        protocol: 'dicomweb',
        qidoPath: '/dicom-web',
        queryModel: 'study-root',
        timeoutSeconds: 8,
        username: '',
        wadoPath: '/dicom-web'
      }
    ]
  })
  settingsState.roiStatOptions = [
    { key: 'mean', label: 'Mean', enabled: true },
    { key: 'max', label: 'Max', enabled: true },
    { key: 'min', label: 'Min', enabled: true },
    { key: 'area', label: 'Area', enabled: true },
    { key: 'stddev', label: 'StdDev', enabled: true },
    { key: 'width', label: 'Width', enabled: true },
    { key: 'height', label: 'Height', enabled: true },
    { key: 'perimeter', label: 'Perimeter', enabled: true }
  ]
  settingsState.scaleBarPreference = { color: '#f8fafc', enabled: true }
  settingsState.selectedPseudocolorKey = 'bw'
  settingsState.selectedWindowPresetId = 'lung'
  settingsState.viewportCornerInfoPreference = {
    topLeft: ['patientName'],
    topRight: ['patientSummary'],
    bottomLeft: ['windowLevel'],
    bottomRight: ['zoom'],
    typographyPreset: 'comfortable',
    colorMode: 'auto',
    customDarkColor: '#f8fafc',
    customLightColor: '#182334'
  }
  settingsState.stackDefaultTool = 'scroll'
  settingsState.stackPlaybackFps = 5
  settingsState.themeId = 'industrial-utility'
  settingsState.volumeDefaultTool = 'rotate3d'
  settingsState.setCrosshairConfigsMock.mockClear()
  settingsState.setDefaultShowCornerInfoMock.mockClear()
  settingsState.setDefaultShowPseudocolorBarMock.mockClear()
  settingsState.setDefaultShowScaleBarMock.mockClear()
  settingsState.setDrawingScopePreferenceMock.mockClear()
  settingsState.setExportPreferenceMock.mockClear()
  settingsState.setGestureSensitivityMock.mockClear()
  settingsState.setLocaleMock.mockClear()
  settingsState.setMeasurementStylePreferenceMock.mockClear()
  settingsState.setMprDefaultToolMock.mockClear()
  settingsState.setMprDefaultViewportMock.mockClear()
  settingsState.setMprShowReferenceThumbnailsMock.mockClear()
  settingsState.setOrientationLockMock.mockClear()
  settingsState.setPacsPreferenceMock.mockClear()
  settingsState.setRoiStatOptionsMock.mockClear()
  settingsState.setScaleBarPreferenceMock.mockClear()
  settingsState.setViewportCornerInfoPreferenceMock.mockClear()
  settingsState.setStackDefaultToolMock.mockClear()
  settingsState.setStackPlaybackFpsMock.mockClear()
  settingsState.setVolumeDefaultToolMock.mockClear()
  postApiMock.mockReset()
})

describe('MobileSettingsOverlay', () => {
  it.each([false, true])('offers a labeled perimeter toggle in measurement settings (zh=%s)', async zh => {
    settingsState.locale = zh ? 'zh-CN' : 'en-US'
    const wrapper = mountSettings()
    try {
      await wrapper.get('[data-testid="mobile-settings-nav-measurements"]').trigger('click')
      const button = wrapper.get('[data-testid="mobile-settings-roi-stat"][data-stat-key="perimeter"]')
      expect(button.text()).toBe(zh ? '周长（自由手绘 ROI）' : 'Perimeter (freeform ROI)')
      expect(button.attributes('aria-pressed')).toBe('true')
      await button.trigger('click')
      expect(settingsState.roiStatOptions.find(item => item.key === 'perimeter')?.enabled).toBe(false)
    } finally { wrapper.unmount() }
  })
  it.each([false, true])('selects numeric measurement precision without changing it on overlay reset (zh=%s)', async zh => {
    settingsState.locale = zh ? 'zh-CN' : 'en-US'
    const wrapper = mountSettings()
    try {
      const measurements = () => wrapper.get('[data-testid="mobile-settings-nav-measurements"]').trigger('click')
      const select = () => wrapper.get<HTMLSelectElement>('select[data-testid="mobile-settings-measurement-decimals"]')
      await measurements()
      expect(select().element.labels?.[0]?.textContent).toContain(zh ? '数值测量和质控结果的小数位数' : 'Decimal places for numeric measurements and QA results')
      expect(Array.from(select().element.options, option => option.value)).toEqual(['auto', '0', '1', '2', '3'])
      expect(select().element.options[0].text).toBe(zh ? '自动' : 'Auto')
      await select().setValue('0')
      expect(decimals.value).toBe(0)
      await wrapper.get('[data-testid="mobile-settings-back"]').trigger('click')
      await wrapper.get('[data-testid="mobile-settings-nav-overlays"]').trigger('click')
      await wrapper.get('[data-testid="mobile-settings-overlay-reset"]').trigger('click')
      await wrapper.get('[data-testid="mobile-settings-back"]').trigger('click')
      await measurements()
      expect(select().element.value).toBe('0')
      await select().setValue('auto')
      expect(decimals.value).toBe('auto')
    } finally { wrapper.unmount() }
  })

  it.each(['zh-CN', 'en-US'])('keeps near-identical preset levels distinguishable in %s', async locale => {
    settingsState.locale = locale
    const wrapper = mountSettings()
    await wrapper.get('[data-testid="mobile-settings-nav-window-color"]').trigger('click')
    const labels = wrapper.findAll('[data-testid="mobile-settings-window"] small').map(row => row.text())
    expect(labels).toEqual(['WW 1500 / WL -600', 'WW 400 / WL 40', 'WW 0.0147 / WL 700.00049', 'WW 0.0147 / WL 699.99951'])
    wrapper.unmount()
  })

  it('exposes the existing session connection controls from AI settings', async () => {
    const wrapper = mountSettings()
    await wrapper.get('[data-testid="mobile-settings-nav-ai"]').trigger('click')
    expect(wrapper.get('input[type="password"]').attributes('autocomplete')).toBe('off')
    expect(wrapper.get('[data-testid="ai-connect"]').attributes('disabled')).toBeDefined()
    await wrapper.get('input[type="password"]').setValue('session-access')
    expect(wrapper.get('[data-testid="ai-connect"]').attributes('disabled')).toBeUndefined()
    wrapper.unmount()
  })

  it('supports session-only PACS credentials for new and existing accounts and keeps errors private', async () => {
    const wrapper = mountSettings()
    try {
      await wrapper.get('[data-testid="mobile-settings-nav-pacs"]').trigger('click')
      await wrapper.get('[data-testid="mobile-settings-pacs-profile-edit"]').trigger('click')
      const form = () => wrapper.get('[data-testid="mobile-settings-pacs-edit-form"]')
      await form().get('select[data-testid="mobile-pacs-auth"]').setValue('bearer')
      expect(settingsState.pacsPreference.profiles[0].authType).toBe('bearer')
      const token = form().get('input[type="password"]')
      expect(token.attributes('autocomplete')).toBe('off')
      await token.setValue('example-token')
      postApiMock.mockRejectedValueOnce(new Error('example-token'))
      await wrapper.get('[data-testid="mobile-settings-pacs-profile-test"]').trigger('click')
      await flushPromises()
      expect(postApiMock.mock.calls[0][1].profile).toMatchObject({ bearerToken: 'example-token', password: null, username: null })
      expect(wrapper.text()).not.toContain('example-token')
      await form().get('[data-testid="mobile-settings-pacs-profile-base-url"]').setValue('https://new.example')
      expect((form().get('input[type="password"]').element as HTMLInputElement).value).toBe('')
      await wrapper.get('[data-testid="mobile-settings-pacs-add"]').trigger('click')
      const draft = () => wrapper.get('[data-testid="mobile-settings-pacs-draft"]')
      await draft().get('select[data-testid="mobile-pacs-auth"]').setValue('bearer')
      expect(draft().get('input[type="password"]').attributes('autocomplete')).toBe('off')
      await draft().get('input[type="password"]').setValue('new-token')
      await draft().get('select[data-testid="mobile-pacs-auth"]').setValue('basic')
      expect((draft().get('input[type="password"]').element as HTMLInputElement).value).toBe('')
      await draft().get('[data-testid="mobile-settings-pacs-draft-test"]').trigger('click')
      await flushPromises()
      expect(postApiMock).toHaveBeenCalledTimes(1)
    } finally { wrapper.unmount() }
  })

  it('updates mobile settings and selected web viewer preferences', async () => {
    const wrapper = mountSettings()

    expect(wrapper.findAll('[data-testid^="mobile-settings-nav-"]')).toHaveLength(11)
    expect(wrapper.find('.mobile-settings__eyebrow').exists()).toBe(false)
    expect(wrapper.text()).not.toContain('Mobile')
    expect(wrapper.text()).not.toContain('移动端')
    expect(wrapper.get('[data-testid="mobile-settings-close"]').attributes('aria-label')).toBe('关闭设置')

    await wrapper.get('[data-testid="mobile-settings-nav-interface"]').trigger('click')
    expect(wrapper.findAll('.mobile-settings__theme-card')).toHaveLength(3)
    expect(wrapper.findAll('.mobile-settings__theme-preview-accent')).toHaveLength(3)
    expect(wrapper.get('[data-testid="mobile-settings-back"]').attributes('aria-label')).toBe('返回设置')
    expect(wrapper.findAll('[data-testid="mobile-settings-theme"]').map((button) => button.attributes('aria-pressed'))).toEqual(['true', 'false', 'false'])
    await wrapper.findAll('[data-testid="mobile-settings-locale"] button')[1].trigger('click')
    await wrapper.findAll('[data-testid="mobile-settings-theme"]')[2].trigger('click')
    expect(wrapper.find('[data-testid="mobile-settings-3d-transport"]').exists()).toBe(false)

    await wrapper.get('[data-testid="mobile-settings-back"]').trigger('click')
    await wrapper.get('[data-testid="mobile-settings-nav-window-color"]').trigger('click')
    expect(wrapper.find('.mobile-settings__list--window').exists()).toBe(true)
    await wrapper.findAll('[data-testid="mobile-settings-window"]')[1].trigger('click')
    await wrapper.findAll('[data-testid="mobile-settings-pseudocolor"]')[0].trigger('click')

    await wrapper.get('[data-testid="mobile-settings-back"]').trigger('click')
    await wrapper.get('[data-testid="mobile-settings-nav-reading"]').trigger('click')
    expect(wrapper.text()).toContain('2D 默认工具')
    await wrapper.findAll('[data-testid="mobile-settings-stack-tool"]')[1].trigger('click')
    await wrapper.findAll('[data-testid="mobile-settings-mpr-tool"]')[3].trigger('click')
    await wrapper.findAll('[data-testid="mobile-settings-volume-tool"]')[2].trigger('click')

    await wrapper.get('[data-testid="mobile-settings-back"]').trigger('click')
    await wrapper.get('[data-testid="mobile-settings-nav-mpr"]').trigger('click')
    await wrapper.findAll('[data-testid="mobile-settings-mpr-plane"]')[2].trigger('click')
    await wrapper.get('[data-testid="mobile-settings-mpr-references"]').trigger('click')

    await wrapper.get('[data-testid="mobile-settings-back"]').trigger('click')
    await wrapper.get('[data-testid="mobile-settings-nav-display"]').trigger('click')
    await wrapper.get('[data-testid="mobile-settings-corner-info"]').trigger('click')
    await wrapper.get('[data-testid="mobile-settings-scale-bar"]').trigger('click')
    await wrapper.get('[data-testid="mobile-settings-pseudocolor-bar"]').trigger('click')
    expect(wrapper.find('[data-testid="mobile-settings-image-format-png"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="mobile-settings-image-format-webp"]').exists()).toBe(false)

    await wrapper.get('[data-testid="mobile-settings-back"]').trigger('click')
    await wrapper.get('[data-testid="mobile-settings-nav-overlays"]').trigger('click')
    await wrapper.get('[data-testid="mobile-settings-overlay-reset"]').trigger('click')
    await wrapper.get('[data-testid="mobile-settings-overlay-scale-enabled"]').trigger('click')
    await wrapper.findAll('[data-testid="mobile-settings-scale-color"]')[2].trigger('click')
    await wrapper.get('[data-testid="mobile-settings-corner-typography-slider"]').setValue('1')
    await wrapper.findAll('[data-testid="mobile-settings-corner-color-mode"] button')[1].trigger('click')
    wrapper.vm.$forceUpdate()
    await nextTick()
    await wrapper.findAll('[data-testid="mobile-settings-corner-dark-color"]')[2].trigger('click')
    await wrapper.findAll('[data-testid="mobile-settings-corner-light-color"]')[3].trigger('click')
    await wrapper.findAll('[data-testid="mobile-settings-crosshair-color"]')[1].trigger('click')
    await wrapper.get('[data-testid="mobile-settings-crosshair-thickness"]').setValue('3')

    await wrapper.get('[data-testid="mobile-settings-back"]').trigger('click')
    await wrapper.get('[data-testid="mobile-settings-nav-measurements"]').trigger('click')
    const linkSwitch = wrapper.get('[data-testid="mobile-settings-link-measurement-label"]')
    expect(linkSwitch.attributes('aria-checked')).toBe('false')
    await linkSwitch.trigger('click')
    expect(linkLabel.value).toBe(true)
    expect(wrapper.get('[data-testid="mobile-settings-link-measurement-label"]').attributes('aria-checked')).toBe('true')
    await wrapper.findAll('[data-testid="mobile-settings-measure-editing-color"]')[1].trigger('click')
    await wrapper.findAll('[data-testid="mobile-settings-measure-completed-color"]')[4].trigger('click')
    await wrapper.get('[data-testid="mobile-settings-measure-line-width"]').setValue('4')
    await wrapper.findAll('[data-testid="mobile-settings-measure-editing-line"]')[0].trigger('click')
    await wrapper.findAll('[data-testid="mobile-settings-measure-completed-line"]')[1].trigger('click')
    expect(wrapper.findAll('[data-testid="mobile-settings-drawing-scope-series"]')).toHaveLength(3)
    await wrapper.findAll('[data-testid="mobile-settings-drawing-scope-series"]')[1].trigger('click')
    await wrapper.findAll('[data-testid="mobile-settings-roi-stat"]')[0].trigger('click')

    await wrapper.get('[data-testid="mobile-settings-back"]').trigger('click')
    await wrapper.get('[data-testid="mobile-settings-nav-dicom-export"]').trigger('click')
    expect(wrapper.find('[data-testid="mobile-settings-dicom-tag-mode"]').exists()).toBe(false)
    await wrapper.get('[data-testid="mobile-settings-export-default-name"]').trigger('click')
    await wrapper.get('[data-testid="mobile-settings-export-png-measurements"]').trigger('click')
    await wrapper.get('[data-testid="mobile-settings-export-dicom-annotations"]').trigger('click')

    await wrapper.get('[data-testid="mobile-settings-back"]').trigger('click')
    await wrapper.get('[data-testid="mobile-settings-nav-pacs"]').trigger('click')
    expect(wrapper.text()).toContain('PACS 数据源')
    expect(wrapper.find('[data-testid="mobile-settings-pacs-local-enabled"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="mobile-settings-pacs-enabled"]').exists()).toBe(false)
    postApiMock.mockResolvedValueOnce({ ok: true, message: 'OK' })
    await wrapper.get('[data-testid="mobile-settings-pacs-profile-test"]').trigger('click')
    await flushPromises()
    await wrapper.get('[data-testid="mobile-settings-pacs-profile-edit"]').trigger('click')
    await wrapper.get('[data-testid="mobile-settings-pacs-profile-name"]').setValue('Mobile PACS')
    await wrapper.get('[data-testid="mobile-settings-pacs-add"]').trigger('click')
    await wrapper.get('[data-testid="mobile-settings-pacs-draft-name"]').setValue('Backup PACS')
    await wrapper.get('[data-testid="mobile-settings-pacs-draft-save"]').trigger('click')

    await wrapper.get('[data-testid="mobile-settings-back"]').trigger('click')
    await wrapper.get('[data-testid="mobile-settings-nav-playback"]').trigger('click')
    expect(wrapper.find('[data-testid="mobile-settings-playback-fps"]').exists()).toBe(false)
    expect(wrapper.text()).toContain('orientation-unlocked')
    expect(wrapper.text()).toContain('orientation-landscape')
    expect(wrapper.text()).toContain('orientation-portrait')
    await wrapper.get('[data-testid="mobile-settings-gesture-sensitivity"]').setValue('2')
    await wrapper.findAll('[data-testid="mobile-settings-orientation-lock"]')[2].trigger('click')

    expect(settingsState.setLocaleMock).toHaveBeenCalledWith('en-US', { markInitialSelection: true })
    expect(settingsState.locale).toBe('en-US')
    expect(settingsState.themeId).toBe('clinical-light')
    expect(settingsState.selectedWindowPresetId).toBe('soft')
    expect(settingsState.selectedPseudocolorKey).toBe('blackbody')
    expect(settingsState.setStackDefaultToolMock).toHaveBeenCalledWith('window')
    expect(settingsState.setMprDefaultToolMock).toHaveBeenCalledWith('pan')
    expect(settingsState.setVolumeDefaultToolMock).toHaveBeenCalledWith('pan')
    expect(settingsState.setMprDefaultViewportMock).toHaveBeenCalledWith('mpr-sag')
    expect(settingsState.setMprShowReferenceThumbnailsMock).toHaveBeenCalledWith(false)
    expect(settingsState.setDefaultShowCornerInfoMock).toHaveBeenCalledWith(false)
    expect(settingsState.setDefaultShowPseudocolorBarMock).toHaveBeenCalledWith(false)
    expect(settingsState.setDefaultShowScaleBarMock).toHaveBeenCalledWith(false)
    expect(settingsState.scaleBarPreference).toEqual({ color: '#3b82f6', enabled: false })
    expect(settingsState.viewportCornerInfoPreference).toMatchObject({
      typographyPreset: 'standard',
      colorMode: 'custom',
      customDarkColor: '#22d3ee',
      customLightColor: '#facc15'
    })
    expect(settingsState.crosshairConfigs[0]).toEqual({ key: 'mpr-ax', label: 'AX', color: '#22c55e', thickness: 3 })
    expect(settingsState.measurementStylePreference).toEqual({
      completedColor: '#ef4444',
      completedLineStyle: 'dash',
      annotationColor: '#ffd166',
      annotationSize: 'md',
      editingColor: '#55e7ff',
      editingLineStyle: 'solid',
      lineWidth: 4
    })
    expect(settingsState.drawingScopePreference).toEqual({
      measurement: 'image',
      annotation: 'series',
      qaWater: 'image',
      mtf: 'image'
    })
    expect(settingsState.setDrawingScopePreferenceMock).toHaveBeenCalledWith({
      measurement: 'image',
      annotation: 'series',
      qaWater: 'image',
      mtf: 'image'
    })
    expect(settingsState.roiStatOptions[0]).toEqual({ key: 'mean', label: 'Mean', enabled: false })
    expect(settingsState.dicomTagDisplayMode).toBe('tree')
    expect(settingsState.exportPreference).toEqual({
      desktopDirectory: null,
      includeDicomAnnotations: false,
      includeDicomMeasurements: true,
      includePngAnnotations: true,
      includePngCornerInfo: true,
      includePngMeasurements: false,
      locationMode: 'default',
      useDefaultFileName: false,
      webDirectoryName: null
    })
    expect(settingsState.setScaleBarPreferenceMock).toHaveBeenCalled()
    expect(settingsState.setCrosshairConfigsMock).toHaveBeenCalled()
    expect(settingsState.setMeasurementStylePreferenceMock).toHaveBeenCalled()
    expect(settingsState.setRoiStatOptionsMock).toHaveBeenCalled()
    expect(settingsState.setExportPreferenceMock).toHaveBeenCalled()
    expect(settingsState.setPacsPreferenceMock).toHaveBeenCalled()
    expect(postApiMock).toHaveBeenCalledWith('TestDicomwebConnectionApiV1PacsDicomwebTestPost', expect.any(Object))
    expect(settingsState.pacsPreference.enabled).toBe(false)
    expect(settingsState.pacsPreference.localSourceEnabled).toBe(true)
    expect(settingsState.pacsPreference.profiles).toHaveLength(2)
    expect(settingsState.pacsPreference.profiles[0].name).toBe('Mobile PACS')
    expect(settingsState.setGestureSensitivityMock).toHaveBeenCalledWith('high')
    expect(settingsState.setOrientationLockMock).toHaveBeenCalledWith('landscape')
    expect(wrapper.emitted('orientationLockRequest')).toEqual([['landscape']])
  })
})
