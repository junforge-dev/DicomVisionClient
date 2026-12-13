import type { SegEdit } from '@shared/generated/backendApi'

export type { SegEdit } from '@shared/generated/backendApi'
export type Pixel = [column: number, row: number]

export function brushLine(from: Pixel, to: Pixel): Pixel[] {
  let [x, y] = from
  const [endX, endY] = to
  const dx = Math.abs(endX - x), dy = -Math.abs(endY - y)
  const sx = x < endX ? 1 : -1, sy = y < endY ? 1 : -1
  let error = dx + dy
  const pixels: Pixel[] = []
  while (true) {
    pixels.push([x, y])
    if (x === endX && y === endY) return pixels
    const twice = 2 * error
    if (twice >= dy) { error += dy; x += sx }
    if (twice <= dx) { error += dx; y += sy }
  }
}

export function brushFootprint(centers: Pixel[], diameter: number, width: number, height: number): Pixel[] {
  if (diameter === 1) return centers
  const pixels: Pixel[] = []
  const radius = (diameter - 1) / 2
  for (const [x,y] of centers) {
    for (let dy = -radius; dy <= radius; dy++) {
      const row = y + dy
      if (row < 0 || row >= height) continue
      const extent = Math.floor(Math.sqrt(radius * radius - dy * dy))
      for (let col = Math.max(0, x - extent); col <= Math.min(width - 1, x + extent); col++) {
        pixels.push([col, row])
      }
    }
  }
  return pixels
}

export function strokeRuns(pixels: Pixel[], segmentNumber: number, sliceIndex: number, value: boolean): SegEdit[] {
  const edits: SegEdit[] = []
  for (const [column, row] of [...pixels].sort((a,b) => a[1] - b[1] || a[0] - b[0])) {
    const last = edits[edits.length - 1]
    if (last && last.row === row && column <= last.end) last.end = Math.max(last.end, column + 1)
    else edits.push({ segmentNumber, sliceIndex, row, start: column, end: column + 1, value })
  }
  return edits
}
