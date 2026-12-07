import type { Point2 } from './geometry'

const same = (a: Point2, b: Point2) => a[0] === b[0] && a[1] === b[1]
const side = (a: Point2, b: Point2, p: Point2) =>
  (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0])

/** A contour may close explicitly, but cannot retrace or intersect itself. */
export function simpleContour(vertices: Point2[]): Point2[] | null {
  const points = vertices.filter((p, i) => !i || !same(p, vertices[i - 1]))
  if (points.length > 1 && same(points[0], points[points.length - 1])) points.pop()
  return isSimplePath(points,true) ? points : null
}

export function isSimplePath(points: Point2[], closed: boolean): boolean {
  const n = points.length
  if (n < (closed ? 3 : 2) || n > 16384 || !points.every(p=>p.every(Number.isFinite))) return false
  const edges = (closed ? points : points.slice(0,-1)).map((a, i) => {
    const b = points[(i + 1) % n]
    return { a, b, i, left: Math.min(a[0], b[0]), right: Math.max(a[0], b[0]),
      top: Math.min(a[1], b[1]), bottom: Math.max(a[1], b[1]) }
  })
  let active: typeof edges = []
  for (const e of edges.sort((a, b) => a.left - b.left)) {
    const { a, b, i } = e, p = points[(i + n - 1) % n]
    if (same(a,b) || ((closed || i>0) && Math.abs(side(p, a, b)) <= 1e-12 &&
      (a[0]-p[0])*(b[0]-a[0]) + (a[1]-p[1])*(b[1]-a[1]) < 0)) return false
    active = active.filter(other => other.right >= e.left - 1e-9)
    for (const other of active) {
      const gap = Math.abs(i - other.i)
      if (gap === 1 || (closed && gap === n - 1) || other.bottom < e.top - 1e-9 || e.bottom < other.top - 1e-9) continue
      const { a: c, b: d } = other
      const epsilon = closed ? 1e-12 : 0
      if (side(a,b,c)*side(a,b,d) <= epsilon && side(c,d,a)*side(c,d,b) <= epsilon) return false
    }
    active.push(e)
  }
  return true
}
