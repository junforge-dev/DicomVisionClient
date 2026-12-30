import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { api } from '../../services/api'
import { captureNumericExport } from './export'
import type { SliceHeader, SliceRequest } from './protocol'
import { acceptSlice, beginStackRangeDrag, applyLocalSliceOperation, clearSliceViewports, getSliceViewport, invalidateCachedSeries,
  prepareSliceOperation, releaseSliceViewport, slicePresentation, subscribeSliceErrors, subscribeSlices } from './runtime'

vi.mock('../../services/api', () => ({ api: { post: vi.fn() } }))

function header(index: number, viewType = 'Stack', viewId = 'v'): SliceHeader {
  return { protocol: 'slice-v1', viewId, requestId: '', generation: 0, frameId: 'f' + index,
    dataVersion: 'version', byteOrder: 'little',
    geometry: { width: 1, height: 1, spacing: [1, 1], frameOfReferenceUid: 'patient', pixelToPatient: null, patientToPixel: null },
    layers: [{ key: 'image', dtype: 'float32', channels: 1, byteOffset: 0, byteLength: 4,
      unit: viewType === 'PET' ? 'source' : 'HU', monochrome1: false }],
    metadata: { viewType, seriesId: 'series', slice_info: { current: index, total: 65 } } }
}

function open(index = 31, type = 'Stack', id = 'v') {
  acceptSlice(header(index, type, id), new Float32Array([index]).buffer)
}
function scroll(delta = 1, viewId = 'v') {
  applyLocalSliceOperation({ viewId, opType: 'scroll', delta })
}
function dragBy(drag: NonNullable<ReturnType<typeof beginStackRangeDrag>>, delta: number) {
  drag.move(getSliceViewport('v')!.requestedIndex! + delta, () => scroll(delta))
}
function reply(request: SliceRequest, type: string, version = 'version') {
  const h = header(request.sliceIndex!, type, request.viewId)
  h.dataVersion = version
  h.requestId = request.requestId
  h.generation = request.generation
  const json = new TextEncoder().encode(JSON.stringify(h)), data = new ArrayBuffer(json.length + 8)
  new DataView(data).setUint32(0, json.length, true)
  new Uint8Array(data, 4).set(json)
  new DataView(data).setFloat32(4 + json.length, request.sliceIndex!, true)
  return { data }
}

// Deliberately let the transport finish even after abort to exercise late callbacks.
function network(latency = 480, type = 'Stack') {
  const requests: { index: number; signal?: AbortSignal }[] = []
  vi.mocked(api.post).mockImplementation((_url, body, options) => {
    const request = body as SliceRequest
    requests.push({ index: request.sliceIndex!, signal: options?.signal as AbortSignal })
    return new Promise(resolve => setTimeout(() => resolve(reply(request, type)), latency))
  })
  return requests
}

const tick = (ms: number) => vi.advanceTimersByTimeAsync(ms)
const errors = vi.fn()
let stop: () => void
beforeEach(() => {
  vi.useFakeTimers()
  vi.clearAllMocks()
  stop = subscribeSliceErrors(errors)
})
afterEach(() => {
  stop()
  clearSliceViewports()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('Stack and PET navigation over a slow link', () => {
  it.each(['socket', 'cached'])('resets the window only when the displayed scalar unit changes (%s)', async route => {
    const send = (index: number, unit: string | null, ww: number, wl: number, id = 'v') => {
      const h = header(index, 'Stack', id)
      h.layers[0].unit = unit
      h.metadata.window_info = { ww, wl }
      h.metadata.windowFunction = 'LINEAR'
      acceptSlice(h, new Float32Array([wl]).buffer)
    }
    const step = async (index: number, unit: string | null, ww: number, wl: number) => {
      if (route === 'socket') send(index, unit, ww, wl)
      else {
        const from = current().frame.header.metadata.slice_info!.current
        if (index > from) send(index, unit, ww, wl, 'peer')
        scroll(index - from)
        await tick(100)
      }
      expect(current().frame.header.metadata.slice_info!.current).toBe(index)
    }
    const current = () => getSliceViewport('v')!
    const window = () => slicePresentation(current()).window_info
    const edit = () => applyLocalSliceOperation({ viewId: 'v', opType: 'window', ww: 600, wl: 72 })
    send(0, 'HU', 256, 128)
    edit()
    await step(1, 'HU', 300, 140)
    expect(window()).toEqual({ ww: 600, wl: 72 })
    applyLocalSliceOperation({ viewId: 'v', opType: 'window', actionType: 'start' })
    await step(2, 'Bq/ml', 700, 1152)
    expect(window()).toEqual({ ww: 700, wl: 1152 })
    expect(current().display.layers.image.windowFunction).toBe('LINEAR')
    expect(current().windowEdited).toBeFalsy()
    expect(current().drag).toBeUndefined()
    edit()
    await step(1, 'HU', 300, 140)
    expect(window()).toEqual({ ww: 300, wl: 140 })
    await step(0, 'HU', 256, 128)
    expect(window()).toEqual({ ww: 300, wl: 140 })
  })

  it.each(['a.u.', null])('does not carry a calibrated window onto a plane with unit %s', unit => {
    open()
    const h = header(32)
    h.layers[0].unit = unit
    h.metadata.window_info = { ww: 0.125, wl: 0.03 }
    const value = acceptSlice(h, new Float32Array([0.03]).buffer)!
    expect(slicePresentation(value).window_info).toEqual({ ww: 0.125, wl: 0.03 })
  })

  it.each(['a.u.', 'ADC'])('distinguishes calibration domains even with matching %s labels', unit => {
    const show = (index: number, windowDomain: string, ww: number, wl: number) => {
      const h = header(index)
      h.layers[0].unit = unit
      h.metadata.windowDomain = windowDomain
      h.metadata.window_info = { ww, wl }
      return slicePresentation(acceptSlice(h, new Float32Array([wl]).buffer)!).window_info
    }
    show(0, 'a', 256, 128)
    applyLocalSliceOperation({ viewId: 'v', opType: 'window', ww: 280, wl: 142 })
    expect(show(1, 'a', 256, 128)).toEqual({ ww: 280, wl: 142 })
    expect(show(2, 'b', .001, 1135)).toEqual({ ww: .001, wl: 1135 })
    expect(show(1, 'a', 256, 128)).toEqual({ ww: 256, wl: 128 })
  })

  it.each(['Stack', 'PET'])('navigates %s without crypto.randomUUID and reuses the cached return frame', async type => {
    vi.stubGlobal('crypto', { getRandomValues: crypto.getRandomValues.bind(crypto) })
    const requests = network(480, type)
    open(31, type)
    for (const index of [32, 33]) {
      scroll()
      await tick(500)
      expect(getSliceViewport('v')!.source).toBe('slice:v:f' + index)
    }
    scroll(-1)
    await tick(500)
    expect(getSliceViewport('v')!.source).toBe('slice:v:f32')
    expect(requests.map(r => r.index)).toEqual([32, 33])
    const ids = vi.mocked(api.post).mock.calls.map(([, body]) => (body as SliceRequest).requestId)
    for (const id of ids) expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
    expect(ids[0]).not.toBe(ids[1])
    expect(errors).not.toHaveBeenCalled()
  })

  it('lets an advancing transfer finish past 15 seconds without retrying it', async () => {
    network(18_000)
    open()
    scroll()
    const config = vi.mocked(api.post).mock.calls[0][2]!
    expect(config.timeout).toBeGreaterThan(18_000)
    expect(config.timeout).toBeLessThanOrEqual(60_000)
    await tick(10_000)
    config.onDownloadProgress!({ loaded: 100_000, bytes: 100_000, lengthComputable: false })
    await tick(8_100)
    expect(config.signal!.aborted).toBe(false)
    expect(getSliceViewport('v')!.source).toBe('slice:v:f32')
    expect(api.post).toHaveBeenCalledTimes(1)
    expect(errors).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('releases the idle timer immediately when closing during a transfer with late progress', async () => {
    network(22_000)
    open()
    scroll()
    const config = vi.mocked(api.post).mock.calls[0][2]!
    await tick(2_000)
    releaseSliceViewport('v')
    expect(config.signal!.aborted).toBe(true)
    config.onDownloadProgress!({ loaded: 100_000, bytes: 100_000, lengthComputable: false })
    // Only the simulated delayed transport is still running.
    expect(vi.getTimerCount()).toBe(1)
    open(5)
    await tick(21_000)
    expect(getSliceViewport('v')!.source).toBe('slice:v:f5')
    expect(errors).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('reports a stalled download once, even when progress repeats the same byte count', async () => {
    vi.mocked(api.post).mockImplementation((_url, _body, config) => new Promise((_, reject) => {
      const signal = config?.signal as AbortSignal
      signal.addEventListener('abort', () => reject(new Error('aborted')))
    }))
    open()
    scroll()
    const config = vi.mocked(api.post).mock.calls[0][2]!
    await tick(7_000)
    config.onDownloadProgress!({ loaded: 1024, bytes: 1024, lengthComputable: false })
    await tick(9_000)
    expect(config.signal!.aborted).toBe(false)
    config.onDownloadProgress!({ loaded: 1024, bytes: 0, lengthComputable: false })
    await tick(6_001)
    expect(config.signal!.aborted).toBe(true)
    expect(errors).toHaveBeenCalledOnce()
    expect(errors).toHaveBeenCalledWith(expect.objectContaining({ viewId: 'v', reason: 'download-timeout' }))
    expect(getSliceViewport('v')).toMatchObject({ requestedIndex: 31, source: 'slice:v:f31' })
    expect(vi.getTimerCount()).toBe(0)
  })

  it('identifies the separate hard timeout in the HTTP adapter', async () => {
    vi.mocked(api.post).mockRejectedValueOnce(Object.assign(new Error('timeout of 60000ms exceeded'), { code: 'ETIMEDOUT' }))
    open(31, 'PET')
    scroll()
    await tick(0)
    expect(vi.mocked(api.post).mock.calls[0][2]?.transitional?.clarifyTimeoutError).toBe(true)
    expect(errors).toHaveBeenCalledOnce()
    expect(errors).toHaveBeenCalledWith(expect.objectContaining({ viewId: 'v', reason: 'download-timeout' }))
    expect(getSliceViewport('v')).toMatchObject({ requestedIndex: 31, source: 'slice:v:f31' })
    expect(vi.getTimerCount()).toBe(0)
  })

  it.each(['Stack', 'PET'])('reuses %s pixels without importing another viewport’s render revision', type => {
    const source = header(31, type)
    const peer = header(32, type, 'peer')
    source.metadata.renderRevision = 2
    peer.metadata.renderRevision = 40
    Object.assign(peer.metadata, { render_revision: 40 })
    acceptSlice(source, new Float32Array([31]).buffer)
    acceptSlice(peer, new Float32Array([32]).buffer)
    scroll()
    expect(api.post).not.toHaveBeenCalled()
    const local = getSliceViewport('v')!
    expect(local.source).toBe('slice:v:f32')
    expect(local.renderRevision).toBe(2)
    const presentation = slicePresentation(local)
    expect(presentation.renderRevision).toBeUndefined()
    expect(presentation).not.toHaveProperty('render_revision')
    expect(getSliceViewport('peer')!.frame.header.metadata.renderRevision).toBe(40)
    const next = header(32, type)
    next.metadata.numericNavigationGeneration = 1
    next.metadata.renderRevision = 3
    expect(acceptSlice(next, new Float32Array([32]).buffer)?.renderRevision).toBe(3)
  })

  it.each(['Stack', 'PET'])('coalesces 12 %s steps while protecting the confirmed pixels and measurements', async type => {
    const requests = network(480, type)
    open(31, type)
    const shown: number[] = []
    const unsubscribe = subscribeSlices(view => shown.push(view.frame.layers[0].values[0]))
    try {
      scroll()
      expect(requests.map(r => r.index)).toEqual([32])
      for (let i = 1; i < 12; i++) {
        await tick(60)
        scroll()
      }
      expect(requests[0].signal?.aborted).toBe(true)
      expect(requests).toHaveLength(1)
      expect(shown).toEqual([])
      expect(getSliceViewport('v')).toMatchObject({ requestedIndex: 43, source: 'slice:v:f31' })
      expect(prepareSliceOperation({ viewId: 'v', opType: 'annotation' })).toBeNull()
      expect(() => captureNumericExport('v', 'dicom-sr')).toThrow(/Wait/)
      expect(errors).toHaveBeenCalledOnce()
      await tick(650)
      expect(requests.map(r => r.index)).toEqual([32, 43])
      expect(shown).toEqual([43])
      expect(prepareSliceOperation({ viewId: 'v', opType: 'annotation' })?.numericSliceContext).toEqual({
        frameId: 'f43', dataVersion: 'version', sliceIndex: 43, navigationGeneration: 12
      })
      expect(captureNumericExport('v', 'dicom-sr')).toMatchObject({ frameId: 'f43', sliceIndex: 43 })
      expect(errors).toHaveBeenCalledOnce()
    } finally { unsubscribe() }
  })

  it('presents fast responses, single steps and cached reversals without a settling delay', async () => {
    const requests = network(15)
    open()
    for (let i = 1; i <= 4; i++) {
      scroll()
      expect(requests).toHaveLength(i)
      await tick(15)
      expect(getSliceViewport('v')!.source).toBe('slice:v:f' + (31 + i))
    }
    scroll()
    scroll(-2)
    expect(getSliceViewport('v')!.source).toBe('slice:v:f34')
    expect(requests[4].signal?.aborted).toBe(true)
    await tick(600)
    expect(getSliceViewport('v')!.source).toBe('slice:v:f34')
    expect(requests).toHaveLength(5)
    expect(errors).not.toHaveBeenCalled()
  })

  it.each([false, true])('ignores a superseded transport and its late success (legacy signals: %s)', async legacy => {
    if (legacy) {
      vi.stubGlobal('AbortController', class extends AbortController {
        constructor() {
          super()
          Object.defineProperty(this.signal, 'throwIfAborted', { value: undefined })
        }
      })
    }
    const requests = network(1800)
    open()
    scroll()
    await tick(60)
    const next = network(20)
    scroll()
    await tick(150)
    expect(requests[0].signal?.aborted).toBe(true)
    expect(next.map(r => r.index)).toEqual([33])
    expect(getSliceViewport('v')!.source).toBe('slice:v:f33')
    await tick(2000)
    expect(getSliceViewport('v')!.source).toBe('slice:v:f33')
    scroll(-1)
    expect(next.map(r => r.index)).toEqual([33, 32])
    expect(errors).not.toHaveBeenCalled()
  })

  it.each(['close', 'invalidate', 'reverse'])('cancels an old transfer and queued target on %s', async action => {
    const requests = network()
    open()
    scroll()
    await tick(60)
    scroll()
    if (action === 'close') { releaseSliceViewport('v'); open(5) }
    if (action === 'invalidate') invalidateCachedSeries('series')
    if (action === 'reverse') scroll(-2)
    await tick(1500)
    expect(requests).toHaveLength(1)
    expect(requests[0].signal?.aborted).toBe(true)
    const expected = action === 'close' ? 5 : 31
    expect(getSliceViewport('v')).toMatchObject({ source: 'slice:v:f' + expected, requestedIndex: expected })
    expect(errors).not.toHaveBeenCalled()
  })

  it.each(['Stack', 'PET'])('keeps the last verified %s plane when a registered series was replaced', async type => {
    open(31, type)
    vi.mocked(api.post).mockImplementationOnce(async (_, body) => reply(body as SliceRequest, type, 'replacement'))
    scroll()
    await tick(100)
    expect(errors).toHaveBeenCalledWith({ viewId: 'v', reason: 'source-changed', message: 'Slice source changed.' })
    expect(getSliceViewport('v')).toMatchObject({ source: 'slice:v:f31', requestedIndex: 31 })
  })

  it.each(['source-changed', 'another-conflict'])('recognizes a %s response while keeping the painted plane', async code => {
    open()
    const data = new TextEncoder().encode(JSON.stringify({ detail: { code } })).buffer
    vi.mocked(api.post).mockRejectedValueOnce({ isAxiosError: true, response: { status: 409, data } })
    scroll()
    await tick(100)
    expect(errors).toHaveBeenCalledWith(expect.objectContaining({
      reason: code === 'source-changed' ? 'source-changed' : 'load-failure'
    }))
    expect(getSliceViewport('v')).toMatchObject({ source: 'slice:v:f31', requestedIndex: 31 })
  })

  it('recovers from a failed latest request and ignores a late failure of the obsolete one', async () => {
    open()
    vi.mocked(api.post).mockImplementationOnce(() => new Promise((_, reject) =>
      setTimeout(() => reject(new Error('obsolete')), 750)))
    vi.mocked(api.post).mockRejectedValueOnce(new Error('disconnected'))
    scroll()
    await tick(60)
    scroll()
    await tick(150)
    expect(getSliceViewport('v')!.requestedIndex).toBe(31)
    expect(errors).toHaveBeenCalledWith({ viewId: 'v', reason: 'load-failure', message: 'Slice loading failed.' })
    const retry = network(20)
    scroll(2)
    expect(retry.map(r => r.index)).toEqual([33])
    await tick(1000)
    expect(getSliceViewport('v')!.source).toBe('slice:v:f33')
    expect(errors).toHaveBeenCalledOnce()
  })

  it('keeps only the final request when input cadence varies and the user reaches the end', async () => {
    const requests = network(480)
    open(58)
    scroll()
    for (const ms of [84, 84, 67, 50, 66, 50, 50, 50, 50]) {
      await tick(ms)
      scroll()
    }
    await tick(600)
    expect(requests.map(r => r.index)).toEqual([59, 64])
    expect(getSliceViewport('v')!.source).toBe('slice:v:f64')
    expect(errors).not.toHaveBeenCalled()
  })

  it('keeps rapid input responsive when the first result arrives promptly', async () => {
    const requests = network(15)
    open()
    scroll()
    await tick(5)
    scroll()
    await tick(12)
    expect(requests.map(r => r.index)).toEqual([32, 33])
    expect(getSliceViewport('v')!.source).toBe('slice:v:f31')
    await tick(13)
    expect(getSliceViewport('v')!.source).toBe('slice:v:f33')
    scroll(-1)
    expect(getSliceViewport('v')!.source).toBe('slice:v:f32')
    expect(requests).toHaveLength(2)
  })

  it('reuses an in-flight result when the target reverses before it arrives', async () => {
    const requests = network(100)
    open()
    scroll()
    await tick(10)
    scroll()
    await tick(10)
    scroll(-1)
    await tick(100)
    expect(requests).toHaveLength(1)
    expect(getSliceViewport('v')!.source).toBe('slice:v:f32')
    expect(prepareSliceOperation({ viewId: 'v', opType: 'annotation' })?.numericSliceContext?.navigationGeneration).toBe(3)
  })

  it('rechecks the shared cache after coalescing, preserving the local view identity', async () => {
    const requests = network()
    open()
    scroll()
    await tick(60)
    scroll()
    open(33, 'Stack', 'peer')
    await tick(100)
    expect(requests).toHaveLength(1)
    expect(getSliceViewport('v')).toMatchObject({ source: 'slice:v:f33', frame: { header: { viewId: 'v' } } })
    expect(getSliceViewport('v')!.frame.layers).toBe(getSliceViewport('peer')!.frame.layers)
  })

  it.each(['Stack', 'PET'])('drops the closed %s source while keeping the same open series warm', async type => {
    const requests = network(15, type)
    open(31, type)
    open(30, type, 'peer')
    releaseSliceViewport('v')
    scroll(1, 'peer')
    expect(requests).toHaveLength(0)
    expect(getSliceViewport('peer')!.frame.header.frameId).toBe('f31')

    // The same series identifier can have another revision open in parallel.
    const other = header(20, type, 'other')
    other.dataVersion = 'reloaded'
    acceptSlice(other, new Float32Array([20]).buffer)
    releaseSliceViewport('peer')
    open(30, type, 'new')
    scroll(1, 'new')
    expect(requests.map(r => r.index)).toEqual([31])
    expect(getSliceViewport('new')!.frame.header.frameId).toBe('f30')
    await tick(15)
    expect(getSliceViewport('new')!.frame.header.frameId).toBe('f31')
    expect(getSliceViewport('other')!.frame.header.dataVersion).toBe('reloaded')
  })

  it('drops a replaced stack revision even if the view itself remains open', async () => {
    const requests = network(15)
    open(32)
    const updated = header(22)
    updated.dataVersion = 'new'
    acceptSlice(updated, new Float32Array([22]).buffer)
    open(31, 'Stack', 'peer')
    scroll(1, 'peer')
    expect(requests.map(r => r.index)).toEqual([32])
    await tick(15)
    expect(getSliceViewport('peer')!.frame.header.frameId).toBe('f32')
    expect(getSliceViewport('v')!.frame.header.dataVersion).toBe('new')
  })

  it('leaves cached, first and fast numeric navigation immediate during a range drag', async () => {
    open()
    const requests = network(28)
    expect(beginStackRangeDrag('v')).toBeUndefined()
    scroll(3)
    expect(requests.map(r => r.index)).toEqual([34])
    await tick(35)
    expect(beginStackRangeDrag('v')).toBeUndefined()
    scroll(1)
    expect(requests.map(r => r.index)).toEqual([34, 35])
    await tick(35)
    scroll(-4)
    expect(getSliceViewport('v')?.frame.header.frameId).toBe('f31')
    expect(requests).toHaveLength(2)
  })

  it('holds only uncached targets on a slow range drag and releases the final target immediately', async () => {
    open()
    const requests = network()
    scroll()
    await tick(490)
    const release = beginStackRangeDrag('v')!
    for (const n of [4, 3, 2, -6]) {
      dragBy(release, n)
      await tick(110)
      expect(requests).toHaveLength(1)
      expect(getSliceViewport('v')?.frame.header.frameId).toBe('f32')
    }
    expect(getSliceViewport('v')?.requestedIndex).toBe(35)
    release.finish(true)
    expect(requests.map(t => t.index)).toEqual([32, 35])
    await tick(490)
    expect(getSliceViewport('v')?.frame.header.frameId).toBe('f35')
    const next = beginStackRangeDrag('v')!
    dragBy(next, -3)
    expect(getSliceViewport('v')?.frame.header.frameId).toBe('f32')
    next.finish(true)
    scroll(-4)
    expect(requests.map(t => t.index)).toEqual([32, 35, 28])
  })

  it('presents a paused range and drops a stale transfer after motion resumes', async () => {
    open()
    const requests = network()
    scroll()
    await tick(490)
    const drag = beginStackRangeDrag('v')!
    dragBy(drag, 5)
    await tick(180)
    expect(requests.map(r => r.index)).toEqual([32, 37])
    dragBy(drag, 2)
    expect(requests[1].signal?.aborted).toBe(true)
    await tick(100)
    drag.finish(true)
    expect(requests.map(r => r.index)).toEqual([32, 37, 39])
    await tick(400)
    expect(getSliceViewport('v')?.frame.header.frameId).toBe('f32')
    await tick(100)
    expect(getSliceViewport('v')?.frame.header.frameId).toBe('f39')
  })

  it.each([false, true])('resumes after a quiet range interval but respects continuous pointer motion (%s)', async moving => {
    open()
    const requests = network()
    scroll()
    await tick(490)
    const drag = beginStackRangeDrag('v')!
    dragBy(drag, 2)
    await tick(50)
    dragBy(drag, 2)
    await tick(50)
    if (moving) drag.motion() // no input event when two positions round to the same layer
    await tick(35)
    expect(requests.map(r => r.index)).toEqual(moving ? [32] : [32, 36])
    if (moving) drag.motion()
    await tick(36) // even a busy pointer must let an unchanged target load
    expect(requests.map(r => r.index)).toEqual([32, 36])
    drag.finish(true)
    await tick(490)
    expect(getSliceViewport('v')?.frame.header.frameId).toBe('f36')
  })

  it.each([0, 180])('lets a fresh wheel step take over a range after %i ms', async delay => {
    open()
    const requests = network()
    scroll()
    await tick(490)
    const drag = beginStackRangeDrag('v')!
    dragBy(drag, 5)
    await tick(delay)
    scroll(2)
    drag.finish(false)
    expect(requests.map(r => r.index)).toEqual(delay ? [32, 37, 39] : [32, 39])
    if (delay) expect(requests[1].signal?.aborted).toBe(true)
    expect(requests.at(-1)?.signal?.aborted).toBe(false)
    await tick(500)
    expect(getSliceViewport('v')?.frame.header.frameId).toBe('f39')
    expect(errors).not.toHaveBeenCalled()
  })

  it.each(['cancel', 'close', 'replace', 'invalidate'])('discards a deferred destination on %s', async action => {
    open()
    const requests = network()
    scroll()
    await tick(490)
    const drag = beginStackRangeDrag('v')!
    dragBy(drag, 3)
    expect(getSliceViewport('v')?.requestedIndex).toBe(35)
    if (action === 'cancel') drag.finish(false)
    if (action === 'close') { releaseSliceViewport('v'); open(32) }
    if (action === 'invalidate') invalidateCachedSeries('series')
    if (action === 'replace') {
      const stale = header(32)
      stale.dataVersion = 'next'
      expect(acceptSlice(stale, new Float32Array([32]).buffer)).toBeNull()
      expect(getSliceViewport('v')?.frame.header.dataVersion).toBe('version')
      const h = header(35)
      h.dataVersion = 'next'
      h.metadata.numericNavigationGeneration = getSliceViewport('v')!.navigationGeneration
      expect(acceptSlice(h, new Float32Array([35]).buffer)).not.toBeNull()
    }
    drag.finish(true)
    await tick(900)
    expect(requests.map(r => r.index)).toEqual([32])
    expect(getSliceViewport('v')?.requestedIndex).toBe(action === 'replace' ? 35 : 32)
    expect(getSliceViewport('v')?.frame.header.dataVersion).toBe(action === 'replace' ? 'next' : 'version')
    expect(errors).not.toHaveBeenCalled()
  })

  it('evicts old samples when the last viewport is closed', async () => {
    const requests = network(15)
    open(32)
    releaseSliceViewport('v')
    open(31)
    scroll()
    expect(requests.map(r => r.index)).toEqual([32])
    await tick(15)
    expect(getSliceViewport('v')!.frame.header.frameId).toBe('f32')
  })

  it('does not share cached samples with a different view type', async () => {
    const requests = network(15)
    open()
    open(32, 'PET', 'peer')
    scroll()
    expect(requests.map(r => r.index)).toEqual([32])
    await tick(15)
    expect(getSliceViewport('v')!.frame.layers[0].descriptor.unit).toBe('HU')
  })

  it('allows only the confirmed socket frame to supersede a pending HTTP transfer', async () => {
    const requests = network()
    open()
    scroll()
    expect(acceptSlice(header(31), new Float32Array([31]).buffer)).toBeNull()
    expect(requests[0].signal?.aborted).toBe(false)
    const latest = header(32)
    latest.metadata.numericNavigationGeneration = 1
    latest.frameId = 'updated'
    latest.dataVersion = 'new'
    acceptSlice(latest, new Float32Array([1024]).buffer)
    expect(requests[0].signal?.aborted).toBe(true)
    await tick(500)
    expect(getSliceViewport('v')!.source).toBe('slice:v:updated')
    expect(errors).not.toHaveBeenCalled()
  })
})
