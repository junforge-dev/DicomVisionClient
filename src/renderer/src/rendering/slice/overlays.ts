import type { MprCrosshairInfo, OrientationInfo, ScaleBarInfo } from '../../types/viewer'
import { invertDisplay, patientToScreen, project3, type Affine2 } from './geometry'
import type { PatientCrosshair, Point3, SliceGeometry } from './protocol'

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
  const targetMm = width * .22 / pixelsPerMm
  const exponent = Math.pow(10, Math.floor(Math.log10(targetMm)))
  const lengthMm = [1,2,5,10].map(value => value * exponent).filter(value => value <= targetMm).at(-1) ?? exponent
  return { lengthNorm: lengthMm * pixelsPerMm / width, label: lengthMm >= 10 ? `${lengthMm/10} cm` : `${lengthMm} mm` }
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
