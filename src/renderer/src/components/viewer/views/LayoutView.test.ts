import { mount } from '@vue/test-utils'
import { nextTick } from 'vue'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { resolveOperationTargets } from '../../../composables/workspace/views/viewerViewportTargets'
import { acceptSlice, applyLocalSliceOperation, cancelStackStep, clearSliceViewports, getSliceViewport, releaseSliceViewport, rollbackRemoteStackNavigation } from '../../../rendering/slice/runtime'
import { api } from '../../../services/api'
import type { CornerInfo, ViewerLayoutSlot, ViewerTabItem } from '../../../types/viewer'
import LayoutView from './LayoutView.vue'
import { mockCanvasPaint, numericCanvasStage } from './numericPaintTestUtils'

vi.mock('./ViewerCanvasStage.vue', () => ({
  default: {
    name: 'ViewerCanvasStage',
    props: ['viewportKey', 'pseudocolorPreset', 'pseudocolorWindowInfo', 'showCornerInfo', 'showPseudocolorBar', 'showScaleBar', 'showVolumeOrientationCube', 'hideDraftHandles', 'isLoading', 'isActive', 'cornerInfo'],
    emits: ['doubleClickViewport', 'volumeOrientationSelect'],
    template:
      '<div class="viewer-canvas-stage-stub" :data-viewport-key="viewportKey" :data-pseudocolor-preset="pseudocolorPreset ?? \'\'" :data-pseudocolor-ww="pseudocolorWindowInfo?.ww ?? \'\'" :data-show-corner-info="showCornerInfo ? \'true\' : \'false\'" :data-show-pseudocolor-bar="showPseudocolorBar ? \'true\' : \'false\'" :data-show-scale-bar="showScaleBar ? \'true\' : \'false\'" :data-show-volume-cube="showVolumeOrientationCube ? \'true\' : \'false\'" :data-hide-draft-handles="hideDraftHandles ? \'true\' : \'false\'" :data-loading="isLoading ? \'true\' : \'false\'" :data-active="isActive ? \'true\' : \'false\'" :data-corner-top-left="cornerInfo?.topLeft?.join(\'|\') ?? \'\'" @click="$emit(\'volumeOrientationSelect\', \'R\')" @dblclick="$emit(\'doubleClickViewport\', viewportKey)"></div>'
  }
}))

const emptyCornerInfo: CornerInfo = {
  topLeft: [],
  topRight: [],
  bottomLeft: [],
  bottomRight: []
}

function createLayoutSlot(id: string, column: number): ViewerLayoutSlot {
  return {
    id,
    row: 0,
    column,
    rowSpan: 1,
    columnSpan: 1,
    viewType: 'Stack',
    viewId: `${id}-view`,
    imageSrc: `blob:${id}`,
    cornerInfo: emptyCornerInfo,
    sliceLabel: '1 / 10',
    currentWindowInfo: {
      ww: 350,
      wl: 40
    },
    pseudocolorPreset: 'rainbow',
    transformState: {
      rotationDegrees: 0,
      horFlip: false,
      verFlip: false
    }
  }
}

function createLayoutTab(overrides: Partial<ViewerTabItem> = {}): ViewerTabItem {
  const slots = [createLayoutSlot('slot-1-1', 0), createLayoutSlot('slot-1-2', 1)]
  return {
    key: 'layout-tab',
    seriesId: 'series-1',
    seriesTitle: 'Layout',
    title: 'Layout',
    viewType: 'Layout',
    viewId: '',
    layoutTemplate: {
      key: '1x2',
      label: '1 x 2',
      rows: 1,
      columns: 2,
      slots,
      source: 'preset'
    },
    layoutSlots: slots,
    cornerInfo: emptyCornerInfo,
    orientation: {
      top: 'A',
      right: 'L',
      bottom: 'P',
      left: 'R',
      volumeQuaternion: null
    },
    transformState: {
      rotationDegrees: 0,
      horFlip: false,
      verFlip: false
    },
    ...overrides
  } as ViewerTabItem
}

function mountLayoutView(activeTab: ViewerTabItem, onViewportWheel?: (payload: { viewportKey: string; deltaY: number }) => void, renderNumeric = false) {
  return mount(LayoutView, {
    global: renderNumeric ? { stubs: { ViewerCanvasStage: numericCanvasStage } } : undefined,
    props: {
      activeOperation: 'stack:window',
      activeTab,
      onViewportWheel,
      activeViewportKey: 'slot-1-1',
      getAnnotations: () => [],
      getCursorClass: () => '',
      getDraftAnnotation: () => null,
      getDraftMeasurementMode: () => null,
      getDraftMeasurement: () => null,
      getMeasurements: () => []
    }
  })
}

describe('LayoutView slice controls under slow transfers', () => {
  it('offers a reload in the empty layout slot with a changed source until it gets a new view', async () => {
    const tab = createLayoutTab()
    const slot = tab.layoutSlots![1]
    slot.imageSrc = ''
    slot.changedSourceViewId = slot.viewId!
    const wrapper = mountLayoutView(tab)
    try {
      const panes = wrapper.findAll('section')
      expect(panes[0].find('[role="alert"]').exists()).toBe(false)
      expect(panes[1].get('[role="alert"]').text()).toMatch(/重新加载|Reload/)
      await wrapper.setProps({ activeTab: { ...tab, layoutSlots: [tab.layoutSlots![0], { ...slot, viewId: 'fresh' }] } })
      expect(wrapper.find('[role="alert"]').exists()).toBe(false)
    } finally { wrapper.unmount() }
  })

  const first = 'slot-1-1-view', second = 'slot-1-2-view'
  let unmount: (() => void) | undefined
  afterEach(() => {
    unmount?.()
    clearSliceViewports()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    vi.useRealTimers()
  })

  function setup(sync = false, renderNumeric = false) {
    vi.useFakeTimers()
    const reject = new Map<string, () => void>()
    const post = vi.spyOn(api, 'post').mockImplementation((_url, data) =>
      new Promise((_, fail) => reject.set((data as { viewId: string }).viewId, () => fail(new Error('offline')))))
    const tab = createLayoutTab({ layoutSyncScroll: sync })
    tab.layoutSlots!.forEach((slot, i) => {
      const viewId = slot.viewId!
      slot.viewType = i ? 'PET' : 'Stack'
      const current = i ? 0 : 1
      slot.sliceLabel = `${current + 1} / 10`
      slot.imageSrc = acceptSlice({
        protocol: 'slice-v1', viewId, requestId: '', generation: 0, frameId: 'frame-' + i, dataVersion: 'v1', byteOrder: 'little',
        geometry: { width: 1, height: 1, spacing: [1, 1], frameOfReferenceUid: null, pixelToPatient: null, patientToPixel: null },
        layers: [{ key: 'image', dtype: 'float32', channels: 1, byteOffset: 0, byteLength: 4, unit: i ? 'source' : 'HU', monochrome1: false }],
        metadata: { viewId, viewType: slot.viewType, seriesId: viewId, slice_info: { current, total: 10 } }
      }, new Float32Array([current]).buffer)!.source
    })
    const scroll = ({ viewportKey, deltaY }: { viewportKey: string; deltaY: number }) => {
      for (const target of resolveOperationTargets(tab, viewportKey, 'scroll')) {
        applyLocalSliceOperation({ viewId: target.viewId, opType: 'scroll', delta: deltaY })
      }
    }
    const wrapper = mountLayoutView(tab, scroll, renderNumeric)
    unmount = () => wrapper.unmount()
    const slider = (i = 1) => wrapper.findAll<HTMLInputElement>('.layout-view__slice-slider')[i]
    const label = (i = 1) => wrapper.findAll('.layout-view__slice-label + span')[i].text()
    const jump = async (layer: number) => {
      const input = slider()
      await input.trigger('pointerdown')
      input.element.value = String(layer)
      await input.trigger('input')
      await input.trigger('pointerup')
    }
    return { tab, wrapper, post, reject, scroll, slider, label, jump }
  }

  it('preserves the PET layer between delivery and draw in a CT/PET layout', async () => {
    const draw = mockCanvasPaint()
    const { wrapper, tab, label } = setup(false, true)
    await vi.advanceTimersByTimeAsync(50)
    expect(new Set(draw.mock.calls.map(([frame]) => frame.header.viewId))).toEqual(new Set([first, second]))
    const header = getSliceViewport(second)!.frame.header
    const next = acceptSlice({
      ...header, frameId: 'pet7', metadata: { ...header.metadata, slice_info: { current: 7, total: 10 } }
    }, new Float32Array([7]).buffer)!
    const layoutSlots = tab.layoutSlots!.map(slot => slot.viewId === second
      ? { ...slot, imageSrc: next.source, sliceLabel: '8 / 10' } : slot)
    await wrapper.setProps({ activeTab: { ...tab, layoutSlots } })
    expect([label(0), label(1)]).toEqual(['2', '1'])
    await vi.advanceTimersByTimeAsync(40)
    expect([label(0), label(1)]).toEqual(['2', '8'])
  })

  it.each([false, true])('uses each requested layer for jumps and keeps numbers on visible frames (linked %s)', async linked => {
    const { wrapper, scroll, jump, slider, label } = setup(linked)
    scroll({ viewportKey: 'slot-1-2', deltaY: 3 })
    await jump(8)
    expect(wrapper.emitted('viewportWheel')).toEqual([[{ viewportKey: 'slot-1-2', deltaY: 4, exact: true }]])
    expect([getSliceViewport(first)?.requestedIndex, getSliceViewport(second)?.requestedIndex]).toEqual([linked ? 8 : 1, 7])
    expect([slider(0).element.value, slider().element.value]).toEqual([linked ? '9' : '2', '8'])
    expect([label(0), label()]).toEqual(['2', '1'])
    expect(slider().attributes('aria-valuetext')).toBe('正在定位 8 / 10，当前显示 1')
  })

  it('restores the thumb after failure and cancellation without a frame update', async () => {
    const { reject, slider, jump, post } = setup()
    await jump(8)
    reject.get(second)!()
    await vi.advanceTimersByTimeAsync(1)
    expect(slider().element.value).toBe('1')
    expect(slider().attributes('aria-valuetext')).toBeUndefined()
    await jump(9)
    expect(getSliceViewport(second)?.requestedIndex).toBe(8)
    const view = getSliceViewport(second)!
    cancelStackStep(view, view.navigationGeneration!)
    await nextTick()
    expect(slider().element.value).toBe('1')
    expect(post.mock.calls[1][2]?.signal?.aborted).toBe(true)
  })

  it('preserves a pending target through a tab refresh and drops it on a slot replacement', async () => {
    const { tab, wrapper, slider, jump } = setup()
    await jump(7)
    await wrapper.setProps({ activeTab: { ...tab, layoutSlots: [...tab.layoutSlots!] } })
    expect(slider().element.value).toBe('7')
    await wrapper.setProps({ activeTab: createLayoutTab() })
    expect(slider().element.value).toBe('1')
    applyLocalSliceOperation({ viewId: second, opType: 'scroll', delta: 1 })
    await nextTick()
    expect(slider().element.value).toBe('1')
  })

  it('detaches a drag from a released slot before accepting a replacement in the same position', async () => {
    const { wrapper, slider } = setup()
    const oldSlider = slider()
    await oldSlider.trigger('pointerdown')
    oldSlider.element.value = '7'
    await oldSlider.trigger('input')
    releaseSliceViewport(second)
    await nextTick()
    expect(oldSlider.element.value).toBe('1')
    const next = createLayoutTab()
    next.layoutSlots![1].viewId = 'replacement'
    next.layoutSlots![1].sliceLabel = '3 / 10'
    await wrapper.setProps({ activeTab: next })
    expect(slider().element).not.toBe(oldSlider.element)
    expect(slider().element.value).toBe('3')
  })

  it('restores all linked thumbs on a cached reversal without another download', async () => {
    const { jump, post, slider } = setup(true)
    await jump(7)
    await jump(1)
    expect([slider(0).element.value, slider().element.value]).toEqual(['2', '1'])
    expect(post).toHaveBeenCalledTimes(2)
    expect(post.mock.calls.every(call => call[2]?.signal?.aborted)).toBe(true)
  })

  it('reverts the rejected remote slot without changing the target in its neighbor', async () => {
    const wrapper = mountLayoutView(createLayoutTab())
    unmount = () => wrapper.unmount()
    const thumbs = wrapper.findAll<HTMLInputElement>('.layout-view__slice-slider')
    for (const thumb of thumbs) {
      thumb.element.value = '5'
      await thumb.trigger('input')
      await thumb.trigger('pointerup')
    }
    rollbackRemoteStackNavigation('slot-1-1-view')
    await nextTick()
    expect(thumbs.map(thumb => thumb.element.value)).toEqual(['1', '5'])
  })

  it('leaves legacy image sliders relative', async () => {
    const wrapper = mountLayoutView(createLayoutTab())
    unmount = () => wrapper.unmount()
    const slider = wrapper.get<HTMLInputElement>('.layout-view__slice-slider')
    for (const value of ['5', '8']) {
      slider.element.value = value
      await slider.trigger('input')
    }
    expect(wrapper.emitted('viewportWheel')).toEqual([
      [{ viewportKey: 'slot-1-1', deltaY: 4, exact: true }], [{ viewportKey: 'slot-1-1', deltaY: 3, exact: true }]
    ])
    expect(wrapper.get('.layout-view__slice-label + span').text()).toBe('8')
    expect(slider.attributes('aria-valuetext')).toBeUndefined()
  })
})

describe('LayoutView viewport display controls', () => {
  it('passes corner info and scale bar visibility to layout stages', () => {
    const wrapper = mountLayoutView(
      createLayoutTab({
        showCornerInfo: false,
        showPseudocolorBar: false,
        showScaleBar: false
      })
    )

    const stage = wrapper.find('.viewer-canvas-stage-stub')
    expect(stage.attributes('data-show-corner-info')).toBe('false')
    expect(stage.attributes('data-show-pseudocolor-bar')).toBe('false')
    expect(stage.attributes('data-show-scale-bar')).toBe('false')
    expect(stage.attributes('data-pseudocolor-preset')).toBe('rainbow')
    expect(stage.attributes('data-pseudocolor-ww')).toBe('350')
    wrapper.unmount()
  })

  it('removes the slice slider column when the slice slider is hidden', () => {
    const wrapper = mountLayoutView(
      createLayoutTab({
        showSliceSlider: false
      })
    )

    expect(wrapper.find('.layout-view__slider').exists()).toBe(false)
    expect(wrapper.find('.layout-view__slot-body--no-slider').exists()).toBe(true)
    wrapper.unmount()
  })

  it('renders a live 3D layout slot with the same corner treatment as VolumeView', () => {
    const volumeSlot: ViewerLayoutSlot = {
      ...createLayoutSlot('slot-1-1', 0),
      viewType: '3D',
      sourceViewType: '3D',
      viewportKey: 'volume',
      viewId: 'volume-view',
      imageSrc: 'blob:volume',
      cornerInfo: emptyCornerInfo
    }
    const wrapper = mountLayoutView(
      createLayoutTab({
        layoutTemplate: {
          key: '1x1',
          label: '1 x 1',
          rows: 1,
          columns: 1,
          slots: [volumeSlot],
          source: 'preset'
        },
        layoutSlots: [volumeSlot],
        cornerInfo: {
          ...emptyCornerInfo,
          topLeft: ['Patient Name', 'Series 1']
        }
      })
    )

    const stage = wrapper.get('.viewer-canvas-stage-stub[data-viewport-key="slot-1-1"]')
    expect(stage.attributes('data-loading')).toBe('false')
    expect(stage.attributes('data-corner-top-left')).toBe('Patient Name|Series 1')
    expect(stage.attributes('data-show-volume-cube')).toBe('true')
    expect(stage.attributes('data-hide-draft-handles')).toBe('false')
    expect(stage.attributes('data-active')).toBe('true')
    expect(wrapper.find('.layout-view__slider').exists()).toBe(false)
    expect(wrapper.find('.layout-view__slot--active').exists()).toBe(false)
    wrapper.unmount()
  })

  it('emits orientation selections with the active 3D slot id', async () => {
    const volumeSlot: ViewerLayoutSlot = {
      ...createLayoutSlot('slot-1-2', 1),
      viewType: '3D',
      sourceViewType: '3D',
      viewId: 'volume-view',
      imageSrc: 'blob:volume'
    }
    const wrapper = mountLayoutView(
      createLayoutTab({
        layoutSlots: [createLayoutSlot('slot-1-1', 0), volumeSlot]
      })
    )

    await wrapper.get('.viewer-canvas-stage-stub[data-viewport-key="slot-1-2"]').trigger('click')
    expect(wrapper.emitted('volumeOrientationSelect')).toEqual([[{ viewportKey: 'slot-1-2', face: 'R' }]])
    wrapper.unmount()
  })

  it('keeps a slot maximized when the tab object refreshes without changing layout identity', async () => {
    const tab = createLayoutTab()
    const wrapper = mountLayoutView(tab)

    await wrapper.find('.viewer-canvas-stage-stub[data-viewport-key="slot-1-1"]').trigger('dblclick')
    expect(wrapper.find('.layout-view__slot--maximized').exists()).toBe(true)

    await wrapper.setProps({
      activeTab: {
        ...tab,
        layoutSlots: tab.layoutSlots?.map((slot) =>
          slot.id === 'slot-1-1'
            ? {
                ...slot,
                cornerInfo: {
                  ...emptyCornerInfo,
                  bottomRight: ['X:1 Y:2']
                }
              }
            : slot
        )
      }
    })

    expect(wrapper.find('.layout-view__slot--maximized').exists()).toBe(true)
    wrapper.unmount()
  })
})
