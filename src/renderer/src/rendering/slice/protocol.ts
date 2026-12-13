import type { AnnotationOverlay, ViewImageResponse } from '../../types/viewer'
import type { CprGeometry } from './cpr'
import type { CprPatientPlane } from '@shared/generated/backendApi'
export type { CprPatientPlane } from '@shared/generated/backendApi'

export interface PatientCrosshair {
  center: Point3
  horizontal: Point3
  vertical: Point3
  horizontalSlab: Point3 | null
  verticalSlab: Point3 | null
}

export type Point3 = readonly [number, number, number]
export type Matrix4 = readonly (readonly [number, number, number, number])[]
export interface SliceGeometry {
  width: number
  height: number
  pixelToPatient: Matrix4 | null
  patientToPixel: Matrix4 | null
  spacing: readonly [number, number] | null
  frameOfReferenceUid: string | null
}
export interface SliceLayer {
  key: 'image' | 'ct' | 'pet'
  dtype: 'float32' | 'uint8'
  channels: 1 | 3
  byteOffset: number
  byteLength: number
  unit: string | null
  monochrome1: boolean
}
export interface VoiLut {
  first: number
  values: readonly number[]
}

export interface SliceHeader {
  protocol: 'slice-v1'
  viewId: string
  requestId: string
  generation: number
  frameId: string
  dataVersion: string
  byteOrder: 'little'
  geometry: SliceGeometry
  layers: SliceLayer[]
  metadata: Partial<ViewImageResponse> & {
    windowFunction?: 'LINEAR' | 'LINEAR_EXACT' | 'SIGMOID' | 'LUT'
    voiLut?: VoiLut
    presentationPolylines?: { measurementId: string; pixelPoints: [number, number][]; labelLines: string[] }[]
    presentationAnnotations?: (Pick<AnnotationOverlay, 'annotationId' | 'toolType' | 'text' | 'color' | 'size'> & {
      pixelPoints: [number, number][]
    })[]
    cprPixelFingerprint?: string
    cprReference?: {offset:number; minOffset:number; maxOffset:number; spacingMm:number; centerPatient:Point3; pose?:CprPatientPlane}; cpr?: CprGeometry; fusionSourceUids?: { ct: string | null; pet: string | null }; studyInstanceUid?: string | null; seriesInstanceUid?: string | null; seriesId?: string; viewGroupId?: string; viewType?: string; sourceSopInstanceUid?: string | null; sourceInstanceContentKey?: string | null; quantitativeFullResRequired?: boolean; sourceFrameNumber?: number | null; referenceSopInstanceUid?: string | null; modality?: string; crosshairPatient?: PatientCrosshair | null; numericNavigationGeneration?: number; mprSamplingRevision?: number }
}
export interface SliceFrame {
  header: SliceHeader
  layers: Array<{ descriptor: SliceLayer; values: Float32Array | Uint8Array }>
  byteLength: number
}
export interface SliceRequest {
  protocol: 'slice-v1'
  viewId: string
  requestId: string
  generation: number
  sliceIndex?: number
  expectedMprRevision?: number
}

const MAX_FRAME_BYTES = 128 * 1024 * 1024
const finiteMatrix = (matrix: Matrix4 | null): boolean => matrix === null ||
  (Array.isArray(matrix) && matrix.length === 4 && matrix.every(row => Array.isArray(row) && row.length === 4 && row.every(Number.isFinite)))

export function decodeSlice(header: SliceHeader, payload: ArrayBuffer | Uint8Array): SliceFrame {
  const bytes = payload instanceof Uint8Array ? payload : new Uint8Array(payload)
  const geometry = header?.geometry
  if (header?.protocol !== 'slice-v1' || header.byteOrder !== 'little' || !geometry ||
      !Number.isSafeInteger(geometry.width) || !Number.isSafeInteger(geometry.height) || geometry.width <= 0 || geometry.height <= 0 ||
      !finiteMatrix(geometry.pixelToPatient) || !finiteMatrix(geometry.patientToPixel) ||
      !Array.isArray(header.layers) || header.layers.length < 1 || header.layers.length > 2 ||
      bytes.byteLength > MAX_FRAME_BYTES || !Number.isSafeInteger(header.generation) || header.generation < 0 ||
      !header.frameId || !header.viewId || !header.metadata) throw new Error('Invalid slice-v1 frame')
  if ((geometry.pixelToPatient === null) !== (geometry.patientToPixel === null) ||
      (geometry.spacing !== null && (!Array.isArray(geometry.spacing) || geometry.spacing.length !== 2 ||
        !geometry.spacing.every(value => Number.isFinite(value) && value > 0)))) throw new Error('Invalid slice geometry')
  let offset = 0
  const keys = new Set<string>()
  const layers = header.layers.map(descriptor => {
    const scalar = descriptor.dtype === 'float32' && descriptor.channels === 1
    const rgb = descriptor.dtype === 'uint8' && descriptor.channels === 3
    const expected = geometry.width * geometry.height * (scalar ? 4 : 3)
    if ((!scalar && !rgb) || !['image', 'ct', 'pet'].includes(descriptor.key) || keys.has(descriptor.key) ||
        descriptor.byteOffset !== offset || descriptor.byteLength !== expected || expected > MAX_FRAME_BYTES ||
        offset + expected > bytes.length) throw new Error('Invalid slice layer layout')
    keys.add(descriptor.key)
    const part = bytes.slice(offset, offset + expected)
    offset += expected
    let values: Float32Array | Uint8Array = part
    if (scalar) {
      values = new Float32Array(expected / 4)
      const view = new DataView(part.buffer)
      for (let index = 0; index < values.length; index++) values[index] = view.getFloat32(index * 4, true)
    }
    return { descriptor, values }
  })
  if (offset !== bytes.length) throw new Error('Unexpected slice trailing bytes')
  const { voiLut, windowFunction, viewType } = header.metadata
  if (voiLut !== undefined || windowFunction === 'LUT') {
    if (!voiLut || viewType !== 'Stack' || layers.length !== 1 ||
        layers[0].descriptor.key !== 'image' || layers[0].descriptor.channels !== 1 ||
        layers[0].descriptor.unit === 'source' || !Number.isInteger(voiLut.first) ||
        voiLut.first < -32768 || voiLut.first > 65535 ||
        !Array.isArray(voiLut.values) || !voiLut.values.length || voiLut.values.length > 65536 ||
        !voiLut.values.every(value => Number.isInteger(value) && value >= 0 && value <= 255)) {
      throw new Error('Invalid Stack VOI LUT')
    }
    // Include the retained JSON number array when enforcing the slice cache budget.
    offset += voiLut.values.length * 8
  }
  return { header, layers, byteLength: offset }
}

export function decodeHttpSlice(buffer: ArrayBuffer): SliceFrame {
  if (buffer.byteLength < 4) throw new Error('Truncated slice header')
  const size = new DataView(buffer).getUint32(0, true)
  if (size < 2 || size > 4 * 1024 * 1024 || size + 4 > buffer.byteLength) throw new Error('Invalid slice header length')
  const header = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(new Uint8Array(buffer, 4, size))) as SliceHeader
  return decodeSlice(header, new Uint8Array(buffer, size + 4))
}
