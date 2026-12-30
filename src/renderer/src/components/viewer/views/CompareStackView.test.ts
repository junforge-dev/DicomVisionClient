import { mount } from '@vue/test-utils'
import { defineComponent, h, nextTick } from 'vue'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useViewerWorkspace } from '../../../composables/workspace/core/useViewerWorkspace'
import { createDefaultTransformInfo, createEmptyCornerInfo, createEmptyOrientationInfo } from '../../../composables/workspace/views/viewerWorkspaceTabs'
import { viewerRuntime } from '../../../platform/runtime'
import { acceptSlice, cancelStackStep, clearSliceViewports, getSliceViewport, rollbackRemoteStackNavigation } from '../../../rendering/slice/runtime'
import { api } from '../../../services/api'
import * as socket from '../../../services/socket'
import type { ViewerTabItem } from '../../../types/viewer'
import CompareStackView from './CompareStackView.vue'
import { buildSeriesTreeGroups } from '../../sidebar/seriesGrouping'
import { seriesPositions } from '../../sidebar/seriesPositions'
import { mockCanvasPaint, numericCanvasStage } from './numericPaintTestUtils'

let unmount: (() => void) | undefined
afterEach(() => {
  unmount?.()
  clearSliceViewports()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

const requested = (id: string) => getSliceViewport(id)!.requestedIndex! + 1

function setup({ synced = true, a = 1, b = 1, totalB = 100, numeric = true, renderNumeric = false } = {}) {
  vi.useFakeTimers()
  vi.spyOn(viewerRuntime, 'getBackendStatus').mockResolvedValue({ ready: false, starting: false, error: null, origin: 'http://127.0.0.1:18081' })
  const send = vi.spyOn(socket, 'emitViewOperation')
  const reject = new Map<string, () => void>()
  const post = vi.spyOn(api, 'post').mockImplementation((_url, data) =>
    new Promise((_, fail) => reject.set((data as { viewId: string }).viewId, () => fail(new Error('offline')))))
  function show(id: string, layer: number) {
    const generation = getSliceViewport(id)?.navigationGeneration ?? 0
    const frameId = id + layer
    return acceptSlice({
      protocol: 'slice-v1', viewId: id, requestId: '', generation, frameId, dataVersion: 'v1', byteOrder: 'little',
      geometry: { width: 1, height: 1, spacing: [1, 1], frameOfReferenceUid: null, pixelToPatient: null, patientToPixel: null },
      layers: [{ key: 'image', dtype: 'float32', channels: 1, byteOffset: 0, byteLength: 4, unit: 'HU', monochrome1: false }],
      metadata: { viewId: id, viewType: 'Stack', seriesId: id, numericNavigationGeneration: generation,
        slice_info: { current: layer - 1, total: id === 'a' ? 100 : totalB } }
    }, new Float32Array([layer]).buffer)!
  }
  const tab = {
    key: 'pair', viewType: 'CompareStack', title: 'Pair', seriesId: 'a', seriesTitle: 'A', viewId: '',
    imageSrc: '', sliceLabel: '', windowLabel: '', cornerInfo: createEmptyCornerInfo(), orientation: createEmptyOrientationInfo(),
    transformState: createDefaultTransformInfo(), pseudocolorPreset: 'bw', compareSyncScroll: synced,
    compareViewIds: { 'compare-a': 'a', 'compare-b': 'b' }, compareSeriesIds: { 'compare-a': 'a', 'compare-b': 'b' },
    compareImages: { 'compare-a': numeric ? show('a', a).source : 'blob:a', 'compare-b': numeric ? show('b', b).source : 'blob:b' },
    compareSliceLabels: { 'compare-a': a + ' / 100', 'compare-b': b + ' / ' + totalB }
  } as ViewerTabItem
  let ws!: ReturnType<typeof useViewerWorkspace>
  const wrapper = mount(defineComponent({
    setup() {
      ws = useViewerWorkspace()
      ws.viewerTabs.value = [tab]
      ws.activeTabKey.value = tab.key
      return () => h(CompareStackView, {
        activeTab: ws.viewerTabs.value[0], activeOperation: 'stack:window', activeViewportKey: 'compare-a',
        sourcePositions: seriesPositions(buildSeriesTreeGroups(ws.seriesList.value, 'zh-CN'), '未命名序列'),
        getAnnotations: () => [], getCursorClass: () => '', getDraftAnnotation: () => null,
        getDraftMeasurement: () => null, getDraftMeasurementMode: () => null, getMeasurements: () => [],
        onViewportWheel: ws.handleViewportWheel
      })
    }
  }), { global: { stubs: { ViewerCanvasStage: renderNumeric ? numericCanvasStage : true, AppIcon: true } } })
  unmount = () => wrapper.unmount()
  const slider = (pane = 0) => wrapper.findAll<HTMLInputElement>('.compare-stack-slider')[pane]
  const label = (pane = 0) => wrapper.findAll('.compare-stack-slice-label + span')[pane].text()
  const jump = async (layer: number, pane = 0) => {
    const input = slider(pane)
    await input.trigger('pointerdown')
    input.element.value = String(layer)
    await input.trigger('input')
    await input.trigger('pointerup')
  }
  const scroll = (deltaY: number, viewportKey = 'compare-a') => ws.handleViewportWheel({ viewportKey, deltaY, exact: true })
  const fail = async (id: string) => {
    reject.get(id)!()
    await vi.advanceTimersByTimeAsync(1)
  }
  return { wrapper, ws, send, post, slider, label, jump, show, scroll, fail }
}

describe('numeric Compare slider and workspace dispatch', () => {
  it('tracks equal descriptions by current list position in both panes', async () => {
    const { wrapper, ws } = setup()
    const common = { patientName: 'Sample', seriesDescription: 'Axial', studyInstanceUid: '1.2.3',
      patientGroupId: 'shared', instanceCount: 3, folderPath: '' }
    const a = { ...common, seriesId: 'a' }
    const b = { ...common, seriesId: 'b', isFourDSeries: true }
    const titles = () => wrapper.findAll('.compare-stack-pane__badge + div > div:first-child').map(t => t.text())
    ws.seriesList.value = [b, a]
    await nextTick()
    expect(titles()).toEqual(['来源 [2] · Sample', '来源 [1] · Sample'])
    ws.seriesList.value = [a, b]
    await nextTick()
    expect(titles()).toEqual(['来源 [1] · Sample', '来源 [2] · Sample'])
  })

  it('allows stars only on the pane that has received and painted its first slice', async () => {
    mockCanvasPaint()
    const { wrapper, ws, show } = setup({ a: 3, renderNumeric: true })
    const view = wrapper.getComponent(CompareStackView)
    const tab = ws.viewerTabs.value[0]
    tab.compareImages!['compare-b'] = ''
    tab.compareSliceLabels!['compare-b'] = ''
    await vi.advanceTimersByTimeAsync(50)
    const [a, b] = wrapper.findAll<HTMLButtonElement>('.compare-stack-pane__star-button')
    await b.trigger('click')
    expect(view.emitted('toggleSliceStar')).toBeUndefined()
    expect(b.element.disabled).toBe(true)
    show('b', 8)
    await nextTick()
    await b.trigger('click')
    await a.trigger('click')
    expect(view.emitted('toggleSliceStar')).toEqual([[{ viewportKey: 'compare-a', seriesId: 'a', sliceIndex: 2 }]])
    await vi.advanceTimersByTimeAsync(40)
    await b.trigger('click')
    expect(view.emitted('toggleSliceStar')?.at(-1)).toEqual([{ viewportKey: 'compare-b', seriesId: 'b', sliceIndex: 7 }])
  })

  it('keeps each pane on its own visible layer between delivery and draw, even if one pane is hidden', async () => {
    const draw = mockCanvasPaint()
    const { wrapper, label, show, ws } = setup({ synced: false, renderNumeric: true })
    await vi.advanceTimersByTimeAsync(50)
    expect(new Set(draw.mock.calls.map(([frame]) => frame.header.viewId))).toEqual(new Set(['a', 'b']))
    const peer = wrapper.findAll('canvas')[1].element
    const visibleRect = peer.getBoundingClientRect
    peer.getBoundingClientRect = () => new DOMRect()
    show('a', 4)
    show('b', 9)
    await nextTick()
    expect(ws.viewerTabs.value[0].compareSliceLabels).toMatchObject({ 'compare-a': '4 / 100', 'compare-b': '9 / 100' })
    expect([label(0), label(1)]).toEqual(['1', '1'])
    await vi.advanceTimersByTimeAsync(40)
    expect([label(0), label(1)]).toEqual(['4', '1'])
    peer.getBoundingClientRect = visibleRect
    show('b', 10)
    await vi.advanceTimersByTimeAsync(40)
    expect([label(0), label(1)]).toEqual(['4', '10'])
  })

  it('locates 10 after a pending +3, keeps the label on 1 and recovers a failed independent pane', async () => {
    const { scroll, jump, label, slider, fail } = setup({ synced: false })
    scroll(3)
    await jump(10)
    expect([requested('a'), requested('b')]).toEqual([10, 1])
    expect(label()).toBe('1')
    expect(slider().element.value).toBe('10')
    expect(slider().attributes('aria-valuetext')).toBe('正在定位 10 / 100，当前显示 1')
    await vi.advanceTimersByTimeAsync(150)
    await fail('a')
    expect(slider().element.value).toBe('1')
    expect(label()).toBe('1')
    expect(slider().attributes('aria-valuetext')).toBeUndefined()
    await jump(6, 1)
    const view = getSliceViewport('b')!
    cancelStackStep(view, view.navigationGeneration!)
    await nextTick()
    expect(slider(1).element.value).toBe('1')
  })

  it.each(['a', 'b'])('realigns only the failed %s side when reselecting the same destination', async failed => {
    const { jump, show, fail, post, slider } = setup({ a: 2, b: 7 })
    await jump(10)
    expect([requested('a'), requested('b')]).toEqual([10, 15])
    show(failed === 'a' ? 'b' : 'a', failed === 'a' ? 15 : 10)
    await fail(failed)
    expect(slider().element.value).toBe(failed === 'a' ? '2' : '10')
    await jump(10)
    expect([requested('a'), requested('b')]).toEqual([10, 15])
    expect(post).toHaveBeenCalledTimes(3)
    expect(post.mock.calls[2][1]).toMatchObject({ viewId: failed, sliceIndex: failed === 'a' ? 9 : 14 })
  })

  it('can retry a failed peer by clicking an unchanged thumb without a native input event', async () => {
    const { jump, show, fail, slider, label, post } = setup({ a: 4, b: 8 })
    await jump(10)
    show('a', 10)
    await fail('b')
    expect(label()).toBe('10')
    await slider().trigger('pointerdown')
    await slider().trigger('pointerup')
    expect([requested('a'), requested('b')]).toEqual([10, 14])
    expect(post).toHaveBeenCalledTimes(3)
    expect(post.mock.calls[2][1]).toMatchObject({ viewId: 'b', sliceIndex: 13 })
  })

  it('returns both panes to their own cached frames when a gesture reverses mid-request', async () => {
    const { scroll, jump, slider, label, post } = setup({ a: 4, b: 9 })
    scroll(2)
    await jump(10)
    expect([requested('a'), requested('b')]).toEqual([10, 15])
    expect(label()).toBe('4')
    await jump(4)
    await vi.advanceTimersByTimeAsync(180)
    expect([requested('a'), requested('b')]).toEqual([4, 9])
    expect(slider().element.value).toBe('4')
    expect(post).toHaveBeenCalledTimes(2)
    expect(post.mock.calls.every(call => call[2]?.signal?.aborted)).toBe(true)
  })

  it('uses the confirmed active layer as the wheel origin after that side fails', async () => {
    const { jump, scroll, show, fail } = setup({ a: 2, b: 7 })
    await jump(10)
    show('b', 15)
    await fail('a')
    scroll(1)
    expect([requested('a'), requested('b')]).toEqual([3, 8])
  })

  it('starts from the visible panes after both requests fail or scroll sync is toggled', async () => {
    const { ws, scroll, jump, fail, show } = setup({ a: 3, b: 7 })
    await jump(10)
    await fail('a')
    await fail('b')
    scroll(1)
    expect([requested('a'), requested('b')]).toEqual([4, 8])
    show('a', 4)
    await fail('b')
    ws.handleCompareSyncChange({ tabKey: 'pair', key: 'scroll', value: false })
    ws.handleCompareSyncChange({ tabKey: 'pair', key: 'scroll', value: true })
    await nextTick()
    await jump(6)
    expect([requested('a'), requested('b')]).toEqual([6, 9])
  })

  it('preserves relative offsets and clips each side independently before reversing at the boundary', async () => {
    const { scroll, jump, slider, label } = setup({ a: 3, b: 7, totalB: 12 })
    scroll(2, 'compare-b')
    await jump(10)
    expect([requested('a'), requested('b')]).toEqual([10, 12])
    await jump(9)
    expect([requested('a'), requested('b')]).toEqual([9, 11])
    await jump(3)
    expect([requested('a'), requested('b')]).toEqual([3, 5])
    expect(slider().element.value).toBe('3')
    expect(label()).toBe('3')
  })

  it('restores only the remote pane whose jump failed', async () => {
    const { jump, slider, label } = setup({ a: 5, b: 9, numeric: false, synced: false })
    await jump(11)
    await jump(15, 1)
    rollbackRemoteStackNavigation('a')
    await nextTick()
    expect([slider().element.value, label()]).toEqual(['5', '5'])
    expect([slider(1).element.value, label(1)]).toEqual(['15', '9'])
  })

  it('leaves legacy image operations relative and never sends a local target in the socket payload', async () => {
    const { jump, send, post } = setup({ a: 5, b: 9, numeric: false })
    await jump(11)
    expect(send.mock.calls.map(call => call[0])).toEqual([
      { viewId: 'a', opType: 'scroll', delta: 6 }, { viewId: 'b', opType: 'scroll', delta: 6 }
    ])
    expect(post).not.toHaveBeenCalled()
  })
})
