import type { Matrix4, Point3, SliceGeometry } from './protocol'

export type Point2 = readonly [number, number]
// Canvas affine order: a,b,c,d,e,f. All interaction geometry remains Float64.
export type Affine2 = readonly [number, number, number, number, number, number]
export interface SliceTransform {
  zoom: number
  pan: Point2
  rotation: number
  flipX: boolean
  flipY: boolean
}
export const defaultTransform = (): SliceTransform => ({ zoom: 1, pan: [0, 0], rotation: 0, flipX: false, flipY: false })

export function retainPhysicalScale(previous: SliceGeometry, next: SliceGeometry, view: SliceTransform, width: number, height: number): SliceTransform {
  const fit = (geometry: SliceGeometry): number => {
    const [sx, sy] = geometry.spacing ?? [1, 1]
    return Math.min(width / (geometry.width * sx), height / (geometry.height * sy))
  }
  const ratio = fit(previous) / fit(next)
  return Number.isFinite(ratio) && ratio > 0 ? { ...view, zoom: view.zoom * ratio } : view
}

function axes(degrees: number): [number, number] {
  switch (degrees % 360) {
    case 0: return [1, 0]
    case 90:
    case -270: return [0, 1]
    case 180:
    case -180: return [-1, 0]
    case 270:
    case -90: return [0, -1]
  }
  const angle = degrees * Math.PI / 180
  return [Math.cos(angle), Math.sin(angle)]
}

/** Inverse in device pixels about the screen and image centers. Keeping the fitted
 * axis as a numerator and denominator avoids moving exact half-pixel ties across
 * the sample boundary when a rounded reciprocal is combined with a translation. */
export function rasterTransform(geometry: SliceGeometry, view: SliceTransform, width: number, height: number, dpr: number) {
  const [sx, sy] = geometry.spacing ?? [1, 1]
  const [cos, sin] = axes(view.rotation)
  const fitWidth = width * geometry.height * sy <= height * geometry.width * sx
  const x = (fitWidth ? geometry.width : geometry.height * (sy / sx)) * (view.flipX ? -1 : 1)
  const y = (fitWidth ? geometry.width * (sx / sy) : geometry.height) * (view.flipY ? -1 : 1)
  // CSS scales the rounded raster to the layout box independently on each
  // axis. At 125% display scaling these two ratios can differ.
  const w = Math.max(1, Math.round(width * dpr)), h = Math.max(1, Math.round(height * dpr))
  const ratioX = w / width, ratioY = h / height
  const span = (fitWidth ? width : height) * view.zoom
  if (!Number.isFinite(span) || span <= 0) throw new Error('Singular display transform')
  // For quarter turns each row has just one contributing axis. Keep its
  // CSS/raster ratio as a fraction until after applying the pixel offset.
  const axis = (u: number, v: number): [number, number, number] => {
    if (v === 0) return Number.isInteger(ratioX) ? [u, 0, span * ratioX] : [u * width, 0, span * w]
    if (u === 0) return Number.isInteger(ratioY) ? [0, v, span * ratioY] : [0, v * height, span * h]
    return [u / ratioX, v / ratioY, span]
  }
  const [a, c, spanX] = axis(cos * x, sin * x)
  const [b, d, spanY] = axis(-sin * y, cos * y)
  return {
    a, b, c, d, spanX, spanY,
    w, h, ox: w / 2 + view.pan[0] * ratioX, oy: h / 2 + view.pan[1] * ratioY,
    cx: (geometry.width - 1) / 2, cy: (geometry.height - 1) / 2
  }
}

export function displayMatrix(geometry: SliceGeometry, view: SliceTransform, width: number, height: number): Affine2 {
  const [sx, sy] = geometry.spacing ?? [1, 1]
  const [cos, sin] = axes(view.rotation)
  const fit = Math.min(width / (geometry.width * sx), height / (geometry.height * sy))
  const x = fit * view.zoom * sx * (view.flipX ? -1 : 1)
  const y = fit * view.zoom * sy * (view.flipY ? -1 : 1)
  const a = cos * x, b = sin * x, c = -sin * y, d = cos * y
  const cx = (geometry.width - 1) / 2, cy = (geometry.height - 1) / 2
  return [a, b, c, d, width / 2 + view.pan[0] - a * cx - c * cy, height / 2 + view.pan[1] - b * cx - d * cy]
}

export function invertDisplay([a, b, c, d, e, f]: Affine2): Affine2 {
  const determinant = a * d - b * c
  if (!Number.isFinite(determinant) || Math.abs(determinant) < 1e-14) throw new Error('Singular display transform')
  return [d / determinant, -b / determinant, -c / determinant, a / determinant,
    (c * f - d * e) / determinant, (b * e - a * f) / determinant]
}
export function project2(matrix: Affine2, [x, y]: Point2): Point2 {
  return [matrix[0] * x + matrix[2] * y + matrix[4], matrix[1] * x + matrix[3] * y + matrix[5]]
}
export function project3(matrix: Matrix4, point: Point3): Point3 {
  const row = (index: number): number => matrix[index][0] * point[0] + matrix[index][1] * point[1] + matrix[index][2] * point[2] + matrix[index][3]
  return [row(0), row(1), row(2)]
}
// In-plane CT grid expansion after PET registration can change both the
// pixel origin and the image extent, while keeping the CT sampling basis.
export function registeredCtPlaneKey(g: SliceGeometry, series = false): string | null {
  if (!g.frameOfReferenceUid || !g.pixelToPatient || !g.patientToPixel) return null
  const axes = g.pixelToPatient.slice(0, 3)
  const normal = g.patientToPixel[2].slice(0, 3)
  const length = Math.hypot(...normal)
  if (!length) return null
  const distance = axes.reduce((total, row, i) => total + row[3] * normal[i], 0) / length
  return JSON.stringify([g.frameOfReferenceUid, axes.map(row => row.slice(0, 3)),
    series ? null : Math.round(distance * 1e6)])
}

export function screenToPatient(point: Point2, geometry: SliceGeometry, matrix: Affine2): Point3 | null {
  if (!geometry.pixelToPatient) return null
  const pixel = project2(invertDisplay(matrix), point)
  return project3(geometry.pixelToPatient, [pixel[0], pixel[1], 0])
}
export function patientToScreen(point: Point3, geometry: SliceGeometry, matrix: Affine2): Point2 | null {
  if (!geometry.patientToPixel) return null
  const pixel = project3(geometry.patientToPixel, point)
  return project2(matrix, [pixel[0], pixel[1]])
}

export function roundTiesToEven(value: number): number {
  const floor = Math.floor(value), remainder = value - floor
  return remainder === .5 ? floor + (floor % 2 === 0 ? 0 : 1) : Math.round(value)
}
