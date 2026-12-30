import type { FusionProjectionInfo, MprCrosshairInfo, OrientationInfo, ScaleBarInfo, Vec3, Vec4 } from '../../types/viewer'
import { invertDisplay, patientToScreen, project2, project3, screenToPatient, type Affine2 } from './geometry'
import type { PatientCrosshair, Point3, SliceGeometry } from './protocol'

// Calibration markers share one patient point. In particular the vertical
// coordinate on a coronal MIP is not the vertical coordinate on an axial CT.
export function localFusionProjection(
  paneRole: string, geometry: SliceGeometry, matrix: Affine2, width: number, height: number
): FusionProjectionInfo | null {
  const inverse = geometry.patientToPixel
  if (!inverse || !geometry.pixelToPatient || !(width > 0 && height > 0)) return null
  const center = [(geometry.width - 1) / 2, (geometry.height - 1) / 2] as const
  const reference = project3(geometry.pixelToPatient, [...center, 0])
  const [x, y] = project2(matrix, center)
  const origin = screenToPatient([0, 0], geometry, matrix)!
  const axis = (end: Point3): Vec3 => [end[0] - origin[0], end[1] - origin[1], end[2] - origin[2]]
  const normalizedRow = (a: number, b: number, shift: number, size: number): Vec4 => {
    const column = (i: number) => (a * inverse[0][i] + b * inverse[1][i] + (i === 3 ? shift : 0)) / size
    return [column(0), column(1), column(2), column(3)]
  }
  const result: FusionProjectionInfo = {
    paneRole, referenceWorld: [...reference], referenceX: x / width, referenceY: y / height,
    normalizedToWorldOrigin: [...origin],
    normalizedToWorldX: axis(screenToPatient([width, 0], geometry, matrix)!),
    normalizedToWorldY: axis(screenToPatient([0, height], geometry, matrix)!),
    worldToNormalizedX: normalizedRow(matrix[0], matrix[2], matrix[4], width),
    worldToNormalizedY: normalizedRow(matrix[1], matrix[3], matrix[5], height)
  }
  return [x, y, ...reference, ...origin, ...result.normalizedToWorldX, ...result.normalizedToWorldY,
    ...result.worldToNormalizedX, ...result.worldToNormalizedY].every(Number.isFinite) ? result : null
}

export function localCrosshair(crosshair: PatientCrosshair | null | undefined, geometry: SliceGeometry, matrix: Affine2, width: number, height: number): MprCrosshairInfo | null {
  if (!crosshair || !geometry.patientToPixel) return null
  const center = patientToScreen(crosshair.center, geometry, matrix)!
  const vector = (direction: Point3): number[] => {
    const end = patientToScreen(crosshair.center.map((value, i) => value + direction[i]) as unknown as Point3, geometry, matrix)!
    return [end[0] - center[0], end[1] - center[1]]
  }
  const h = vector(crosshair.horizontal), v = vector(crosshair.vertical)
  const hs = crosshair.horizontalSlab ? vector(crosshair.horizontalSlab) : null
  const vs = crosshair.verticalSlab ? vector(crosshair.verticalSlab) : null
  return { centerX: center[0] / width, centerY: center[1] / height, hitRadius: 12 / Math.min(width, height),
    horizontalAngleRad: Math.atan2(h[1], h[0]), verticalAngleRad: Math.atan2(v[1], v[0]),
    horizontalSlabOffsetX: hs ? hs[0] / width : null, horizontalSlabOffsetY: hs ? hs[1] / height : null,
    verticalSlabOffsetX: vs ? vs[0] / width : null, verticalSlabOffsetY: vs ? vs[1] / height : null }
}

export function localScaleBar(geometry: SliceGeometry, matrix: Affine2, width: number): ScaleBarInfo | null {
  if (!geometry.spacing || width <= 0) return null
  const pixelsPerMm = Math.hypot(matrix[0], matrix[1]) / geometry.spacing[0]
  if (!Number.isFinite(pixelsPerMm) || pixelsPerMm <= 0) return null
  const targetMm = width * .22 / pixelsPerMm
  const exponent = Math.pow(10, Math.floor(Math.log10(targetMm)))
  const steps = [1, 2, 5, 10, 20, 50].map(value => value * exponent)
  let lengthMm = steps.filter(value => value <= targetMm).at(-1) ?? exponent
  // A ruler has ten divisions. Give each one four CSS pixels where possible,
  // keeping the existing 16 px margins and never stretching a labelled scale.
  if (lengthMm * pixelsPerMm < 40) {
    const fitting = steps.filter(value => value * pixelsPerMm <= width - 32)
    lengthMm = fitting.find(value => value * pixelsPerMm >= 40) ?? fitting.at(-1) ?? lengthMm
  }
  const label = lengthMm >= 10 ? `${lengthMm / 10} cm` : `${lengthMm} mm`
  return { lengthNorm: lengthMm * pixelsPerMm / width, label }
}

export function localOrientation(geometry: SliceGeometry, matrix: Affine2): OrientationInfo {
  const physical = geometry.pixelToPatient
  if (!physical) return { top: null, bottom: null, left: null, right: null }
  const inverse = invertDisplay(matrix), origin = project3(physical, [0,0,0])
  const label = (x: number, y: number): string | null => {
    const point = project3(physical, [inverse[0]*x + inverse[2]*y, inverse[1]*x + inverse[3]*y, 0])
    const direction = point.map((value, index) => value - origin[index]), norm = Math.hypot(...direction)
    return direction.map((value, index) => ({ value: Math.abs(value) / norm, letter: (value >= 0 ? ['L','P','S'] : ['R','A','I'])[index] }))
      .filter(item => item.value >= .2).sort((a,b) => b.value - a.value).map(item => item.letter).join('') || null
  }
  return { top: label(0,-1), bottom: label(0,1), left: label(-1,0), right: label(1,0) }
}
