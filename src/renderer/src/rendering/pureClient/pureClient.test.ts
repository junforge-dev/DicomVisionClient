import { describe, expect, it, vi } from 'vitest'
import { ImagingModeController, type ViewportSemanticSnapshot } from '../modes/imagingMode'
import { PureClientError, parsePureClientDicom } from './dicomReader'
import { createPureClientProvider, loadLocalDicomBuffer } from './pureClientProvider'

type ExplicitElement = {
  group: number
  element: number
  vr: string
  value: Uint8Array
}

const LONG_VRS = new Set(['OB', 'OD', 'OF', 'OL', 'OV', 'OW', 'SQ', 'SV', 'UC', 'UN', 'UR', 'UT'])

function asciiBytes(text: string, padChar = ' '): Uint8Array {
  const raw = new TextEncoder().encode(text)
  if (raw.length % 2 === 0) return raw
  const padded = new Uint8Array(raw.length + 1)
  padded.set(raw)
  padded[raw.length] = padChar.charCodeAt(0)
  return padded
}

function uint16Bytes(value: number): Uint8Array {
  const out = new Uint8Array(2)
  new DataView(out.buffer).setUint16(0, value, true)
  return out
}

function int16ArrayBytes(values: number[]): Uint8Array {
  const out = new Uint8Array(values.length * 2)
  const view = new DataView(out.buffer)
  values.forEach((v, idx) => view.setInt16(idx * 2, v, true))
  return out
}

function buildPart10Dicom(elements: ExplicitElement[]): ArrayBuffer {
  const chunks: Uint8Array[] = []
  const preamble = new Uint8Array(132)
  preamble.set(new TextEncoder().encode('DICM'), 128)
  chunks.push(preamble)

  for (const item of elements) {
    const isLong = LONG_VRS.has(item.vr)
    const header = new Uint8Array(isLong ? 12 : 8)
    const hv = new DataView(header.buffer)
    hv.setUint16(0, item.group, true)
    hv.setUint16(2, item.element, true)
    header.set(new TextEncoder().encode(item.vr), 4)
    if (isLong) {
      hv.setUint16(6, 0, true)
      hv.setUint32(8, item.value.byteLength, true)
    } else {
      hv.setUint16(6, item.value.byteLength, true)
    }
    chunks.push(header, item.value)
  }

  const total = chunks.reduce((sum, c) => sum + c.byteLength, 0)
  const out = new Uint8Array(total)
  let offset = 0
  for (const c of chunks) {
    out.set(c, offset)
    offset += c.byteLength
  }
  return out.buffer
}

function makeWhitelistedCtDicom(overrides: {
  transferSyntaxUid?: string
  photometric?: string
  samplesPerPixel?: number
  numberOfFrames?: string
  includeIpp?: boolean
  rows?: number
  cols?: number
  invalidWindow?: boolean
  imageType?: string
  energy?: string
  modality?: string
  slope?: string | null
  intercept?: string | null
  rescaleType?: string
  signedMr?: boolean
} = {}): ArrayBuffer {
  const rows = overrides.rows ?? 4
  const cols = overrides.cols ?? 4
  const pixels = overrides.signedMr ? [0x800, 0x801, 0xfff, 0, 1] : Array.from({ length: rows * cols }, (_, idx) => idx + 100)
  const elements: ExplicitElement[] = [
    { group: 0x0002, element: 0x0010, vr: 'UI', value: asciiBytes(overrides.transferSyntaxUid ?? '1.2.840.10008.1.2.1', '\0') },
    { group: 0x0008, element: 0x0016, vr: 'UI', value: asciiBytes('1.2.840.10008.5.1.4.1.1.2', '\0') },
    ...(overrides.imageType !== undefined
      ? [{ group: 0x0008, element: 0x0008, vr: 'CS', value: asciiBytes(overrides.imageType) }]
      : []),
    { group: 0x0008, element: 0x0018, vr: 'UI', value: asciiBytes('2.25.901', '\0') },
    { group: 0x0008, element: 0x0060, vr: 'CS', value: asciiBytes(overrides.modality ?? (overrides.signedMr ? 'MR' : 'CT')) },
    ...(overrides.energy !== undefined
      ? [{ group: 0x0018, element: 0x9361, vr: 'CS', value: asciiBytes(overrides.energy) }]
      : []),
    { group: 0x0020, element: 0x000e, vr: 'UI', value: asciiBytes('2.25.900', '\0') },
    ...(overrides.includeIpp !== false
      ? [
          { group: 0x0020, element: 0x0032, vr: 'DS', value: asciiBytes('10\\20\\30') },
          { group: 0x0020, element: 0x0037, vr: 'DS', value: asciiBytes('1\\0\\0\\0\\1\\0') }
        ]
      : []),
    { group: 0x0020, element: 0x0052, vr: 'UI', value: asciiBytes('2.25.1', '\0') },
    { group: 0x0028, element: 0x0002, vr: 'US', value: uint16Bytes(overrides.samplesPerPixel ?? 1) },
    { group: 0x0028, element: 0x0004, vr: 'CS', value: asciiBytes(overrides.photometric ?? 'MONOCHROME2') },
    ...(overrides.numberOfFrames
      ? [{ group: 0x0028, element: 0x0008, vr: 'IS', value: asciiBytes(overrides.numberOfFrames) }]
      : []),
    { group: 0x0028, element: 0x0010, vr: 'US', value: uint16Bytes(rows) },
    { group: 0x0028, element: 0x0011, vr: 'US', value: uint16Bytes(cols) },
    { group: 0x0028, element: 0x0030, vr: 'DS', value: asciiBytes('0.9\\0.4') },
    { group: 0x0028, element: 0x0100, vr: 'US', value: uint16Bytes(16) },
    { group: 0x0028, element: 0x0103, vr: 'US', value: uint16Bytes(1) },
    { group: 0x0028, element: 0x1050, vr: 'DS', value: asciiBytes('40') },
    { group: 0x0028, element: 0x1051, vr: 'DS', value: asciiBytes('400') },
    ...(overrides.intercept === null
      ? [] : [{ group: 0x0028, element: 0x1052, vr: 'DS', value: asciiBytes(overrides.intercept ?? '-1024') }]),
    ...(overrides.slope === null
      ? [] : [{ group: 0x0028, element: 0x1053, vr: 'DS', value: asciiBytes(overrides.slope ?? '2') }]),
    ...(overrides.rescaleType === undefined
      ? [] : [{ group: 0x0028, element: 0x1054, vr: 'LO', value: asciiBytes(overrides.rescaleType) }]),
    { group: 0x7fe0, element: 0x0010, vr: 'OW', value: int16ArrayBytes(pixels) }
  ]
  if (overrides.signedMr) {
    const withoutWindow = elements.filter(el => el.group !== 0x0028 || ![0x1050,0x1051,0x1052,0x1053].includes(el.element))
    withoutWindow.splice(-1, 0,
      {group:0x0028, element:0x0101, vr:'US', value:uint16Bytes(12)},
      {group:0x0028, element:0x0102, vr:'US', value:uint16Bytes(11)},
      {group:0x0028, element:0x0120, vr:'SS', value:int16ArrayBytes([-2048])},
      {group:0x0028, element:0x0121, vr:'SS', value:int16ArrayBytes([-2047])},
      {group:0x0028, element:0x1053, vr:'DS', value:asciiBytes('0.001')})
    if (overrides.invalidWindow) withoutWindow.splice(-1,0,
      {group:0x0028, element:0x1051, vr:'DS', value:asciiBytes('0')},
      {group:0x0028, element:0x1050, vr:'DS', value:asciiBytes('40')})
    return buildPart10Dicom(withoutWindow)
  }
  return buildPart10Dicom(elements)
}

describe('Pure Client Part-10 DICOM parser and zero-network provider', () => {
  it('decodes whitelisted single-frame CT with rescale and golden LPS mapping', () => {
    const doc = parsePureClientDicom(makeWhitelistedCtDicom())
    expect(doc.geometryKind).toBe('planar')
    expect(doc.frame.header.protocol).toBe('slice-v1')
    const values = doc.frame.layers[0].values as Float32Array
    expect(values[0]).toBe(100 * 2 - 1024)
    expect(values[1]).toBe(101 * 2 - 1024)

    // Verify (col=3, row=2) -> (11.2, 21.8, 30.0) mm
    const m = doc.frame.header.geometry.pixelToPatient!
    expect(m[0][0] * 3 + m[0][1] * 2 + m[0][3]).toBeCloseTo(11.2, 9)
    expect(m[1][0] * 3 + m[1][1] * 2 + m[1][3]).toBeCloseTo(21.8, 9)
    expect(m[2][0] * 3 + m[2][1] * 2 + m[2][3]).toBeCloseTo(30.0, 9)
  })

  it.each([false, true])('sign-extends stored bits and windows valid MR samples (invalid window %s)', invalidWindow => {
    const doc = parsePureClientDicom(makeWhitelistedCtDicom({ rows:1, cols:5, signedMr:true, invalidWindow }))
    const [layer] = doc.frame.layers
    expect(Array.from(layer.values.slice(0,2))).toEqual([NaN, NaN])
    expect(layer.values[2]).toBeCloseTo(-.001)
    expect(layer.values[4]).toBeCloseTo(.001)
    expect(layer.descriptor.unit).toBe('a.u.')
    expect(doc.frame.header.metadata.window_info?.ww).toBeCloseTo(.00196,6)
    expect(doc.frame.header.metadata.window_info?.wl).toBeCloseTo(0)
  })

  const original = 'ORIGINAL\\PRIMARY\\AXIAL'
  it.each([
    [{}, 'a.u.'],
    [{ imageType: 'ORIGINAL\\PRIMARY' }, 'a.u.'],
    [{ imageType: 'ORIGINAL\\PRIMARY\\SCOUT' }, 'a.u.'],
    [{ imageType: 'ORIGINAL\\PRIMARY\\LOCALIZER' }, 'a.u.'],
    [{ imageType: original, energy: 'YES' }, 'a.u.'],
    [{ imageType: original, energy: '' }, 'a.u.'],
    [{ imageType: original }, 'HU'],
    [{ imageType: original, energy: 'NO' }, 'HU'],
    [{ rescaleType: 'HU' }, 'HU'],
    [{ rescaleType: 'PCT', imageType: original }, '%'],
    [{ rescaleType: 'MGML' }, 'mg/mL'],
    [{ rescaleType: 'US' }, 'a.u.'],
    [{ rescaleType: 'US', modality: '' }, null],
    [{ rescaleType: 'HU', modality: '' }, null]
  ] as const)('requires an identifiable source for the unit of %j', (overrides, expected) => {
    const { frame } = parsePureClientDicom(makeWhitelistedCtDicom(overrides))
    expect(frame.layers[0].descriptor.unit).toBe(expected)
    expect(frame.layers[0].values[0]).toBe(-824)
  })

  it.each([
    { slope: null }, { intercept: null }, { slope: null, intercept: null }, { slope: '0' },
    { slope: '2\\1' }, { intercept: '\\3' }, { intercept: 'NaN' }, { slope: '0x10' }
  ])('keeps stored CT values without a valid transform %j even with explicit HU', (transform) => {
    const { frame } = parsePureClientDicom(makeWhitelistedCtDicom({
      imageType: original, rescaleType: 'HU', ...transform
    }))
    expect(frame.layers[0].descriptor.unit).toBe('a.u.')
    expect(frame.layers[0].values[0]).toBe(100)
    expect(frame.layers[0].values[1]).toBe(101)
  })

  it('uses arbitrary units for derived CT without an explicit HU rescale type', () => {
    expect(parsePureClientDicom(makeWhitelistedCtDicom({ imageType: 'DERIVED\\SECONDARY\\AXIAL' })).frame.layers[0].descriptor.unit).toBe('a.u.')
  })

  it('produces UnreferencedGeometry when IPP/IOP is missing and preserves MONOCHROME1 flag', () => {
    const doc = parsePureClientDicom(makeWhitelistedCtDicom({ photometric: 'MONOCHROME1', includeIpp: false }))
    expect(doc.geometryKind).toBe('unreferenced')
    expect(doc.frame.header.geometry.pixelToPatient).toBeNull()
    expect(doc.frame.header.geometry.patientToPixel).toBeNull()
    expect(doc.frame.layers[0].descriptor.monochrome1).toBe(true)
  })

  it('enforces first-batch whitelist and memory budget', () => {
    expect(() => parsePureClientDicom(makeWhitelistedCtDicom({ transferSyntaxUid: '1.2.840.10008.1.2.4.90' }))).toThrow(
      PureClientError
    )
    try {
      parsePureClientDicom(makeWhitelistedCtDicom({ transferSyntaxUid: '1.2.840.10008.1.2.4.90' }))
    } catch (error) {
      expect((error as PureClientError).code).toBe('unsupported-transfer-syntax')
    }

    try {
      parsePureClientDicom(makeWhitelistedCtDicom({ samplesPerPixel: 3, photometric: 'RGB' }))
    } catch (error) {
      expect((error as PureClientError).code).toBe('unsupported-photometric')
    }

    try {
      parsePureClientDicom(makeWhitelistedCtDicom({ numberOfFrames: '3' }))
    } catch (error) {
      expect((error as PureClientError).code).toBe('unsupported-multiframe')
    }

    try {
      parsePureClientDicom(makeWhitelistedCtDicom({ rows: 8, cols: 8 }), { maxBytes: 128 })
    } catch (error) {
      expect((error as PureClientError).code).toBe('memory-budget-exceeded')
    }
  })

  it('binds one proven stack instance within the server series and rejects same-UID different bytes', async () => {
    const buffer = makeWhitelistedCtDicom()
    const local = parsePureClientDicom(buffer, { viewId:'view' })
    const header = { ...local.frame.header, dataVersion:'volume::server-series', metadata:{
      ...local.frame.header.metadata, seriesId:'registered-series', slice_info:{ current:4, total:8 } } }
    const docs = new Map()
    const verified = loadLocalDicomBuffer('view', buffer, { sourceFrame:header, documents:docs })
    const controller = new ImagingModeController('hybrid-plane')
    controller.registerProvider(createPureClientProvider({ documents:docs }))
    const snap: ViewportSemanticSnapshot = {
      viewId:'view', seriesId:'registered-series', viewType:'Stack', sourceIdentity:local.sopInstanceUid!,
      sourceInstanceContentKey: header.metadata.sourceInstanceContentKey, dataVersion:header.dataVersion,
      frameId:null, sliceIndex:4, patientCenterLps:null, geometryKind:'planar', windowWidth:null,
      windowCenter:null, pseudocolorPreset:null, petUnit:'HU',
      transform:{ zoom:1,panX:0,panY:0,rotationDegrees:0,flipX:false,flipY:false }, measurementCount:0
    }
    expect((await controller.switchMode('pure-client',[snap])).ok).toBe(true)
    expect((await controller.switchMode('pure-client',[{...snap,sliceIndex:5}],{force:true})).ok).toBe(false)
    const changed = buffer.slice(0)
    const bytes = new Uint8Array(changed)
    bytes[bytes.length - 2] ^= 1
    expect(() => loadLocalDicomBuffer('view',changed,{sourceFrame:header,documents:docs})).toThrow(/confirmed source/)
    expect(docs.get('view')).toBe(verified)
  })

  it('emits zero outbound network requests or telemetry during Pure Client load and activation', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch')
    const beaconSpy = vi.fn(() => true)
    const origSendBeacon = navigator.sendBeacon
    Object.defineProperty(navigator, 'sendBeacon', { configurable: true, value: beaconSpy })

    const documents = new Map()
    const doc = loadLocalDicomBuffer('local-view-1', makeWhitelistedCtDicom(), { documents })
    const controller = new ImagingModeController('remote')
    controller.registerProvider(createPureClientProvider({ documents }))

    const snap: ViewportSemanticSnapshot = {
      viewId: 'local-view-1',
      seriesId: doc.seriesInstanceUid ?? 'local-series',
      viewType: 'Stack',
      sourceIdentity: 'local-file',
      dataVersion: doc.frame.header.dataVersion,
      frameId: doc.frame.header.frameId,
      sliceIndex: 0,
      patientCenterLps: [10, 20, 30],
      geometryKind: 'planar',
      windowWidth: 400,
      windowCenter: 40,
      pseudocolorPreset: 'bw',
      petUnit: 'HU',
      transform: { zoom: 1, panX: 0, panY: 0, rotationDegrees: 0, flipX: false, flipY: false },
      measurementCount: 0
    }

    try {
      const switched = await controller.switchMode('pure-client', [snap])
      expect(switched.ok).toBe(true)
      expect(controller.mode.value).toBe('pure-client')
      expect(fetchSpy).not.toHaveBeenCalled()
      expect(beaconSpy).not.toHaveBeenCalled()
    } finally {
      fetchSpy.mockRestore()
      Object.defineProperty(navigator, 'sendBeacon', { configurable: true, value: origSendBeacon })
    }
  })
})
