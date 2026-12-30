import { expect, it } from 'vitest'
import { stripCanvasPngMetadata } from './cprPng'

// A 1×1 PNG with opaque IDAT bytes. Preserve the original stream and CRCs.
const image = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='), c => c.charCodeAt(0))
const concat = (parts: Uint8Array[]) => new Uint8Array(parts.flatMap(chunk => [...chunk]))
const encoder = new TextEncoder()
const extra = (name: string) => {
  const data = encoder.encode('synthetic metadata')
  const size = new Uint8Array(4)
  new DataView(size.buffer).setUint32(0, data.length)
  // A sentinel CRC suffices here. The filter only handles browser output.
  return concat([size, encoder.encode(name), data, Uint8Array.of(1, 2, 3, 4)])
}
it('keeps canvas pixel and color chunks byte-for-byte, without text or EXIF', () => {
  const start = image.subarray(0, 33), raster = image.subarray(33, -12), end = image.subarray(-12)
  const color = extra('sRGB')
  const tagged = concat([start, extra('eXIf'), color, extra('tEXt'), raster, extra('iTXt'), extra('zTXt'), end])
  const bytes = stripCanvasPngMetadata(new Uint8Array(tagged))
  expect(bytes).toEqual(concat([start, color, raster, end]))
  expect(bytes.buffer.byteLength).toBe(bytes.byteLength)
  expect(stripCanvasPngMetadata(bytes)).toBe(bytes)
})
it('fails closed on truncated, non-PNG or trailing canvas output', () => {
  for (const bad of [image.subarray(0, -1), image.subarray(1), concat([image, extra('eXIf')])]) {
    expect(() => stripCanvasPngMetadata(new Uint8Array(bad))).toThrow(/PNG/)
  }
})
