import { flushPromises, mount } from '@vue/test-utils'
import { mockCanvasPaint, numericCanvasStage } from './numericPaintTestUtils'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { api } from '../../../services/api'
import { acceptSlice, applyLocalSliceOperation, cancelStackStep, clearSliceViewports, getSliceViewport, prepareSliceOperation, rollbackRemoteStackNavigation } from '../../../rendering/slice/runtime'
import type { CornerInfo, ViewerTabItem } from '../../../types/viewer'
import StackView from './StackView.vue'

vi.mock('./ViewerCanvasStage.vue', () => ({
  default: {
    name: 'ViewerCanvasStage',
    props: ['alt', 'lightSurface', 'pseudocolorPreset', 'pseudocolorWindowInfo', 'showPseudocolorBar', 'sourceSliceIndex', 'stageSurfaceClass', 'viewportKey'],
    emits: ['framePresented', 'pointerDown'],
    template:
      '<div class="viewer-canvas-stage-stub" :data-alt="alt" :data-light-surface="lightSurface ? \'true\' : \'false\'" :data-pseudocolor-preset="pseudocolorPreset ?? \'\'" :data-pseudocolor-ww="pseudocolorWindowInfo?.ww ?? \'\'" :data-show-pseudocolor-bar="showPseudocolorBar ? \'true\' : \'false\'" :data-source-slice-index="sourceSliceIndex ?? \'\'" :data-stage-surface-class="stageSurfaceClass" :data-viewport-key="viewportKey"></div>'
  }
}))

const cornerInfo: CornerInfo = {
  topLeft: [],
  topRight: [],
  bottomLeft: [],
  bottomRight: []
}

function createStackTab(overrides: Partial<ViewerTabItem> = {}): ViewerTabItem {
  return {
    key: 'series-1::stack',
    seriesId: 'series-1',
    seriesTitle: 'Series 1',
    title: 'Series 1 / Stack',
    viewType: 'Stack',
    viewId: 'view-1',
    imageSrc: 'blob:stack-image',
    sliceLabel: '1 / 10',
    windowLabel: 'WW 400 / WL 40',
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

function mountStackView(activeTab: ViewerTabItem) {
  return mount(StackView, {
    props: {
      activeOperation: 'stack:window',
      activeTab,
      cornerInfo
    }
  })
}

describe('StackView PET surface', () => {
  it('restores a rejected remote thumb and bases the next jump on the confirmed layer', async () => {
    const wrapper = mountStackView(createStackTab({ sliceLabel: '3 / 5' }))
    const slider = wrapper.get<HTMLInputElement>('input.stack-slice-slider')
    const jump = async (target: string) => {
      slider.element.value = target
      await slider.trigger('input')
      await slider.trigger('change')
    }
    await jump('4')
    rollbackRemoteStackNavigation('other')
    await wrapper.vm.$nextTick()
    expect(slider.element.value).toBe('4')
    expect(wrapper.get('.stack-slice-label + span').text()).toBe('3')
    rollbackRemoteStackNavigation('view-1')
    await wrapper.vm.$nextTick()
    expect(slider.element.value).toBe('3')
    await jump('5')
    expect(wrapper.emitted('viewportWheel')?.at(-1)).toEqual([{ viewportKey: 'single', deltaY: 2, exact: true }])
    wrapper.unmount()
  })

  it('uses the decoded frame slice for pointer interactions', async () => {
    const wrapper = mountStackView(createStackTab({ sliceLabel: '6 / 10' }))
    const stage = wrapper.findComponent({ name: 'ViewerCanvasStage' })
    const event = new Event('pointerdown') as PointerEvent

    expect(stage.attributes('data-source-slice-index')).toBe('5')
    stage.vm.$emit('framePresented', { viewportKey: 'single', sourceSliceIndex: 3 })
    stage.vm.$emit('pointerDown', event)
    await wrapper.vm.$nextTick()

    expect(wrapper.emitted('pointerDown')?.at(-1)).toEqual([event, 'single', 3])
    wrapper.unmount()
  })

  it('lets the active PET LUT determine the standalone surface treatment', () => {
    const wrapper = mountStackView(
      createStackTab({
        key: 'pet::PET',
        title: 'PET FDG SUV / PET',
        viewType: 'PET',
        pseudocolorPreset: 'bwinverse',
        petInfo: {
          seriesId: 'pet',
          petUnit: 'SUVbw',
          petWindowMin: 0,
          petWindowMax: 8,
          pseudocolorPreset: 'bwinverse'
        }
      })
    )

    const stage = wrapper.find('.viewer-canvas-stage-stub')
    expect(stage.attributes('data-alt')).toBe('PET')
    expect(stage.attributes('data-light-surface')).toBe('false')
    expect(stage.attributes('data-stage-surface-class')).toBeUndefined()
    expect(stage.attributes('data-pseudocolor-preset')).toBe('bwinverse')
    wrapper.unmount()
  })

  it('keeps regular Stack tabs on the default dark surface', () => {
    const wrapper = mountStackView(createStackTab())

    const stage = wrapper.find('.viewer-canvas-stage-stub')
    expect(stage.attributes('data-alt')).toBe('Stack')
    expect(stage.attributes('data-light-surface')).toBe('false')
    expect(stage.attributes('data-stage-surface-class')).toBeUndefined()
    wrapper.unmount()
  })

  it('lets the viewport occupy the full width when the slice slider is hidden', () => {
    const wrapper = mountStackView(
      createStackTab({
        showSliceSlider: false
      })
    )

    expect(wrapper.find('.stack-slice-panel').exists()).toBe(false)
    expect(wrapper.find('.viewer-layout--stack-no-slider').exists()).toBe(true)
    wrapper.unmount()
  })

  it('passes pseudocolor bar props to the canvas stage', () => {
    const wrapper = mountStackView(
      createStackTab({
        currentWindowInfo: {
          ww: 350,
          wl: 40
        },
        pseudocolorPreset: 'rainbow',
        showPseudocolorBar: false
      })
    )

    const stage = wrapper.find('.viewer-canvas-stage-stub')
    expect(stage.attributes('data-pseudocolor-preset')).toBe('rainbow')
    expect(stage.attributes('data-pseudocolor-ww')).toBe('350')
    expect(stage.attributes('data-show-pseudocolor-bar')).toBe('false')
    wrapper.unmount()
  })
})

describe('StackView absolute navigation', () => {
  const id = 'view-1'
  function mountNumeric(renderNumeric = false, viewType: 'Stack' | 'PET' = 'Stack') {
    acceptSlice({
      protocol: 'slice-v1', viewId: id, requestId: '', generation: 0, frameId: 'original',
      dataVersion: 'version', byteOrder: 'little',
      geometry: { width: 1, height: 1, spacing: [1, 1], frameOfReferenceUid: 'patient', pixelToPatient: null, patientToPixel: null },
      layers: [{ key: 'image', dtype: 'float32', channels: 1, byteOffset: 0, byteLength: 4, unit: viewType === 'PET' ? 'source' : 'HU', monochrome1: false }],
      metadata: { viewType, seriesId: 'series-1', slice_info: { current: 4, total: 10 } }
    }, new Float32Array([4]).buffer)
    return mount(StackView, { global: renderNumeric ? { stubs: { ViewerCanvasStage: numericCanvasStage } } : undefined, props: {
      activeOperation: 'stack:window', cornerInfo, starredSliceIndexes: [1, 7],
      activeTab: createStackTab({ viewType, imageSrc: 'slice:view-1:original', sliceLabel: '5 / 10' }),
      onViewportWheel: ({ deltaY }: { deltaY: number }) =>
        applyLocalSliceOperation({ viewId: id, opType: 'scroll', delta: deltaY })
    } })
  }

  afterEach(() => {
    clearSliceViewports()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    vi.useRealTimers()
  })

  it('cannot star a blank view, and still allows stars on a remote image', async () => {
    const wrapper = mountStackView(createStackTab({ imageSrc: '', sliceLabel: '' }))
    try {
      const star = wrapper.get<HTMLButtonElement>('button.stack-slice-star-button')
      await star.trigger('click')
      expect(wrapper.emitted('toggleSliceStar')).toBeUndefined()
      expect(star.element.disabled).toBe(true)
      await wrapper.setProps({ activeTab: createStackTab({ imageSrc: 'blob:remote', sliceLabel: '7 / 10' }) })
      await star.trigger('click')
      expect(wrapper.emitted('toggleSliceStar')).toEqual([[{ viewportKey: 'single', sliceIndex: 6 }]])
    } finally { wrapper.unmount() }
  })

  it.each(['Stack', 'PET'] as const)('waits for the first %s paint before enabling stars in each tab', async viewType => {
    vi.useFakeTimers()
    mockCanvasPaint()
    const wrapper = mountNumeric(true, viewType)
    try {
      const star = wrapper.get<HTMLButtonElement>('button.stack-slice-star-button')
      await star.trigger('click')
      expect(wrapper.emitted('toggleSliceStar')).toBeUndefined()
      expect(star.element.disabled).toBe(true)
      await vi.advanceTimersByTimeAsync(50)
      expect(star.element.disabled).toBe(false)
      const first = getSliceViewport(id)!.frame.header
      const next = acceptSlice({
        ...first, viewId: 'view-2', frameId: 'new',
        metadata: { ...first.metadata, seriesId: 'series-2', slice_info: { current: 7, total: 10 } }
      }, new Float32Array([7]).buffer)!
      await wrapper.setProps({ activeTab: createStackTab({
        key: 'second', seriesId: 'series-2', viewType, viewId: 'view-2', imageSrc: next.source, sliceLabel: '8 / 10'
      }) })
      expect(star.element.disabled).toBe(true)
      expect(star.attributes('aria-pressed')).toBe('false')
      await star.trigger('click')
      expect(wrapper.emitted('toggleSliceStar')).toBeUndefined()
      await vi.advanceTimersByTimeAsync(50)
      expect(star.attributes('aria-pressed')).toBe('true')
      await star.trigger('click')
      expect(wrapper.emitted('toggleSliceStar')).toEqual([[{ viewportKey: 'single', sliceIndex: 7 }]])
    } finally { wrapper.unmount() }
  })

  async function queueSixthLayer(wrapper: ReturnType<typeof mountNumeric>, viewType: 'Stack' | 'PET') {
    const first = getSliceViewport(id)!.frame.header
    const next = acceptSlice({
      ...first, frameId: 'sixth', metadata: { ...first.metadata, slice_info: { current: 5, total: 10 } }
    }, new Float32Array([5]).buffer)!
    await wrapper.setProps({ activeTab: createStackTab({ viewType, imageSrc: next.source, sliceLabel: '6 / 10' }) })
    const slider = wrapper.get<HTMLInputElement>('input.stack-slice-slider')
    const position = () => [wrapper.get('.stack-slice-label + span').text(), slider.element.value]
    return { next, slider, position }
  }

  it.each([
    ['Stack', 'before'], ['PET', 'before'],
    ['Stack', 'after'], ['PET', 'after']
  ] as const)('retains the %s slider target released %s the pending paint until cancellation', async (viewType, release) => {
    vi.useFakeTimers()
    const draw = mockCanvasPaint()
    vi.spyOn(api, 'post').mockImplementation(() => new Promise(() => {}))
    const wrapper = mountNumeric(true, viewType)
    try {
      await vi.advanceTimersByTimeAsync(50)
      const drawn = () => draw.mock.calls.map(([frame]) => frame.header.frameId)
      // Initial mounting and viewport sizing both draw the fifth layer.
      expect(drawn()).toEqual(['original', 'original'])
      draw.mockClear()
      const { next, slider, position } = await queueSixthLayer(wrapper, viewType)
      const star = wrapper.get('button.stack-slice-star-button')
      // The sixth layer may already be decoded, but only a completed draw
      // can move the displayed label or the destination of the star action.
      if (release === 'after') await vi.advanceTimersByTimeAsync(40)
      const visible = release === 'after' ? '6' : '5'
      expect(position()).toEqual([visible, visible])
      await slider.trigger('pointerdown')
      slider.element.value = '9'
      await slider.trigger('input')
      await slider.trigger('pointerup')
      await slider.trigger('change')
      expect(position()).toEqual([visible, '9'])
      await vi.advanceTimersByTimeAsync(40)
      expect(getSliceViewport(id)?.requestedIndex).toBe(8)
      expect(wrapper.emitted('viewportWheel')).toEqual([[{ viewportKey: 'single', deltaY: 3, exact: true }]])
      expect(drawn()).toEqual(release === 'after' ? ['sixth'] : [])
      expect(position()).toEqual([visible, '9'])
      expect(slider.attributes('aria-valuetext')).toContain(`${visible} → 9`)
      await star.trigger('click')
      expect(wrapper.emitted('toggleSliceStar')).toEqual([[{ viewportKey: 'single', sliceIndex: Number(visible) - 1 }]])
      cancelStackStep(next, next.navigationGeneration!)
      await wrapper.vm.$nextTick()
      expect(position()).toEqual([visible, visible])
      expect(slider.attributes('aria-valuetext')).toBeUndefined()
      await vi.advanceTimersByTimeAsync(40)
      expect(drawn()).toEqual(['sixth'])
      expect(position()).toEqual(['6', '6'])
      expect(slider.attributes('aria-valuetext')).toBeUndefined()
      await star.trigger('click')
      expect(wrapper.emitted('toggleSliceStar')?.at(-1)).toEqual([{ viewportKey: 'single', sliceIndex: 5 }])
    } finally { wrapper.unmount() }
  })

  it.each(['Stack', 'PET'] as const)('restores a held %s thumb when a failed jump reveals a skipped paint', async viewType => {
    vi.useFakeTimers()
    const draw = mockCanvasPaint()
    let fail!: () => void
    vi.spyOn(api, 'post').mockImplementation(() => new Promise((_, reject) => {
      fail = () => reject(new Error('network unavailable'))
    }))
    const wrapper = mountNumeric(true, viewType)
    try {
      await vi.advanceTimersByTimeAsync(50)
      draw.mockClear()
      const { next, slider, position } = await queueSixthLayer(wrapper, viewType)
      // A request can fail while the finger is still resting on the thumb.
      // Dispatch input without the change event generated by setValue.
      await slider.trigger('pointerdown')
      slider.element.value = '9'
      await slider.trigger('input')
      await vi.advanceTimersByTimeAsync(40)
      expect(position()).toEqual(['5', '9'])
      expect(draw).not.toHaveBeenCalled()
      fail()
      await vi.advanceTimersByTimeAsync(40)
      expect(getSliceViewport(id)?.requestedIndex).toBe(5)
      expect(draw.mock.calls.map(([frame]) => frame.header.frameId)).toEqual(['sixth'])
      expect(position()).toEqual(['6', '6'])
      expect(slider.attributes('aria-valuetext')).toBeUndefined()
      slider.element.value = '8'
      await slider.trigger('input')
      await slider.trigger('pointerup')
      await slider.trigger('change')
      expect(getSliceViewport(id)?.requestedIndex).toBe(7)
      expect(position()).toEqual(['6', '8'])
      expect(slider.attributes('aria-valuetext')).toContain('6 → 8')
      cancelStackStep(next, next.navigationGeneration!)
      await wrapper.vm.$nextTick()
      expect(position()).toEqual(['6', '6'])
      expect(slider.attributes('aria-valuetext')).toBeUndefined()
    } finally { wrapper.unmount() }
  })

  it.each(['slider', 'key slice'])('uses the outstanding wheel target as the base for a %s jump', async kind => {
    const post = vi.spyOn(api, 'post').mockImplementation(() => new Promise(() => {}))
    const wrapper = mountNumeric()
    try {
      applyLocalSliceOperation({ viewId: id, opType: 'scroll', delta: 1 })
      const slider = wrapper.get<HTMLInputElement>('input.stack-slice-slider')
      if (kind === 'slider') await slider.setValue(8)
      else await wrapper.findAll('button.stack-slice-star-nav')[1].trigger('click')
      expect(getSliceViewport(id)?.requestedIndex).toBe(7)
      expect(wrapper.get('.stack-slice-label + span').text()).toBe('5')
      expect(prepareSliceOperation({ viewId: id, opType: 'annotation' })).toBeNull()
      await slider.setValue(5)
      expect(getSliceViewport(id)?.requestedIndex).toBe(4)
      expect(prepareSliceOperation({ viewId: id, opType: 'annotation' })?.numericSliceContext?.frameId).toBe('original')
      expect(post).toHaveBeenCalledOnce()
    } finally { wrapper.unmount() }
  })

  it('does not label or star an undrawn Stack plane between delivery and draw', async () => {
    vi.useFakeTimers()
    const draw = mockCanvasPaint()
    const wrapper = mountNumeric(true)
    try {
      await vi.advanceTimersByTimeAsync(50)
      const draws = draw.mock.calls.length
      expect(draws).toBeGreaterThan(0)
      const initial = getSliceViewport(id)!.frame.header
      const next = acceptSlice({
        ...initial, frameId: 'plane7', metadata: { ...initial.metadata, slice_info: { current: 7, total: 10 } }
      }, new Float32Array([7]).buffer)!
      await wrapper.setProps({ activeTab: createStackTab({ imageSrc: next.source, sliceLabel: '8 / 10' }) })
      const position = () => [
        wrapper.get('.stack-slice-label + span').text(),
        wrapper.get<HTMLInputElement>('input.stack-slice-slider').element.value
      ]
      expect(draw).toHaveBeenCalledTimes(draws)
      expect(position()).toEqual(['5', '5'])
      expect(wrapper.get('button.stack-slice-star-button').attributes('aria-pressed')).toBe('false')
      await wrapper.get('button.stack-slice-star-button').trigger('click')
      expect(wrapper.emitted('toggleSliceStar')?.at(-1)).toEqual([{ viewportKey: 'single', sliceIndex: 4 }])
      await vi.advanceTimersByTimeAsync(40)
      expect(position()).toEqual(['8', '8'])
      expect(wrapper.get('button.stack-slice-star-button').attributes('aria-pressed')).toBe('true')
      expect(draw).toHaveBeenCalledTimes(draws + 1)
      await wrapper.get('button.stack-slice-star-button').trigger('click')
      expect(wrapper.emitted('toggleSliceStar')?.at(-1)).toEqual([{ viewportKey: 'single', sliceIndex: 7 }])
    } finally {
      wrapper.unmount()
      vi.unstubAllGlobals()
      vi.useRealTimers()
    }
  })

  it.each(['series', 'version', 'depth'])('never reuses a painted number when the %s of a viewport changes', async change => {
    vi.useFakeTimers()
    mockCanvasPaint()
    const wrapper = mountNumeric(true)
    try {
      await vi.advanceTimersByTimeAsync(50)
      const frame = getSliceViewport(id)!.frame.header
      const total = change === 'depth' ? 12 : 10
      const seriesId = change === 'series' ? 'series-2' : frame.metadata.seriesId
      const replacement = acceptSlice({
        ...frame, frameId: 'replacement', dataVersion: change === 'version' ? 'v2' : frame.dataVersion,
        metadata: { ...frame.metadata, seriesId, slice_info: { current: 0, total } }
      }, new Float32Array([0]).buffer)!
      await wrapper.setProps({ activeTab: createStackTab({ seriesId, imageSrc: replacement.source, sliceLabel: `1 / ${total}` }) })
      expect(wrapper.get('.stack-slice-label + span').text()).toBe('1')
      expect(wrapper.get<HTMLInputElement>('input.stack-slice-slider').element.max).toBe(String(total))
      const star = wrapper.get<HTMLButtonElement>('button.stack-slice-star-button')
      await star.trigger('click')
      expect(wrapper.emitted('toggleSliceStar')).toBeUndefined()
      await vi.advanceTimersByTimeAsync(40)
      await star.trigger('click')
      expect(wrapper.emitted('toggleSliceStar')).toEqual([[{ viewportKey: 'single', sliceIndex: 0 }]])
    } finally {
      wrapper.unmount()
      vi.unstubAllGlobals()
      vi.useRealTimers()
    }
  })

  it('restores the confirmed layer after a failed jump and lets the user retry from there', async () => {
    vi.spyOn(api, 'post').mockRejectedValueOnce(new Error('offline')).mockImplementation(() => new Promise(() => {}))
    const wrapper = mountNumeric()
    try {
      const slider = wrapper.get<HTMLInputElement>('input.stack-slice-slider')
      await slider.setValue(8)
      await flushPromises()
      expect(slider.element.value).toBe('5')
      await slider.setValue(9)
      expect(getSliceViewport(id)?.requestedIndex).toBe(8)
      expect(prepareSliceOperation({ viewId: id, opType: 'annotation' })).toBeNull()
      expect(slider.element.value).toBe('9')
    } finally { wrapper.unmount() }
  })

  it('keeps relative drag increments for a remote image', async () => {
    const wrapper = mountStackView(createStackTab({ sliceLabel: '5 / 10' }))
    try {
      const slider = wrapper.get<HTMLInputElement>('input.stack-slice-slider')
      await slider.setValue(7)
      await slider.setValue(8)
      expect(wrapper.emitted('viewportWheel')).toEqual([
        [{ viewportKey: 'single', deltaY: 2, exact: true }],
        [{ viewportKey: 'single', deltaY: 1, exact: true }]
      ])
    } finally { wrapper.unmount() }
  })
})
