import type { Matrix4 } from '../slice/protocol'

export interface VolumeHeader {
  protocol: 'volume-v1'
  seriesId: string
  dataVersion: string
  byteOrder: 'little'
  dtype: 'float32' | 'int16'
  shapeKji: readonly [number, number, number]
  fullShapeKji: readonly [number, number, number]
  lodStrideKji: readonly [number, number, number]
  kjiToPatient: Matrix4
  patientToKji: Matrix4
  frameOfReferenceUid: string | null
  unit: string | null
  rescaleSlope: number
  rescaleIntercept: number
  monochrome1: boolean
  byteLength: number
  quantitativeFullResRequired: boolean
}

export interface VolumeData {
  header: VolumeHeader
  voxels: Float32Array
  byteLength: number
}

export const DEFAULT_DESKTOP_VOLUME_BUDGET_BYTES = 256 * 1024 * 1024
export const DEFAULT_MOBILE_VOLUME_BUDGET_BYTES = 96 * 1024 * 1024

function defaultBudgetBytes(): number {
  return typeof navigator !== 'undefined' && /Android|iPhone|iPad|Mobile/i.test(navigator.userAgent)
    ? DEFAULT_MOBILE_VOLUME_BUDGET_BYTES
    : DEFAULT_DESKTOP_VOLUME_BUDGET_BYTES
}

function isFiniteMatrix4(matrix: Matrix4 | null | undefined): matrix is Matrix4 {
  return (
    Array.isArray(matrix) &&
    matrix.length === 4 &&
    matrix.every((row) => Array.isArray(row) && row.length === 4 && row.every(Number.isFinite))
  )
}

function isPositiveTriple(value: readonly number[] | undefined): value is readonly [number, number, number] {
  return (
    Array.isArray(value) &&
    value.length === 3 &&
    value.every((n) => Number.isSafeInteger(n) && n > 0)
  )
}

export function decodeHttpVolume(
  buffer: ArrayBuffer,
  maxBudgetBytes: number = defaultBudgetBytes()
): VolumeData {
  if (buffer.byteLength < 4) throw new Error('Truncated volume header')
  const headerLength = new DataView(buffer).getUint32(0, true)
  if (headerLength < 2 || headerLength > 4 * 1024 * 1024 || headerLength + 4 > buffer.byteLength) {
    throw new Error('Invalid volume header length')
  }
  const header = JSON.parse(
    new TextDecoder('utf-8', { fatal: true }).decode(new Uint8Array(buffer, 4, headerLength))
  ) as VolumeHeader

  if (
    header?.protocol !== 'volume-v1' ||
    header.byteOrder !== 'little' ||
    !header.seriesId ||
    !header.dataVersion ||
    (header.dtype !== 'float32' && header.dtype !== 'int16') ||
    !isPositiveTriple(header.shapeKji) ||
    !isPositiveTriple(header.fullShapeKji) ||
    !isPositiveTriple(header.lodStrideKji) ||
    !isFiniteMatrix4(header.kjiToPatient) ||
    !isFiniteMatrix4(header.patientToKji) ||
    !Number.isFinite(header.rescaleSlope) ||
    !Number.isFinite(header.rescaleIntercept)
  ) {
    throw new Error('Invalid volume-v1 header')
  }

  const voxelCount = header.shapeKji[0] * header.shapeKji[1] * header.shapeKji[2]
  const itemSize = header.dtype === 'float32' ? 4 : 2
  const expectedByteLength = voxelCount * itemSize
  const payload = new Uint8Array(buffer, headerLength + 4)
  if (header.byteLength !== expectedByteLength || payload.byteLength !== expectedByteLength) {
    throw new Error('Invalid volume payload length')
  }

  // Enforce peak byte budget BEFORE allocating Float32 voxel storage.
  const float32ByteLength = voxelCount * 4
  if (float32ByteLength > maxBudgetBytes) {
    throw new Error(`Volume size (${float32ByteLength} bytes) exceeds budget (${maxBudgetBytes} bytes)`)
  }

  const view = new DataView(payload.buffer, payload.byteOffset, payload.byteLength)
  const voxels = new Float32Array(voxelCount)
  const slope = header.rescaleSlope
  const intercept = header.rescaleIntercept
  if (header.dtype === 'float32') {
    for (let i = 0; i < voxelCount; i++) {
      voxels[i] = view.getFloat32(i * 4, true) * slope + intercept
    }
  } else {
    for (let i = 0; i < voxelCount; i++) {
      voxels[i] = view.getInt16(i * 2, true) * slope + intercept
    }
  }
  return {
    header,
    voxels,
    byteLength: float32ByteLength
  }
}

export function requiresFullResQuantification(volume: VolumeData): boolean {
  return volume.header.quantitativeFullResRequired || volume.header.lodStrideKji.some((stride) => stride > 1)
}

export class VolumeBudgetManager {
  private readonly entries = new Map<string, VolumeData>()
  private usedBytes = 0

  constructor(readonly maxBytes: number = defaultBudgetBytes()) {}

  get totalBytes(): number {
    return this.usedBytes
  }

  get size(): number {
    return this.entries.size
  }

  get(key: string): VolumeData | undefined {
    const found = this.entries.get(key)
    if (!found) return undefined
    this.entries.delete(key)
    this.entries.set(key, found)
    return found
  }

  put(key: string, volume: VolumeData): void {
    if (volume.byteLength > this.maxBytes) {
      throw new Error(`Volume exceeds cache budget (${volume.byteLength} > ${this.maxBytes})`)
    }
    this.delete(key)
    while (this.usedBytes + volume.byteLength > this.maxBytes && this.entries.size > 0) {
      const oldestKey = this.entries.keys().next().value
      if (oldestKey === undefined) break
      this.delete(oldestKey)
    }
    this.entries.set(key, volume)
    this.usedBytes += volume.byteLength
  }

  delete(key: string): boolean {
    const existing = this.entries.get(key)
    if (!existing) return false
    this.usedBytes -= existing.byteLength
    this.entries.delete(key)
    return true
  }

  evictAll(): void {
    this.entries.clear()
    this.usedBytes = 0
  }
}
