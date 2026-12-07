import type { Matrix4, Point3, SliceFrame } from '../slice/protocol'
import type { VolumeData } from './protocol'

export interface ObliquePlanePose {
  centerPatient: Point3
  rowDirectionPatient: Point3
  colDirectionPatient: Point3
  normalPatient: Point3
  width: number
  height: number
  spacingRowMm: number
  spacingColMm: number
  slabMode?: 'thin' | 'mip' | 'mean'
  slabThicknessMm?: number
  slabStepMm?: number
}

export interface ResliceMeta {
  viewId: string
  generation?: number
  requestId?: string
  windowWidth?: number | null
  windowCenter?: number | null
  pseudocolorPreset?: string | null
  viewType?: string
}

export function invertMatrix4(matrix: Matrix4): Matrix4 {
  const m = matrix.flatMap((row) => [...row])
  const inv = new Array<number>(16).fill(0)
  for (let i = 0; i < 4; i++) inv[i * 4 + i] = 1
  for (let col = 0; col < 4; col++) {
    let pivot = col
    for (let row = col + 1; row < 4; row++) {
      if (Math.abs(m[row * 4 + col]) > Math.abs(m[pivot * 4 + col])) pivot = row
    }
    const diag = m[pivot * 4 + col]
    if (!Number.isFinite(diag) || Math.abs(diag) < 1e-12) {
      throw new Error('Singular 4x4 affine matrix')
    }
    if (pivot !== col) {
      for (let k = 0; k < 4; k++) {
        ;[m[col * 4 + k], m[pivot * 4 + k]] = [m[pivot * 4 + k], m[col * 4 + k]]
        ;[inv[col * 4 + k], inv[pivot * 4 + k]] = [inv[pivot * 4 + k], inv[col * 4 + k]]
      }
    }
    const scale = 1 / m[col * 4 + col]
    for (let k = 0; k < 4; k++) {
      m[col * 4 + k] *= scale
      inv[col * 4 + k] *= scale
    }
    for (let row = 0; row < 4; row++) {
      if (row === col) continue
      const factor = m[row * 4 + col]
      for (let k = 0; k < 4; k++) {
        m[row * 4 + k] -= factor * m[col * 4 + k]
        inv[row * 4 + k] -= factor * inv[col * 4 + k]
      }
    }
  }
  return [
    [inv[0], inv[1], inv[2], inv[3]],
    [inv[4], inv[5], inv[6], inv[7]],
    [inv[8], inv[9], inv[10], inv[11]],
    [inv[12], inv[13], inv[14], inv[15]]
  ]
}

export function multiplyMatrix4(a: Matrix4, b: Matrix4): Matrix4 {
  const out: number[][] = Array.from({ length: 4 }, () => [0, 0, 0, 0])
  for (let r = 0; r < 4; r++) {
    for (let c = 0; c < 4; c++) {
      out[r][c] = a[r][0] * b[0][c] + a[r][1] * b[1][c] + a[r][2] * b[2][c] + a[r][3] * b[3][c]
    }
  }
  return [
    [out[0][0], out[0][1], out[0][2], out[0][3]],
    [out[1][0], out[1][1], out[1][2], out[1][3]],
    [out[2][0], out[2][1], out[2][2], out[2][3]],
    [out[3][0], out[3][1], out[3][2], out[3][3]]
  ]
}

function normalizeVec3(v: Point3): Point3 {
  const len = Math.hypot(v[0], v[1], v[2])
  if (!Number.isFinite(len) || len <= 1e-12) throw new Error('Degenerate plane direction vector')
  return [v[0] / len, v[1] / len, v[2] / len]
}

export function buildPlaneMatrices(pose: ObliquePlanePose): { pixelToPatient: Matrix4; patientToPixel: Matrix4 } {
  if (
    !Number.isSafeInteger(pose.width) ||
    !Number.isSafeInteger(pose.height) ||
    pose.width <= 0 ||
    pose.height <= 0 ||
    !Number.isFinite(pose.spacingRowMm) ||
    !Number.isFinite(pose.spacingColMm) ||
    pose.spacingRowMm <= 0 ||
    pose.spacingColMm <= 0
  ) {
    throw new Error('Invalid oblique plane geometry')
  }
  const col = normalizeVec3(pose.colDirectionPatient)
  const row = normalizeVec3(pose.rowDirectionPatient)
  const norm = normalizeVec3(pose.normalPatient)
  const halfCol = (pose.width - 1) / 2
  const halfRow = (pose.height - 1) / 2
  const ox = pose.centerPatient[0] - halfCol * pose.spacingColMm * col[0] - halfRow * pose.spacingRowMm * row[0]
  const oy = pose.centerPatient[1] - halfCol * pose.spacingColMm * col[1] - halfRow * pose.spacingRowMm * row[1]
  const oz = pose.centerPatient[2] - halfCol * pose.spacingColMm * col[2] - halfRow * pose.spacingRowMm * row[2]
  const pixelToPatient: Matrix4 = [
    [col[0] * pose.spacingColMm, row[0] * pose.spacingRowMm, norm[0], ox],
    [col[1] * pose.spacingColMm, row[1] * pose.spacingRowMm, norm[1], oy],
    [col[2] * pose.spacingColMm, row[2] * pose.spacingRowMm, norm[2], oz],
    [0, 0, 0, 1]
  ]
  return { pixelToPatient, patientToPixel: invertMatrix4(pixelToPatient) }
}

function sampleTrilinear(
  voxels: Float32Array,
  nz: number,
  ny: number,
  nx: number,
  k: number,
  j: number,
  i: number
): number {
  if (k < 0 || k > nz - 1 || j < 0 || j > ny - 1 || i < 0 || i > nx - 1) {
    return Number.NaN
  }
  const k0 = Math.floor(k)
  const j0 = Math.floor(j)
  const i0 = Math.floor(i)
  const k1 = Math.min(k0 + 1, nz - 1)
  const j1 = Math.min(j0 + 1, ny - 1)
  const i1 = Math.min(i0 + 1, nx - 1)
  const fk = k - k0
  const fj = j - j0
  const fi = i - i0
  const strideY = nx
  const strideZ = ny * nx

  let acc = 0
  let weightSum = 0
  const corners: readonly [number, number, number, number][] = [
    [k0, j0, i0, (1 - fk) * (1 - fj) * (1 - fi)],
    [k0, j0, i1, (1 - fk) * (1 - fj) * fi],
    [k0, j1, i0, (1 - fk) * fj * (1 - fi)],
    [k0, j1, i1, (1 - fk) * fj * fi],
    [k1, j0, i0, fk * (1 - fj) * (1 - fi)],
    [k1, j0, i1, fk * (1 - fj) * fi],
    [k1, j1, i0, fk * fj * (1 - fi)],
    [k1, j1, i1, fk * fj * fi]
  ]
  for (const [ck, cj, ci, w] of corners) {
    if (w <= 0) continue
    const sample = voxels[ck * strideZ + cj * strideY + ci]
    if (Number.isFinite(sample)) {
      acc += sample * w
      weightSum += w
    }
  }
  return weightSum > 1e-6 ? acc / weightSum : Number.NaN
}

export function resliceVolumePlane(volume: VolumeData, pose: ObliquePlanePose, meta: ResliceMeta): SliceFrame {
  const { pixelToPatient, patientToPixel } = buildPlaneMatrices(pose)
  const pixelToKji = multiplyMatrix4(volume.header.patientToKji, pixelToPatient)
  const [nz, ny, nx] = volume.header.shapeKji
  const out = new Float32Array(pose.width * pose.height)

  const mode = pose.slabMode ?? 'thin'
  const thickness = mode === 'thin' ? 0 : Math.max(0, pose.slabThicknessMm ?? 0)
  const step = Math.max(0.1, pose.slabStepMm ?? Math.min(pose.spacingColMm, pose.spacingRowMm))
  const offsets: number[] = [0]
  if (thickness > 0) {
    const half = thickness / 2
    const count = Math.max(1, Math.round(thickness / step))
    offsets.length = 0
    for (let idx = 0; idx <= count; idx++) {
      offsets.push(-half + (thickness * idx) / count)
    }
  }

  for (let row = 0; row < pose.height; row++) {
    for (let col = 0; col < pose.width; col++) {
      let best = mode === 'mip' ? -Infinity : 0
      let finiteCount = 0
      for (const nOffset of offsets) {
        const k = pixelToKji[0][0] * col + pixelToKji[0][1] * row + pixelToKji[0][2] * nOffset + pixelToKji[0][3]
        const j = pixelToKji[1][0] * col + pixelToKji[1][1] * row + pixelToKji[1][2] * nOffset + pixelToKji[1][3]
        const i = pixelToKji[2][0] * col + pixelToKji[2][1] * row + pixelToKji[2][2] * nOffset + pixelToKji[2][3]
        const sample = sampleTrilinear(volume.voxels, nz, ny, nx, k, j, i)
        if (!Number.isFinite(sample)) continue
        finiteCount++
        if (mode === 'mip') {
          if (sample > best) best = sample
        } else {
          best += sample
        }
      }
      const idx = row * pose.width + col
      if (finiteCount === 0) {
        out[idx] = Number.NaN
      } else if (mode === 'mean') {
        out[idx] = best / finiteCount
      } else {
        out[idx] = best
      }
    }
  }

  const frameId = `hv:${meta.viewId}:${volume.header.dataVersion}:${pose.width}x${pose.height}`
  return {
    protocol: 'slice-v1',
    viewId: meta.viewId,
    requestId: meta.requestId ?? '',
    generation: meta.generation ?? 0,
    frameId,
    dataVersion: volume.header.dataVersion,
    byteOrder: 'little',
    geometry: {
      width: pose.width,
      height: pose.height,
      pixelToPatient,
      patientToPixel,
      spacing: [pose.spacingColMm, pose.spacingRowMm],
      frameOfReferenceUid: volume.header.frameOfReferenceUid
    },
    layers: [
      {
        descriptor: {
          key: 'image',
          dtype: 'float32',
          channels: 1,
          byteOffset: 0,
          byteLength: out.byteLength,
          unit: volume.header.unit,
          monochrome1: volume.header.monochrome1
        },
        values: out
      }
    ],
    byteLength: out.byteLength,
    header: {
      protocol: 'slice-v1',
      viewId: meta.viewId,
      requestId: meta.requestId ?? '',
      generation: meta.generation ?? 0,
      frameId,
      dataVersion: volume.header.dataVersion,
      byteOrder: 'little',
      geometry: {
        width: pose.width,
        height: pose.height,
        pixelToPatient,
        patientToPixel,
        spacing: [pose.spacingColMm, pose.spacingRowMm],
        frameOfReferenceUid: volume.header.frameOfReferenceUid
      },
      layers: [
        {
          key: 'image',
          dtype: 'float32',
          channels: 1,
          byteOffset: 0,
          byteLength: out.byteLength,
          unit: volume.header.unit,
          monochrome1: volume.header.monochrome1
        }
      ],
      metadata: {
        viewId: meta.viewId,
        seriesId: volume.header.seriesId,
        viewType: meta.viewType ?? 'MPR',
        window_info: {
          ww: meta.windowWidth ?? 400,
          wl: meta.windowCenter ?? 40
        },
        color: {
          pseudocolorPreset: meta.pseudocolorPreset ?? 'bw'
        },
        quantitativeFullResRequired: volume.header.quantitativeFullResRequired
      } as Record<string, unknown>
    }
  } as unknown as SliceFrame
}
