import { describe, expect, it } from 'vitest'
import {
  createVolumeOrientationQuaternion,
  projectVolumeCube,
  resolveVolumeOrientationFace,
  VOLUME_ORIENTATION_FACES
} from './volumeOrientation'

describe('volumeOrientation', () => {
  it('round trips all six anatomical faces', () => {
    for (const face of VOLUME_ORIENTATION_FACES) {
      expect(resolveVolumeOrientationFace(createVolumeOrientationQuaternion(face))).toBe(face)
    }
  })

  it('returns free orientation when no face is within the snap angle', () => {
    const halfAngle = 30 * Math.PI / 360
    const oblique: [number, number, number, number] = [Math.sin(halfAngle), 0, 0, Math.cos(halfAngle)]

    expect(resolveVolumeOrientationFace(oblique)).toBeNull()
  })
  it('presents one upright face for each anatomical view without reflecting the label', () => {
    for (const face of VOLUME_ORIENTATION_FACES) {
      const faces = projectVolumeCube(createVolumeOrientationQuaternion(face))
      expect(faces.map(f => f.label)).toEqual([face])
      const matrix = faces[0]!.matrix
      for (const [index, value] of matrix.entries()) {
        expect(value).toBeCloseTo(index === 14 ? 22 : index % 5 === 0 ? 1 : 0, 9)
      }
    }
  })

  it('rotates the model, not the camera, and removes back-facing controls on obliques', () => {
    // A clockwise 45 degree model rotation about superior moves patient L into
    // the front right and A into the front left. Sign and scale of q are irrelevant.
    const s = Math.sin(Math.PI / 8)
    const c = Math.cos(Math.PI / 8)
    for (const factor of [1, -2]) {
      const projections = projectVolumeCube([0, 0, -s * factor, c * factor])
      expect(projections.map(f => f.label)).toEqual(['A', 'L'])
      const [a, l] = projections
      expect(a!.matrix[12]).toBeCloseTo(-22 / Math.SQRT2)
      expect(l!.matrix[12]).toBeCloseTo(22 / Math.SQRT2)
      expect(a!.matrix[14]).toBeCloseTo(22 / Math.SQRT2)
    }
    expect(projectVolumeCube([0, 0, 0, 0])).toEqual([])
    expect(projectVolumeCube([0, 0, 0, Number.NaN])).toEqual([])
    expect(projectVolumeCube(undefined)).toEqual([])
  })
})
