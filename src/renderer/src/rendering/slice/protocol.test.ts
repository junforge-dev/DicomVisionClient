import { describe, expect, it } from 'vitest'
import { decodeSlice, type SliceHeader } from './protocol'

// Mirror the view semantics of Node's Buffer.slice() without depending on
// Node types or polyfills in the browser project.
class PooledBytes extends Uint8Array<ArrayBuffer> {
  override slice(start?: number, end?: number) {
    return this.subarray(start, end)
  }
}

function header(): SliceHeader {
  return {
    protocol: 'slice-v1', viewId: 'test', requestId: 'r', generation: 1, frameId: 'f', dataVersion: '1', byteOrder: 'little',
    geometry: { width: 2, height: 2, spacing: null, frameOfReferenceUid: null, pixelToPatient: null, patientToPixel: null },
    layers: [{ key: 'image', dtype: 'float32', channels: 1, byteOffset: 0, byteLength: 16, unit: 'HU', monochrome1: false }],
    metadata: {}
  }
}

describe('ownership of binary messages', () => {
  it.each(['subarray', 'pooled'])('reads both offsets of an unaligned CT/PET frame (%s)', kind => {
    const h = header()
    const layer = h.layers[0]
    h.layers = [{ ...layer, key: 'ct' }, { ...layer, key: 'pet', unit: 'SUV', byteOffset: 16 }]
    const payload = kind === 'pooled'
      ? new PooledBytes(new ArrayBuffer(64)).fill(0x3e).subarray(7, 39)
      : new Uint8Array(64).fill(0x3e).subarray(7, 39)
    const ct = [-1024, -0, 12.25, NaN]
    const pet = [0, 1.5, NaN, 27]
    const samples = [...ct, ...pet]
    const view = new DataView(payload.buffer, payload.byteOffset, payload.byteLength)
    samples.forEach((value, index) => view.setFloat32(index * 4, value, true))
    const frame = decodeSlice(h, payload)
    payload.fill(0)
    expect([...frame.layers[0].values]).toEqual(ct)
    expect([...frame.layers[1].values]).toEqual(pet)
    expect(frame.layers.map(item => item.values.buffer.byteLength)).toEqual([16, 16])
  })

  it('does not keep a mutable view of a pooled color message', () => {
    const h = header()
    h.layers[0] = { ...h.layers[0], dtype: 'uint8', channels: 3, byteLength: 12, unit: null }
    const payload = new PooledBytes(new ArrayBuffer(1024), 9, 12)
    payload.fill(213)
    const frame = decodeSlice(h, payload)
    payload.fill(0)
    expect([...frame.layers[0].values]).toEqual(Array(12).fill(213))
    expect(frame.layers[0].values.buffer.byteLength).toBe(12)
  })
})
