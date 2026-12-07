import type { MeasurementToolType } from '../../types/viewer'
import type { Point2 } from './geometry'
import { formatMeasurementNumber, type FixedMeasurementPlaces } from './measurementPrecision'
import { freeformBoundary, openCurvePixelPath, type FreeformMode } from '../../composables/measurements/measurementGeometry'

export interface NumericMeasurementInput {
  tool: MeasurementToolType
  points: Point2[]
  freeformMode?: FreeformMode
  roiCorners?: Point2[]
  spacing: readonly [number, number] | null
  width: number
  height: number
  channels: number
  values: Float32Array | Uint8Array
  registeredCt?: Float32Array | Uint8Array
}
export interface NumericMeasurementMetrics {
  labels: string[]
  shortReferenceLength?: number
  quantities?: { name: string; value: number; unit: string }[]
  count?: number
  mean?: number
  sd?: number
  min?: number
  max?: number
  registeredCt?: NumericMeasurementMetrics
}

function accumulator() {
  return { count: 0, mean: 0, m2: 0, min: Infinity, max: -Infinity }
}
function addSample(stats: ReturnType<typeof accumulator>, value: number): void {
  if (!Number.isFinite(value)) return
  const delta = value - stats.mean
  stats.mean += delta / ++stats.count
  stats.m2 += delta * (value - stats.mean)
  stats.min = Math.min(stats.min, value)
  stats.max = Math.max(stats.max, value)
}
function summarize({ count, mean, m2, min, max }: ReturnType<typeof accumulator>) {
  return count ? { count, mean, sd: Math.sqrt(m2 / count), min, max } : { count }
}

function polygonRow(mask: Uint8Array, points: Point2[], left: number, y: number): void {
  mask.fill(0)
  const hits: number[] = []
  function fill(a:number,b:number) {
    const lo = Math.max(0, Math.ceil(a-1e-9)-left)
    const hi = Math.min(mask.length-1, Math.floor(b+1e-9)-left)
    if (lo <= hi) mask.fill(1,lo,hi+1)
  }
  let a = points[points.length-1]
  for (const b of points) {
    if ((a[1]>y) !== (b[1]>y)) hits.push(a[0]+(y-a[1])*(b[0]-a[0])/(b[1]-a[1]))
    if (Math.abs(a[1]-y) <= 1e-9) {
      if (Math.abs(b[1]-y) <= 1e-9) fill(Math.min(a[0],b[0]),Math.max(a[0],b[0]))
      else fill(a[0],a[0])
    }
    a = b
  }
  hits.sort((p,q)=>p-q)
  for (let i=1; i<hits.length; i+=2) fill(hits[i-1],hits[i])
}

export function measureNumericSlice(input: NumericMeasurementInput): NumericMeasurementMetrics {
  const { tool, points, spacing, values, width, height, channels } = input
  const unit = spacing ? 'mm' : 'px', [sx, sy] = spacing ?? [1, 1]
  const distance = (a: Point2, b: Point2): number => Math.hypot((a[0] - b[0]) * sx, (a[1] - b[1]) * sy)
  if (points.length < 2) return { labels: [] }
  if (tool === 'line' || tool === 'curve') {
    const path = tool === 'curve' ? openCurvePixelPath(points) : points
    if (path.length < 2) return { labels:['Invalid curve path'] }
    const length = path.slice(1).reduce((sum, point, i) => sum + distance(point, path[i]), 0)
    return { labels: [`${length.toFixed(1)} ${unit}`], quantities: [{ name: 'Length', value: length, unit }] }
  }
  if (tool.startsWith('alignment-')) {
    if (!spacing) return { labels: ['Physical spacing unavailable'] }
    const length = distance(points[0], points[1])
    if (length < 20) return { labels: ['Reference line < 20 mm', `${length.toFixed(1)} mm`], shortReferenceLength:length }
    const dx = (points[1][0] - points[0][0]) * sx, dy = (points[1][1] - points[0][1]) * sy
    const horizontal = tool === 'alignment-horizontal'
    const degrees = Math.atan2(horizontal ? dy : dx, horizontal ? dx : dy) * 180 / Math.PI
    const deviation = ((degrees + 270) % 180) - 90
    return { labels: [`\u0394${horizontal ? 'H' : 'V'} ${Math.abs(deviation).toFixed(1)}\u00b0`, `${length.toFixed(1)} mm`],
      quantities: [{ name: 'Deviation', value: Math.abs(deviation), unit: 'deg' }, { name: 'Length', value: length, unit: 'mm' }] }
  }
  if (tool === 'angle') {
    if (points.length < 3) return { labels: [] }
    const a = [(points[0][0] - points[1][0]) * sx, (points[0][1] - points[1][1]) * sy]
    const b = [(points[2][0] - points[1][0]) * sx, (points[2][1] - points[1][1]) * sy]
    const denominator = Math.hypot(...a) * Math.hypot(...b)
    const angle = denominator < 1e-12 ? 0 : Math.acos(Math.max(-1, Math.min(1, (a[0] * b[0] + a[1] * b[1]) / denominator))) * 180 / Math.PI
    return { labels: [`${angle.toFixed(1)}\u00b0`], quantities: [{ name: 'Angle', value: angle, unit: 'deg' }] }
  }
  const freeform = tool === 'freeform'
  const [start,end] = points
  const corners:Point2[] | null = freeform ? freeformBoundary(points, input.freeformMode) : input.roiCorners ?? [start,[end[0],start[1]],end,[start[0],end[1]]]
  if (!corners) return { labels: ['Invalid ROI contour'] }
  if (corners.length < 3 || !corners.every(([x,y])=>Number.isFinite(x) && Number.isFinite(y))) return { labels: [] }
  let left=Infinity, right=-Infinity, top=Infinity, bottom=-Infinity, twiceArea=0, perimeter=0
  const origin = corners[0]
  let prev = corners[corners.length-1]
  for (const p of corners) {
    left=Math.min(left,p[0]); right=Math.max(right,p[0]); top=Math.min(top,p[1]); bottom=Math.max(bottom,p[1])
    twiceArea+=(prev[0]-origin[0])*(p[1]-origin[1])-(prev[1]-origin[1])*(p[0]-origin[0])
    if (freeform) perimeter+=distance(prev,p)
    prev=p
  }
  // Rect/ellipse coordinates use their drawn basis, including in-plane rotation.
  const u = [corners[1][0] - origin[0], corners[1][1] - origin[1]]
  const v = [corners.at(-1)![0] - origin[0], corners.at(-1)![1] - origin[1]]
  const determinant = u[0] * v[1] - u[1] * v[0]
  const x0 = Math.max(0,Math.ceil(left-1e-9)), x1 = Math.min(width-1,Math.floor(right+1e-9))
  const y0 = Math.max(0,Math.ceil(top-1e-9)), y1 = Math.min(height-1,Math.floor(bottom+1e-9))
  const mask = freeform ? new Uint8Array(Math.max(0,x1-x0+1)) : null
  const primary = accumulator(), ct = input.registeredCt && accumulator()
  const hasArea = freeform ? right>left && bottom>top : determinant !== 0
  for (let y=y0; hasArea && y<=y1 && x0<=x1; y++) {
    if (mask) polygonRow(mask,corners,x0,y)
    for (let x=x0; x<=x1; x++) {
      if (mask) {
        if (!mask[x-x0]) continue
      } else {
        const a = ((x - origin[0]) * v[1] - (y - origin[1]) * v[0]) / determinant
        const b = (u[0] * (y - origin[1]) - u[1] * (x - origin[0])) / determinant
        const inside = tool === 'ellipse' ? (2*a-1)**2 + (2*b-1)**2 <= 1+1e-12 : a>=-1e-10 && a<=1+1e-10 && b>=-1e-10 && b<=1+1e-10
        if (!inside) continue
      }
      const index = y * width + x
      if (ct && input.registeredCt) addSample(ct, input.registeredCt[index])
      for (let channel = 0; channel < channels; channel++) {
        addSample(primary, values[index * channels + channel])
      }
    }
  }
  const w = freeform ? (right - left) * sx : Math.hypot(u[0] * sx, u[1] * sy)
  const h = freeform ? (bottom - top) * sy : Math.hypot(v[0] * sx, v[1] * sy)
  const area = sx * sy * (freeform ? Math.abs(twiceArea)/2 : Math.abs(determinant)*(tool === 'ellipse' ? Math.PI/4 : 1))
  const labels=[`Size ${w.toFixed(1)} * ${h.toFixed(1)} ${unit}`, `Area ${area.toFixed(1)} ${unit}2`]
  const quantities=[{ name: 'Width', value: w, unit }, { name: 'Height', value: h, unit }, { name: 'Area', value: area, unit: `${unit}2` }]
  if (freeform) {
    quantities.push({name:'Perimeter',value:perimeter,unit})
    labels.push(`Perimeter ${perimeter.toFixed(1)} ${unit}`)
  }
  return { labels, quantities,
    ...summarize(primary), ...(ct ? { registeredCt: { labels: [], ...summarize(ct) } } : {}) }
}

export function measurementGeometryLabels(metrics: NumericMeasurementMetrics, tool: MeasurementToolType, places: 'auto' | FixedMeasurementPlaces): string[] {
  if (places === 'auto') return metrics.labels
  const format = (value:number) => formatMeasurementNumber(value,places)
  if (metrics.shortReferenceLength !== undefined) return ['Reference line < 20 mm', format(metrics.shortReferenceLength) + ' mm']
  const quantity = (name:string) => metrics.quantities?.find(q=>q.name === name)
  const length = quantity('Length'), angle = quantity('Angle'), deviation = quantity('Deviation')
  if (length) {
    const label = format(length.value) + ' ' + length.unit
    return deviation ? [`\u0394${tool === 'alignment-horizontal'?'H':'V'} ${format(deviation.value)}\u00b0`,label] : [label]
  }
  if (angle) return [format(angle.value)+'\u00b0']
  const width = quantity('Width'), height = quantity('Height'), area = quantity('Area')
  if (width && height && area) {
    const lines=[`Size ${format(width.value)} * ${format(height.value)} ${width.unit}`,`Area ${format(area.value)} ${area.unit}`]
    const perimeter=quantity('Perimeter')
    if (perimeter) lines.push(`Perimeter ${format(perimeter.value)} ${perimeter.unit}`)
    return lines
  }
  return metrics.labels // Pending, invalid, or unavailable: preserve the diagnostic.
}

export function measurementLabels(metrics: NumericMeasurementMetrics, scale: number, offset: number, unit: string, places: 'auto' | FixedMeasurementPlaces = 'auto'): string[] {
  if (metrics.count == null) return metrics.labels
  const suffix = unit ? ` ${unit}` : ''
  return [...metrics.labels, ...(['mean', 'min', 'max', 'sd'] as const).map(key => {
    const raw = metrics[key], value = raw == null ? null : key === 'sd' ? raw * Math.abs(scale) : raw * scale + offset
    const text = places === 'auto' ? (value == null ? '-' : Number(value.toPrecision(3)) + suffix)
      : value == null || !Number.isFinite(value) ? '\u2014' : formatMeasurementNumber(value,places) + suffix
    return `${({ mean: 'Mean', min: 'Min', max: 'Max', sd: 'SD' })[key]} ${text}`
  }), `N ${metrics.count}`]
}
