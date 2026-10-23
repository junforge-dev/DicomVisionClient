import { describe, expect, it } from 'vitest'
import { acceptMaskFrame, sourceIdentity, LatestMaskQueue, ByteCache, compositeMasks, legacyMaskMatrix } from './maskFrames'

const source = { workspace_id: 'w', series_id: 's', phase_id: null, data_revision: 'r' }
describe('mask frame authority', () => {
  it('accepts_only_matching_base_and_mask_frames', () => {
    const key = { sourceIdentity: sourceIdentity(source), frameId: 'f2', geometryRevision: 2, collectionRevision: 9 }
    expect(acceptMaskFrame(key, key)).toBe(true)
    for (const mismatch of [{ frameId: 'f1' }, { geometryRevision: 1 }, { collectionRevision: 8 },
      ...Object.keys(source).map(field => ({ sourceIdentity: sourceIdentity({ ...source, [field]: 'replacement' }) }))]) {
      expect(acceptMaskFrame(key, { ...key, ...mismatch })).toBe(false)
    }
    expect(acceptMaskFrame({ ...key, collectionRevision: 11 }, key)).toBe(false)
  })
  it('keeps an in-flight owner and only the latest pending plane', async () => {
    const queue = new LatestMaskQueue(1, 3)
    let finish!: () => void
    const calls: string[] = []
    queue.submit('ax', async () => { calls.push('a'); await new Promise<void>(r => { finish = r }) })
    queue.submit('ax', async () => { calls.push('b') })
    queue.submit('ax', async () => { calls.push('c') })
    queue.submit('cor', async () => { calls.push('d') })
    expect(calls).toEqual(['a'])
    finish(); await queue.idle()
    expect(calls).toEqual(['a', 'c', 'd'])
  })
  it('bounds bytes and count including replacement', () => {
    const cache = new ByteCache<Uint8Array>(8, 2, a => a.byteLength)
    cache.set('a', new Uint8Array(4)); cache.set('b', new Uint8Array(4)); cache.set('c', new Uint8Array(4))
    expect(cache.get('a')).toBeUndefined(); expect(cache.bytes).toBe(8)
    cache.set('c', new Uint8Array(9)); expect(cache.bytes).toBe(4)
    cache.clear(); expect(cache.bytes).toBe(0)
  })
  it('composites fill/outline once in plane pixels and maps legacy exact affine', () => {
    const pixels = new Uint8Array(9).fill(1)
    const metadata = [{ id: 'm', revision: 1, visible: true, color: '#ff0000' }]
    const layers = [{ id: 'm', revision: 1, pixels }]
    expect(compositeMasks(3, 3, layers, metadata, 'outline')[4 * 4 + 3]).toBe(0)
    expect(compositeMasks(3, 3, layers, metadata, 'fill')[4 * 4 + 3]).toBe(255)
    expect(legacyMaskMatrix([[2, 3, 4], [5, 6, 7], [0, 0, 1]], { left: 10, top: 20, width: 200, height: 150, naturalWidth: 100, naturalHeight: 50 }))
      .toEqual([4, 15, 6, 18, 23, 57.5])
  })
})
