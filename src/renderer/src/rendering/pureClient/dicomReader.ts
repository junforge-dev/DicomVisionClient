import type { Matrix4, SliceFrame } from '../slice/protocol'
import { invertMatrix4 } from '../volume/reslicer'

export type PureClientErrorCode =
  | 'invalid-dicom'
  | 'unsupported-transfer-syntax'
  | 'unsupported-photometric'
  | 'unsupported-multiframe'
  | 'unsupported-bit-depth'
  | 'memory-budget-exceeded'

export class PureClientError extends Error {
  constructor(
    readonly code: PureClientErrorCode,
    message: string
  ) {
    super(message)
    this.name = 'PureClientError'
  }
}

export interface PureClientSliceDocument {
  transferSyntaxUid: string
  sopInstanceUid: string | null
  seriesInstanceUid: string | null
  modality: string
  photometricInterpretation: 'MONOCHROME1' | 'MONOCHROME2'
  geometryKind: 'planar' | 'unreferenced'
  frame: SliceFrame
}

export interface ParsePureClientDicomOptions {
  viewId?: string
  maxBytes?: number
}

const DEFAULT_PURE_CLIENT_MAX_BYTES = 64 * 1024 * 1024

const UNCOMPRESSED_TRANSFER_SYNTAXES = new Set([
  '1.2.840.10008.1.2', // Implicit VR Little Endian
  '1.2.840.10008.1.2.1', // Explicit VR Little Endian
  '1.2.840.10008.1.2.2' // Explicit VR Big Endian
])

const LONG_EXPLICIT_VRS = new Set(['OB', 'OD', 'OF', 'OL', 'OV', 'OW', 'SQ', 'SV', 'UC', 'UN', 'UR', 'UT'])
const STRING_VRS = new Set([
  'AE', 'AS', 'CS', 'DA', 'DS', 'DT', 'IS', 'LO', 'LT', 'PN', 'SH', 'ST', 'TM', 'UC', 'UI', 'UR', 'UT'
])

interface ParsedTags {
  transferSyntaxUid: string
  sopInstanceUid: string | null
  seriesInstanceUid: string | null
  modality: string
  rows: number | null
  columns: number | null
  samplesPerPixel: number | null
  photometricInterpretation: string | null
  numberOfFrames: number
  bitsAllocated: number | null
  pixelRepresentation: number
  pixelSpacing: [number, number] | null
  imagePositionPatient: [number, number, number] | null
  imageOrientationPatient: [number, number, number, number, number, number] | null
  frameOfReferenceUid: string | null
  windowWidth: number | null
  windowCenter: number | null
  rescaleSlope: number
  rescaleIntercept: number
  rescaleType: string | null
  pixelDataOffset: number | null
  pixelDataLength: number | null
  pixelDataLittleEndian: boolean
}

function readAscii(bytes: Uint8Array, offset: number, length: number): string {
  return new TextDecoder('latin1').decode(bytes.subarray(offset, offset + length)).replace(/\0+$/g, '').trim()
}

function parseDsList(raw: string): number[] | null {
  if (!raw) return null
  const parts = raw.split('\\').map((item) => Number(item.trim()))
  return parts.every(Number.isFinite) ? parts : null
}

function parseDicomTags(buffer: ArrayBuffer): ParsedTags {
  const bytes = new Uint8Array(buffer)
  if (bytes.byteLength < 132 || readAscii(bytes, 128, 4) !== 'DICM') {
    throw new PureClientError('invalid-dicom', 'Missing DICM Part-10 preamble')
  }
  const view = new DataView(buffer)
  let pos = 132

  const tags: ParsedTags = {
    transferSyntaxUid: '1.2.840.10008.1.2.1',
    sopInstanceUid: null,
    seriesInstanceUid: null,
    modality: '',
    rows: null,
    columns: null,
    samplesPerPixel: null,
    photometricInterpretation: null,
    numberOfFrames: 1,
    bitsAllocated: null,
    pixelRepresentation: 0,
    pixelSpacing: null,
    imagePositionPatient: null,
    imageOrientationPatient: null,
    frameOfReferenceUid: null,
    windowWidth: null,
    windowCenter: null,
    rescaleSlope: 1,
    rescaleIntercept: 0,
    rescaleType: null,
    pixelDataOffset: null,
    pixelDataLength: null,
    pixelDataLittleEndian: true
  }

  let transferSyntaxChecked = false

  while (pos + 8 <= bytes.byteLength) {
    const peekGroup = view.getUint16(pos, true)
    const littleEndian = peekGroup === 0x0002 ? true : tags.transferSyntaxUid !== '1.2.840.10008.1.2.2'
    if (peekGroup !== 0x0002 && !transferSyntaxChecked) {
      transferSyntaxChecked = true
      if (!UNCOMPRESSED_TRANSFER_SYNTAXES.has(tags.transferSyntaxUid)) {
        throw new PureClientError(
          'unsupported-transfer-syntax',
          `Compressed or unsupported TransferSyntaxUID: ${tags.transferSyntaxUid}`
        )
      }
    }

    const group = view.getUint16(pos, littleEndian)
    const element = view.getUint16(pos + 2, littleEndian)
    pos += 4

    const isImplicit = group !== 0x0002 && tags.transferSyntaxUid === '1.2.840.10008.1.2'
    let vr = ''
    let length = 0

    if (group === 0xfffe) {
      if (pos + 4 > bytes.byteLength) break
      length = view.getUint32(pos, littleEndian)
      pos += 4
      if (length !== 0xffffffff && length >= 0 && pos + length <= bytes.byteLength) {
        pos += length
      }
      continue
    }

    if (isImplicit) {
      if (pos + 4 > bytes.byteLength) break
      length = view.getUint32(pos, littleEndian)
      pos += 4
    } else {
      vr = readAscii(bytes, pos, 2)
      pos += 2
      if (LONG_EXPLICIT_VRS.has(vr)) {
        if (pos + 6 > bytes.byteLength) break
        pos += 2
        length = view.getUint32(pos, littleEndian)
        pos += 4
      } else {
        if (pos + 2 > bytes.byteLength) break
        length = view.getUint16(pos, littleEndian)
        pos += 2
      }
    }

    if (length === 0xffffffff) {
      if (group === 0x7fe0 && element === 0x0010) {
        if (!UNCOMPRESSED_TRANSFER_SYNTAXES.has(tags.transferSyntaxUid)) {
          throw new PureClientError(
            'unsupported-transfer-syntax',
            `Encapsulated PixelData rejected for ${tags.transferSyntaxUid}`
          )
        }
        throw new PureClientError('invalid-dicom', 'Undefined-length PixelData is not supported')
      }
      continue
    }
    if (pos + length > bytes.byteLength) {
      throw new PureClientError('invalid-dicom', 'Truncated DICOM data element')
    }

    if (group === 0x7fe0 && element === 0x0010) {
      tags.pixelDataOffset = pos
      tags.pixelDataLength = length
      tags.pixelDataLittleEndian = littleEndian
      break
    }

    const tagKey = `${group.toString(16).padStart(4, '0')},${element.toString(16).padStart(4, '0')}`
    const asText = () => readAscii(bytes, pos, length)
    const asUint16 = () => (length >= 2 ? view.getUint16(pos, littleEndian) : null)

    switch (tagKey) {
      case '0002,0010':
        tags.transferSyntaxUid = asText()
        break
      case '0008,0018':
        tags.sopInstanceUid = asText() || null
        break
      case '0008,0060':
        tags.modality = asText().toUpperCase()
        break
      case '0020,000e':
        tags.seriesInstanceUid = asText() || null
        break
      case '0020,0032': {
        const vals = parseDsList(asText())
        if (vals && vals.length === 3) tags.imagePositionPatient = [vals[0], vals[1], vals[2]]
        break
      }
      case '0020,0037': {
        const vals = parseDsList(asText())
        if (vals && vals.length === 6) {
          tags.imageOrientationPatient = [vals[0], vals[1], vals[2], vals[3], vals[4], vals[5]]
        }
        break
      }
      case '0020,0052':
        tags.frameOfReferenceUid = asText() || null
        break
      case '0028,0002':
        tags.samplesPerPixel = asUint16()
        break
      case '0028,0004':
        tags.photometricInterpretation = asText().toUpperCase() || null
        break
      case '0028,0008': {
        const parsed = Number.parseInt(asText(), 10)
        if (Number.isFinite(parsed)) tags.numberOfFrames = parsed
        break
      }
      case '0028,0010':
        tags.rows = asUint16()
        break
      case '0028,0011':
        tags.columns = asUint16()
        break
      case '0028,0030': {
        const vals = parseDsList(asText())
        if (vals && vals.length >= 2 && vals[0] > 0 && vals[1] > 0) {
          tags.pixelSpacing = [vals[0], vals[1]]
        }
        break
      }
      case '0028,0100':
        tags.bitsAllocated = asUint16()
        break
      case '0028,0103':
        tags.pixelRepresentation = asUint16() ?? 0
        break
      case '0028,1050': {
        const vals = parseDsList(asText())
        if (vals && vals.length >= 1) tags.windowCenter = vals[0]
        break
      }
      case '0028,1051': {
        const vals = parseDsList(asText())
        if (vals && vals.length >= 1 && vals[0] > 0) tags.windowWidth = vals[0]
        break
      }
      case '0028,1052': {
        const vals = parseDsList(asText())
        if (vals && vals.length >= 1) tags.rescaleIntercept = vals[0]
        break
      }
      case '0028,1053': {
        const vals = parseDsList(asText())
        if (vals && vals.length >= 1) tags.rescaleSlope = vals[0]
        break
      }
      case '0028,1054':
        tags.rescaleType = asText() || null
        break
      default:
        void STRING_VRS
        break
    }

    pos += length
  }

  if (!UNCOMPRESSED_TRANSFER_SYNTAXES.has(tags.transferSyntaxUid)) {
    throw new PureClientError(
      'unsupported-transfer-syntax',
      `Compressed or unsupported TransferSyntaxUID: ${tags.transferSyntaxUid}`
    )
  }
  return tags
}

function buildPureClientGeometry(tags: ParsedTags): {
  kind: 'planar' | 'unreferenced'
  pixelToPatient: Matrix4 | null
  patientToPixel: Matrix4 | null
  spacing: readonly [number, number] | null
} {
  const spacing: readonly [number, number] | null = tags.pixelSpacing
    ? [tags.pixelSpacing[1], tags.pixelSpacing[0]]
    : null
  if (!tags.pixelSpacing || !tags.imageOrientationPatient || !tags.imagePositionPatient) {
    return { kind: 'unreferenced', pixelToPatient: null, patientToPixel: null, spacing }
  }
  const [rowSp, colSp] = tags.pixelSpacing
  const [rx, ry, rz, cx, cy, cz] = tags.imageOrientationPatient
  const [ox, oy, oz] = tags.imagePositionPatient
  // Cross(col/row basis): in DICOM IOP, first 3 = row direction (along columns i), next 3 = col direction (along rows j).
  const nx = ry * cz - rz * cy
  const ny = rz * cx - rx * cz
  const nz = rx * cy - ry * cx
  const normLen = Math.hypot(nx, ny, nz)
  if (!Number.isFinite(normLen) || normLen <= 1e-6) {
    return { kind: 'unreferenced', pixelToPatient: null, patientToPixel: null, spacing }
  }
  const pixelToPatient: Matrix4 = [
    [rx * colSp, cx * rowSp, nx / normLen, ox],
    [ry * colSp, cy * rowSp, ny / normLen, oy],
    [rz * colSp, cz * rowSp, nz / normLen, oz],
    [0, 0, 0, 1]
  ]
  return {
    kind: 'planar',
    pixelToPatient,
    patientToPixel: invertMatrix4(pixelToPatient),
    spacing
  }
}

export function parsePureClientDicom(
  buffer: ArrayBuffer,
  options: ParsePureClientDicomOptions = {}
): PureClientSliceDocument {
  const maxBytes = options.maxBytes ?? DEFAULT_PURE_CLIENT_MAX_BYTES
  const tags = parseDicomTags(buffer)

  if (tags.samplesPerPixel !== 1 || (tags.photometricInterpretation !== 'MONOCHROME1' && tags.photometricInterpretation !== 'MONOCHROME2')) {
    throw new PureClientError(
      'unsupported-photometric',
      `First-batch Pure Client requires single-channel monochrome, got SamplesPerPixel=${tags.samplesPerPixel}, Photometric=${tags.photometricInterpretation}`
    )
  }
  if (tags.numberOfFrames > 1) {
    throw new PureClientError(
      'unsupported-multiframe',
      `First-batch Pure Client supports single-frame DICOM only (NumberOfFrames=${tags.numberOfFrames})`
    )
  }
  if (tags.bitsAllocated !== 8 && tags.bitsAllocated !== 16) {
    throw new PureClientError('unsupported-bit-depth', `Unsupported BitsAllocated: ${tags.bitsAllocated}`)
  }
  if (!tags.rows || !tags.columns || tags.rows <= 0 || tags.columns <= 0 || tags.pixelDataOffset === null || tags.pixelDataLength === null) {
    throw new PureClientError('invalid-dicom', 'Missing image dimensions or PixelData')
  }

  const pixelCount = tags.rows * tags.columns
  const expectedFloatBytes = pixelCount * 4
  if (expectedFloatBytes > maxBytes) {
    throw new PureClientError(
      'memory-budget-exceeded',
      `Decoded slice buffer (${expectedFloatBytes} bytes) exceeds budget (${maxBytes} bytes)`
    )
  }
  const bytesPerSample = tags.bitsAllocated === 16 ? 2 : 1
  if (tags.pixelDataLength < pixelCount * bytesPerSample) {
    throw new PureClientError('invalid-dicom', 'PixelData shorter than Rows * Columns')
  }

  const view = new DataView(buffer, tags.pixelDataOffset, pixelCount * bytesPerSample)
  const values = new Float32Array(pixelCount)
  const slope = tags.rescaleSlope
  const intercept = tags.rescaleIntercept
  if (tags.bitsAllocated === 8) {
    for (let i = 0; i < pixelCount; i++) {
      const raw = tags.pixelRepresentation === 1 ? view.getInt8(i) : view.getUint8(i)
      values[i] = raw * slope + intercept
    }
  } else {
    const le = tags.pixelDataLittleEndian
    for (let i = 0; i < pixelCount; i++) {
      const raw = tags.pixelRepresentation === 1 ? view.getInt16(i * 2, le) : view.getUint16(i * 2, le)
      values[i] = raw * slope + intercept
    }
  }

  const geom = buildPureClientGeometry(tags)
  const viewId = options.viewId ?? 'pure-client-view'
  const frameId = `pure:${tags.sopInstanceUid ?? 'local'}:${tags.columns}x${tags.rows}`
  const dataVersion = `pure:${tags.seriesInstanceUid ?? 'local'}:${tags.sopInstanceUid ?? '0'}`
  const unit = tags.modality === 'CT' ? (tags.rescaleType ?? 'HU') : tags.rescaleType
  const monochrome1 = tags.photometricInterpretation === 'MONOCHROME1'

  const frame: SliceFrame = {
    header: {
      protocol: 'slice-v1',
      viewId,
      requestId: '',
      generation: 0,
      frameId,
      dataVersion,
      byteOrder: 'little',
      geometry: {
        width: tags.columns,
        height: tags.rows,
        pixelToPatient: geom.pixelToPatient,
        patientToPixel: geom.patientToPixel,
        spacing: geom.spacing,
        frameOfReferenceUid: tags.frameOfReferenceUid
      },
      layers: [
        {
          key: 'image',
          dtype: 'float32',
          channels: 1,
          byteOffset: 0,
          byteLength: values.byteLength,
          unit,
          monochrome1
        }
      ],
      metadata: {
        viewId,
        seriesId: tags.seriesInstanceUid ?? 'pure-client-series',
        viewType: 'Stack',
        modality: tags.modality,
        sourceSopInstanceUid: tags.sopInstanceUid,
        sourceFrameNumber: 1,
        window_info: {
          ww: tags.windowWidth ?? 400,
          wl: tags.windowCenter ?? 40
        },
        color: { pseudocolorPreset: 'bw' }
      }
    },
    layers: [
      {
        descriptor: {
          key: 'image',
          dtype: 'float32',
          channels: 1,
          byteOffset: 0,
          byteLength: values.byteLength,
          unit,
          monochrome1
        },
        values
      }
    ],
    byteLength: values.byteLength
  }

  return {
    transferSyntaxUid: tags.transferSyntaxUid,
    sopInstanceUid: tags.sopInstanceUid,
    seriesInstanceUid: tags.seriesInstanceUid,
    modality: tags.modality,
    photometricInterpretation: tags.photometricInterpretation,
    geometryKind: geom.kind,
    frame
  }
}
