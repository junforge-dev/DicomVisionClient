import type { MeasurementToolType } from '../../types/viewer'
import type { Point2 } from './geometry'
import { roundTiesToEven } from './geometry'

export interface NumericMeasurementInput {
  tool: MeasurementToolType
  points: Point2[]
  roiCorners?: Point2[]
  spacing: readonly [number, number] | null
  width: number
  height: number
  channels: number
  values: Float32Array | Uint8Array
}
export interface NumericMeasurementMetrics {
  labels: string[]
  quantities?: { name: string; value: number; unit: string }[]
  count?: number
  mean?: number
  sd?: number
  min?: number
  max?: number
}

export function measureNumericSlice(input: NumericMeasurementInput): NumericMeasurementMetrics {
  const { tool, points, spacing, values, width, height, channels } = input
  const unit = spacing ? 'mm' : 'px', [sx, sy] = spacing ?? [1, 1]
  const distance = (a: Point2, b: Point2): number => Math.hypot((a[0] - b[0]) * sx, (a[1] - b[1]) * sy)
  if (points.length < 2) return { labels: [] }
  if (tool === 'line' || tool === 'curve') {
    const length = points.slice(1).reduce((sum, point, i) => sum + distance(point, points[i]), 0)
    return { labels: [`${length.toFixed(1)} ${unit}`], quantities: [{ name: 'Length', value: length, unit }] }
  }
  if (tool.startsWith('alignment-')) {
    if (!spacing) return { labels: ['Physical spacing unavailable'] }
    const length = distance(points[0], points[1])
    if (length < 20) return { labels: ['Reference line < 20 mm', `${length.toFixed(1)} mm`] }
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
  const corners = input.roiCorners ?? points
  const left = Math.min(...corners.map(p => roundTiesToEven(p[0]))), right = Math.max(...corners.map(p => roundTiesToEven(p[0])))
  const top = Math.min(...corners.map(p => roundTiesToEven(p[1]))), bottom = Math.max(...corners.map(p => roundTiesToEven(p[1])))
  const freeform = tool === 'freeform'
  // Rect/ellipse coordinates use their drawn basis, including in-plane rotation.
  const origin = corners[0], u = [corners[1][0] - origin[0], corners[1][1] - origin[1]]
  const v = [corners.at(-1)![0] - origin[0], corners.at(-1)![1] - origin[1]]
  const determinant = u[0] * v[1] - u[1] * v[0]
  const axisAligned = Math.abs(u[1]) < 1e-8 && Math.abs(v[0]) < 1e-8
  let count = 0, selectedPixels = 0, mean = 0, m2 = 0, min = Infinity, max = -Infinity
  for (let y = Math.max(0, top); y <= Math.min(height - 1, bottom); y++) {
    for (let x = Math.max(0, left); x <= Math.min(width - 1, right); x++) {
      let inside = false
      if (freeform) {
        let previous = corners.at(-1)!
        for (const current of corners) {
          if ((current[1] > y) !== (previous[1] > y) && x < (previous[0] - current[0]) * (y - current[1]) / (previous[1] - current[1]) + current[0]) inside = !inside
          previous = current
        }
      } else {
        const a = axisAligned ? (x - left) / Math.max(right - left, 1e-6) : ((x - origin[0]) * v[1] - (y - origin[1]) * v[0]) / determinant
        const b = axisAligned ? (y - top) / Math.max(bottom - top, 1e-6) : (u[0] * (y - origin[1]) - u[1] * (x - origin[0])) / determinant
        inside = tool === 'ellipse' ? (2 * a - 1) ** 2 + (2 * b - 1) ** 2 <= 1 + 1e-12 : a >= -1e-10 && a <= 1 + 1e-10 && b >= -1e-10 && b <= 1 + 1e-10
      }
      if (!inside) continue
      selectedPixels++
      for (let channel = 0; channel < channels; channel++) {
        const value = values[(y * width + x) * channels + channel]
        if (!Number.isFinite(value)) continue
        count++; const delta = value - mean; mean += delta / count; m2 += delta * (value - mean)
        min = Math.min(min, value); max = Math.max(max, value)
      }
    }
  }
  const w = freeform || axisAligned ? (right - left) * sx : Math.hypot(u[0] * sx, u[1] * sy)
  const h = freeform || axisAligned ? (bottom - top) * sy : Math.hypot(v[0] * sx, v[1] * sy)
  const area = freeform ? selectedPixels * sx * sy : w * h * (tool === 'ellipse' ? Math.PI / 4 : 1)
  return { labels: [`Size ${w.toFixed(1)} * ${h.toFixed(1)} ${unit}`, `Area ${area.toFixed(1)} ${unit}2`], count,
    quantities: [{ name: 'Width', value: w, unit }, { name: 'Height', value: h, unit }, { name: 'Area', value: area, unit: `${unit}2` }],
    ...(count ? { mean, sd: Math.sqrt(m2 / count), min, max } : {}) }
}

export function measurementLabels(metrics: NumericMeasurementMetrics, scale: number, offset: number, unit: string): string[] {
  if (metrics.count == null) return metrics.labels
  const suffix = unit ? ` ${unit}` : ''
  return [...metrics.labels, ...(['mean', 'min', 'max', 'sd'] as const).map(key => {
    const raw = metrics[key], value = raw == null ? null : key === 'sd' ? raw * Math.abs(scale) : raw * scale + offset
    return `${({ mean: 'Mean', min: 'Min', max: 'Max', sd: 'SD' })[key]} ${value == null ? '-' : Number(value.toPrecision(3)) + suffix}`
  }), `N ${metrics.count}`]
}
