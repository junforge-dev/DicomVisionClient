import { beforeEach, describe, expect, it, vi } from 'vitest'

const STORAGE_KEY = 'dicomvision-ui-preferences'

function installLocalStorageMock(): void {
  if (window.localStorage) {
    return
  }

  const store = new Map<string, string>()
  Object.defineProperty(window, 'localStorage', {
    configurable: true,
    value: {
      clear: () => store.clear(),
      getItem: (key: string) => store.get(key) ?? null,
      key: (index: number) => [...store.keys()][index] ?? null,
      get length() {
        return store.size
      },
      removeItem: (key: string) => store.delete(key),
      setItem: (key: string, value: string) => store.set(key, String(value))
    }
  })
}

async function flushPreferences(): Promise<void> {
  await Promise.resolve()
  await new Promise((resolve) => window.setTimeout(resolve, 0))
}

async function loadPreferences(storedValue?: unknown) {
  vi.resetModules()
  installLocalStorageMock()
  window.localStorage.clear()
  delete (window as Window & { viewerApi?: unknown }).viewerApi
  document.documentElement.removeAttribute('data-theme')
  document.documentElement.style.colorScheme = ''

  if (storedValue) {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(storedValue))
  }

  const module = await import('./useUiPreferences')
  await flushPreferences()
  return module.useUiPreferences()
}

describe('useUiPreferences', () => {
  it('keeps invalid legacy windows removable without selecting them or fabricating defaults', async () => {
    const prefs = await loadPreferences({
      selectedWindowPresetId: 'negative',
      customWindowPresets: [
        { id: 'negative', ww: -10, wl: -2.5, labels: { 'en-US': 'Original' } },
        { id: 'blank', ww: 450, wl: ' ' },
        { id: 'junk', ww: '20mm', wl: -10 },
        { id: 'decimal', ww: '1.25e-1', wl: '-2.5' }
      ]
    })
    expect(prefs.selectedWindowPresetId.value).not.toBe('negative')
    expect(prefs.customWindowPresets.value).toMatchObject([
      { id: 'negative', ww: -10, wl: -2.5, labels: { 'en-US': 'Original' } },
      { id: 'blank', ww: 450, wl: null },
      { id: 'junk', ww: null, wl: -10 },
      { id: 'decimal', ww: 0.125, wl: -2.5 }
    ])
    prefs.selectedWindowPresetId.value = 'decimal'
    prefs.setLocale('en-US')
    await flushPreferences()
    const restored = await loadPreferences(JSON.parse(localStorage.getItem(STORAGE_KEY)!))
    expect(restored.selectedWindowPresetId.value).toBe('decimal')
    expect(restored.customWindowPresets.value[1].wl).toBeNull()
    restored.removeCustomWindowPreset('negative')
    expect(restored.customWindowPresets.value.map(p => p.id)).toEqual(['blank', 'junk', 'decimal'])
  })

  it('never saves or selects an invalid new window', async () => {
    const prefs = await loadPreferences()
    const add = (ww: number, wl: number) => prefs.addCustomWindowPreset({ ww, wl, zhName: '', enName: '' })
    const id = add(0.125, -2.5)
    for (const [ww, wl] of [[0, 50], [-1, 40], [NaN, 40], [1, Infinity], [Infinity, 0]]) {
      expect(add(ww, wl)).toBe('')
    }
    expect(prefs.selectedWindowPresetId.value).toBe(id)
    await flushPreferences()
    expect(JSON.parse(localStorage.getItem(STORAGE_KEY)!)).toMatchObject({
      customWindowPresets: [{ id, ww: 0.125, wl: -2.5 }]
    })
  })

  it('enables reveal-after-save only for a literal true and round-trips both choices', async () => {
    for (const value of [undefined, null, false, 'true', 1, {}]) {
      const prefs = await loadPreferences({ exportPreference: { revealPngAfterSave: value } })
      expect(prefs.exportPreference.value.revealPngAfterSave).toBe(false)
    }
    let prefs = await loadPreferences({ exportPreference: { includePngScale: false } })
    for (const enabled of [true, false]) {
      prefs.setExportPreference({ ...prefs.exportPreference.value, revealPngAfterSave: enabled })
      await flushPreferences()
      const stored = JSON.parse(window.localStorage.getItem(STORAGE_KEY)!)
      expect(stored.exportPreference.revealPngAfterSave).toBe(enabled)
      prefs = await loadPreferences(stored)
      expect(prefs.exportPreference.value).toMatchObject({ revealPngAfterSave: enabled, includePngScale: false })
    }
  })
  it('defaults both PNG guide layers on and persists each independently of live ruler visibility', async () => {
    let prefs = await loadPreferences({ exportPreference: { includePngCornerInfo: false, includePngScale: 'false' } })
    expect(prefs.exportPreference.value).toMatchObject({ includePngDirections: true, includePngScale: true, includePngCornerInfo: false })
    const liveScale = prefs.scaleBarPreference.value.enabled
    for (const [includePngDirections, includePngScale] of [[true, false], [false, true]]) {
      prefs.setExportPreference({ ...prefs.exportPreference.value, includePngDirections, includePngScale })
      await flushPreferences()
      prefs = await loadPreferences(JSON.parse(localStorage.getItem(STORAGE_KEY)!))
      expect(prefs.exportPreference.value).toMatchObject({includePngDirections, includePngScale, includePngCornerInfo:false})
      expect(prefs.scaleBarPreference.value.enabled).toBe(liveScale)
    }
  })
  it('keeps native PNG size for old or invalid preferences and remembers the last custom long edge', async () => {
    for (const invalid of [undefined, '700', 511, 8193, 870.5, null]) {
      const prefs = await loadPreferences({ exportPreference: {
        pngSizePreset: invalid === undefined ? undefined : 'custom', pngCustomLongEdge: invalid, useDefaultFileName: false
      } })
      expect(prefs.exportPreference.value).toMatchObject({
        pngSizePreset: 'current', pngCustomLongEdge: 2048, useDefaultFileName: false
      })
    }
    let prefs = await loadPreferences({ exportPreference: { pngSizePreset: 'custom', pngCustomLongEdge: 731 } })
    expect(prefs.exportPreference.value.pngSizePreset).toBe('custom')
    prefs.setExportPreference({ ...prefs.exportPreference.value, pngSizePreset: 'hd' })
    await flushPreferences()
    prefs = await loadPreferences(JSON.parse(window.localStorage.getItem(STORAGE_KEY)!))
    expect(prefs.exportPreference.value).toMatchObject({ pngSizePreset: 'hd', pngCustomLongEdge: 731 })
  })
  it('adds freeform perimeter to legacy ROI settings without changing existing toggles', async () => {
    const old = ['mean','max','min','area','stddev','width','height'].map((key, i) => ({ key, enabled: i % 3 === 1 }))
    let prefs = await loadPreferences({ version: 29, roiStatOptions: old })
    const flags = () => Object.fromEntries(prefs.roiStatOptions.value.map(item => [item.key, item.enabled]))
    const expected = Object.fromEntries(old.map(item => [item.key, item.enabled]))
    expect(flags()).toEqual({ ...expected, perimeter: true })
    prefs.setRoiStatOptions(prefs.roiStatOptions.value.map(item => item.key === 'perimeter' ? { ...item, enabled: false } : item))
    await flushPreferences()
    prefs = await loadPreferences(JSON.parse(window.localStorage.getItem(STORAGE_KEY)!))
    expect(flags()).toEqual({ ...expected, perimeter: false })
  })
  beforeEach(() => {
    vi.restoreAllMocks()
    installLocalStorageMock()
    window.localStorage.clear()
  })

  it('restores the MTF frequency unit without treating pixel units as a physical preference',async()=>{
    const prefs=await loadPreferences({version:11,mtfFrequencyUnit:'lp/pixel'})
    expect(prefs.mtfFrequencyUnit.value).toBe('lp/mm')
    prefs.setMtfFrequencyUnit('lp/cm')
    await flushPreferences()
    const saved=JSON.parse(window.localStorage.getItem(STORAGE_KEY)!)
    expect((await loadPreferences(saved)).mtfFrequencyUnit.value).toBe('lp/cm')
  })

  it('keeps label linking off unless storage contains the boolean true', async () => {
    for (const stored of [undefined, { version: 29 }, ...[false, 'true', 1, null, {}].map(value => ({
      linkMeasurementLabelToShape: value
    }))]) {
      const prefs = await loadPreferences(stored)
      expect(prefs.linkMeasurementLabelToShape.value).toBe(false)
    }
  })

  it('persists and rehydrates both states of the label-linking preference', async () => {
    let prefs = await loadPreferences()
    for (const enabled of [true, false]) {
      prefs.linkMeasurementLabelToShape.value = enabled
      await flushPreferences()
      const stored = JSON.parse(window.localStorage.getItem(STORAGE_KEY)!)
      expect(stored.linkMeasurementLabelToShape).toBe(enabled)
      prefs = await loadPreferences(stored)
      expect(prefs.linkMeasurementLabelToShape.value).toBe(enabled)
    }
  })

  it('preserves automatic measurement precision for old preferences and invalid stored values', async () => {
    expect((await loadPreferences({ version: 29 })).measurementDecimalPlaces.value).toBe('auto')
    for (const invalid of [true, false, '0', '2', '3', 1.5, -1, 4, null]) {
      expect((await loadPreferences({ measurementDecimalPlaces: invalid })).measurementDecimalPlaces.value).toBe('auto')
    }
  })

  it('round trips only auto and numeric 0 to 3 through the shared writable preference', async () => {
    let prefs = await loadPreferences()
    expect(prefs.measurementDecimalPlaces.value).toBe('auto')
    for (const places of [0, 1, 2, 3, 'auto'] as const) {
      prefs.measurementDecimalPlaces.value = places
      await flushPreferences()
      const saved = JSON.parse(window.localStorage.getItem(STORAGE_KEY)!)
      expect(saved.measurementDecimalPlaces).toBe(places)
      prefs = await loadPreferences(saved)
      expect(prefs.measurementDecimalPlaces.value).toBe(places)
    }
    for (const invalid of ['1', true, 9, 0.5]) {
      prefs.measurementDecimalPlaces.value = 2
      Reflect.set(prefs.measurementDecimalPlaces, 'value', invalid)
      expect(prefs.measurementDecimalPlaces.value).toBe('auto')
    }
  })

  it('hydrates persisted layout, tag, de-identify, and hanging protocol settings', async () => {
    const preferences = await loadPreferences({
      version: 11,
      locale: 'en-US',
      themeId: 'clinical-light',
      viewerToolbarPlacement: 'top',
      viewerImageFormatPreference: 'webp',
      selectedPseudocolorKey: 'rainbow',
      mprDefaultLayoutKey: 'quad',
      dicomTagDisplayMode: 'flat',
      dicomDeidentifyPreference: {
        selectedFieldKeys: ['patientIdentity', 'privateTags', 'not-a-field'],
        replacementPrefix: '  hospital-demo-prefix-that-is-longer-than-limit  '
      },
      hangingProtocolRules: [
        {
          id: 'rule-1',
          name: '  Chest CT  ',
          enabled: true,
          modality: '*',
          seriesDescriptionKeyword: ' lung ',
          rows: 99,
          columns: 0
        }
      ],
      pacsPreference: {
        localSourceEnabled: false,
        enabled: true,
        activeProfileId: 'pacs-1',
        profiles: [
          {
            id: 'pacs-1',
            name: ' Hospital PACS ',
            enabled: true,
            preset: 'orthanc',
            baseUrl: 'http://localhost:8042/',
            qidoPath: 'dicom-web',
            wadoPath: '/dicom-web',
            authType: 'basic',
            username: 'user',
            password: 'secret',
            bearerToken: '',
            timeoutSeconds: 90
          }
        ]
      }
    })

    expect(preferences.locale.value).toBe('en-US')
    expect(preferences.hasSelectedInitialLocale.value).toBe(true)
    expect(preferences.themeId.value).toBe('clinical-light')
    expect(document.documentElement.dataset.theme).toBe('clinical-light')
    expect(document.documentElement.style.colorScheme).toBe('light')
    expect(preferences).not.toHaveProperty('viewerToolbarPlacement')
    expect(preferences.viewportAutoFitEnabled.value).toBe(true)
    expect(preferences.montageColumnCount.value).toBe(4)
    expect(preferences.selectedPseudocolorKey.value).toBe('rainbow')
    expect(preferences.defaultCtPseudocolorKey.value).toBe('rainbow')
    expect(preferences.defaultPetPseudocolorKey.value).toBe('hotiron')
    expect(preferences.mprDefaultLayoutKey.value).toBe('quad')
    expect(preferences.dicomTagDisplayMode.value).toBe('flat')
    expect(preferences.dicomDeidentifyPreference.value.selectedFieldKeys).toEqual(['patientIdentity', 'privateTags'])
    expect(preferences.dicomDeidentifyPreference.value.replacementPrefix).toBe('hospital-demo-prefix-tha')
    expect(preferences.hangingProtocolRules.value).toEqual([
      {
        id: 'rule-1',
        name: 'Chest CT',
        enabled: true,
        modality: 'ALL',
        seriesDescriptionKeyword: 'lung',
        rows: 6,
        columns: 1
      }
    ])
    expect(preferences.viewportCornerInfoPreference.value).toEqual({
      topLeft: [
        'manufacturerModel',
        'stationName',
        'examDescription',
        'seriesNumber',
        'viewportLocation',
        'imageIndex'
      ],
      topRight: ['patientName', 'patientSummary'],
      bottomLeft: ['technique', 'sliceThickness', 'acquisitionDateTime', 'windowLevel'],
      bottomRight: ['zoom', 'coordinates', 'transform2dState'],
      typographyPreset: 'comfortable',
      colorMode: 'auto',
      customDarkColor: '#f8fafc',
      customLightColor: '#182334'
    })
    expect(preferences.drawingScopePreference.value).toEqual({
      measurement: 'image',
      annotation: 'image',
      qaWater: 'image',
      mtf: 'image'
    })
    expect(preferences.workspaceDockPreference.value).toEqual({
      leftWidth: 320,
      leftCollapsed: false,
      rightToolbarWidth: 280,
      rightToolbarCollapsed: false,
      rightResultWidth: 344,
      rightResultCollapsed: false
    })
    expect(preferences.pacsPreference.value.enabled).toBe(true)
    expect(preferences.pacsPreference.value.localSourceEnabled).toBe(false)
    expect(preferences.pacsPreference.value.activeProfileId).toBe('pacs-1')
    expect(preferences.pacsPreference.value.profiles[0]).toMatchObject({
      name: 'Hospital PACS',
      baseUrl: 'http://localhost:8042',
      qidoPath: '/dicom-web',
      authType: 'basic',
      timeoutSeconds: 60
    })
  })

  it('persists user changes after hydration', async () => {
    const preferences = await loadPreferences()

    preferences.viewportAutoFitEnabled.value = false
    preferences.montageColumnCount.value = 6
    preferences.defaultCtPseudocolorKey.value = 'hotiron'
    preferences.defaultPetPseudocolorKey.value = 'pet'
    preferences.setMprDefaultLayoutKey('mpr-3d')
    preferences.dicomTagDisplayMode.value = 'flat'
    preferences.setHangingProtocolRules([
      {
        id: 'rule-2',
        name: 'MR Head',
        enabled: false,
        modality: 'mr',
        seriesDescriptionKeyword: 't1',
        rows: 2,
        columns: 2
      }
    ])
    preferences.setViewportCornerInfoPreference({
      topLeft: ['patientName', 'windowLevel'],
      topRight: ['seriesNumber'],
      bottomLeft: [],
      bottomRight: ['zoom'],
      typographyPreset: 'standard',
      colorMode: 'custom',
      customDarkColor: '#22d3ee',
      customLightColor: '#182334'
    })
    preferences.setDrawingScopePreference({
      measurement: 'series',
      annotation: 'series',
      qaWater: 'image',
      mtf: 'series'
    })
    preferences.setWorkspaceDockPreference({
      leftWidth: 420,
      leftCollapsed: false,
      rightToolbarWidth: 360,
      rightToolbarCollapsed: true,
      rightResultWidth: 480,
      rightResultCollapsed: false
    })
    preferences.setPacsPreference({
      localSourceEnabled: true,
      enabled: true,
      activeProfileId: 'pacs-2',
      profiles: [
        {
          id: 'pacs-2',
          name: 'Remote PACS',
          enabled: true,
          protocol: 'dicomweb',
          preset: 'custom',
          baseUrl: 'https://pacs.example.com',
          qidoPath: '/dicom-web',
          wadoPath: '/dicom-web',
          authType: 'bearer',
          username: '',
          password: '',
          bearerToken: 'token',
          host: '127.0.0.1',
          port: 104,
          calledAeTitle: 'ORTHANC',
          clientAeTitle: 'DICOMVISION',
          queryModel: 'study-root',
          timeoutSeconds: 12
        }
      ]
    })
    await flushPreferences()

    const saved = JSON.parse(window.localStorage.getItem(STORAGE_KEY) ?? '{}') as Record<string, unknown>
    expect(saved).not.toHaveProperty('viewerToolbarPlacement')
    expect(saved.viewportAutoFitEnabled).toBe(false)
    expect(saved.montageColumnCount).toBe(6)
    expect(saved.selectedPseudocolorKey).toBe('hotiron')
    expect(saved.defaultCtPseudocolorKey).toBe('hotiron')
    expect(saved.defaultPetPseudocolorKey).toBe('pet')
    expect(saved).not.toHaveProperty('viewerImageFormatPreference')
    expect(saved.mprDefaultLayoutKey).toBe('mpr-3d')
    expect(saved.dicomTagDisplayMode).toBe('flat')
    expect(saved.hangingProtocolRules).toEqual([
      {
        id: 'rule-2',
        name: 'MR Head',
        enabled: false,
        modality: 'MR',
        seriesDescriptionKeyword: 't1',
        rows: 2,
        columns: 2
      }
    ])
    expect(saved.viewportCornerInfoPreference).toEqual({
      topLeft: ['patientName', 'windowLevel'],
      topRight: ['seriesNumber'],
      bottomLeft: [],
      bottomRight: ['zoom'],
      typographyPreset: 'standard',
      colorMode: 'custom',
      customDarkColor: '#22d3ee',
      customLightColor: '#182334'
    })
    expect(saved.drawingScopePreference).toEqual({
      measurement: 'series',
      annotation: 'series',
      qaWater: 'image',
      mtf: 'series'
    })
    expect(saved.workspaceDockPreference).toEqual({
      leftWidth: 420,
      leftCollapsed: false,
      rightToolbarWidth: 360,
      rightToolbarCollapsed: true,
      rightResultWidth: 480,
      rightResultCollapsed: false
    })
    expect(saved.pacsPreference).toMatchObject({
      localSourceEnabled: true,
      enabled: true,
      activeProfileId: 'pacs-2'
    })
  })

  it('migrates old drawing scope preferences with an annotation default', async () => {
    const preferences = await loadPreferences({
      version: 19,
      drawingScopePreference: {
        measurement: 'series',
        qaWater: 'series',
        mtf: 'image'
      }
    })

    expect(preferences.drawingScopePreference.value).toEqual({
      measurement: 'series',
      annotation: 'image',
      qaWater: 'series',
      mtf: 'image'
    })
  })

  it('normalizes and persists MPR segmentation display colors', async () => {
    const preferences = await loadPreferences({
      mprSegmentationStylePreference: {
        thresholdColor: 'not-a-color',
        voiColor: '#ABCDEF'
      }
    })

    expect(preferences.mprSegmentationStylePreference.value).toEqual({
      thresholdColor: '#ff4df8',
      voiColor: '#ABCDEF'
    })

    preferences.setMprSegmentationStylePreference({
      thresholdColor: '#112233',
      voiColor: 'bad'
    })
    await flushPreferences()

    expect(preferences.mprSegmentationStylePreference.value).toEqual({
      thresholdColor: '#112233',
      voiColor: '#22d3ee'
    })

    const saved = JSON.parse(window.localStorage.getItem(STORAGE_KEY) ?? '{}') as Record<string, unknown>
    expect(saved.mprSegmentationStylePreference).toEqual({
      thresholdColor: '#112233',
      voiColor: '#22d3ee'
    })
  })

  it('migrates the previous default corner layout to include Im without changing custom layouts', async () => {
    const preferences = await loadPreferences({
      version: 14,
      viewportCornerInfoPreference: {
        topLeft: ['manufacturerModel', 'stationName', 'institutionName', 'examDescription', 'seriesNumber', 'viewportLocation'],
        topRight: ['patientName', 'patientSummary'],
        bottomLeft: ['technique', 'sliceThickness', 'acquisitionDateTime', 'windowLevel'],
        bottomRight: ['zoom', 'coordinates']
      }
    })

    expect(preferences.viewportCornerInfoPreference.value.topLeft).toEqual([
      'manufacturerModel',
      'stationName',
      'examDescription',
      'seriesNumber',
      'viewportLocation',
      'imageIndex'
    ])

    const customPreferences = await loadPreferences({
      version: 14,
      viewportCornerInfoPreference: {
        topLeft: ['patientName', 'windowLevel'],
        topRight: ['seriesNumber'],
        bottomLeft: [],
        bottomRight: ['zoom']
      }
    })

    expect(customPreferences.viewportCornerInfoPreference.value).toEqual({
      topLeft: ['patientName', 'windowLevel'],
      topRight: ['seriesNumber'],
      bottomLeft: [],
      bottomRight: ['zoom'],
      typographyPreset: 'comfortable',
      colorMode: 'auto',
      customDarkColor: '#f8fafc',
      customLightColor: '#182334'
    })
  })

  it('ignores and removes the legacy toolbar placement preference', async () => {
    const preferences = await loadPreferences({
      viewerToolbarPlacement: 'top'
    })

    expect(preferences).not.toHaveProperty('viewerToolbarPlacement')
    preferences.viewportAutoFitEnabled.value = false
    await flushPreferences()

    const saved = JSON.parse(window.localStorage.getItem(STORAGE_KEY) ?? '{}') as Record<string, unknown>
    expect(saved).not.toHaveProperty('viewerToolbarPlacement')
  })

  it('tracks first-run locale selection without interrupting migrated users', async () => {
    const freshPreferences = await loadPreferences()
    expect(freshPreferences.locale.value).toBe('zh-CN')
    expect(freshPreferences.hasSelectedInitialLocale.value).toBe(false)

    freshPreferences.confirmInitialLocale('en-US')
    await flushPreferences()

    const saved = JSON.parse(window.localStorage.getItem(STORAGE_KEY) ?? '{}') as Record<string, unknown>
    expect(saved.locale).toBe('en-US')
    expect(saved.hasSelectedInitialLocale).toBe(true)

    const migratedPreferences = await loadPreferences({
      version: 24,
      locale: 'zh-CN'
    })
    expect(migratedPreferences.hasSelectedInitialLocale.value).toBe(true)
  })

  it('migrates the old right dock default width to the wider workspace dock', async () => {
    const preferences = await loadPreferences({
      version: 25,
      workspaceDockPreference: {
        rightToolbarWidth: 224
      }
    })

    expect(preferences.workspaceDockPreference.value.rightToolbarWidth).toBe(280)
  })

  it('ignores the legacy viewer image format preference', async () => {
    const preferences = await loadPreferences({
      viewerImageFormatPreference: 'png'
    })

    preferences.setMprDefaultLayoutKey('mpr-3d')
    await flushPreferences()

    const saved = JSON.parse(window.localStorage.getItem(STORAGE_KEY) ?? '{}') as Record<string, unknown>
    expect(saved).not.toHaveProperty('viewerImageFormatPreference')
    expect(saved.mprDefaultLayoutKey).toBe('mpr-3d')
  })

  it.each(['basic', 'bearer', 'none'] as const)('migrates %s PACS credentials to the current session only', async authType => {
    const account = { id: 'one', name: 'Clinic', baseUrl: 'https://pacs.example', authType, username: 'operator' }
    const prefs = await loadPreferences({ pacsPreference: { profiles: [
      { ...account, password: 'example-secret', bearerToken: 'example-token' }
    ] } })
    expect(prefs.pacsPreference.value.profiles[0]).toMatchObject({
      ...account, password: authType === 'basic' ? 'example-secret' : '', bearerToken: authType === 'bearer' ? 'example-token' : ''
    })
    const stored = window.localStorage.getItem(STORAGE_KEY)!
    expect(stored).not.toContain('example-secret')
    expect(stored).not.toContain('example-token')
    const reloaded = await loadPreferences(JSON.parse(stored))
    expect(reloaded.pacsPreference.value.profiles[0]).toMatchObject({ ...account, password: '', bearerToken: '' })
  })

  it('removes embedded legacy URL credentials before exposing settings and warns until cleanup succeeds', async () => {
    vi.resetModules()
    const account = { id: 'one', name: 'Clinic', authType: 'basic', username: 'operator'.repeat(20) }
    const source = {
      ...account, baseUrl: 'https://operator:private-url@pacs.example', qidoPath: '/qido?private-query',
      wadoPath: '/https://other:private-password@pacs.example', host: 'operator:private-host@pacs.example'
    }
    const save = vi.fn().mockRejectedValueOnce(new Error('private-detail')).mockResolvedValue(undefined)
    Object.defineProperty(window, 'viewerApi', { configurable: true, value: {
      loadUiPreferences: async () => ({ pacsPreference: { profiles: [source] } }), saveUiPreferences: save
    } })
    try {
      const prefs = (await import('./useUiPreferences')).useUiPreferences()
      await flushPreferences()
      const profile = prefs.pacsPreference.value.profiles[0]
      expect(JSON.stringify(profile)).not.toContain('private-')
      expect(profile).toMatchObject({ ...account, enabled: false, baseUrl: '', qidoPath: '', wadoPath: '', host: '' })
      expect(prefs.preferenceStorageIssue.value).toBe('write')
      expect(prefs.pendingPacsMigration.value).toBe(true)
      await prefs.retryPreferenceSave()
      expect(prefs.pendingPacsMigration.value).toBe(false)
      expect(JSON.stringify(save.mock.calls)).not.toContain('private-')
    } finally {
      delete (window as Window & { viewerApi?: unknown }).viewerApi
    }
  })

  it('never restores or persists permission to use an empty Basic password', async () => {
    const account = {
      id: 'one', name: 'Test', authType: 'basic', baseUrl: 'https://local.example', username: 'operator',
      allowEmptyPassword: true, password: ''
    }
    const prefs = await loadPreferences({ pacsPreference: { profiles: [account] } })
    const active = prefs.pacsPreference.value
    expect(active.profiles[0]?.allowEmptyPassword).toBeFalsy()
    prefs.setPacsPreference({ ...active, profiles: [{ ...active.profiles[0]!, allowEmptyPassword: true }] })
    await flushPreferences()
    expect(prefs.pacsPreference.value.profiles[0]?.allowEmptyPassword).toBe(true)
    expect(localStorage.getItem(STORAGE_KEY)).not.toContain('allowEmptyPassword')
  })

  it('retains the active account in memory and warns until the legacy secret is removed on disk', async () => {
    vi.resetModules()
    installLocalStorageMock()
    const account = { id: 'one', authType: 'basic', username: 'operator', password: 'example-secret', baseUrl: 'https://pacs.example' }
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ pacsPreference: { profiles: [account] } }))
    const save = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('example-secret') })
    try {
      const prefs = (await import('./useUiPreferences')).useUiPreferences()
      await flushPreferences()
      expect(prefs.preferenceStorageIssue.value).toBe('write')
      expect(prefs.pendingPacsMigration.value).toBe(true)
      expect(prefs.pacsPreference.value.profiles[0]).toMatchObject(account)
      expect(localStorage.getItem(STORAGE_KEY)).toContain('example-secret')
      save.mockRestore()
      await prefs.retryPreferenceSave()
      expect(prefs.pendingPacsMigration.value).toBe(false)
      expect(localStorage.getItem(STORAGE_KEY)).not.toContain('example-secret')
      expect(prefs.pacsPreference.value.profiles[0]).toMatchObject(account)
    } finally {
      save.mockRestore()
    }
  })

  it('never writes PACS credentials or embedded URL secrets to Electron preferences', async () => {
    vi.resetModules()
    const write = vi.fn().mockResolvedValue(undefined)
    const profiles = [
      { id: 'one', authType: 'bearer', username: 'operator', bearerToken: 'private-token', baseUrl: 'https://pacs.example' },
      { id: 'two', authType: 'basic', username: 'other', password: 'private-secret', baseUrl: 'https://admin:private-url@pacs.example', qidoPath: '/qido?private-query', wadoPath: '/wado#private-fragment' }
    ]
    Object.defineProperty(window, 'viewerApi', { configurable: true, value: {
      loadUiPreferences: async () => ({ pacsPreference: { profiles } }), saveUiPreferences: write
    } })
    try {
      const prefs = (await import('./useUiPreferences')).useUiPreferences()
      await flushPreferences()
      expect(prefs.pacsPreference.value.profiles[0]).toMatchObject(profiles[0])
      expect(write).toHaveBeenCalled()
      expect(JSON.stringify(write.mock.calls)).not.toContain('private-')
      expect(write.mock.calls[0][0].pacsPreference.profiles[1]).toMatchObject({ username: 'other', enabled: false })
    } finally {
      delete (window as Window & { viewerApi?: unknown }).viewerApi
    }
  })

  it('creates PACS profiles with preset-specific DIMSE ports', async () => {
    const { createPacsProfile } = await import('../pacs/pacsProfileUtils')

    expect(createPacsProfile('orthanc').port).toBe(4242)
    expect(createPacsProfile('dcm4chee').port).toBe(11112)
    expect(createPacsProfile('custom').port).toBe(104)
  })

  it('provides common CT window presets with localized labels', async () => {
    const preferences = await loadPreferences()

    expect(preferences.systemWindowPresets.map((preset) => preset.id)).toEqual([
      'lung',
      'mediastinum',
      'bone',
      'brain',
      'abdomen',
      'stroke',
      'soft-tissue',
      'liver',
      'cta',
      'subdural'
    ])
    expect(preferences.getWindowPresetLabel(preferences.systemWindowPresets[0])).toBe('肺窗')
    expect(preferences.getWindowPresetLabel(preferences.systemWindowPresets[4])).toBe('腹部窗')

    preferences.setLocale('en-US')

    expect(preferences.getWindowPresetLabel(preferences.systemWindowPresets[4])).toBe('Abdomen')
  })
})

it('keeps unsaved preferences live and retries the latest settings without logging the payload', async () => {
  const prefs = await loadPreferences()
  const log = vi.spyOn(console, 'error').mockImplementation(() => {})
  const save = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('EXAMPLE_PRIVATE_PAYLOAD') })
  try {
    prefs.setLocale('en-US')
    const id = prefs.addCustomWindowPreset({ zhName: '测试', enName: 'Example', ww: 500, wl: 80 })
    await flushPreferences()
    expect(prefs.preferenceStorageIssue.value).toBe('write')
    expect(prefs.selectedWindowPresetId.value).toBe(id)
    expect(log.mock.calls.flat().map(String).join()).not.toContain('EXAMPLE_PRIVATE_PAYLOAD')
    save.mockRestore()
    await prefs.retryPreferenceSave()
    expect(prefs.preferenceStorageIssue.value).toBeNull()
    expect(JSON.parse(localStorage.getItem(STORAGE_KEY)!)).toMatchObject({ locale: 'en-US', selectedWindowPresetId: id })
  } finally {
    save.mockRestore()
    log.mockRestore()
  }
})

it.each(['{truncated', 'null', '[]'])('leaves unreadable preferences %s intact after a failed load', async (raw) => {
  vi.resetModules()
  localStorage.setItem(STORAGE_KEY, raw)
  const prefs = (await import('./useUiPreferences')).useUiPreferences()
  await flushPreferences()
  prefs.setLocale('en-US')
  await flushPreferences()
  expect(localStorage.getItem(STORAGE_KEY)).toBe(raw)
  expect(prefs.preferenceStorageIssue.value).toBe('read')
  localStorage.clear()
})

it('serializes desktop writes, keeping only the newest waiting snapshot', async () => {
  vi.resetModules()
  let release!: () => void
  const held = new Promise<void>(resolve => { release = resolve })
  const write = vi.fn().mockReturnValueOnce(held).mockResolvedValue(undefined)
  Object.defineProperty(window, 'viewerApi', { configurable: true, value: { loadUiPreferences: async () => null, saveUiPreferences: write } })
  try {
    const prefs = (await import('./useUiPreferences')).useUiPreferences()
    await flushPreferences()
    prefs.setLocale('zh-CN')
    prefs.setLocale('en-US')
    prefs.montageColumnCount.value = 6
    await flushPreferences()
    expect(write).toHaveBeenCalledTimes(1)
    release()
    await flushPreferences()
    expect(write).toHaveBeenCalledTimes(2)
    expect(write.mock.calls[1][0]).toMatchObject({ locale: 'en-US', montageColumnCount: 6 })
  } finally {
    release()
    delete (window as Window & { viewerApi?: unknown }).viewerApi
  }
})
