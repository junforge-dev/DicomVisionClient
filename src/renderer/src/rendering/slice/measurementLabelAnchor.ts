// Labels may sit in the viewport's letterbox, outside the image being measured.
export function isReachableLabelPixel(point: readonly number[]): boolean {
  return point.length === 3 && point.every(Number.isFinite) &&
    Math.abs(point[0]) <= 1e7 && Math.abs(point[1]) <= 1e7 && Math.abs(point[2]) <= 1e-4
}
