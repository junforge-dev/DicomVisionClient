import { mount } from '@vue/test-utils'
import { nextTick } from 'vue'
import { beforeEach, describe, expect, it } from 'vitest'
import { useUiPreferences } from '../../../composables/ui/useUiPreferences'
import type { QaWaterAnalysis } from '../../../types/viewer'
import QaWaterResultPanelContent from './QaWaterResultPanelContent.vue'

const readyAnalysis: QaWaterAnalysis = {
  viewId: 'view-1',
  viewportKey: 'single',
  status: 'ready',
  rois: [
    { id: 'center', label: 'C', kind: 'water', center: { x: 0.5, y: 0.5 }, radius: 0.08 }
  ],
  metrics: {
    accuracy: {
      centerMean: 1.2,
      deviationHu: 1.2,
      targetHu: 0,
      unit: 'HU'
    },
    uniformity: {
      centerMean: 1.2,
      maxDeviation: 2.4,
      consistencyRange: 4.24,
      horizontalDifference: 1.17,
      verticalDifference: 0,
      peripheralMeans: [2.1],
      roiStats: [
        {
          id: 'center',
          label: 'C',
          kind: 'water',
          area: 32.2,
          width: 6.1,
          height: 6.2,
          mean: 1.2,
          stdDev: 3.5,
          sampleCount: 42,
          deviationFromCenter: null,
          sizeUnit: 'mm',
          areaUnit: 'mm2',
          unit: 'HU'
        }
      ],
      unit: 'HU'
    },
    noise: {
      stdDev: 3.5,
      unit: 'HU'
    }
  }
}

describe('QaWaterResultPanelContent', () => {
  beforeEach(() => {
    window.localStorage.clear()
    useUiPreferences().setLocale('en-US')
  })

  it('renders loading state inside the stable report container', () => {
    const wrapper = mount(QaWaterResultPanelContent, {
      props: {
        analysis: {
          viewId: 'view-1',
          viewportKey: 'single',
          status: 'loading',
          rois: []
        }
      }
    })

    expect(wrapper.find('.qa-water-result-panel-content__report').exists()).toBe(true)
    expect(wrapper.text()).toContain('QA Report')
    expect(wrapper.text()).toContain('Analyzing QA')
    expect(wrapper.find('[role="dialog"]').exists()).toBe(false)
    expect(wrapper.find('.fixed').exists()).toBe(false)
    wrapper.unmount()
  })

  it('reformats the same water result without rounding the source measurement', async () => {
    const places = useUiPreferences().measurementDecimalPlaces
    const wrapper = mount(QaWaterResultPanelContent, {props:{analysis:readyAnalysis}})
    try {
      places.value = 0
      await nextTick()
      expect(wrapper.text()).toContain('Center mean 1 HU')
      places.value = 3
      await nextTick()
      expect(wrapper.text()).toContain('Center mean 1.200 HU')
      expect(wrapper.text()).toContain('4.240 HU')
      expect(readyAnalysis.metrics?.uniformity?.consistencyRange).toBe(4.24)
    } finally {
      wrapper.unmount()
      places.value = 'auto'
    }
  })

  it('renders ready metrics and ROI details as a report table', () => {
    const wrapper = mount(QaWaterResultPanelContent, {
      props: { analysis: readyAnalysis }
    })

    expect(wrapper.text()).toContain('QA Report')
    expect(wrapper.text()).not.toContain('Water Phantom QA')
    expect(wrapper.text()).not.toContain('Report generated from')
    expect(wrapper.text()).toContain('Metrics')
    expect(wrapper.text()).toContain('Accuracy')
    expect(wrapper.text()).toContain('1.20 HU')
    expect(wrapper.text()).toContain('Uniformity')
    for (const [label, value] of [['Five-ROI range','4.24 HU'],['Left–right difference','1.17 HU'],['Top–bottom difference','0.00 HU']]) {
      expect(wrapper.findAll('tr').find(row => row.text().includes(label))?.text()).toContain(value)
    }
    expect(wrapper.text()).toContain('ROI Size')
    expect(wrapper.text()).toContain('ROI Details')
    expect(wrapper.text()).toContain('C')
    expect(wrapper.findAll('table').length).toBeGreaterThanOrEqual(3)
    expect(wrapper.find('[role="dialog"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('does not present the first diameter and area as common after a single ROI is resized', () => {
    const u = readyAnalysis.metrics!.uniformity!
    const source = {...readyAnalysis,metrics:{uniformity:{...u,roiStats:[u.roiStats[0],
      {...u.roiStats[0],id:'top',width:9,height:9,area:63.62}]}}}
    const wrapper = mount(QaWaterResultPanelContent,{props:{analysis:source}})
    expect(wrapper.get('.qa-water-result-panel-content__table--compact').text()).toContain('Mixed')
    const row = wrapper.get('.qa-water-result-panel-content__table--roi').findAll('tbody tr')[1]
    expect(row.text()).toContain('9.0 mm')
    wrapper.unmount()
  })

  it('renders errors as panel content instead of a fixed dialog', () => {
    const wrapper = mount(QaWaterResultPanelContent, {
      props: {
        analysis: {
          viewId: 'view-1',
          viewportKey: 'single',
          status: 'error',
          rois: [],
          message: 'Detector failed'
        }
      }
    })

    expect(wrapper.find('.qa-water-result-panel-content__report').exists()).toBe(true)
    expect(wrapper.text()).toContain('Detector failed')
    expect(wrapper.find('[role="dialog"]').exists()).toBe(false)
    expect(wrapper.find('.fixed').exists()).toBe(false)
    wrapper.unmount()
  })

  it('shows missing uniformity separately from valid water measurements', () => {
    useUiPreferences().setLocale('zh-CN')
    const wrapper=mount(QaWaterResultPanelContent,{props:{analysis:{...readyAnalysis,
      metrics:{accuracy:readyAnalysis.metrics!.accuracy,noise:readyAnalysis.metrics!.noise},
      message:'Uniformity requires valid samples in the center and all four peripheral ROIs.'}}})
    expect(wrapper.text()).toContain('均匀性未测得')
    expect(wrapper.text()).toContain('1.20 HU')
    expect(wrapper.text()).not.toContain('2.40 HU')
    wrapper.unmount()
  })

  it('localizes generic automatic QA failure messages', () => {
    useUiPreferences().setLocale('zh-CN')
    const wrapper = mount(QaWaterResultPanelContent, {
      props: {
        analysis: {
          viewId: 'view-1',
          viewportKey: 'single',
          status: 'error',
          rois: [],
          message: 'Water phantom QA analysis failed.'
        }
      }
    })

    expect(wrapper.text()).toContain('水模 QA 分析失败')
    expect(wrapper.text()).not.toContain('Water phantom QA analysis failed.')
    wrapper.unmount()
  })

  it('distinguishes measured external air from unavailable air without hiding valid metrics', async () => {
    useUiPreferences().setLocale('zh-CN')
    const wrapper = mount(QaWaterResultPanelContent, { props: { analysis: {
      ...readyAnalysis, metrics: { ...readyAnalysis.metrics, air: {
        mean: -999.43, stdDev: 1.02, diameterMm: 20, sampleCount: 1313, unit: 'HU'
      } }
    } } })
    expect(wrapper.text()).toContain('外部空气均值')
    expect(wrapper.text()).toContain('-999.43 HU')
    expect(wrapper.text()).toContain('SD 1.02 HU')
    expect(wrapper.text()).toContain('n=1313')
    await wrapper.setProps({ analysis: {
      ...readyAnalysis, message: 'No reliable external air ROI was found on this source slice.'
    } })
    expect(wrapper.text()).toContain('未找到可靠的水模外部空气区域')
    expect(wrapper.text()).not.toContain('-999.43')
    expect(wrapper.text()).toContain('1.20 HU')
    wrapper.unmount()
  })

  it('keeps the same report container mounted while analysis state updates', async () => {
    const wrapper = mount(QaWaterResultPanelContent, {
      props: { analysis: readyAnalysis }
    })
    const reportElement = wrapper.get('.qa-water-result-panel-content__report').element

    await wrapper.setProps({
      analysis: {
        viewId: 'view-1',
        viewportKey: 'single',
        status: 'loading',
        rois: []
      }
    })

    expect(wrapper.get('.qa-water-result-panel-content__report').element).toBe(reportElement)
    expect(wrapper.text()).toContain('Analyzing QA')
    wrapper.unmount()
  })
})
