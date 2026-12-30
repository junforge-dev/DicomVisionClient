import { VIEW_RESIZE_BUSY } from '../../composables/workspace/core/resizeRenderScheduler'
import { ref } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import MprSegmentationPanel from './MprSegmentationPanel.vue'
import { setCtAiEnabled } from '../../composables/ui/ctAiPreference'
import type { MprPlaneInfo, MprSegmentationConfig, MprThresholdRegion, MprVoiSphere } from '../../types/viewer'
import {
  MPR_SEGMENTATION_MAX_THRESHOLD_REGIONS,
  MPR_SEGMENTATION_MAX_VOI_SPHERES
} from '../../types/viewer'
import { useUiPreferences } from '../../composables/ui/useUiPreferences'
import {
  MPR_SEGMENTATION_SIDECAR_KIND,
  buildMprSegmentationSidecar
} from '../../composables/workspace/segmentation/mprSegmentationSidecar'

const volumeRevision = 'volume::' + 'a'.repeat(64)
const readVolume = vi.hoisted(() => vi.fn())
vi.mock('../../rendering/presentedExportFrame', () => ({ getPresentedMprDataVersion: readVolume }))
const saveBinaryFileMock = vi.hoisted(() => vi.fn())
const chooseCustomExportDirectoryMock = vi.hoisted(() => vi.fn())
const dispatchWorkspaceStatusToastMock = vi.hoisted(() => vi.fn())
const viewerRuntimeMock = vi.hoisted(() => ({
  platform: 'web' as 'desktop' | 'web'
}))

vi.mock('../../platform/exporting', () => ({
  chooseCustomExportDirectory: chooseCustomExportDirectoryMock,
  saveBinaryFile: saveBinaryFileMock
}))

vi.mock('../../platform/runtime', () => ({
  viewerRuntime: viewerRuntimeMock
}))

vi.mock('../../composables/workspace/tasks/workspaceStatus', () => ({
  dispatchWorkspaceStatusToast: dispatchWorkspaceStatusToastMock
}))

function createRegion(patch: Partial<MprThresholdRegion> = {}): MprThresholdRegion {
  return {
    id: 'r1',
    enabled: true,
    label: '1',
    thresholdHu: 300,
    thresholdMode: 'hu',
    thresholdPercentile: 80,
    color: '#ff4df8',
    box: {
      centerWorld: [0, 0, 0],
      rowWorld: [0, 1, 0],
      colWorld: [0, 0, 1],
      normalWorld: [1, 0, 0],
      widthMm: 20,
      heightMm: 30,
      depthMm: 10,
      sourceViewport: 'mpr-ax'
    },
    stats: {
      huMean: 120,
      huMin: 80,
      huMax: 300,
      huStdDev: 12,
      volumeCm3: 1.2,
      sampleCount: 42,
      effectiveThresholdHu: 300
    },
    ...patch
  }
}

function createConfig(region: MprThresholdRegion = createRegion()): MprSegmentationConfig {
  return {
    enabled: true,
    clientRevision: 3,
    selectedRegionId: region.id,
    selectedVoi: false,
    selectedVoiId: null,
    thresholdRegions: [region],
    voiSpheres: [],
    voiSphere: null
  }
}

it('opens Automatic separately without mutating threshold or VOI mode', async () => {
  setCtAiEnabled(false)
  const wrapper = mount(MprSegmentationPanel, { props: { config: createConfig() } })
  expect(wrapper.get('[data-testid=mpr-automatic]').attributes('disabled')).toBeDefined()
  setCtAiEnabled(true); await flushPromises()
  await wrapper.get('[data-testid=mpr-automatic]').trigger('click')
  expect(wrapper.emitted('automatic')).toHaveLength(1)
  expect(wrapper.emitted('modeChange')).toBeUndefined()
  expect(wrapper.emitted('configChange')).toBeUndefined()
  setCtAiEnabled(false)
  wrapper.unmount()
})

function createVoiSphere(): MprVoiSphere {
  return {
    id: 'v1',
    label: '1',
    enabled: true,
    centerWorld: [0, 0, 0],
    radiusMm: 12,
    color: '#22d3ee',
    stats: null
  }
}

function createSecondVoiSphere(): MprVoiSphere {
  return {
    ...createVoiSphere(),
    id: 'v2',
    label: '2',
    radiusMm: 18
  }
}

function createMixedConfig(): MprSegmentationConfig {
  const region = createRegion()
  const sphere = createVoiSphere()
  return {
    enabled: true,
    clientRevision: 5,
    selectedRegionId: null,
    selectedVoi: true,
    selectedVoiId: sphere.id,
    thresholdRegions: [region],
    voiSpheres: [sphere],
    voiSphere: sphere
  }
}

describe('MprSegmentationPanel', () => {
  beforeEach(() => {
    readVolume.mockReset().mockReturnValue(volumeRevision)
    saveBinaryFileMock.mockReset()
    saveBinaryFileMock.mockResolvedValue({
      directoryPath: 'C:/exports',
      filePath: 'C:/exports/segmentation.dvsseg.json',
      locationDescription: 'C:/exports/segmentation.dvsseg.json',
      mode: 'filesystem'
    })
    chooseCustomExportDirectoryMock.mockReset()
    dispatchWorkspaceStatusToastMock.mockReset()
    viewerRuntimeMock.platform = 'web'
    useUiPreferences().setLocale('zh-CN')
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    document.body.innerHTML = ''
  })

  describe('bounded CT selection', () => {
    const intensityContext = { modality: 'CT', unit: 'HU', valueType: 'HU', label: 'HU', quantitative: true }
    const capable = () => ({ ...createConfig(), intensityContext, supportsUpperThreshold: true })
    it('keeps file operations and HU bounds locked until the pending resize finishes', async () => {
      const resizing = ref(true)
      const wrapper = mount(MprSegmentationPanel, {
        props: { config: capable(), tabKey: 'ct' },
        global: { provide: { [VIEW_RESIZE_BUSY]: resizing } }
      })
      await wrapper.get('[data-testid=mpr-hu-upper]').setValue('405')
      const locks = () => ['mpr-segmentation-import', 'mpr-segmentation-export', 'mpr-hu-upper-apply'].map(
        id => wrapper.get<HTMLButtonElement>('[data-testid=' + id + ']').element.disabled)
      expect(locks()).toEqual([true, true, true])
      resizing.value = false
      await flushPromises()
      expect(locks()).toEqual([false, false, false])
      await wrapper.get('[data-testid=mpr-segmentation-export]').trigger('click')
      await flushPromises()
      const submit = document.body.querySelector<HTMLButtonElement>('[data-testid=mpr-segmentation-export-confirm-submit]')!
      resizing.value = true
      await flushPromises()
      expect(submit.disabled).toBe(true)
      submit.click()
      await flushPromises()
      expect(saveBinaryFileMock).not.toHaveBeenCalled()
      resizing.value = false
      await flushPromises()
      expect(submit.disabled).toBe(false)
      submit.click()
      await flushPromises()
      expect(saveBinaryFileMock).toHaveBeenCalledTimes(1)
      wrapper.unmount()
    })

    it.each([false, true])('allows partial negative input and never substitutes an adjacent HU (mobile %s)', async mobile => {
      const config = capable()
      const region = config.thresholdRegions[0]!
      Object.assign(region, { thresholdMode: mobile ? 'absolute' : 'hu', thresholdHu: -450, thresholdValue: -450, upperThreshold: -100, stats: null })
      const wrapper = mount(MprSegmentationPanel, { props: { config, mobile, embedded: mobile, tabKey: 'ct' } })
      const input = wrapper.get<HTMLInputElement>('.mpr-segmentation-panel__adjust-row--threshold input[type=number]')
      const edits = () => wrapper.emitted('configChange') ?? []
      const last = () => (edits().at(-1)?.[0] as MprSegmentationConfig)?.thresholdRegions[0]
      for (const v of ['-1', '-10', '-100', '-1200']) {
        input.element.value = v
        await input.trigger('input')
        expect(input.element.value).toBe(v)
        expect(input.attributes('aria-invalid')).toBe('true')
        expect(edits()).toHaveLength(0)
      }
      await input.trigger('change')
      expect(input.element.value).toBe('-450')
      expect(edits()).toHaveLength(0)
      input.element.value = '-100.25'
      await input.trigger('input')
      expect(last()).toMatchObject({ id: 'r1', thresholdValue: -100.25, thresholdHu: -100.25, upperThreshold: -100 })
      input.element.value = '8'
      await input.trigger('input')
      await input.trigger('blur')
      expect(input.element.value).toBe('-450')
      expect(last()).toMatchObject({ id: 'r1', thresholdValue: -450, thresholdHu: -450, upperThreshold: -100 })
      expect(edits().map(edit => edit[1])).toEqual(['move', 'end'])
      const sign = wrapper.find('[data-testid=mpr-hu-lower-sign]')
      expect(sign.exists()).toBe(mobile)
      if (mobile) {
        input.element.value = '225.5'
        await input.trigger('input')
        await sign.trigger('click')
        expect(last()).toMatchObject({ id: 'r1', thresholdValue: -225.5, thresholdHu: -225.5, upperThreshold: -100 })
        expect(edits().map(edit => edit[1])).toEqual(['move', 'end', 'move', 'end'])
      }
      wrapper.unmount()
    })

    it.each([false, true])('validates the inclusive end without dropping the selected region (mobile %s)', async mobile => {
      const wrapper = mount(MprSegmentationPanel, { props: { config: capable(), mobile, embedded: mobile, tabKey: 'ct' } })
      const limit = () => wrapper.get<HTMLInputElement>('[data-testid=mpr-hu-upper]')
      const apply = () => wrapper.get<HTMLButtonElement>('[data-testid=mpr-hu-upper-apply]')
      const last = () => (wrapper.emitted('configChange')?.at(-1)?.[0] as MprSegmentationConfig)?.thresholdRegions[0]
      await limit().setValue('300')
      expect(apply().element.disabled).toBe(true)
      await limit().setValue('3072')
      expect(apply().element.disabled).toBe(true)
      await limit().setValue('425.5')
      expect(apply().element.disabled).toBe(false)
      await apply().trigger('click')
      expect(last()).toMatchObject({ id: 'r1', upperThreshold: 425.5, stats: null })
      await wrapper.setProps({ config: wrapper.emitted('configChange')?.at(-1)?.[0] as MprSegmentationConfig })
      expect(wrapper.get('[data-testid=mpr-threshold-summary-primary-r1]').text()).toContain('HU ≤ 425.5')
      expect(wrapper.get('.mpr-segmentation-panel__adjust-row--threshold input[type=range]').attributes('max')).toBe('425')
      await wrapper.get('[data-testid=mpr-hu-upper-clear]').trigger('click')
      expect(last()).not.toHaveProperty('upperThreshold')
      expect(last()?.thresholdHu).toBe(300)
      wrapper.unmount()
    })
    it('does not transfer unapplied input between volumes or expose the limit on a legacy, unverified or PET view', async () => {
      const wrapper = mount(MprSegmentationPanel, { props: { config: capable(), tabKey: 'A' } })
      const field = () => wrapper.find<HTMLInputElement>('[data-testid=mpr-hu-upper]')
      await field().setValue('510')
      await wrapper.setProps({ tabKey: 'B', config: capable() })
      expect(field().element.value).toBe('')
      for (const config of [createConfig(), { ...capable(), supportsUpperThreshold: false },
        { ...capable(), intensityContext: { ...intensityContext, quantitative: false } },
        { ...capable(), intensityContext: { ...intensityContext, modality: 'PT' } },
        { ...capable(), intensityContext: { ...intensityContext, unit: 'a.u.' } }]) {
        await wrapper.setProps({ config })
        expect(field().exists()).toBe(false)
      }
      wrapper.unmount()
    })
    it('waits for confirmed pixels before accepting another threshold or depth edit', async () => {
      const frame = ref<string | null>(volumeRevision)
      readVolume.mockImplementation(() => frame.value)
      const config = { ...capable(), supportsDataVersionCheck: true }
      const wrapper = mount(MprSegmentationPanel, { props: { config, tabKey: 'ct', mobile: true } })
      const controls = wrapper.findAll<HTMLInputElement>('.mpr-segmentation-panel__adjust-row input')
      const sign = wrapper.get<HTMLButtonElement>('[data-testid=mpr-hu-lower-sign]')
      expect(controls.map(node => node.element.type)).toEqual(['range', 'number', 'range', 'number'])
      const progress = wrapper.get('[data-testid=mpr-segmentation-processing]')
      try {
        for (const version of [null, volumeRevision]) {
          frame.value = version
          await flushPromises()
          expect(controls.map(x => x.element.disabled)).toEqual(Array(4).fill(!version))
          expect(sign.element.disabled).toBe(!version)
          expect(progress.attributes('aria-hidden')).toBe(String(!!version))
        }
        await wrapper.setProps({ delivery: { viewId: 'ax', revision: config.clientRevision, dataVersion: volumeRevision, state: 'moving' } })
        frame.value = null
        await flushPromises()
        expect(controls.every(x => !x.element.disabled)).toBe(true)
        expect(wrapper.get<HTMLButtonElement>('[data-testid=mpr-segmentation-export]').element.disabled).toBe(true)
        frame.value = 'volume::' + 'f'.repeat(64)
        await flushPromises()
        expect(controls[0]!.element.disabled).toBe(true)
      } finally { wrapper.unmount() }
    })
    it('pauses volume-dependent actions for a repaint without discarding the draft', async () => {
      const frame = ref<string | null>(volumeRevision)
      readVolume.mockImplementation(() => frame.value)
      const wrapper = mount(MprSegmentationPanel, { props: { config: capable(), tabKey: 'A' } })
      await wrapper.get('[data-testid=mpr-hu-upper]').setValue('510')
      const actions = ['mpr-hu-upper-apply', 'mpr-segmentation-import', 'mpr-segmentation-export']
      for (const value of [null, volumeRevision]) {
        frame.value = value
        await flushPromises()
        for (const name of actions) {
          expect(wrapper.get<HTMLButtonElement>('[data-testid=' + name + ']').element.disabled).toBe(!value)
        }
        expect(wrapper.get<HTMLInputElement>('[data-testid=mpr-hu-upper]').element.value).toBe('510')
      }
      frame.value = 'volume::' + 'c'.repeat(64)
      await flushPromises()
      expect(wrapper.get<HTMLInputElement>('[data-testid=mpr-hu-upper]').element.value).toBe('')
      wrapper.unmount()
    })
    it('checks the CT calibration on export without copying its private annotation strings', async () => {
      const config = capable()
      config.thresholdRegions[0]!.upperThreshold = 400
      config.intensityContext.label = 'private-label'
      const wrapper = mount(MprSegmentationPanel, { props: { config } })
      await wrapper.get('[data-testid=mpr-segmentation-export]').trigger('click')
      await flushPromises()
      document.body.querySelector<HTMLButtonElement>('[data-testid=mpr-segmentation-export-confirm-submit]')!.click()
      await flushPromises()
      expect(saveBinaryFileMock).toHaveBeenCalledTimes(1)
      const data = new TextDecoder().decode(saveBinaryFileMock.mock.calls[0]?.[0].data)
      expect(data).not.toContain('private-label')
      expect(JSON.parse(data)).toMatchObject({ version: 2, source: { dataVersion: volumeRevision, intensityUnit: 'HU' },
        items: { thresholdRegions: [{ upperThreshold: 400 }] } })
      wrapper.unmount()
    })
    it('changes to percentile without carrying an unlabelled upper limit and preserves the region', async () => {
      const config = capable()
      config.thresholdRegions[0]!.upperThreshold = 400
      const wrapper = mount(MprSegmentationPanel, { props: { config } })
      const controls = wrapper.get('.mpr-segmentation-panel__adjust-row--threshold')
      await controls.findAll('button').find(b => b.text() === '%')!.trigger('click')
      const last = wrapper.emitted('configChange')?.at(-1)?.[0] as MprSegmentationConfig
      expect(last.thresholdRegions[0]).toMatchObject({ thresholdMode: 'percentile', id: 'r1', stats: null })
      expect(last.thresholdRegions[0]).not.toHaveProperty('upperThreshold')
      await wrapper.setProps({ config: last })
      expect(wrapper.find('[data-testid=mpr-hu-upper]').exists()).toBe(false)
      wrapper.unmount()
    })
  })

  it('marks threshold and VOI record headers for compact dock layout', () => {
    const wrapper = mount(MprSegmentationPanel, {
      props: {
        config: createMixedConfig()
      },
      global: {
        stubs: {
          AppIcon: true
        }
      }
    })

    expect(wrapper.find('.mpr-segmentation-panel__record-header').exists()).toBe(true)
    expect(wrapper.find('.mpr-segmentation-panel__record-header--voi').exists()).toBe(true)
    expect(wrapper.findAll('.mpr-segmentation-panel__record-delete')).toHaveLength(2)
    expect(wrapper.find('.mpr-segmentation-panel__heading-title').exists()).toBe(true)
    expect(wrapper.find('.mpr-segmentation-panel__preview-toggle').exists()).toBe(true)
    expect(wrapper.find('.mpr-segmentation-panel__preview-label').exists()).toBe(true)
  })

  it('does not render a threshold stats status slot when metrics are ready', () => {
    const wrapper = mount(MprSegmentationPanel, {
      props: {
        config: createConfig()
      },
      global: {
        stubs: {
          AppIcon: true
        }
      }
    })

    expect(wrapper.find('[data-testid="mpr-threshold-status-r1"]').exists()).toBe(false)
  })

  it('localizes the empty result when the server supplies its default English message', () => {
    const region = createRegion()
    Object.assign(region.stats!, { status: 'empty', sampleCount: 0, message: 'No voxels satisfy the current threshold' })
    const wrapper = mount(MprSegmentationPanel, { props: { config: createConfig(region) } })
    expect(wrapper.get('[data-testid="mpr-threshold-status-r1"]').text()).toBe('没有体素满足当前阈值。')
    const grid = wrapper.get('[data-testid=mpr-threshold-metrics-r1]')
    expect(grid.get('[role=status]').text()).toContain('N 0')
    expect(grid.findAll('.mpr-segmentation-panel__metric-cell').every(c => c.classes('invisible'))).toBe(true)
    wrapper.unmount()
  })

  it('reformats existing segmentation statistics without editing the region or its voxel count', async () => {
    const pref = useUiPreferences().measurementDecimalPlaces
    const previous = pref.value
    pref.value = 'auto'
    const region = createRegion()
    region.stats!.valueMean = 0.0042
    const sphere = { ...createVoiSphere(), stats: { ...region.stats!, valueMean: -1.2346, sampleCount: 9 } }
    const config = { ...createConfig(region), voiSpheres: [sphere], voiSphere: sphere }
    const wrapper = mount(MprSegmentationPanel, { props: { config } })
    const values = (id: string) => wrapper.get(`[data-testid="${id}"]`).findAll('.mpr-segmentation-panel__metric-value').map(cell => cell.text())
    const threshold = () => values('mpr-threshold-select-r1')
    const voi = () => values('mpr-voi-metrics-v1')
    try {
      expect(threshold()).toContain('0.00')
      expect(voi()).toContain('-1.23')
      pref.value = 3
      await flushPromises()
      expect(threshold()).toContain('0.004')
      expect(threshold()).toContain('42')
      expect(voi()).toContain('-1.235')
      expect(voi()).toContain('9')
      expect(region.stats!.valueMean).toBe(0.0042)
      expect(wrapper.emitted('configChange')).toBeUndefined()
    } finally {
      wrapper.unmount()
      pref.value = previous
    }
  })

  it('does not render a threshold stats status slot while metrics are calculating', () => {
    const wrapper = mount(MprSegmentationPanel, {
      props: {
        config: createConfig(createRegion({ stats: null }))
      },
      global: {
        stubs: {
          AppIcon: true
        }
      }
    })

    expect(wrapper.find('[data-testid="mpr-threshold-status-r1"]').exists()).toBe(false)
    expect(wrapper.text()).not.toContain('正在计算分割体积指标')
  })

  it.each([undefined, { modality: 'CT', unit: 'HU', label: 'HU' }])('describes an empty PET threshold region with the active quantitative unit, ignoring %o', intensityContext => {
    const wrapper = mount(MprSegmentationPanel, {
      props: {
        config: {
          ...createConfig(),
          intensityContext,
          selectedRegionId: null,
          thresholdRegions: []
        },
        petInfo: {
          seriesId: 'pet-series',
          sourceUnit: 'BQML',
          sourceUnitLabel: 'BQML',
          petUnit: 'SUVbw',
          petUnitLabel: 'g/ml (SUVbw)',
          quantitative: true
        },
        embedded: true
      },
      global: {
        stubs: {
          AppIcon: true
        }
      }
    })

    const emptyState = wrapper.get('[data-testid="mpr-segmentation-record-list"]').text()
    expect(emptyState).toContain('g/ml (SUVbw) > 阈值')
    expect(emptyState).toContain('区域最大值百分比')
    expect(emptyState).not.toContain('HU > 阈值')
    expect(wrapper.find('[data-testid=mpr-automatic]').exists()).toBe(false)
  })

  it.each([
    [15.999999889184652, '≈16.00'],
    [16, '16.00'],
    [0.00000123, '0.00000123']
  ] as const)('keeps the exact PET comparison value available when formatting EFF %s', async (effective, display) => {
    const region = createRegion({ thresholdMode: 'absolute', thresholdValue: effective })
    Object.assign(region.stats!, { status: 'ready', effectiveThresholdValue: effective, effectiveThresholdHu: null })
    const wrapper = mount(MprSegmentationPanel, {
      props: { config: { ...createConfig(region), intensityContext: { modality: 'PT', unit: 'kBqml' } }, embedded: true },
      global: { stubs: { AppIcon: true } }
    })
    const cell = wrapper.findAll('.mpr-segmentation-panel__metric-cell').find(item => item.text().includes('EFF'))!
    expect(cell.get('.mpr-segmentation-panel__metric-value').text()).toBe(display)
    expect(wrapper.get('[data-testid=mpr-threshold-summary-primary-r1]').text()).toContain(String(effective))
    await cell.get('button').trigger('click')
    expect(cell.get('[role=note]').text()).toContain(String(effective))
    expect(wrapper.emitted('configChange')).toBeUndefined()
    wrapper.unmount()
  })

  it.each([0, 3.630576184478])('switches PET to the confirmed absolute threshold %s without changing the mask', async effective => {
    const region = createRegion({ thresholdMode: 'percentMax', thresholdValue: 0, thresholdPercentMax: 40 })
    Object.assign(region.stats!, { status: 'ready', effectiveThresholdValue: effective, effectiveThresholdHu: null })
    const wrapper = mount(MprSegmentationPanel, {
      props: { config: { ...createConfig(region), intensityContext: { modality: 'PT', unit: 'SUVbw' } }, embedded: true },
      global: { stubs: { AppIcon: true } }
    })
    await wrapper.get('.mpr-segmentation-panel__record-mode button').trigger('click')
    const next = wrapper.emitted<[MprSegmentationConfig, string]>('configChange')!.at(-1)![0].thresholdRegions[0]!
    expect(next).toMatchObject({ thresholdMode: 'absolute', thresholdValue: effective, stats: null })
    wrapper.unmount()
  })

  it.each(['error', 'pending'])('does not present unavailable PET measurements or a made-up threshold as zero while %s', async status => {
    const region = createRegion({ thresholdMode: 'percentMax', thresholdValue: 0, thresholdPercentMax: 40 })
    if (status === 'error') {
      Object.assign(region.stats!, { status: 'error', sampleCount: 0, volumeCm3: 0, effectiveThresholdHu: null })
    } else region.stats = null
    const wrapper = mount(MprSegmentationPanel, {
      props: { config: { ...createConfig(region), intensityContext: { modality: 'PT', unit: 'SUVbw' } }, embedded: true },
      global: { stubs: { AppIcon: true } }
    })
    const values = wrapper.get('[data-testid=mpr-threshold-metrics-r1]').findAll('.mpr-segmentation-panel__metric-value')
    expect(values.every(row => row.text().startsWith('--'))).toBe(true)
    expect(wrapper.get('[data-testid=mpr-threshold-summary-primary-r1]').text()).not.toContain('~ 0')
    const button = wrapper.get('.mpr-segmentation-panel__record-mode button')
    expect(button.attributes('disabled')).toBeDefined()
    await button.trigger('click')
    expect(wrapper.emitted('configChange')).toBeUndefined()
    wrapper.unmount()
  })

  it('keeps PET threshold summary at two rows while stats update', async () => {
    const intensityContext = {
      modality: 'PT',
      valueType: 'SUVbw',
      unit: 'SUVbw',
      label: 'g/ml (SUVbw)',
      quantitative: true
    }
    const loadingRegion = createRegion({
      thresholdMode: 'percentMax',
      thresholdPercentMax: 7,
      thresholdValue: 0.1,
      thresholdHu: 0.1,
      stats: null
    })
    const wrapper = mount(MprSegmentationPanel, {
      props: {
        config: {
          ...createConfig(loadingRegion),
          intensityContext
        },
        petInfo: {
          seriesId: 'pet-series',
          sourceUnit: 'BQML',
          sourceUnitLabel: 'BQML',
          petUnit: 'SUVbw',
          petUnitLabel: 'g/ml (SUVbw)',
          quantitative: true
        },
        embedded: true
      },
      global: {
        stubs: {
          AppIcon: true
        }
      }
    })

    const summary = wrapper.get('[data-testid="mpr-threshold-summary-r1"]')
    expect(summary.attributes('class')).toContain('min-h-[3rem]')
    expect(wrapper.get('[data-testid="mpr-threshold-summary-primary-r1"]').text()).toBe('7.0% 区域最大摄取值')
    expect(wrapper.get('[data-testid="mpr-threshold-summary-secondary-r1"]').text()).toBe('(SUVbw)')

    const readyRegion = createRegion({
      thresholdMode: 'percentMax',
      thresholdPercentMax: 7,
      thresholdValue: 0.1,
      thresholdHu: 0.1,
      stats: {
        status: 'ready',
        huMean: null,
        huMin: null,
        huMax: null,
        huStdDev: null,
        valueMean: 0.24,
        valueMin: 0.1,
        valueMax: 1.47,
        valueStdDev: 0.21,
        volumeCm3: 0.35,
        mtvCm3: 0.35,
        sampleCount: 1746,
        effectiveThresholdHu: null,
        effectiveThresholdValue: 0.1,
        intensityContext
      }
    })
    await wrapper.setProps({
      config: {
        ...createConfig(readyRegion),
        intensityContext
      }
    })

    expect(wrapper.get('[data-testid="mpr-threshold-summary-primary-r1"]').text()).toBe('7.0% 区域最大摄取值 ~ 0.10 g/ml')
    expect(wrapper.get('[data-testid="mpr-threshold-summary-secondary-r1"]').text()).toBe('(SUVbw)')
  })

  it('restores the selected threshold region from the saved panel state', async () => {
    const r1 = createRegion({ id: 'r1' })
    const r2 = createRegion({ id: 'r2', label: '2' })
    const wrapper = mount(MprSegmentationPanel, {
      props: {
        tabKey: 'tab-a',
        config: {
          ...createConfig(r1),
          selectedRegionId: null,
          thresholdRegions: [r1, r2]
        },
        panelState: {
          selectedKind: 'threshold',
          expandedRegionId: 'r2',
          expandedVoiId: null,
          scrollTop: 0
        }
      },
      global: {
        stubs: {
          AppIcon: true
        }
      }
    })

    await flushPromises()

    expect(wrapper.emitted('configChange')?.at(-1)).toEqual([
      expect.objectContaining({
        selectedRegionId: 'r2',
        selectedVoi: false,
        selectedVoiId: null
      }),
      'select'
    ])
  })

  it('shows PET SUVpeak unavailable reasons from the metric help instead of the card body', async () => {
    const region = createRegion({
      thresholdMode: 'percentMax',
      thresholdPercentMax: 40,
      thresholdValue: 0.5,
      stats: {
        status: 'ready',
        huMean: null,
        huMin: null,
        huMax: null,
        huStdDev: null,
        valueMean: 0.84,
        valueMin: 0.58,
        valueMax: 1.45,
        valueStdDev: 0.23,
        volumeCm3: 0.02,
        mtvCm3: 0.02,
        sampleCount: 86,
        effectiveThresholdHu: null,
        effectiveThresholdValue: 0.58,
        uptakePeak: null,
        uptakePeakReason: 'Segmented PET region is smaller than the 1.0 ml SUVpeak sphere',
        intensityContext: {
          modality: 'PT',
          valueType: 'SUVbw',
          unit: 'SUVbw',
          label: 'g/ml (SUVbw)',
          quantitative: true
        }
      }
    })
    const wrapper = mount(MprSegmentationPanel, {
      props: {
        config: {
          ...createConfig(region),
          intensityContext: region.stats?.intensityContext
        },
        petInfo: {
          seriesId: 'pet-series',
          sourceUnit: 'BQML',
          sourceUnitLabel: 'BQML',
          petUnit: 'SUVbw',
          petUnitLabel: 'g/ml (SUVbw)',
          quantitative: true
        }
      },
      global: {
        stubs: {
          AppIcon: true
        }
      }
    })

    expect(wrapper.text()).not.toContain('Segmented PET region is smaller')
    const peakCell = wrapper.findAll('.mpr-segmentation-panel__metric-cell').find((cell) => cell.text().includes('SUVpeak'))
    expect(peakCell?.text()).toContain('SUVpeak')
    expect(peakCell?.find('.mpr-segmentation-panel__metric-label').classes() ?? []).not.toContain('uppercase')
    const helpButton = peakCell?.find('.mpr-segmentation-panel__metric-help-button')
    expect(helpButton?.attributes('title')).toContain('分割区域小于 1.0 ml，无法计算 SUVpeak。')

    await helpButton?.trigger('click')

    const help = wrapper.get('[data-testid="mpr-threshold-metric-help-r1-peak"]')
    expect(help.text()).toContain('1.0 ml')
    expect(help.text()).toContain('分割区域小于 1.0 ml，无法计算 SUVpeak。')

    document.body.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await flushPromises()

    expect(wrapper.find('[data-testid="mpr-threshold-metric-help-r1-peak"]').exists()).toBe(false)
  })

  it('uses volume bounds to limit PET threshold depth', async () => {
    const plane: MprPlaneInfo = {
      viewport: 'mpr-ax',
      centerWorld: [0, 0, 0],
      cursorCenterWorld: [0, 0, 0],
      rowWorld: [0, 1, 0],
      colWorld: [0, 0, 1],
      normalWorld: [1, 0, 0],
      pixelSpacingRowMm: 1,
      pixelSpacingColMm: 1,
      pixelSpacingNormalMm: 1,
      outputShape: [20, 20],
      volumeBoundsWorld: [
        [-10, -10, -10],
        [-10, -10, 10],
        [-10, 10, -10],
        [-10, 10, 10],
        [10, -10, -10],
        [10, -10, 10],
        [10, 10, -10],
        [10, 10, 10]
      ],
      row: [0, 1, 0],
      col: [0, 0, 1],
      normal: [1, 0, 0],
      imageToCanvasMatrix: null,
      isOblique: false
    }
    const wrapper = mount(MprSegmentationPanel, {
      props: {
        config: createConfig(),
        viewportPlanes: {
          'mpr-ax': plane
        }
      },
      global: {
        stubs: {
          AppIcon: true
        }
      }
    })

    const depthSlider = wrapper.findAll<HTMLInputElement>('input[type="range"]')[1]!
    expect(depthSlider.attributes('max')).toBe('20')
    depthSlider.element.value = '30'
    await depthSlider.trigger('change')

    expect(wrapper.emitted('configChange')?.at(-1)).toEqual([
      expect.objectContaining({
        thresholdRegions: [
          expect.objectContaining({
            box: expect.objectContaining({ depthMm: 20 })
          })
        ]
      }),
      'end'
    ])
  })

  it('emits optimistic depth moves and preserves the draft through stale props', async () => {
    const wrapper = mount(MprSegmentationPanel, {
      props: {
        config: createConfig()
      },
      global: {
        stubs: {
          AppIcon: true
        }
      }
    })

    const depthSlider = wrapper.findAll<HTMLInputElement>('input[type="range"]')[1]!
    depthSlider.element.value = '42'
    await depthSlider.trigger('input')

    expect(wrapper.emitted('configChange')?.at(-1)).toEqual([
      expect.objectContaining({
        thresholdRegions: [
          expect.objectContaining({
            box: expect.objectContaining({ depthMm: 42 })
          })
        ]
      }),
      'move'
    ])

    await wrapper.setProps({
      config: createConfig(createRegion({ box: { ...createRegion().box, depthMm: 10 } }))
    })
    expect(wrapper.findAll<HTMLInputElement>('input[type="range"]')[1]!.element.value).toBe('42')

    await wrapper.setProps({
      config: createConfig(createRegion({ box: { ...createRegion().box, depthMm: 12 } }))
    })
    expect(wrapper.findAll<HTMLInputElement>('input[type="range"]')[1]!.element.value).toBe('42')
  })

  it('emits optimistic HU slider moves and sends final HU on change', async () => {
    const wrapper = mount(MprSegmentationPanel, {
      props: {
        config: createConfig()
      },
      global: {
        stubs: {
          AppIcon: true
        }
      }
    })

    const huSlider = wrapper.findAll<HTMLInputElement>('input[type="range"]')[0]!
    huSlider.element.value = '420'
    await huSlider.trigger('input')

    expect(wrapper.emitted('configChange')?.at(-1)).toEqual([
      expect.objectContaining({
        thresholdRegions: [
          expect.objectContaining({
            thresholdHu: 420
          })
        ]
      }),
      'move'
    ])

    huSlider.element.value = '430'
    await huSlider.trigger('change')

    expect(wrapper.emitted('configChange')?.at(-1)).toEqual([
      expect.objectContaining({
        thresholdRegions: [
          expect.objectContaining({
            thresholdHu: 430
          })
        ]
      }),
      'end'
    ])
  })

  it('optimistically updates PET percent threshold and preserves ready metrics while dragging', async () => {
    const intensityContext = {
      modality: 'PT',
      valueType: 'SUVbw',
      unit: 'SUVbw',
      label: 'g/ml (SUVbw)',
      quantitative: true
    } as const
    const readyStats = {
      status: 'ready' as const,
      huMean: null,
      huMin: null,
      huMax: null,
      huStdDev: null,
      valueMean: 0.84,
      valueMin: 0.58,
      valueMax: 1.45,
      valueStdDev: 0.23,
      volumeCm3: 0.02,
      mtvCm3: 0.02,
      sampleCount: 86,
      effectiveThresholdHu: null,
      effectiveThresholdValue: 0.58,
      intensityContext
    }
    const region = createRegion({
      thresholdMode: 'percentMax',
      thresholdPercentMax: 40,
      thresholdValue: 0.58,
      stats: readyStats
    })
    const wrapper = mount(MprSegmentationPanel, {
      props: {
        config: {
          ...createConfig(region),
          intensityContext
        },
        petInfo: {
          seriesId: 'pet-series',
          sourceUnit: 'BQML',
          sourceUnitLabel: 'BQML',
          petUnit: 'SUVbw',
          petUnitLabel: 'g/ml (SUVbw)',
          quantitative: true
        }
      },
      global: {
        stubs: {
          AppIcon: true
        }
      }
    })

    const thresholdSlider = wrapper.get<HTMLInputElement>(
      '.mpr-segmentation-panel__adjust-row--threshold input[type="range"]'
    )
    thresholdSlider.element.value = '25'
    await thresholdSlider.trigger('input')

    expect(thresholdSlider.element.value).toBe('25')
    expect(wrapper.emitted('configChange')?.at(-1)).toEqual([
      expect.objectContaining({
        thresholdRegions: [
          expect.objectContaining({
            thresholdMode: 'percentMax',
            thresholdPercentMax: 25,
            stats: expect.objectContaining({
              status: 'ready',
              valueMean: 0.84,
              valueMin: 0.58,
              valueMax: 1.45,
              sampleCount: 86
            })
          })
        ]
      }),
      'move'
    ])

    thresholdSlider.element.value = '30'
    await thresholdSlider.trigger('change')
    expect(wrapper.emitted('configChange')?.at(-1)).toEqual([
      expect.objectContaining({
        thresholdRegions: [
          expect.objectContaining({
            thresholdPercentMax: 30,
            stats: null
          })
        ]
      }),
      'end'
    ])
  })

  it('sends the final depth immediately without a trailing move', async () => {
    vi.useFakeTimers()
    const wrapper = mount(MprSegmentationPanel, {
      props: {
        config: createConfig()
      },
      global: {
        stubs: {
          AppIcon: true
        }
      }
    })

    const depthSlider = wrapper.findAll<HTMLInputElement>('input[type="range"]')[1]!
    depthSlider.element.value = '32'
    await depthSlider.trigger('input')
    depthSlider.element.value = '36'
    await depthSlider.trigger('change')

    expect(wrapper.emitted('configChange')?.at(-1)).toEqual([
      expect.objectContaining({
        thresholdRegions: [
          expect.objectContaining({
            box: expect.objectContaining({ depthMm: 36 })
          })
        ]
      }),
      'end'
    ])

    expect(wrapper.emitted('configChange')).toHaveLength(2)
  })

  it('recognizes the absolute mode echoed by CT and replaces both percentage aliases on the next edit', async () => {
    const wrapper = mount(MprSegmentationPanel, {
      props: {
        config: createConfig(createRegion({
          thresholdMode: 'absolute', thresholdValue: 21, thresholdPercentile: 80, thresholdPercentMax: 80
        }))
      },
      global: { stubs: { AppIcon: true } }
    })
    const toggles = wrapper.findAll('.mpr-segmentation-panel__record-mode button')
    expect(toggles[0]?.attributes('aria-pressed')).toBe('true')
    expect(toggles[1]?.attributes('aria-pressed')).toBe('false')
    await toggles[1]!.trigger('click')
    const committed = wrapper.emitted<[MprSegmentationConfig, string]>('configChange')!.at(-1)!
    expect(committed[1]).toBe('end')
    expect(committed[0].thresholdRegions[0]?.thresholdMode).toBe('percentile')
    await wrapper.setProps({ config: committed[0] })
    expect(toggles[1]?.attributes('aria-pressed')).toBe('true')
    const slider = wrapper.findAll<HTMLInputElement>('input[type="range"]')[0]!
    slider.element.value = '23.5'
    await slider.trigger('change')
    expect(wrapper.emitted('configChange')?.at(-1)).toEqual([
      expect.objectContaining({ thresholdRegions: [
        expect.objectContaining({
          thresholdMode: 'percentile', thresholdPercentile: 23.5, thresholdPercentMax: 23.5,
          thresholdValue: 21
        })
      ] }),
      'end'
    ])
    wrapper.unmount()
  })

  it('edits an existing CT percent-of-maximum setting without converting it to a percentile', async () => {
    const config = createConfig(createRegion({ thresholdMode: 'percentMax', thresholdPercentMax: 40, thresholdPercentile: 80 }))
    const wrapper = mount(MprSegmentationPanel, { props: { config }, global: { stubs: { AppIcon: true } } })
    const input = wrapper.get<HTMLInputElement>('.mpr-segmentation-panel__adjust-row--threshold input[type=number]')
    expect(wrapper.get('[data-testid="mpr-threshold-summary-primary-r1"]').text()).toContain('40.0% 区域最大值')
    expect(input.element.valueAsNumber).toBe(40)
    await input.setValue('30')
    expect(wrapper.emitted('configChange')?.at(-1)?.[0]).toMatchObject({
      thresholdRegions: [{ thresholdMode: 'percentMax', thresholdPercentMax: 30, thresholdPercentile: 30 }]
    })
    wrapper.unmount()
  })

  it('emits percentile mode changes from the compact header toggle', async () => {
    const wrapper = mount(MprSegmentationPanel, {
      props: {
        config: createConfig()
      },
      global: {
        stubs: {
          AppIcon: true
        }
      }
    })

    const percentButton = wrapper.findAll('button').find((button) => button.text() === '%')
    expect(percentButton).toBeTruthy()
    await percentButton!.trigger('click')

    expect(wrapper.emitted('configChange')?.at(-1)).toEqual([
      expect.objectContaining({
        thresholdRegions: [
          expect.objectContaining({
            thresholdMode: 'percentile'
          })
        ]
      }),
      'end'
    ])
  })

  it('shows processing status inside the panel only', async () => {
    const wrapper = mount(MprSegmentationPanel, {
      props: {
        config: createConfig(),
        isProcessing: true
      },
      global: {
        stubs: {
          AppIcon: true
        }
      }
    })

    const status = wrapper.find('[data-testid="mpr-segmentation-processing"]')
    expect(status.exists()).toBe(true)
    expect(status.text()).toBe('更新中')
    expect(status.attributes('role')).toBe('status')
    expect(status.attributes('aria-hidden')).toBe('false')
    await wrapper.setProps({ isProcessing: false })
    expect(status.attributes('aria-hidden')).toBe('true')
  })

  it('renders localized labels and shows the depth unit', async () => {
    const preferences = useUiPreferences()
    const zhWrapper = mount(MprSegmentationPanel, {
      props: {
        config: createConfig()
      },
      global: {
        stubs: {
          AppIcon: true
        }
      }
    })

    expect(zhWrapper.text()).toContain('阈值分割与球形 VOI')
    expect(zhWrapper.text()).toContain('深度')
    expect(zhWrapper.text()).toContain('mm')

    preferences.setLocale('en-US')
    await zhWrapper.vm.$nextTick()

    expect(zhWrapper.text()).toContain('Threshold regions and spherical VOI')
    expect(zhWrapper.text()).toContain('Depth')
  })

  it('renders as an embedded dock panel without floating drag or close affordances', () => {
    const wrapper = mount(MprSegmentationPanel, {
      props: {
        config: createConfig(),
        embedded: true
      },
      global: {
        stubs: {
          AppIcon: true
        }
      }
    })

    expect(wrapper.classes()).toContain('mpr-segmentation-panel--embedded')
    expect(wrapper.classes()).not.toContain('mpr-segmentation-panel--floating')
    expect(wrapper.classes()).not.toContain('fixed')
    expect(wrapper.attributes('style') ?? '').not.toContain('left:')
    expect(wrapper.attributes('style') ?? '').not.toContain('top:')
    expect(wrapper.find('[data-testid="mpr-segmentation-panel-drag-handle"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="mpr-segmentation-close"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="mpr-segmentation-import"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="mpr-segmentation-export"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="mpr-segmentation-record-list"]').classes()).toContain('max-h-none')
  })

  it('renders embedded threshold and VOI mode tabs and switches the visible mode', async () => {
    const wrapper = mount(MprSegmentationPanel, {
      props: {
        config: createConfig(),
        embedded: true
      },
      global: {
        stubs: {
          AppIcon: true
        }
      }
    })

    expect(wrapper.find('[data-testid="mpr-segmentation-mode-tabs"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="mpr-segmentation-mode-threshold"]').text()).toContain('阈值分割')
    expect(wrapper.find('[data-testid="mpr-segmentation-mode-voi"]').text()).toContain('VOI')
    expect(wrapper.find('[data-testid="mpr-segmentation-mode-threshold"] .mpr-segmentation-panel__mode-label').exists()).toBe(true)
    expect(wrapper.find('[data-testid="mpr-segmentation-mode-threshold"] .mpr-segmentation-panel__mode-count').text()).toBe('1')
    expect(wrapper.find('[data-testid="mpr-threshold-select-r1"]').isVisible()).toBe(true)

    await wrapper.find('[data-testid="mpr-segmentation-mode-voi"]').trigger('click')
    await flushPromises()

    expect(wrapper.emitted('modeChange')?.at(-1)).toEqual(['segmentation:voi'])
    expect(wrapper.find('[data-testid="mpr-threshold-select-r1"]').exists()).toBe(false)
    expect(wrapper.text()).toContain('在 VOI 模式中绘制圆形区域')
  })

  it('uses theme-safe footer actions without hard-coded rose text classes', () => {
    const wrapper = mount(MprSegmentationPanel, {
      props: {
        config: createConfig(createRegion()),
        embedded: true,
        mobile: true
      },
      global: {
        stubs: {
          AppIcon: true
        }
      }
    })

    expect(wrapper.classes()).toContain('mpr-segmentation-panel--mobile')
    const clearCurrent = wrapper.get('[data-testid="mpr-segmentation-clear-current"]')
    const clearAll = wrapper.get('[data-testid="mpr-segmentation-clear-all"]')

    expect(wrapper.find('[data-testid="mpr-segmentation-footer"]').exists()).toBe(true)
    expect(clearCurrent.classes()).toContain('mpr-segmentation-panel__clear-button')
    expect(clearAll.classes()).toContain('mpr-segmentation-panel__clear-button--danger')
    expect(clearAll.attributes('class')).not.toContain('text-rose')
    expect(clearAll.attributes('class')).not.toContain('border-white')
    expect(clearCurrent.find('.mpr-segmentation-panel__clear-label').exists()).toBe(true)
    expect(clearAll.find('.mpr-segmentation-panel__clear-label').exists()).toBe(true)
    expect(wrapper.get('[data-testid="mpr-segmentation-record-list"]').classes()).toContain('overflow-y-auto')
    expect(wrapper.get('[data-testid="mpr-threshold-metrics-r1"]').classes()).toContain('mpr-segmentation-panel__metrics')
    expect(wrapper.get('[data-testid="mpr-threshold-metrics-r1"]').find('.mpr-segmentation-panel__metric-label').exists()).toBe(true)
    expect(wrapper.get('[data-testid="mpr-threshold-metrics-r1"]').find('.mpr-segmentation-panel__metric-value').exists()).toBe(true)
    expect(wrapper.findAll('.mpr-segmentation-panel__adjust-row')).toHaveLength(2)
    expect(wrapper.find('.mpr-segmentation-panel__adjust-row--with-unit').exists()).toBe(true)
    expect(wrapper.find('.mpr-segmentation-panel__adjust-row--threshold .mpr-segmentation-panel__record-mode').exists()).toBe(true)
    expect(wrapper.get('[data-testid="mpr-threshold-label-r1"]').classes()).toContain('mpr-segmentation-panel__description-input')
    expect(wrapper.find('.mpr-segmentation-panel__adjust-slider').exists()).toBe(true)
    expect(wrapper.find('.mpr-segmentation-panel__adjust-input').exists()).toBe(true)
  })

  it('clears only the active mobile segmentation mode and keeps the other mode intact', async () => {
    const region = createRegion()
    const sphere = createVoiSphere()
    const wrapper = mount(MprSegmentationPanel, {
      props: {
        config: {
          ...createConfig(region),
          voiSpheres: [sphere],
          voiSphere: sphere
        },
        embedded: true,
        mobile: true
      },
      global: {
        stubs: {
          AppIcon: true
        }
      }
    })

    await wrapper.get('[data-testid="mpr-segmentation-clear-current"]').trigger('click')

    expect(wrapper.emitted('configChange')?.at(-1)).toEqual([
      expect.objectContaining({
        enabled: true,
        thresholdRegions: [],
        voiSpheres: [expect.objectContaining({ id: 'v1' })]
      }),
      'end'
    ])

    await wrapper.setProps({
      config: {
        ...createMixedConfig(),
        thresholdRegions: [region],
        voiSpheres: [sphere],
        voiSphere: sphere
      }
    })
    await wrapper.get('[data-testid="mpr-segmentation-mode-voi"]').trigger('click')
    await wrapper.get('[data-testid="mpr-segmentation-clear-current"]').trigger('click')

    expect(wrapper.emitted('configChange')?.at(-1)).toEqual([
      expect.objectContaining({
        enabled: true,
        thresholdRegions: [expect.objectContaining({ id: 'r1' })],
        selectedVoi: false,
        selectedVoiId: null,
        voiSpheres: [],
        voiSphere: null
      }),
      'end'
    ])
    expect(wrapper.emitted('modeChange')?.at(-1)).toEqual(['segmentation:voi'])
  })

  it('clears threshold and VOI items together from mobile all clear', async () => {
    const region = createRegion()
    const sphere = createVoiSphere()
    const wrapper = mount(MprSegmentationPanel, {
      props: {
        config: {
          ...createMixedConfig(),
          thresholdRegions: [region],
          voiSpheres: [sphere],
          voiSphere: sphere
        },
        embedded: true,
        mobile: true
      },
      global: {
        stubs: {
          AppIcon: true
        }
      }
    })

    await wrapper.get('[data-testid="mpr-segmentation-clear-all"]').trigger('click')

    expect(wrapper.emitted('configChange')?.at(-1)).toEqual([
      expect.objectContaining({
        enabled: true,
        thresholdRegions: [],
        voiSpheres: []
      }),
      'end'
    ])
  })

  it('keeps embedded threshold metrics structurally stable while stats are loading and ready', async () => {
    const wrapper = mount(MprSegmentationPanel, {
      props: {
        config: createConfig(createRegion({ stats: null })),
        embedded: true
      },
      global: {
        stubs: {
          AppIcon: true
        }
      }
    })

    const loadingMetrics = wrapper.find('[data-testid="mpr-threshold-metrics-r1"]')
    expect(loadingMetrics.exists()).toBe(true)
    expect(loadingMetrics.findAll('.rounded-lg')).toHaveLength(7)
    expect(loadingMetrics.text()).toContain('--')
    expect(wrapper.find('[data-testid="mpr-threshold-summary-r1"]').text()).toContain('HU > 300')
    expect(wrapper.find('[data-testid="mpr-threshold-summary-r1"]').classes().join(' ')).not.toContain('truncate')

    await wrapper.setProps({
      config: createConfig()
    })

    const readyMetrics = wrapper.find('[data-testid="mpr-threshold-metrics-r1"]')
    expect(readyMetrics.findAll('.rounded-lg')).toHaveLength(7)
    expect(readyMetrics.text()).toContain('120.00')
    expect(readyMetrics.text()).toContain('1.20 cm3')
  })

  it('shows embedded VOI metrics in the VOI tab without rendering threshold controls', () => {
    const sphere = {
      ...createVoiSphere(),
      stats: {
        huMean: 10,
        huMin: 1,
        huMax: 30,
        huStdDev: 3,
        volumeCm3: 2,
        sampleCount: 9
      }
    }
    const wrapper = mount(MprSegmentationPanel, {
      props: {
        config: {
          ...createMixedConfig(),
          thresholdRegions: [createRegion()],
          voiSpheres: [sphere],
          voiSphere: sphere
        },
        embedded: true
      },
      global: {
        stubs: {
          AppIcon: true
        }
      }
    })

    expect(wrapper.find('[data-testid="mpr-segmentation-mode-voi"]').classes()).toContain('bg-[var(--theme-accent)]')
    expect(wrapper.find('[data-testid="mpr-threshold-select-r1"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="mpr-voi-select-v1"]').isVisible()).toBe(true)
    expect(wrapper.find('[data-testid="mpr-voi-metrics-v1"]').findAll('.rounded-lg')).toHaveLength(6)
    expect(wrapper.findAll('input[type="range"]')).toHaveLength(0)
  })

  it('updates threshold and VOI display attributes without clearing stats or recomputing', async () => {
    const regionStats = createRegion().stats
    const sphereStats = {
      huMean: 10,
      huMin: 1,
      huMax: 30,
      huStdDev: 3,
      volumeCm3: 2,
      sampleCount: 9
    }
    const sphere = createVoiSphere()
    const wrapper = mount(MprSegmentationPanel, {
      props: {
        config: {
          ...createMixedConfig(),
          thresholdRegions: [createRegion({ stats: regionStats })],
          voiSpheres: [{ ...sphere, stats: sphereStats }],
          voiSphere: { ...sphere, stats: sphereStats }
        }
      },
      global: {
        stubs: {
          AppIcon: true
        }
      }
    })

    const regionColor = wrapper.find<HTMLInputElement>('[data-testid="mpr-threshold-color-r1"]')
    regionColor.element.value = '#00ff00'
    await regionColor.trigger('input')

    expect(wrapper.emitted('configChange')?.at(-1)).toEqual([
      expect.objectContaining({
        selectedRegionId: null,
        selectedVoi: true,
        selectedVoiId: 'v1',
        thresholdRegions: [
          expect.objectContaining({
            color: '#00ff00',
            stats: expect.objectContaining({
              ...regionStats,
              status: 'ready'
            })
          })
        ]
      }),
      'style'
    ])

    const regionLabel = wrapper.find<HTMLInputElement>('[data-testid="mpr-threshold-label-r1"]')
    regionLabel.element.value = 'liver threshold'
    await regionLabel.trigger('input')

    expect(wrapper.emitted('configChange')?.at(-1)).toEqual([
      expect.objectContaining({
        selectedRegionId: null,
        selectedVoi: true,
        selectedVoiId: 'v1',
        thresholdRegions: [
          expect.objectContaining({
            label: 'liver threshold',
            stats: expect.objectContaining({
              ...regionStats,
              status: 'ready'
            })
          })
        ]
      }),
      'style'
    ])

    const voiColor = wrapper.find<HTMLInputElement>('[data-testid="mpr-voi-color-v1"]')
    voiColor.element.value = '#ffcc00'
    await voiColor.trigger('input')

    expect(wrapper.emitted('configChange')?.at(-1)).toEqual([
      expect.objectContaining({
        selectedRegionId: null,
        selectedVoi: true,
        selectedVoiId: 'v1',
        voiSpheres: [
          expect.objectContaining({
            color: '#ffcc00',
            stats: sphereStats
          })
        ]
      }),
      'style'
    ])

    const voiLabel = wrapper.find<HTMLInputElement>('[data-testid="mpr-voi-label-v1"]')
    voiLabel.element.value = 'target voi'
    await voiLabel.trigger('input')

    expect(wrapper.emitted('configChange')?.at(-1)).toEqual([
      expect.objectContaining({
        selectedRegionId: null,
        selectedVoi: true,
        selectedVoiId: 'v1',
        voiSpheres: [
          expect.objectContaining({
            label: 'target voi',
            stats: sphereStats
          })
        ]
      }),
      'style'
    ])
  })

  it('updates a non-active VOI display attribute without changing the selected threshold', async () => {
    const wrapper = mount(MprSegmentationPanel, {
      props: {
        config: {
          ...createMixedConfig(),
          selectedRegionId: 'r1',
          selectedVoi: false,
          selectedVoiId: null
        }
      },
      global: {
        stubs: {
          AppIcon: true
        }
      }
    })

    const voiLabel = wrapper.find<HTMLInputElement>('[data-testid="mpr-voi-label-v1"]')
    voiLabel.element.value = 'background voi'
    await voiLabel.trigger('input')

    expect(wrapper.emitted('configChange')?.at(-1)).toEqual([
      expect.objectContaining({
        selectedRegionId: 'r1',
        selectedVoi: false,
        selectedVoiId: null,
        voiSpheres: [
          expect.objectContaining({
            label: 'background voi'
          })
        ]
      }),
      'style'
    ])
  })

  it('drags the panel by the header handle', async () => {
    const wrapper = mount(MprSegmentationPanel, {
      props: {
        config: createConfig()
      },
      global: {
        stubs: {
          AppIcon: true
        }
      }
    })

    Object.defineProperty(wrapper.element, 'offsetWidth', { value: 320, configurable: true })
    Object.defineProperty(wrapper.element, 'offsetHeight', { value: 240, configurable: true })
    vi.spyOn(wrapper.element, 'getBoundingClientRect').mockReturnValue({
      bottom: 320,
      height: 240,
      left: 500,
      right: 820,
      top: 80,
      width: 320,
      x: 500,
      y: 80,
      toJSON: () => ({})
    } as DOMRect)

    const handle = wrapper.find('[data-testid="mpr-segmentation-panel-drag-handle"]')
    const down = new Event('pointerdown', { bubbles: true, cancelable: true }) as PointerEvent
    Object.defineProperties(down, {
      button: { value: 0 },
      clientX: { value: 510 },
      clientY: { value: 90 },
      pointerId: { value: 7 }
    })
    handle.element.dispatchEvent(down)
    await wrapper.vm.$nextTick()

    const move = new Event('pointermove') as PointerEvent
    Object.defineProperties(move, {
      clientX: { value: 410 },
      clientY: { value: 130 },
      pointerId: { value: 7 }
    })
    window.dispatchEvent(move)
    await wrapper.vm.$nextTick()

    expect(wrapper.attributes('style')).toContain('left: 400px')
    expect(wrapper.attributes('style')).toContain('top: 120px')
  })

  it('selects a threshold region from the panel and clears VOI selection', async () => {
    const wrapper = mount(MprSegmentationPanel, {
      props: {
        config: createMixedConfig()
      },
      global: {
        stubs: {
          AppIcon: true
        }
      }
    })

    const selectButton = wrapper.find('[data-testid="mpr-threshold-select-r1"]')
    expect(selectButton.exists()).toBe(true)
    await selectButton.trigger('click')

    expect(wrapper.emitted('modeChange')?.at(-1)).toEqual(['segmentation:threshold', 'mpr-ax'])
    expect(wrapper.emitted('configChange')?.at(-1)).toEqual([
      expect.objectContaining({
        selectedRegionId: 'r1',
        selectedVoi: false,
        selectedVoiId: null
      }),
      'select'
    ])
  })

  it('keeps the current VOI active when deleting an unselected threshold region', async () => {
    const wrapper = mount(MprSegmentationPanel, {
      props: {
        config: createMixedConfig()
      },
      global: {
        stubs: {
          AppIcon: true
        }
      }
    })

    await wrapper.find('[data-testid="mpr-threshold-delete-r1"]').trigger('click')

    expect(wrapper.emitted('configChange')?.at(-1)).toEqual([
      expect.objectContaining({
        selectedRegionId: null,
        selectedVoi: true,
        selectedVoiId: 'v1',
        thresholdRegions: []
      }),
      'end'
    ])
  })

  it('selects the next VOI when deleting the active VOI', async () => {
    const sphere = createVoiSphere()
    const secondSphere = createSecondVoiSphere()
    const wrapper = mount(MprSegmentationPanel, {
      props: {
        config: {
          ...createMixedConfig(),
          selectedVoi: true,
          selectedVoiId: sphere.id,
          voiSpheres: [sphere, secondSphere],
          voiSphere: sphere
        }
      },
      global: {
        stubs: {
          AppIcon: true
        }
      }
    })

    await wrapper.find('[data-testid="mpr-voi-delete-v1"]').trigger('click')

    expect(wrapper.emitted('configChange')?.at(-1)).toEqual([
      expect.objectContaining({
        selectedRegionId: null,
        selectedVoi: true,
        selectedVoiId: 'v2',
        voiSpheres: [secondSphere],
        voiSphere: secondSphere
      }),
      'end'
    ])
  })

  it('does not expand threshold controls while a VOI is selected', () => {
    const wrapper = mount(MprSegmentationPanel, {
      props: {
        config: createMixedConfig()
      },
      global: {
        stubs: {
          AppIcon: true
        }
      }
    })

    expect(wrapper.findAll('input[type="range"]')).toHaveLength(0)
  })

  it('selects a VOI from the panel and requests VOI mode', async () => {
    const wrapper = mount(MprSegmentationPanel, {
      props: {
        config: {
          ...createMixedConfig(),
          selectedVoi: false,
          selectedVoiId: null
        }
      },
      global: {
        stubs: {
          AppIcon: true
        }
      }
    })

    await wrapper.find('[data-testid="mpr-voi-select-v1"]').trigger('click')

    expect(wrapper.emitted('modeChange')?.at(-1)).toEqual(['segmentation:voi'])
    expect(wrapper.emitted('configChange')?.at(-1)).toEqual([
      expect.objectContaining({
        selectedRegionId: null,
        selectedVoi: true,
        selectedVoiId: 'v1'
      }),
      'select'
    ])
  })

  it('does not let a selection draft hide later VOI updates from props', async () => {
    const wrapper = mount(MprSegmentationPanel, {
      props: {
        config: createMixedConfig()
      },
      global: {
        stubs: {
          AppIcon: true
        }
      }
    })

    await wrapper.find('[data-testid="mpr-threshold-select-r1"]').trigger('click')
    expect(wrapper.emitted('configChange')?.at(-1)?.[1]).toBe('select')

    const sphere = createVoiSphere()
    const secondSphere = createSecondVoiSphere()
    await wrapper.setProps({
      config: {
        ...createMixedConfig(),
        selectedRegionId: 'r1',
        selectedVoi: false,
        selectedVoiId: null,
        voiSpheres: [sphere, secondSphere],
        voiSphere: sphere
      }
    })

    expect(wrapper.find('[data-testid="mpr-voi-select-v2"]').exists()).toBe(true)
  })

  it('renders import/export controls and selects all segmentation items in the export dialog by default', async () => {
    const wrapper = mount(MprSegmentationPanel, {
      props: {
        config: createMixedConfig()
      },
      global: {
        stubs: {
          AppIcon: true
        }
      }
    })

    expect(wrapper.find('[data-testid="mpr-segmentation-import"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="mpr-segmentation-export"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="mpr-threshold-export-r1"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="mpr-voi-export-v1"]').exists()).toBe(false)

    await wrapper.find('[data-testid="mpr-segmentation-export"]').trigger('click')
    await flushPromises()

    expect(document.body.querySelector<HTMLInputElement>('[data-testid="mpr-export-dialog-threshold-r1"]')?.checked).toBe(true)
    expect(document.body.querySelector<HTMLInputElement>('[data-testid="mpr-export-dialog-voi-v1"]')?.checked).toBe(true)
  })

  it('uses a description placeholder for empty segmentation labels', () => {
    const voi = { ...createVoiSphere(), label: '' }
    const wrapper = mount(MprSegmentationPanel, {
      props: {
        config: {
          ...createMixedConfig(),
          thresholdRegions: [createRegion({ label: '' })],
          voiSpheres: [voi],
          voiSphere: voi
        }
      },
      global: {
        stubs: {
          AppIcon: true
        }
      }
    })

    expect(wrapper.find<HTMLInputElement>('[data-testid="mpr-threshold-label-r1"]').element.placeholder).toBe('描述信息')
    expect(wrapper.find<HTMLInputElement>('[data-testid="mpr-threshold-label-r1"]').element.value).toBe('')
    expect(wrapper.find<HTMLInputElement>('[data-testid="mpr-voi-label-v1"]').element.placeholder).toBe('描述信息')
    expect(wrapper.find<HTMLInputElement>('[data-testid="mpr-voi-label-v1"]').element.value).toBe('')
  })

  it('keeps segmentation records inside a scrolling list area', () => {
    const wrapper = mount(MprSegmentationPanel, {
      props: {
        config: createMixedConfig()
      },
      global: {
        stubs: {
          AppIcon: true
        }
      }
    })

    const list = wrapper.find('[data-testid="mpr-segmentation-record-list"]')
    expect(list.exists()).toBe(true)
    expect(list.classes()).toContain('overflow-y-auto')
    expect(list.attributes('class')).toContain('max-h-')
  })

  it('exports only selected items and omits stats from the sidecar', async () => {
    const voi = {
      ...createVoiSphere(),
      stats: {
        huMean: 10,
        huMin: 5,
        huMax: 20,
        huStdDev: 3,
        volumeCm3: 4.5,
        sampleCount: 8
      }
    }
    const wrapper = mount(MprSegmentationPanel, {
      props: {
        config: {
          ...createMixedConfig(),
          voiSpheres: [voi],
          voiSphere: voi
        },
        seriesId: 'series-a',
        seriesLabel: 'Chest CT'
      },
      global: {
        stubs: {
          AppIcon: true
        }
      }
    })

    await wrapper.find('[data-testid="mpr-segmentation-export"]').trigger('click')
    await flushPromises()

    const dialog = document.body.querySelector('[data-testid="mpr-segmentation-export-confirm-dialog"]')
    expect(dialog?.textContent).toContain('2 / 2')
    expect(dialog?.textContent).not.toContain('将使用当前平台的默认下载或导出流程。')
    expect(document.body.querySelector('[data-testid="mpr-export-dialog-threshold-metrics-r1"]')?.textContent).toContain('mean 120.00')
    expect(document.body.querySelector('[data-testid="mpr-export-dialog-voi-metrics-v1"]')?.textContent).toContain('mean 10.00')
    const thresholdLabel = document.body.querySelector<HTMLInputElement>('[data-testid="mpr-export-dialog-threshold-label-r1"]')
    thresholdLabel!.value = 'Export threshold'
    thresholdLabel!.dispatchEvent(new Event('input', { bubbles: true }))
    await flushPromises()
    const voiExport = document.body.querySelector<HTMLInputElement>('[data-testid="mpr-export-dialog-voi-v1"]')
    expect(voiExport?.checked).toBe(true)
    voiExport!.checked = false
    voiExport!.dispatchEvent(new Event('change', { bubbles: true }))
    await flushPromises()
    expect(dialog?.textContent).toContain('1 / 2')
    const fileNameInput = document.body.querySelector<HTMLInputElement>('[data-testid="mpr-segmentation-export-file-name-stem-input"]')
    expect(fileNameInput?.value).toMatch(/^dicomvision-mpr-segmentation-\d{8}-\d{6}$/)
    expect(fileNameInput?.value).not.toContain('.dvsseg.json')
    expect(document.body.querySelector('[data-testid="mpr-segmentation-export-file-name-suffix"]')?.textContent).toContain('.dvsseg.json')
    fileNameInput!.value = 'custom-segmentation'
    fileNameInput!.dispatchEvent(new Event('input', { bubbles: true }))
    expect(saveBinaryFileMock).not.toHaveBeenCalled()
    document.body.querySelector<HTMLButtonElement>('[data-testid="mpr-segmentation-export-confirm-submit"]')?.click()
    await flushPromises()

    expect(saveBinaryFileMock).toHaveBeenCalledTimes(1)
    const payload = saveBinaryFileMock.mock.calls[0]?.[0]
    const sidecar = JSON.parse(new TextDecoder().decode(payload.data))
    expect(payload.fileName).toBe('custom-segmentation.dvsseg.json')
    expect(payload.mimeType).toBe('application/json')
    expect(sidecar.kind).toBe(MPR_SEGMENTATION_SIDECAR_KIND)
    expect(sidecar.source).toEqual({
      dataVersion: volumeRevision,
      intensityUnit: 'HU',
      seriesId: 'series-a',
      seriesLabel: null,
      viewType: 'MPR'
    })
    expect(sidecar.items.thresholdRegions.map((region: MprThresholdRegion) => region.id)).toEqual(['r1'])
    expect(sidecar.items.thresholdRegions[0].label).toBe('Export threshold')
    expect(sidecar.items.voiSpheres).toEqual([])
    expect(sidecar.items.thresholdRegions[0]).not.toHaveProperty('stats')
    expect(dispatchWorkspaceStatusToastMock).toHaveBeenCalledWith('分割文件已导出', 'success', expect.objectContaining({
      filePath: 'C:/exports/segmentation.dvsseg.json'
    }))
  })

  it('falls back to the generated stem when the export name is empty', async () => {
    const wrapper = mount(MprSegmentationPanel, {
      props: {
        config: createMixedConfig()
      },
      global: {
        stubs: {
          AppIcon: true
        }
      }
    })

    await wrapper.find('[data-testid="mpr-segmentation-export"]').trigger('click')
    await flushPromises()

    const fileNameInput = document.body.querySelector<HTMLInputElement>('[data-testid="mpr-segmentation-export-file-name-stem-input"]')
    fileNameInput!.value = '   '
    fileNameInput!.dispatchEvent(new Event('input', { bubbles: true }))
    document.body.querySelector<HTMLButtonElement>('[data-testid="mpr-segmentation-export-confirm-submit"]')?.click()
    await flushPromises()

    expect(saveBinaryFileMock.mock.calls[0]?.[0].fileName).toMatch(/^dicomvision-mpr-segmentation-\d{8}-\d{6}\.dvsseg\.json$/)
  })

  it('disables export confirmation when no dialog items are selected', async () => {
    const wrapper = mount(MprSegmentationPanel, {
      props: {
        config: createMixedConfig()
      },
      global: {
        stubs: {
          AppIcon: true
        }
      }
    })

    await wrapper.find('[data-testid="mpr-segmentation-export"]').trigger('click')
    await flushPromises()

    const thresholdExport = document.body.querySelector<HTMLInputElement>('[data-testid="mpr-export-dialog-threshold-r1"]')
    const voiExport = document.body.querySelector<HTMLInputElement>('[data-testid="mpr-export-dialog-voi-v1"]')
    thresholdExport!.checked = false
    thresholdExport!.dispatchEvent(new Event('change', { bubbles: true }))
    voiExport!.checked = false
    voiExport!.dispatchEvent(new Event('change', { bubbles: true }))
    await flushPromises()

    const submit = document.body.querySelector<HTMLButtonElement>('[data-testid="mpr-segmentation-export-confirm-submit"]')
    expect(document.body.querySelector('[data-testid="mpr-segmentation-export-confirm-dialog"]')).not.toBeNull()
    expect(submit?.disabled).toBe(true)
    expect(saveBinaryFileMock).not.toHaveBeenCalled()
  })

  it('edits the desktop export path before confirming', async () => {
    viewerRuntimeMock.platform = 'desktop'
    chooseCustomExportDirectoryMock.mockResolvedValue({ desktopDirectory: 'E:/chosen' })
    Object.defineProperty(window, 'viewerApi', {
      configurable: true,
      value: {
        getDefaultExportDirectory: vi.fn().mockResolvedValue('D:/exports')
      }
    })
    const wrapper = mount(MprSegmentationPanel, {
      props: {
        config: createMixedConfig()
      },
      global: {
        stubs: {
          AppIcon: true
        }
      }
    })

    await wrapper.find('[data-testid="mpr-segmentation-export"]').trigger('click')
    await flushPromises()

    const dialog = document.body.querySelector('[data-testid="mpr-segmentation-export-confirm-dialog"]')
    expect(dialog?.textContent).toContain('保存位置')
    expect(dialog?.textContent).toContain('文件名')
    const directoryInput = document.body.querySelector<HTMLInputElement>('[data-testid="mpr-segmentation-export-directory-input"]')
    expect(directoryInput?.value).toBe('D:/exports')
    directoryInput!.value = 'E:/manual'
    directoryInput!.dispatchEvent(new Event('input', { bubbles: true }))
    await flushPromises()
    expect(directoryInput?.value).toBe('E:/manual')
    document.body.querySelector<HTMLButtonElement>('[data-testid="mpr-segmentation-export-directory-choose"]')?.click()
    await flushPromises()
    expect(directoryInput?.value).toBe('E:/chosen')
    expect(saveBinaryFileMock).not.toHaveBeenCalled()
    document.body.querySelector<HTMLButtonElement>('[data-testid="mpr-segmentation-export-confirm-submit"]')?.click()
    await flushPromises()

    const payload = saveBinaryFileMock.mock.calls[0]?.[0]
    expect(payload.preference).toEqual(expect.objectContaining({
      desktopDirectory: 'E:/chosen',
      locationMode: 'custom'
    }))
  })

  it('does not export when the confirmation dialog is cancelled', async () => {
    const wrapper = mount(MprSegmentationPanel, {
      props: {
        config: createMixedConfig()
      },
      global: {
        stubs: {
          AppIcon: true
        }
      }
    })

    await wrapper.find('[data-testid="mpr-segmentation-export"]').trigger('click')
    await flushPromises()

    expect(document.body.querySelector('[data-testid="mpr-segmentation-export-confirm-dialog"]')?.textContent).toContain('2 / 2')
    document.body.querySelector<HTMLButtonElement>('[data-testid="mpr-segmentation-export-confirm-cancel"]')?.click()
    await flushPromises()

    expect(document.body.querySelector('[data-testid="mpr-segmentation-export-confirm-dialog"]')).toBeNull()
    expect(saveBinaryFileMock).not.toHaveBeenCalled()
  })

  it('imports a valid sidecar by merging items and clearing imported stats', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(true)
    const sidecar = buildMprSegmentationSidecar({
      config: {
        ...createMixedConfig(),
        thresholdRegions: [createRegion({ id: 'r1', label: 'Imported threshold' })],
        voiSpheres: [createVoiSphere()]
      }
    })
    const wrapper = mount(MprSegmentationPanel, {
      props: {
        config: createMixedConfig()
      },
      global: {
        stubs: {
          AppIcon: true
        }
      }
    })
    const input = wrapper.find<HTMLInputElement>('[data-testid="mpr-segmentation-import-input"]')
    const file = new File([JSON.stringify(sidecar)], 'segmentation.dvsseg.json', { type: 'application/json' })
    Object.defineProperty(input.element, 'files', {
      configurable: true,
      value: [file]
    })

    await wrapper.get('[data-testid="mpr-segmentation-import"]').trigger('click')
    await input.trigger('change')
    await flushPromises()

    expect(wrapper.emitted('modeChange')?.at(-1)).toEqual(['segmentation:threshold', 'mpr-ax'])
    const emitted = wrapper.emitted('configChange')?.at(-1)
    expect(emitted?.[1]).toBe('end')
    const config = emitted?.[0] as MprSegmentationConfig
    expect(config.enabled).toBe(true)
    expect(config.clientRevision).toBe(6)
    expect(config.selectedRegionId).toBe('r1-2')
    expect(config.thresholdRegions.map((region) => region.id)).toEqual(['r1', 'r1-2'])
    expect(config.voiSpheres.map((sphere) => sphere.id)).toEqual(['v1', 'v1-2'])
    expect(config.thresholdRegions[1]?.stats).toBeNull()
    expect(config.voiSpheres[1]?.stats).toBeNull()
    expect(dispatchWorkspaceStatusToastMock).toHaveBeenCalledWith('已导入分割项: 2', 'success')
  })

  it('limits imported sidecar items to the remaining threshold and VOI capacity', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(true)
    const existingRegions = Array.from({ length: MPR_SEGMENTATION_MAX_THRESHOLD_REGIONS - 1 }, (_, index) =>
      createRegion({ id: `r${index + 1}`, label: `${index + 1}` })
    )
    const existingSpheres = Array.from({ length: MPR_SEGMENTATION_MAX_VOI_SPHERES }, (_, index) => ({
      ...createVoiSphere(),
      id: `v${index + 1}`,
      label: `${index + 1}`
    }))
    const currentConfig: MprSegmentationConfig = {
      enabled: true,
      clientRevision: 9,
      selectedRegionId: existingRegions[0]?.id ?? null,
      selectedVoi: false,
      selectedVoiId: null,
      thresholdRegions: existingRegions,
      voiSpheres: existingSpheres,
      voiSphere: existingSpheres[0] ?? null
    }
    const sidecar = buildMprSegmentationSidecar({
      config: {
        ...createMixedConfig(),
        thresholdRegions: [
          createRegion({ id: 'imported-r1' }),
          createRegion({ id: 'imported-r2' }),
          createRegion({ id: 'imported-r3' })
        ],
        voiSpheres: [
          { ...createVoiSphere(), id: 'imported-v1' },
          { ...createVoiSphere(), id: 'imported-v2' }
        ]
      }
    })
    const wrapper = mount(MprSegmentationPanel, {
      props: {
        config: currentConfig
      },
      global: {
        stubs: {
          AppIcon: true
        }
      }
    })
    const input = wrapper.find<HTMLInputElement>('[data-testid="mpr-segmentation-import-input"]')
    Object.defineProperty(input.element, 'files', {
      configurable: true,
      value: [new File([JSON.stringify(sidecar)], 'segmentation.dvsseg.json', { type: 'application/json' })]
    })

    await wrapper.get('[data-testid="mpr-segmentation-import"]').trigger('click')
    await input.trigger('change')
    await flushPromises()

    const emitted = wrapper.emitted('configChange')?.at(-1)
    const config = emitted?.[0] as MprSegmentationConfig
    expect(config.thresholdRegions).toHaveLength(MPR_SEGMENTATION_MAX_THRESHOLD_REGIONS)
    expect(config.voiSpheres).toHaveLength(MPR_SEGMENTATION_MAX_VOI_SPHERES)
    expect(config.thresholdRegions.at(-1)?.id).toBe('imported-r1')
    expect(config.voiSpheres.some((sphere) => sphere.id.startsWith('imported-v'))).toBe(false)
    expect(dispatchWorkspaceStatusToastMock).toHaveBeenCalledWith(expect.stringContaining('4'), 'warning', { durationMs: 6000 })
  })

  function sourcePanel() {
    return mount(MprSegmentationPanel, {
      props: { config: createMixedConfig(), seriesId: 'active', tabKey: 'one' }, global: { stubs: { AppIcon: true } }
    })
  }

  it.each([
    ['known match', 'SUVbw', 'absolute', true, false],
    ['other units', 'kBqml', 'absolute', false, false],
    ['no units', undefined, 'absolute', false, true],
    ['accepted legacy', undefined, 'absolute', true, true],
    ['invalid units', null, 'absolute', false, false],
    ['empty units', '', 'absolute', false, false],
    ['HU cannot be a PET threshold', 'SUVbw', 'hu', false, false],
    ['relative', undefined, 'percentMax', true, false]
  ] as const)('checks PET sidecar units before merging %s', async (_, unit, thresholdMode, accepted, asks) => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(accepted)
    const config = createConfig(createRegion({ thresholdMode, thresholdValue: 3.625, thresholdPercentMax: 40 }))
    config.intensityContext = { modality: 'PT', unit: 'SUVbw', label: 'g/ml (SUVbw)' }
    const wrapper = mount(MprSegmentationPanel, {
      props: { config, seriesId: 'active', tabKey: 'one' }, global: { stubs: { AppIcon: true } }
    })
    const source = { seriesId: 'active', dataVersion: volumeRevision }
    const payload = buildMprSegmentationSidecar({ config, source })
    expect(payload.source.intensityUnit).toBe(thresholdMode === 'percentMax' ? undefined : 'SUVbw')
    const input = wrapper.get<HTMLInputElement>('[data-testid=mpr-segmentation-import-input]')
    const file = new File([JSON.stringify({ ...payload, source: { ...source, intensityUnit: unit } })], 'example.dvsseg.json')
    Object.defineProperty(input.element, 'files', { value: [file] })
    await wrapper.get('[data-testid=mpr-segmentation-import]').trigger('click')
    await input.trigger('change')
    await flushPromises()
    expect(confirm).toHaveBeenCalledTimes(asks ? 1 : 0)
    if (asks) expect(confirm).toHaveBeenCalledWith(expect.stringContaining('SUVbw'))
    expect(wrapper.emitted('configChange')?.length ?? 0).toBe(accepted ? 1 : 0)
    wrapper.unmount()
  })

  it.each([
    ['changed volume', { seriesId: 'active', dataVersion: 'volume::' + 'b'.repeat(64) }, false, false],
    ['null evidence', { seriesId: 'active', dataVersion: null }, false, false],
    ['invalid evidence', { dataVersion: 'wrong' }, false, false],
    ['wrong view', { viewType: 'Stack', dataVersion: volumeRevision }, false, false],
    ['wrong legacy series', { seriesId: 'other' }, false, false],
    ['legacy cancellation', { seriesId: 'active' }, true, false],
    ['legacy confirmation', { seriesId: 'active' }, true, true],
    ['same source after moving it', { seriesId: 'other', dataVersion: volumeRevision }, false, true]
  ] as const)('checks the segmentation source before merging %s', async (_, source, asks, accepted) => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(accepted)
    const wrapper = sourcePanel()
    const sidecar = buildMprSegmentationSidecar({ config: createMixedConfig() })
    const input = wrapper.get<HTMLInputElement>('[data-testid="mpr-segmentation-import-input"]')
    const file = new File([JSON.stringify({ ...sidecar, source })], 'example.dvsseg.json')
    Object.defineProperty(input.element, 'files', { value: [file] })
    await wrapper.get('[data-testid="mpr-segmentation-import"]').trigger('click')
    await input.trigger('change')
    await flushPromises()
    expect(confirm).toHaveBeenCalledTimes(asks ? 1 : 0)
    expect(wrapper.emitted('configChange')?.length ?? 0).toBe(accepted ? 1 : 0)
    if (!asks && !accepted) expect(dispatchWorkspaceStatusToastMock).toHaveBeenCalledWith(
      expect.stringContaining('来源'), 'error', expect.anything())
    wrapper.unmount()
  })

  it('keeps a same-volume chooser usable through decode but waits for an actual paint to merge', async () => {
    const painted = ref<string | null>(volumeRevision)
    readVolume.mockImplementation((_ids: unknown, purpose: string) => purpose === 'choose-import' ? volumeRevision : painted.value)
    const wrapper = sourcePanel()
    const input = wrapper.get<HTMLInputElement>('[data-testid=mpr-segmentation-import-input]')
    const show = vi.spyOn(input.element, 'click')
    const payload = JSON.stringify({ ...buildMprSegmentationSidecar({ config: createMixedConfig() }),
      source: { seriesId: 'active', dataVersion: volumeRevision } })
    Object.defineProperty(input.element, 'files', { value: [{ text: async () => payload }] })
    const button = wrapper.get<HTMLButtonElement>('[data-testid=mpr-segmentation-import]')
    await button.trigger('pointerdown')
    painted.value = null
    await flushPromises()
    expect(button.element.disabled).toBe(false)
    expect(wrapper.get<HTMLButtonElement>('[data-testid=mpr-segmentation-export]').element.disabled).toBe(true)
    await button.trigger('click')
    expect(show).toHaveBeenCalledTimes(1)
    await input.trigger('change')
    await flushPromises()
    expect(wrapper.emitted('configChange')).toBeUndefined()
    painted.value = volumeRevision
    await flushPromises()
    expect(wrapper.emitted('configChange')).toHaveLength(1)
    wrapper.unmount()
  })

  it.each(['tab', 'unmount', 'source', 'preview', 'timeout', 'replacement'])(
    'does not submit a delayed file choice after %s', async cause => {
      const painted = ref<string | null>(volumeRevision)
      const picker = ref<string | null>(volumeRevision)
      readVolume.mockImplementation((_ids: unknown, purpose: string) =>
        purpose === 'choose-import' ? picker.value : painted.value)
      const wrapper = sourcePanel()
      const input = wrapper.get<HTMLInputElement>('[data-testid=mpr-segmentation-import-input]')
      const payload = JSON.stringify({ ...buildMprSegmentationSidecar({ config: createMixedConfig() }),
        source: { seriesId: 'active', dataVersion: volumeRevision } })
      Object.defineProperty(input.element, 'files', { value: [{ text: async () => payload }] })
      const button = wrapper.get('[data-testid=mpr-segmentation-import]')
      await button.trigger('click')
      painted.value = null
      if (cause === 'timeout') vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      await input.trigger('change')
      await flushPromises()
      expect(wrapper.emitted('configChange')).toBeUndefined()
      if (cause === 'unmount') wrapper.unmount()
      if (cause === 'tab') await wrapper.setProps({ tabKey: 'two' })
      if (cause === 'source') picker.value = 'volume::' + 'b'.repeat(64)
      if (cause === 'timeout') await vi.advanceTimersByTimeAsync(3500)
      if (cause === 'preview') await wrapper.setProps({ previewing: true })
      if (cause === 'replacement') await button.trigger('click')
      await flushPromises()
      if (cause === 'preview') await wrapper.setProps({ previewing: false })
      painted.value = picker.value = volumeRevision
      await flushPromises()
      expect(wrapper.emitted('modeChange')).toBeUndefined()
      expect(wrapper.emitted('configChange')).toBeUndefined()
      if (cause !== 'unmount') wrapper.unmount()
    }
  )

  it('retires the picker when a different volume is shown and the first one returns', async () => {
    const painted = ref(volumeRevision)
    readVolume.mockImplementation(() => painted.value)
    const wrapper = sourcePanel()
    const input = wrapper.get<HTMLInputElement>('[data-testid=mpr-segmentation-import-input]')
    const payload = JSON.stringify({ ...buildMprSegmentationSidecar({ config: createMixedConfig() }),
      source: { seriesId: 'active', dataVersion: volumeRevision } })
    Object.defineProperty(input.element, 'files', { value: [{ text: async () => payload }] })
    await wrapper.get('[data-testid=mpr-segmentation-import]').trigger('click')
    painted.value = 'volume::' + 'b'.repeat(64)
    await flushPromises()
    painted.value = volumeRevision
    await input.trigger('change')
    await flushPromises()
    expect(wrapper.emitted('configChange')).toBeUndefined()
    wrapper.unmount()
  })

  it.each(['close', 'fail', 'cancel', 'complete'])('shows a pending file read and handles %s without a stray notification', async action => {
    const wrapper = sourcePanel()
    const button = wrapper.get('[data-testid="mpr-segmentation-import"]')
    const progress = wrapper.get('[data-testid="mpr-segmentation-processing"]')
    const input = wrapper.get<HTMLInputElement>('[data-testid="mpr-segmentation-import-input"]')
    let finish!: (value: string) => void
    const reading = new Promise<string>(resolve => { finish = resolve })
    Object.defineProperty(input.element, 'files', { value: action === 'cancel' ? [] : [{ text: () => reading }] })
    await button.trigger('click')
    await input.trigger(action === 'cancel' ? 'cancel' : 'change')
    if (action !== 'cancel') {
      expect(button.attributes('aria-busy')).toBe('true')
      expect(progress.attributes('aria-hidden')).toBe('false')
      expect(progress.text()).toContain('导入中')
    }
    if (action === 'close') wrapper.unmount()
    finish(action === 'fail' ? '{' : JSON.stringify({
      ...buildMprSegmentationSidecar({ config: createMixedConfig() }),
      source: { seriesId: 'active', dataVersion: volumeRevision }
    }))
    await flushPromises()
    expect(wrapper.emitted('configChange') ?? []).toHaveLength(action === 'complete' ? 1 : 0)
    if (action !== 'close') {
      expect(button.attributes('aria-busy')).not.toBe('true')
      expect(progress.text()).not.toContain('导入中')
      wrapper.unmount()
    }
    const stopped = dispatchWorkspaceStatusToastMock.mock.calls.filter(([text]) => text.includes('已取消导入'))
    expect(stopped).toHaveLength(action === 'close' ? 1 : 0)
    if (action === 'cancel') expect(dispatchWorkspaceStatusToastMock).not.toHaveBeenCalled()
  })

  it('never lets a late read clear the progress or apply the contents of a newer selection', async () => {
    const wrapper = sourcePanel()
    const input = wrapper.get<HTMLInputElement>('[data-testid="mpr-segmentation-import-input"]')
    const button = wrapper.get('[data-testid="mpr-segmentation-import"]')
    const finish: ((value: string) => void)[] = []
    const text = () => new Promise<string>(resolve => finish.push(resolve))
    Object.defineProperty(input.element, 'files', { value: [{ text }] })
    for (let i = 0; i < 2; i++) {
      await button.trigger('click')
      await input.trigger('change')
    }
    const payload = JSON.stringify({ ...buildMprSegmentationSidecar({ config: createMixedConfig() }),
      source: { seriesId: 'active', dataVersion: volumeRevision } })
    finish[0]!(payload)
    await flushPromises()
    expect(button.attributes('aria-busy')).toBe('true')
    expect(wrapper.emitted('configChange')).toBeUndefined()
    finish[1]!(payload)
    await flushPromises()
    expect(button.attributes('aria-busy')).toBe('false')
    expect(wrapper.emitted('configChange')).toHaveLength(1)
    wrapper.unmount()
    expect(dispatchWorkspaceStatusToastMock.mock.calls.filter(([, kind]) => kind === 'warning')).toHaveLength(0)
  })

  it.each(['picker', 'reader', 'unmount', 'changed pixels', 'unit round trip'])('retires pending segmentation imports after %s changes', async when => {
    const wrapper = sourcePanel()
    const input = wrapper.get<HTMLInputElement>('[data-testid="mpr-segmentation-import-input"]')
    let finish!: (value: string) => void
    const reading = new Promise<string>(resolve => { finish = resolve })
    Object.defineProperty(input.element, 'files', { value: [{ text: () => reading }] })
    await wrapper.get('[data-testid="mpr-segmentation-import"]').trigger('click')
    if (when !== 'picker') await input.trigger('change')
    if (when === 'unmount') wrapper.unmount()
    else if (when === 'changed pixels') readVolume.mockReturnValue('volume::' + 'b'.repeat(64))
    else if (when === 'unit round trip') {
      await wrapper.setProps({ config: { ...createMixedConfig(), intensityContext: { modality: 'PT', unit: 'SUVbw' } } })
      await wrapper.setProps({ config: createMixedConfig() })
    }
    else {
      await wrapper.setProps({ tabKey: 'two' })
      await wrapper.setProps({ tabKey: 'one' })
    }
    if (when === 'picker') await input.trigger('change')
    finish(JSON.stringify({ ...buildMprSegmentationSidecar({ config: createMixedConfig() }),
      source: { seriesId: 'active', dataVersion: volumeRevision } }))
    await flushPromises()
    expect(wrapper.emitted('modeChange')).toBeUndefined()
    expect(wrapper.emitted('configChange')).toBeUndefined()
    if (when !== 'unmount') wrapper.unmount()
  })

  it.each(['waiting', 'invalid-region-geometry', 'stale-interaction', 'unconfirmed'] as const)(
    'retires an open export and guards the source while delivery is %s', async state => {
      const wrapper = sourcePanel()
      const button = wrapper.get('[data-testid=mpr-segmentation-export]')
      await button.trigger('click')
      await flushPromises()
      const selector = '[data-testid=mpr-segmentation-export-confirm-submit]'
      const submit = document.body.querySelector<HTMLButtonElement>(selector)!
      expect(submit).not.toBeNull()
      await wrapper.setProps({ delivery: { dataVersion: volumeRevision, viewId: 'v', revision: 5, state } })
      await flushPromises()
      expect(button.attributes('disabled')).toBeDefined()
      expect(document.body.querySelector(selector)).toBeNull()
      submit.click()
      await flushPromises()
      expect(saveBinaryFileMock).not.toHaveBeenCalled()
      const problem = wrapper.find('[data-testid=mpr-segmentation-rejection]')
      expect(problem.exists()).toBe(state !== 'waiting')
      if (problem.exists()) expect(problem.text()).not.toContain(volumeRevision)
      await wrapper.setProps({ delivery: null })
      expect(button.attributes('disabled')).toBeUndefined()
      expect(wrapper.find('[data-testid=mpr-segmentation-rejection]').exists()).toBe(false)
      wrapper.unmount()
    }
  )

  it('does not replace unavailable or stale volume evidence with a legacy export', async () => {
    const wrapper = sourcePanel()
    const request = wrapper.get('[data-testid="mpr-segmentation-export"]')
    await request.trigger('click')
    await flushPromises()
    const submit = document.body.querySelector<HTMLButtonElement>('[data-testid="mpr-segmentation-export-confirm-submit"]')
    expect(submit).not.toBeNull()
    readVolume.mockReturnValue('volume::' + 'b'.repeat(64))
    submit!.click()
    await flushPromises()
    expect(saveBinaryFileMock).not.toHaveBeenCalled()
    readVolume.mockReturnValue(null)
    await request.trigger('click')
    await flushPromises()
    expect(document.body.querySelector('[data-testid="mpr-segmentation-export-confirm-submit"]')).toBeNull()
    wrapper.unmount()
  })

  it.each([
    ['invalid JSON', new File(['{'], 'broken.json', { type: 'application/json' })],
    ['unreadable file', { text: async () => { throw new Error('/synthetic/secret.dvsseg.json') } }]
  ])('does not change the config or reveal local error details for an %s', async (_, file) => {
    const wrapper = mount(MprSegmentationPanel, {
      props: {
        config: createMixedConfig()
      },
      global: {
        stubs: {
          AppIcon: true
        }
      }
    })
    const input = wrapper.find<HTMLInputElement>('[data-testid="mpr-segmentation-import-input"]')
    Object.defineProperty(input.element, 'files', {
      configurable: true,
      value: [file]
    })

    await wrapper.get('[data-testid="mpr-segmentation-import"]').trigger('click')
    await input.trigger('change')
    await flushPromises()

    expect(wrapper.emitted('configChange')).toBeUndefined()
    expect(dispatchWorkspaceStatusToastMock).toHaveBeenCalledWith('无法导入分割文件。请检查文件格式、区域坐标和阈值设置。', 'error', { durationMs: 6000 })
  })
})

describe('number and slider previews on an unchanged final value', () => {
  it.each(['threshold', 'with-unit'])('does not leave a %s preview open after Tab', async field => {
    const wrapper = mount(MprSegmentationPanel, { props: { config: createConfig() }, global: { stubs: { AppIcon: true } } })
    const input = wrapper.get<HTMLInputElement>(`.mpr-segmentation-panel__adjust-row--${field} input[type=number]`)
    const initial = input.element.value
    await input.trigger('input')
    await input.trigger('blur')
    expect(wrapper.emitted('configChange')).toBeUndefined()
    input.element.value = '21'
    await input.trigger('input')
    input.element.value = initial
    await input.trigger('input')
    await input.trigger('blur') // Browser can omit change when the value returns to its starting point.
    expect(wrapper.emitted('configChange')?.map(e => e[1])).toEqual(['move', 'move', 'end'])
    input.element.value = '24'
    await input.trigger('input')
    await input.trigger('change')
    await input.trigger('blur')
    expect(wrapper.emitted('configChange')?.slice(3).map(e => e[1])).toEqual(['move', 'end'])
    wrapper.unmount()
  })

  it.each(['threshold', 'with-unit'])('restores the initial %s instead of committing an empty number as zero', async field => {
    const wrapper = mount(MprSegmentationPanel, { props: { config: createConfig() }, global: { stubs: { AppIcon: true } } })
    const input = wrapper.get<HTMLInputElement>(`.mpr-segmentation-panel__adjust-row--${field} input[type=number]`)
    const initial = input.element.value
    input.element.value = '21'
    await input.trigger('input')
    input.element.value = ''
    await input.trigger('input')
    await input.trigger('blur')
    expect(input.element.value).toBe(initial)
    expect(wrapper.emitted('configChange')?.map(e => e[1])).toEqual(['move', 'end'])
    expect(wrapper.emitted('configChange')?.at(-1)?.[0]).toMatchObject({
      thresholdRegions: [{ thresholdHu: 300, box: { depthMm: 10 } }]
    })
    wrapper.unmount()
  })

  it.each(['threshold', 'with-unit'])('commits a %s range returning to the original position', async field => {
    const wrapper = mount(MprSegmentationPanel, { props: { config: createConfig() }, global: { stubs: { AppIcon: true } } })
    const input = wrapper.get<HTMLInputElement>(`.mpr-segmentation-panel__adjust-row--${field} input[type=range]`)
    const initial = input.element.value
    input.element.value = '20'
    await input.trigger('input')
    input.element.value = initial
    await input.trigger('input')
    await input.trigger('pointerup')
    await input.trigger('blur')
    expect(wrapper.emitted('configChange')?.map(e => e[1])).toEqual(['move', 'move', 'end'])
    wrapper.unmount()
  })
})

describe('statistics follow the confirmed segmentation, never the draft', () => {
  it.each(['threshold', 'with-unit'])('marks %s preview without exposing old measurements', async field => {
    const config = createConfig()
    const wrapper = mount(MprSegmentationPanel, { props: { config }, global: { stubs: { AppIcon: true } } })
    const input = wrapper.get<HTMLInputElement>(`.mpr-segmentation-panel__adjust-row--${field} input[type=number]`)
    const text = () => wrapper.get('[data-testid="mpr-threshold-metrics-r1"]').text()
    const download = () => wrapper.get<HTMLButtonElement>('[data-testid="mpr-segmentation-export"]')
    expect(text()).toContain('42')
    input.element.value = '33'
    await input.trigger('input')
    expect(text()).toContain('预览')
    expect(text()).not.toContain('42')
    expect(text()).not.toContain('300.00')
    expect(download().element.disabled).toBe(true)
    // Include the workspace's move echo, which clears the panel's local draft.
    const [move] = wrapper.emitted('configChange')!.at(-1) as [MprSegmentationConfig]
    await wrapper.setProps({ config: { ...move, clientRevision: 4 }, previewing: true })
    expect(text()).toContain('预览')
    expect(text()).not.toContain('42')
    await input.trigger('change')
    const [end] = wrapper.emitted('configChange')!.at(-1) as [MprSegmentationConfig]
    await wrapper.setProps({ config: { ...end, clientRevision: 5 }, previewing: false, isProcessing: true })
    expect(text()).toContain('计算中')
    expect(text()).not.toContain('42')
    const final = createConfig(createRegion({ ...end.thresholdRegions[0]!, stats: {
      ...config.thresholdRegions[0]!.stats!, sampleCount: 41
    }}))
    await wrapper.setProps({ config: { ...final, clientRevision: 5 }, isProcessing: false })
    expect(text()).toContain('41')
    expect(text()).not.toContain('预览')
    expect(download().element.disabled).toBe(false)
    wrapper.unmount()
  })

  it('does not present an old effective threshold as a new relative threshold', async () => {
    const config = createConfig(createRegion({ thresholdMode: 'percentMax', thresholdPercentMax: 50 }))
    const wrapper = mount(MprSegmentationPanel, { props: { config }, global: { stubs: { AppIcon: true } } })
    const summary = () => wrapper.get('[data-testid=mpr-threshold-summary-primary-r1]').text()
    expect(summary()).toContain('300.00')
    await wrapper.setProps({ previewing: true })
    expect(summary()).toContain('50.0%')
    expect(summary()).not.toContain('300.00')
    await wrapper.setProps({ previewing: false })
    expect(summary()).toContain('300.00')
    wrapper.unmount()
  })
})
