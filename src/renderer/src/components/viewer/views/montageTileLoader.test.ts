import { describe, expect, it, vi } from 'vitest'
import { createMontageTileLoader, type MontageTileState } from './montageTileLoader'

function imageResponse(): Response {
  return new Response(new Blob(['tile'], { type: 'image/webp' }), {
    status: 200,
    headers: { 'Content-Type': 'image/webp' }
  })
}

describe('createMontageTileLoader', () => {
  it('does not drain another workspace queue on a late canceled batch', async () => {
    const pending = new Map<string, (response: Response) => void>()
    const loader = createMontageTileLoader({
      fetch: vi.fn(url => new Promise<Response>(resolve => pending.set(String(url), resolve))),
      onStateChange: vi.fn(),
      maxConcurrent: 1,
      createObjectUrl: () => 'blob:test',
      revokeObjectUrl: vi.fn()
    })
    try {
      loader.sync([{ index: 0, url: 'old' }])
      loader.clear()
      loader.sync([{ index: 0, url: 'first' }])
      loader.sync([{ index: 0, url: 'next' }])
      pending.get('old')!(imageResponse())
      await new Promise(resolve => setTimeout(resolve, 0))
      expect([...pending.keys()]).toEqual(['old', 'first'])
      pending.get('first')!(imageResponse())
      await vi.waitFor(() => expect(pending.has('next')).toBe(true))
      pending.get('next')!(imageResponse())
    } finally { loader.dispose() }
  })

  it('checks a new version at the same URL even if the previous tile was cached', async () => {
    const first = 'volume::' + 'a'.repeat(64)
    const second = 'volume::' + 'b'.repeat(64)
    const notify = vi.fn()
    const fetch = vi.fn(async () => {
      const response = imageResponse()
      response.headers.set('X-DicomVision-Data-Version', first)
      response.headers.set('X-DicomVision-Slice-Index', '0')
      return response
    })
    const loader = createMontageTileLoader({
      fetch,
      onStateChange: notify,
      createObjectUrl: () => 'blob:first',
      revokeObjectUrl: vi.fn()
    })
    try {
      loader.sync([{ index: 0, url: 'same', dataVersion: first }])
      await vi.waitFor(() => expect(notify.mock.calls.at(-1)?.[1]?.status).toBe('ready'))
      expect(loader.sync([{ index: 0, url: 'same', dataVersion: second }])).toBe(true)
      await vi.waitFor(() => expect(notify.mock.calls.at(-1)?.[1]).toMatchObject({ status: 'error', httpStatus: 409 }))
      expect(notify.mock.calls.at(-1)?.[1]?.imageSrc).toBeUndefined()
      expect(fetch).toHaveBeenCalledTimes(2)
    } finally { loader.dispose() }
  })

  it.each(['pending', 'settled'])('leaves a rejected tile available for Retry after a %s duplicate sync', async (when) => {
    const dataVersion = 'volume::' + 'c'.repeat(64)
    const request = { index: 2, url: 'same', dataVersion, renderIntent: 'final' as const }
    const notify = vi.fn()
    let attempts = 0
    const fetch = vi.fn(async () => {
      const response = imageResponse()
      response.headers.set('X-DicomVision-Data-Version', dataVersion)
      response.headers.set('X-DicomVision-Slice-Index', ++attempts === 1 ? '1' : '2')
      return response
    })
    const loader = createMontageTileLoader({
      fetch,
      onStateChange: notify,
      createObjectUrl: () => 'blob:verified',
      revokeObjectUrl: vi.fn()
    })
    try {
      loader.sync([request])
      if (when === 'pending') loader.sync([{ ...request }])
      await vi.waitFor(() => expect(notify.mock.calls.some(([, state]) => state?.httpStatus === 409)).toBe(true))
      if (when === 'settled') expect(loader.sync([{ ...request }])).toBe(false)
      expect(fetch).toHaveBeenCalledTimes(1)
      expect(notify.mock.calls.at(-1)?.[1]).toMatchObject({ status: 'error', httpStatus: 409 })
      loader.retryBatch([{ ...request }])
      await vi.waitFor(() => expect(notify.mock.calls.at(-1)?.[1]).toMatchObject({ status: 'ready', imageSrc: 'blob:verified' }))
      expect(fetch).toHaveBeenCalledTimes(2)
    } finally { loader.dispose() }
  })

  it('only holds an identical visible failure, allowing changed requests and a fresh selection', async () => {
    const request = { index: 0, url: 'tile', displayRevision: 1, renderIntent: 'final' as const }
    const fetch = vi.fn(async () => new Response(null, { status: 409 }))
    const notify = vi.fn()
    const loader = createMontageTileLoader({ fetch, onStateChange: notify })
    try {
      const changed = [
        request,
        { ...request, displayRevision: 2 },
        { ...request, displayRevision: 2, headers: { 'X-Workspace': 'next' } },
        { ...request, displayRevision: 2, headers: { 'X-Workspace': 'next' }, dataVersion: 'volume::' + 'd'.repeat(64) }
      ]
      for (const item of changed) {
        expect(loader.sync([item])).toBe(true)
        await vi.waitFor(() => expect(notify.mock.calls.at(-1)?.[1]?.status).toBe('error'))
        expect(loader.sync([{ ...item }])).toBe(false)
      }
      const last = changed.at(-1)!
      expect(loader.sync([last, { ...last, index: 1 }])).toBe(true)
      await vi.waitFor(() => expect(notify.mock.calls.at(-1)?.[1]?.status).toBe('error'))
      loader.sync([])
      expect(loader.sync([last, { ...last, index: 1 }])).toBe(true)
      await vi.waitFor(() => expect(notify.mock.calls.at(-1)?.[1]?.status).toBe('error'))
      loader.clear()
      expect(loader.sync([last, { ...last, index: 1 }])).toBe(true)
    } finally { loader.dispose() }
  })

  it('continues to refresh a retained image after a transient display error', async () => {
    const before = { index: 0, url: 'tile?ww=400', renderIntent: 'final' as const }
    const after = { ...before, url: 'tile?ww=800' }
    const fetch = vi.fn(async () => imageResponse())
      .mockResolvedValueOnce(imageResponse())
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
    const notify = vi.fn()
    const loader = createMontageTileLoader({
      fetch,
      onStateChange: notify,
      createObjectUrl: () => 'blob:retained',
      revokeObjectUrl: vi.fn()
    })
    try {
      loader.sync([before])
      await vi.waitFor(() => expect(notify.mock.calls.at(-1)?.[1]?.status).toBe('ready'))
      loader.sync([after])
      await vi.waitFor(() => expect(notify.mock.calls.at(-1)?.[1]).toMatchObject({
        status: 'error', httpStatus: 503, imageSrc: 'blob:retained'
      }))
      expect(loader.sync([after])).toBe(true)
      await vi.waitFor(() => expect(notify.mock.calls.at(-1)?.[1]).toMatchObject({
        status: 'ready', renderIntent: 'final', requestUrl: after.url
      }))
    } finally { loader.dispose() }
  })

  it('limits concurrent requests and drains the visible queue', async () => {
    const pending: Array<() => void> = []
    let active = 0
    let peakActive = 0
    const fetchMock = vi.fn(
      () =>
        new Promise<Response>((resolve) => {
          active += 1
          peakActive = Math.max(peakActive, active)
          pending.push(() => {
            active -= 1
            resolve(imageResponse())
          })
        })
    )
    const states = new Map<number, MontageTileState>()
    const loader = createMontageTileLoader({
      fetch: fetchMock,
      maxConcurrent: 3,
      createObjectUrl: (_blob) => `blob:tile-${states.size}`,
      revokeObjectUrl: vi.fn(),
      onStateChange(index, state) {
        if (state) {
          states.set(index, state)
        }
      }
    })

    loader.sync(
      Array.from({ length: 8 }, (_, index) => ({
        index,
        url: `http://backend.test/tile/${index}`
      }))
    )
    expect(fetchMock).toHaveBeenCalledTimes(3)
    expect(peakActive).toBe(3)

    while (pending.length) {
      pending.shift()?.()
      await Promise.resolve()
      await Promise.resolve()
      await Promise.resolve()
    }
    await vi.waitFor(() => {
      expect(fetchMock).toHaveBeenCalledTimes(8)
      expect([...states.values()].filter((state) => state.status === 'ready')).toHaveLength(8)
    })
    expect(peakActive).toBe(3)
    loader.dispose()
  })

  it('cancels an in-flight tile after it leaves the virtualized region', async () => {
    let aborted = false
    const fetchMock = vi.fn(
      (_url: RequestInfo | URL, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            aborted = true
            reject(new DOMException('Aborted', 'AbortError'))
          })
        })
    )
    const stateChange = vi.fn()
    const loader = createMontageTileLoader({
      fetch: fetchMock,
      onStateChange: stateChange
    })

    loader.sync([{ index: 4, url: 'http://backend.test/tile/4' }])
    loader.sync([])
    await vi.waitFor(() => expect(aborted).toBe(true))
    expect(stateChange.mock.calls.some(([, state]) => state?.status === 'error')).toBe(false)
    loader.dispose()
  })

  it('revokes the previous image when display parameters change', async () => {
    const revokeObjectUrl = vi.fn()
    const stateChange = vi.fn()
    let objectUrlIndex = 0
    const loader = createMontageTileLoader({
      fetch: vi.fn(async () => imageResponse()),
      createObjectUrl: () => `blob:tile-${++objectUrlIndex}`,
      revokeObjectUrl,
      onStateChange: stateChange
    })

    loader.sync([{ index: 0, url: 'http://backend.test/tile/0?ww=400' }])
    await vi.waitFor(() => {
      expect(stateChange.mock.calls.some(([, state]) => state?.imageSrc === 'blob:tile-1')).toBe(true)
    })
    loader.sync([{ index: 0, url: 'http://backend.test/tile/0?ww=800' }])
    await vi.waitFor(() => {
      expect(stateChange.mock.calls.some(([, state]) => state?.imageSrc === 'blob:tile-2')).toBe(true)
    })

    expect(revokeObjectUrl).toHaveBeenCalledWith('blob:tile-1')
    loader.dispose()
    expect(revokeObjectUrl).toHaveBeenCalledWith('blob:tile-2')
  })

  it('keeps the previous image visible while refreshing display parameters', async () => {
    const pending: Array<() => void> = []
    let objectUrlIndex = 0
    const stateChange = vi.fn()
    const loader = createMontageTileLoader({
      fetch: vi.fn(
        () =>
          new Promise<Response>((resolve) => {
            pending.push(() => resolve(imageResponse()))
          })
      ),
      createObjectUrl: () => `blob:tile-${++objectUrlIndex}`,
      revokeObjectUrl: vi.fn(),
      onStateChange: stateChange
    })

    loader.sync([{ index: 0, url: 'http://backend.test/tile/0?ww=400' }])
    pending.shift()?.()
    await vi.waitFor(() => {
      expect(stateChange.mock.calls.some(([, state]) => state?.imageSrc === 'blob:tile-1')).toBe(true)
    })

    loader.sync([{ index: 0, url: 'http://backend.test/tile/0?ww=800' }])
    const refreshingState = stateChange.mock.calls.at(-1)?.[1]
    expect(refreshingState).toMatchObject({
      status: 'ready',
      imageSrc: 'blob:tile-1',
      isRefreshing: true
    })

    pending.shift()?.()
    await vi.waitFor(() => {
      expect(stateChange.mock.calls.some(([, state]) => state?.imageSrc === 'blob:tile-2')).toBe(true)
    })
    loader.dispose()
  })

  it('finishes the active batch and only follows with the latest pending batch', async () => {
    const pending = new Map<string, (response: Response) => void>()
    const stateChange = vi.fn()
    const loader = createMontageTileLoader({
      fetch: vi.fn((url) => new Promise<Response>((resolve) => pending.set(String(url), resolve))),
      createObjectUrl: (blob) => `blob:${blob.size}:${Math.random()}`,
      revokeObjectUrl: vi.fn(),
      onStateChange: stateChange
    })

    loader.sync([{ index: 0, url: 'http://backend.test/tile/0?ww=2' }])
    loader.sync([{ index: 0, url: 'http://backend.test/tile/0?ww=3' }])
    loader.sync([{ index: 0, url: 'http://backend.test/tile/0?ww=4' }])

    expect([...pending.keys()]).toEqual(['http://backend.test/tile/0?ww=2'])
    pending.get('http://backend.test/tile/0?ww=2')?.(imageResponse())
    await vi.waitFor(() => expect(pending.has('http://backend.test/tile/0?ww=4')).toBe(true))
    expect(pending.has('http://backend.test/tile/0?ww=3')).toBe(false)
    pending.get('http://backend.test/tile/0?ww=4')?.(imageResponse())
    await vi.waitFor(() => {
      expect(stateChange.mock.calls.some(([, state]) => state?.requestUrl?.includes('ww=4'))).toBe(true)
    })
    loader.dispose()
  })

  it('does not let a preview replace a queued final display batch', async () => {
    const pending = new Map<string, (response: Response) => void>()
    const stateChange = vi.fn()
    const fetchMock = vi.fn((url) => new Promise<Response>((resolve) => pending.set(String(url), resolve)))
    const loader = createMontageTileLoader({
      fetch: fetchMock,
      createObjectUrl: () => `blob:tile-${Math.random()}`,
      revokeObjectUrl: vi.fn(),
      onStateChange: stateChange
    })

    loader.sync([{
      index: 0,
      url: 'http://backend.test/tile/0?ww=2&renderIntent=preview',
      displayRevision: 1,
      renderIntent: 'preview'
    }])
    loader.sync([{
      index: 0,
      url: 'http://backend.test/tile/0?ww=4&renderIntent=final',
      displayRevision: 2,
      renderIntent: 'final'
    }])
    loader.sync([{
      index: 0,
      url: 'http://backend.test/tile/0?ww=3&renderIntent=preview',
      displayRevision: 1,
      renderIntent: 'preview'
    }])

    pending.get('http://backend.test/tile/0?ww=2&renderIntent=preview')?.(imageResponse())
    await vi.waitFor(() => expect(pending.has('http://backend.test/tile/0?ww=4&renderIntent=final')).toBe(true))
    expect(fetchMock.mock.calls.some(([url]) => String(url).includes('ww=3'))).toBe(false)

    pending.get('http://backend.test/tile/0?ww=4&renderIntent=final')?.(imageResponse())
    await vi.waitFor(() => {
      expect(stateChange.mock.calls.some(([, state]) => state?.displayRevision === 2 && state?.status === 'ready')).toBe(true)
    })
    loader.dispose()
  })
})
