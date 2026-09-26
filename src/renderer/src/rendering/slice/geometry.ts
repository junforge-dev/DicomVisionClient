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

export function displayMatrix(geometry: SliceGeometry, view: SliceTransform, width: number, height: number): Affine2 {
  const [sx, sy] = geometry.spacing ?? [1, 1]
  const angle = view.rotation * Math.PI / 180
  const cos = Math.cos(angle), sin = Math.sin(angle)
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
