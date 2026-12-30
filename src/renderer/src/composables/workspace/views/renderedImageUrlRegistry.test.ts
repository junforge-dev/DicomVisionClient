import { describe, expect, it, vi } from 'vitest'
import {
  createRenderedImageUrlRegistry,
  renderedExportToken,
  renderedFrameIdentity,
  renderedImageOwner,
  releaseRenderedImageObjectUrl,
  retainRenderedImageObjectUrl
} from './renderedImageUrlRegistry'

describe('rendered image URL registry', () => {
  it('releases only URLs created or marked as owned by the registry', () => {
    const revokeObjectUrl = vi.fn()
    const registry = createRenderedImageUrlRegistry({
      createObjectUrl: vi.fn(() => 'blob:created'),
      revokeObjectUrl
    })

    const imageSrc = registry.create(new Uint8Array([1, 2, 3]), 'image/png')
    registry.revoke('blob:foreign')
    registry.revoke(imageSrc)
    registry.revoke(imageSrc)

    expect(revokeObjectUrl).toHaveBeenCalledTimes(1)
    expect(revokeObjectUrl).toHaveBeenCalledWith('blob:created')
  })

  it('gives layout previews independent URLs for the same bytes without copying frame permissions', async () => {
    const read = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('connect-src'))
    const revokeObjectUrl = vi.fn()
    const createObjectUrl = vi.fn<(blob: Blob | MediaSource) => string>()
      .mockReturnValueOnce('blob:original').mockReturnValueOnce('blob:first').mockReturnValueOnce('blob:next')
    const registry = createRenderedImageUrlRegistry({ createObjectUrl, revokeObjectUrl })
    try {
      const source = registry.create(new Uint8Array([1, 2]), 'image/webp', {
        viewId: 'view', dataVersion: 'source', frameId: 'frame', exportFrameToken: 'token'
      })
      expect(renderedFrameIdentity(source, 'view')?.frameId).toBe('frame')
      expect(renderedExportToken(source, 'view')).toBe('token')
      const first = await registry.clone(source)
      registry.revoke(source)
      expect(first).toEqual({ imageSrc: 'blob:first', ownsImageSrc: true })
      const next = await registry.clone(first.imageSrc)
      expect(next).toEqual({ imageSrc: 'blob:next', ownsImageSrc: true })
      expect(read).not.toHaveBeenCalled()
      for (const preview of ['blob:first', 'blob:next']) {
        expect(renderedImageOwner(preview)).toEqual({ viewId: 'view', dataVersion: 'source' })
        expect(renderedFrameIdentity(preview, 'view')).toBeNull()
        expect(renderedExportToken(preview, 'view')).toBeNull()
      }
      const original = createObjectUrl.mock.calls[0]![0]
      expect(original).toMatchObject({ size: 2, type: 'image/webp' })
      expect(createObjectUrl.mock.calls[1]![0]).toBe(original)
      expect(createObjectUrl.mock.calls[2]![0]).toBe(original)
      expect(revokeObjectUrl.mock.calls).toEqual([[source]])
      registry.revokeAll()
      expect(revokeObjectUrl.mock.calls).toEqual([[source], [first.imageSrc], [next.imageSrc]])
    } finally {
      read.mockRestore()
      registry.revokeAll()
    }
  })

  it('does not clone a foreign, forgotten or retired source even if two readers still hold it', async () => {
    const read = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('connect-src'))
    const revokeObjectUrl = vi.fn()
    const registry = createRenderedImageUrlRegistry({ createObjectUrl: () => 'blob:released', revokeObjectUrl })
    const other = createRenderedImageUrlRegistry({ revokeObjectUrl })
    const empty = { imageSrc: null, ownsImageSrc: false }
    const source = registry.create(new Uint8Array([1]), 'image/png')
    retainRenderedImageObjectUrl(source)
    retainRenderedImageObjectUrl(source)
    try {
      expect(await other.clone(source)).toEqual(empty)
      registry.revokeAll()
      expect(await registry.clone(source)).toEqual(empty)
      releaseRenderedImageObjectUrl(source)
      expect(revokeObjectUrl).not.toHaveBeenCalled()
      releaseRenderedImageObjectUrl(source)
      expect(revokeObjectUrl.mock.calls).toEqual([[source]])
      expect(await registry.clone(source)).toEqual(empty)
      expect(await registry.clone('slice:view:1')).toEqual({ imageSrc: 'slice:view:1', ownsImageSrc: false })
      expect(await registry.clone(null)).toEqual(empty)
      expect(read).not.toHaveBeenCalled()
    } finally {
      read.mockRestore()
      registry.revokeAll()
      releaseRenderedImageObjectUrl(source)
      releaseRenderedImageObjectUrl(source)
    }
  })

  it('waits for new pixels rather than borrowing the retiring URL if allocation fails', async () => {
    const createObjectUrl = vi.fn().mockReturnValueOnce('blob:held').mockImplementation(() => { throw new Error('allocation failed') })
    const revokeObjectUrl = vi.fn()
    const registry = createRenderedImageUrlRegistry({ createObjectUrl, revokeObjectUrl })
    const source = registry.create(new Uint8Array([2]), 'image/png')
    expect(await registry.clone(source)).toEqual({ imageSrc: null, ownsImageSrc: false })
    expect(revokeObjectUrl).not.toHaveBeenCalled()
    registry.revokeAll()
    registry.revoke(source)
    expect(revokeObjectUrl.mock.calls).toEqual([[source]])
  })

  it('forgets unbacked URLs and a retired preview even if its last reader fails to release it cleanly', async () => {
    const createObjectUrl = vi.fn().mockReturnValueOnce('blob:base').mockReturnValueOnce('blob:preview')
    const revokeObjectUrl = vi.fn((url: string) => {
      if (url === 'blob:preview') throw new Error('cleanup failed')
    })
    const registry = createRenderedImageUrlRegistry({ createObjectUrl, revokeObjectUrl })
    registry.markOwned('blob:external')
    expect(await registry.clone('blob:external')).toEqual({ imageSrc: null, ownsImageSrc: false })
    const source = registry.create(new Uint8Array([1]), 'image/png', { viewId: 'retiring' })
    const { imageSrc } = await registry.clone(source)
    expect(imageSrc).toBe('blob:preview')
    retainRenderedImageObjectUrl(imageSrc)
    registry.revokeAll()
    expect(() => releaseRenderedImageObjectUrl(imageSrc)).toThrow('cleanup failed')
    expect(renderedImageOwner('blob:preview')).toBeUndefined()
    expect(await registry.clone(imageSrc)).toEqual({ imageSrc: null, ownsImageSrc: false })
    releaseRenderedImageObjectUrl(imageSrc)
    registry.revokeAll()
    expect(revokeObjectUrl.mock.calls).toEqual([['blob:external'], [source], [imageSrc]])
  })

  it('defers revocation while a rendered image URL is leased', () => {
    const revokeObjectUrl = vi.fn()
    const registry = createRenderedImageUrlRegistry({
      createObjectUrl: vi.fn(() => 'blob:leased'),
      revokeObjectUrl
    })
    const imageSrc = registry.create(new Uint8Array([1]), 'image/webp')

    retainRenderedImageObjectUrl(imageSrc)
    registry.revoke(imageSrc)
    expect(revokeObjectUrl).not.toHaveBeenCalled()

    releaseRenderedImageObjectUrl(imageSrc)
    expect(revokeObjectUrl).toHaveBeenCalledTimes(1)
    expect(revokeObjectUrl).toHaveBeenCalledWith(imageSrc)
  })

  it('waits for every display and decode lease before revoking once', () => {
    const revokeObjectUrl = vi.fn()
    const registry = createRenderedImageUrlRegistry({
      createObjectUrl: vi.fn(() => 'blob:shared-lease'),
      revokeObjectUrl
    })
    const imageSrc = registry.create(new Uint8Array([1]), 'image/webp')

    retainRenderedImageObjectUrl(imageSrc)
    retainRenderedImageObjectUrl(imageSrc)
    registry.revokeAll()
    releaseRenderedImageObjectUrl(imageSrc)
    expect(revokeObjectUrl).not.toHaveBeenCalled()

    releaseRenderedImageObjectUrl(imageSrc)
    releaseRenderedImageObjectUrl(imageSrc)
    expect(revokeObjectUrl).toHaveBeenCalledTimes(1)
  })
})
