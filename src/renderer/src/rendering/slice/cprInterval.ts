import type { Point3 } from './protocol'

export type CprInterval = readonly [startMm: number, endMm: number]
export type Endpoint = 'start' | 'end'

export function arcLength(points: readonly Point3[]): number {
  let length = 0
  for (let i=1; i<points.length; i++) {
    const [a,b] = [points[i-1],points[i]]
    length += Math.hypot(b[0]-a[0], b[1]-a[1], b[2]-a[2])
  }
  return length
}

export function clampInterval(range: CprInterval | undefined, length: number): CprInterval | undefined {
  return range && [Math.min(range[0],length), Math.min(range[1],length)]
}

export function markEndpoint(range: CprInterval | undefined, end: Endpoint, mm: number, length: number): CprInterval {
  if (!Number.isFinite(mm) || mm<0 || mm>length) throw new Error('Interval must lie on the CPR path')
  const [a,b] = range ?? [0,0]
  return end==='start' ? [mm,Math.max(mm,b)] : [Math.min(mm,a),mm]
}
