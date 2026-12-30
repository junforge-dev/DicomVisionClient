import { mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'
import { useUiPreferences } from '../../../composables/ui/useUiPreferences'
import * as renderer from '../../../rendering/slice/renderer'
import { acceptSlice, applyLocalSliceOperation, cancelStackStep, clearSliceViewports, getSliceViewport,
  invalidateCachedSeries, releaseSliceViewport } from '../../../rendering/slice/runtime'
import { api } from '../../../services/api'
import ViewerNumericSlice from './ViewerNumericSlice.vue'

vi.mock('../../../services/api', () => ({ api: { post: vi.fn() } }))

function install(index: number, viewType: string, id = 'test', generation = 0, dataVersion = 'v1') {
  return acceptSlice({
    protocol: 'slice-v1', viewId: id, requestId: '', generation, frameId: 'f' + index,
    dataVersion, byteOrder: 'little',
    geometry: { width: 1, height: 1, spacing: [1, 1], frameOfReferenceUid: null, pixelToPatient: null, patientToPixel: null },
    layers: [{ key: 'image', dtype: 'float32', channels: 1, byteOffset: 0, byteLength: 4,
      unit: viewType === 'PET' ? 'source' : 'HU', monochrome1: false }],
    metadata: { viewType, seriesId: id, numericNavigationGeneration: generation, slice_info: { current: index, total: 65 } }
  }, new Float32Array([index]).buffer)!
}

const scroll = (delta: number) => applyLocalSliceOperation({ viewId: 'test', opType: 'scroll', delta })
const advance = (ms: number) => vi.advanceTimersByTimeAsync(ms)
const tick = async () => {
  await nextTick()
  // A first paint reports the new canvas size and schedules a second frame.
  await advance(40)
}
function open(type = 'Stack') {
  const view = install(31, type)
  const component = mount(ViewerNumericSlice, { props: { source: view.source } })
  vi.spyOn(component.get('canvas').element, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 512, 512))
  return component
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  vi.spyOn(renderer, 'drawSlice').mockReturnValue('Canvas2D')
  vi.mocked(api.post).mockReset().mockImplementation(() => new Promise(() => {}))
})
afterEach(() => {
  useUiPreferences().setLocale('zh-CN')
  clearSliceViewports()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

describe('Reusing a numeric canvas across studies', () => {
  it.each(['MPR', 'AX', 'COR', 'SAG', 'PET'])('retains only the matching displayed %s volume during repaint', async type => {
    const component = open(type)
    try {
      expect(component.vm.hasDisplayedVolume('test', 'v1')).toBe(false)
      await tick()
      await component.setProps({ source: install(32, type).source })
      expect(component.vm.isPresenting('test', 'f32', 'v1')).toBe(false)
      expect(component.vm.hasDisplayedVolume('test', 'v1')).toBe(true)
      expect(component.vm.hasDisplayedVolume('other', 'v1')).toBe(false)
      install(33, type, 'test', 0, 'v2')
      expect(component.vm.hasDisplayedVolume('test', 'v1')).toBe(false)
      expect(component.vm.hasDisplayedVolume('test', 'v2')).toBe(false)
    } finally { component.unmount() }
  })

  it.each(['Stack', 'PET', 'AX', 'COR', 'SAG', 'MPR', 'PETCTFusion'])(
    'retires the previously painted %s pixels before the next study can paint', async type => {
      const component = open(type)
      try {
        await tick()
        const canvas = component.get('canvas').element
        expect(canvas.style.visibility).not.toBe('hidden')
        const draws = vi.mocked(renderer.drawSlice)
        expect(draws.mock.lastCall![0].header.viewId).toBe('test')
        const target = install(6, type, 'other')
        await component.setProps({ source: target.source })
        expect(canvas.dataset.viewId).toBe('other')
        expect(canvas.style.visibility).toBe('hidden')
        // A resize or a background tab can hold the new draw indefinitely.
        const rect = vi.mocked(canvas.getBoundingClientRect)
        rect.mockReturnValue(new DOMRect(0, 0, 0, 0))
        await tick()
        expect(draws.mock.lastCall![0].header.viewId).toBe('test')
        expect(canvas.style.visibility).toBe('hidden')
        rect.mockReturnValue(new DOMRect(0, 0, 512, 512))
        window.dispatchEvent(new Event('slice-gpu-restored'))
        await tick()
        expect(draws.mock.lastCall![0].header.viewId).toBe('other')
        expect(canvas.style.visibility).not.toBe('hidden')
      } finally { component.unmount() }
    }
  )

  it.each(['Stack', 'AX'])('keeps %s navigation visible only within the same data version', async type => {
    const component = open(type)
    try {
      await tick()
      const canvas = component.get('canvas').element
      await component.setProps({ source: install(33, type).source })
      expect(canvas.style.visibility).not.toBe('hidden')
      await tick()
      // A refresh can reuse the same view and frame tokens with different source bytes.
      install(33, type, 'test', 0, 'v2')
      await nextTick()
      expect(canvas.style.visibility).toBe('hidden')
      await tick()
      expect(vi.mocked(renderer.drawSlice).mock.lastCall![0].header.dataVersion).toBe('v2')
      expect(canvas.style.visibility).not.toBe('hidden')
    } finally { component.unmount() }
  })
})

describe('Stack position during a slow transfer', () => {
  it.each(['Stack', 'PET'])('does not paint a decoded %s layer superseded before the next animation frame', async type => {
    const component = open(type)
    try {
      await tick()
      const draws = vi.mocked(renderer.drawSlice)
      draws.mockClear()
      scroll(1)
      await component.setProps({ source: install(32, type, 'test', 1).source })
      scroll(1)
      await advance(180)
      expect(draws).not.toHaveBeenCalled()
      expect(component.text()).toBe('正在定位 34 / 65，当前显示 32')
      expect(component.vm.isPresenting('test', 'f32', 'v1')).toBe(false)
      expect(component.vm.isPresenting('test', 'f31', 'v1')).toBe(false)
      await component.setProps({ source: install(33, type, 'test', 2).source })
      await tick()
      expect(draws.mock.calls.map(([frame]) => frame.header.frameId)).toEqual(['f33'])
      expect(component.vm.isPresenting('test', 'f33', 'v1')).toBe(true)
      expect(component.text()).toBe('')
    } finally { component.unmount() }
  })

  it.each(['pause', 'failure', 'timeout', 'invalidate', 'reverse', 'close', 'switch', 'new study'])(
    'resolves the skipped paint safely on %s', async action => {
      const component = open()
      try {
        await tick()
        const draws = vi.mocked(renderer.drawSlice)
        draws.mockClear()
        scroll(1)
        await component.setProps({ source: install(32, 'Stack', 'test', 1).source })
        let fail!: () => void
        vi.mocked(api.post).mockImplementationOnce((_url, _body, config) => new Promise((_, reject) => {
          fail = () => reject(new Error('network unavailable'))
          const signal = config?.signal as AbortSignal
          signal.addEventListener('abort', () => reject(new Error('aborted')))
        }))
        scroll(1)
        await advance(180)
        expect(draws).not.toHaveBeenCalled()
        const view = getSliceViewport('test')!
        if (action === 'pause') cancelStackStep(view, view.navigationGeneration!)
        if (action === 'failure') fail()
        if (action === 'timeout') await advance(15_000)
        if (action === 'invalidate') invalidateCachedSeries('test')
        if (action === 'reverse') {
          scroll(-2)
          await component.setProps({ source: getSliceViewport('test')!.source })
        }
        if (action === 'close') releaseSliceViewport('test')
        if (action === 'switch') await component.setProps({ source: install(15, 'Stack', 'new').source })
        if (action === 'new study') await component.setProps({ source: install(33, 'Stack', 'test', 2, 'v2').source })
        await tick()
        const expected = {
          reverse: ['f31'], close: [], 'new study': ['f33'],
          switch: ['f15', 'f15'] // A new viewport also repaints after its initial resize.
        }[action] ?? ['f32']
        expect(draws.mock.calls.map(([frame]) => frame.header.frameId)).toEqual(expected)
        if (action === 'failure') {
          expect(component.get('.viewer-slice-failure').text()).toContain('当前显示第 33 层')
          await advance(6_000)
        }
        if (action === 'timeout') {
          expect(component.get('.viewer-slice-timeout').text()).toContain('当前显示第 33 层')
          await advance(6_000)
        }
        expect(component.text()).toBe('')
      } finally { component.unmount() }
    }
  )

  it('skips a superseded cache hit and resumes painting on a return to it', async () => {
    const component = open()
    try {
      await tick()
      scroll(1)
      await component.setProps({ source: install(32, 'Stack', 'test', 1).source })
      await tick()
      const draws = vi.mocked(renderer.drawSlice)
      draws.mockClear()
      scroll(-1)
      await component.setProps({ source: getSliceViewport('test')!.source })
      scroll(-1)
      await advance(170)
      expect(draws).not.toHaveBeenCalled()
      expect(component.text()).toBe('正在定位 31 / 65，当前显示 33')
      scroll(1)
      await tick()
      expect(draws.mock.calls.map(([frame]) => frame.header.frameId)).toEqual(['f31'])
      expect(component.text()).toBe('')
      expect(api.post).toHaveBeenCalledTimes(2)
    } finally { component.unmount() }
  })

  it.each(['Stack', 'PET'])('keeps the painted %s index until the newest frame is actually drawn', async type => {
    const component = open(type)
    try {
      await tick()
      const draws = vi.mocked(renderer.drawSlice).mock.calls.length
      scroll(1)
      await advance(100)
      expect(component.find('[role="status"]').exists()).toBe(false)
      scroll(11)
      await advance(80)
      expect(component.get('[role="status"]').text()).toBe('正在定位 44 / 65，当前显示 32')
      expect(renderer.drawSlice).toHaveBeenCalledTimes(draws)
      useUiPreferences().setLocale('en-US')
      scroll(-2)
      await nextTick()
      expect(component.text()).toBe('Loading 42 / 65, showing 32')
      const next = install(41, type, 'test', 3)
      await component.setProps({ source: next.source })
      expect(component.text()).toBe('Loading 42 / 65, showing 32')
      await tick()
      expect(component.find('[role="status"]').exists()).toBe(false)
      expect(renderer.drawSlice).toHaveBeenCalledTimes(draws + 1)
    } finally { component.unmount() }
  })

  it.each(['pause', 'reverse', 'failure', 'invalidate', 'close', 'clear', 'switch', 'new study'])('removes a stale target on %s', async action => {
    const component = open()
    try {
      await tick()
      let fail!: () => void
      vi.mocked(api.post).mockImplementationOnce(() => new Promise((_, reject) => {
        fail = () => reject(new Error('network unavailable'))
      }))
      scroll(1)
      await advance(200)
      expect(component.text()).toContain('33 / 65')
      const view = getSliceViewport('test')!
      if (action === 'pause') cancelStackStep(view, view.navigationGeneration!)
      if (action === 'reverse') scroll(-1)
      if (action === 'failure') fail()
      if (action === 'invalidate') invalidateCachedSeries('test')
      if (action === 'close') releaseSliceViewport('test')
      if (action === 'clear') clearSliceViewports()
      if (action === 'switch') await component.setProps({ source: install(17, 'Stack', 'new').source })
      if (action === 'new study') await component.setProps({ source: install(32, 'Stack', 'test', 1, 'v2').source })
      for (const delay of [1, 250]) {
        await advance(delay)
        expect(component.find('.viewer-slice-position').exists()).toBe(false)
        if (action === 'failure') {
          expect(component.get('[role="status"]').text()).toContain('当前显示第 32 层')
          expect(component.text()).not.toContain('33 / 65')
        } else {
          expect(component.find('[role="status"]').exists()).toBe(false)
        }
      }
    } finally { component.unmount() }
  })

  it('keeps the notice with its displayed slice when a compare pane becomes too short for text', async () => {
    const component = open()
    const header = document.createElement('span')
    vi.mocked(api.post).mockImplementation((_url, _body, config) => new Promise((_, reject) => {
      config?.signal?.addEventListener?.('abort', () => reject(new Error('aborted')))
    }))
    const rect = vi.mocked(component.get('canvas').element.getBoundingClientRect)
    try {
      await component.setProps({ cornerInsets: { top: 98, bottom: 83 }, noticeHost: header })
      await tick()
      scroll(1)
      await advance(200)
      expect(component.get<HTMLElement>('.viewer-slice-position').element.style.top).toBe('98px')
      expect(header.textContent).toBe('')
      await component.setProps({ colorBarLabel: { top: 120, inset: 120 } })
      expect(component.get<HTMLElement>('.viewer-slice-position').element.style.left).toBe('120px')
      expect(header.textContent).toBe('')
      await component.setProps({ colorBarLabel: undefined })
      expect(component.get<HTMLElement>('.viewer-slice-position').element.style.left).toBe('')
      // Rotate after a response is decoded but before the superseding
      // request allows another paint. The notice still follows the pane.
      await component.setProps({ source: install(32, 'Stack', 'test', 1).source })
      scroll(1)
      const draws = vi.mocked(renderer.drawSlice).mock.calls.length
      rect.mockReturnValue(new DOMRect(0, 0, 306, 90))
      await tick()
      expect(renderer.drawSlice).toHaveBeenCalledTimes(draws)
      expect(component.find('[role="status"]').exists()).toBe(false)
      expect(header.querySelector('[role="status"]')?.getAttribute('aria-label')).toBe('正在定位 34 / 65，当前显示 32')
      await advance(15_100)
      expect(header.textContent).toBe('超时')
      useUiPreferences().setLocale('en-US')
      await nextTick()
      expect(header.querySelector('[role="status"]')?.getAttribute('aria-label')).toContain('showing slice 33')
      rect.mockReturnValue(new DOMRect(0, 0, 512, 512))
      applyLocalSliceOperation({ viewId: 'test', opType: 'transform2d', hor_flip: false })
      await tick()
      expect(header.textContent).toBe('')
      expect(component.get('.viewer-slice-timeout').text()).toContain('showing slice 33')
    } finally { component.unmount() }
  })

  it.each(['Stack', 'PET'])('reports a timeout inside only the affected %s pane until retry or expiry', async type => {
    const component = open(type)
    const peer = mount(ViewerNumericSlice, { props: { source: install(18, type, 'peer').source } })
    vi.spyOn(peer.get('canvas').element, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 512, 512))
    vi.mocked(api.post).mockImplementation((_url, _body, config) => new Promise((_, reject) => {
      const signal = config?.signal as AbortSignal
      signal.addEventListener('abort', () => reject(new Error('aborted')))
    }))
    try {
      await tick()
      scroll(12)
      await advance(15_100)
      expect(component.get('.viewer-slice-timeout').text()).toContain('当前显示第 32 层')
      expect(peer.text()).toBe('')
      expect(component.find('.viewer-slice-position').exists()).toBe(false)
      useUiPreferences().setLocale('en-US')
      await nextTick()
      expect(component.text()).toContain('showing slice 32')
      scroll(1)
      await nextTick()
      expect(component.find('.viewer-slice-timeout').exists()).toBe(false)
      await advance(15_100)
      expect(component.text()).toContain('timed out')
      await advance(6_000)
      expect(component.text()).toBe('')
    } finally { component.unmount(); peer.unmount() }
  })

  it.each(['Stack', 'PET'])('reports a failed %s step on the affected canvas without exposing the cause', async type => {
    const component = open(type)
    const peer = mount(ViewerNumericSlice, { props: { source: install(18, type, 'peer').source } })
    vi.spyOn(peer.get('canvas').element, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 512, 512))
    vi.mocked(api.post).mockRejectedValue(new Error('SYNTHETIC SECRET'))
    try {
      await tick()
      scroll(1)
      await tick()
      const notice = component.get('.viewer-slice-failure')
      expect(notice.attributes('role')).toBe('status')
      expect(notice.attributes('style')).toContain('top: 64px')
      expect(notice.text()).toContain('切片加载失败，当前显示第 32 层')
      expect(component.text()).not.toContain('SECRET')
      vi.mocked(component.get('canvas').element.getBoundingClientRect).mockReturnValue(new DOMRect(0, 0, 844, 247))
      applyLocalSliceOperation({ viewId: 'test', opType: 'transform2d', hor_flip: true })
      await tick()
      expect(notice.attributes('style')).toContain('top: 36px')
      expect(component.vm.isPresenting('test', 'f31', 'v1')).toBe(true)
      expect(peer.text()).toBe('')
      useUiPreferences().setLocale('en-US')
      await nextTick()
      expect(component.text()).toContain('showing slice 32')
      vi.mocked(api.post).mockImplementationOnce(() => new Promise(() => {}))
      scroll(-1)
      await nextTick()
      expect(component.text()).toBe('')
      await component.setProps({ source: install(7, type, 'replacement').source })
      await tick()
      expect(component.text()).toBe('')
    } finally { component.unmount(); peer.unmount() }
  })

  it('does not show a late timeout over a different study', async () => {
    const component = open()
    try {
      await tick()
      vi.mocked(api.post).mockImplementationOnce((_url, _body, config) => new Promise((_, reject) => {
        const signal = config?.signal as AbortSignal
        signal.addEventListener('abort', () => reject(new Error('aborted')))
      }))
      scroll(12)
      await advance(1000)
      await component.setProps({ source: install(10, 'Stack', 'new').source })
      await advance(14_200)
      expect(component.text()).toBe('')
    } finally { component.unmount() }
  })

  it('keeps the same notice on a display-only repaint, and clears it on unmount', async () => {
    const component = open()
    await tick()
    scroll(1)
    await advance(175)
    applyLocalSliceOperation({ viewId: 'test', opType: 'transform2d', hor_flip: true })
    await tick()
    expect(component.text()).toBe('正在定位 33 / 65，当前显示 32')
    component.unmount()
    scroll(-1)
    expect(vi.getTimerCount()).toBe(0)
    scroll(1)
    // Only the request watchdog remains. The unmounted pane cannot schedule a notice.
    expect(vi.getTimerCount()).toBe(1)
    releaseSliceViewport('test')
    expect(vi.getTimerCount()).toBe(0)
  })

  it('does not flash on a fast frame, a cached return, or an unrelated viewport', async () => {
    const component = open()
    try {
      await tick()
      install(15, 'Stack', 'unrelated')
      applyLocalSliceOperation({ viewId: 'unrelated', opType: 'scroll', delta: 2 })
      scroll(1)
      await advance(60)
      await component.setProps({ source: install(32, 'Stack', 'test', 1).source })
      await advance(180)
      expect(component.find('[role="status"]').exists()).toBe(false)
      scroll(-1)
      await component.setProps({ source: getSliceViewport('test')!.source })
      await advance(180)
      expect(component.find('[role="status"]').exists()).toBe(false)
      expect(api.post).toHaveBeenCalledTimes(2)
    } finally { component.unmount() }
  })
})
