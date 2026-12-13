import { describe, expect, it } from 'vitest'
import { ImagingModeController, type ViewportSemanticSnapshot } from '../modes/imagingMode'
import { createHybridVolumeProvider } from './hybridVolumeProvider'
import { VolumeBudgetManager, decodeHttpVolume, requiresFullResQuantification, type VolumeHeader } from './protocol'
import { buildPlaneMatrices, multiplyMatrix4, resliceVolumePlane } from './reslicer'

function encodeVolumeWire(header: VolumeHeader, voxels: Float32Array): ArrayBuffer {
  const jsonBytes = new TextEncoder().encode(JSON.stringify(header))
  const total = 4 + jsonBytes.byteLength + voxels.byteLength
  const out = new ArrayBuffer(total)
  new DataView(out).setUint32(0, jsonBytes.byteLength, true)
  new Uint8Array(out, 4, jsonBytes.byteLength).set(jsonBytes)
  const view = new DataView(out, 4 + jsonBytes.byteLength)
  for (let i = 0; i < voxels.length; i++) {
    view.setFloat32(i * 4, voxels[i], true)
  }
  return out
}

function makeTestVolume(nz = 6, ny = 8, nx = 8): ArrayBuffer {
  const kjiToPatient = [
    [0, 0, 0.4, 10],
    [0, 0.9, 0, 20],
    [2.5, 0, 0, 30],
    [0, 0, 0, 1]
  ] as const
  const patientToKji = [
    [0, 0, 1 / 2.5, -30 / 2.5],
    [0, 1 / 0.9, 0, -20 / 0.9],
    [1 / 0.4, 0, 0, -10 / 0.4],
    [0, 0, 0, 1]
  ] as const
  const voxels = new Float32Array(nz * ny * nx)
  for (let k = 0; k < nz; k++) {
    for (let j = 0; j < ny; j++) {
      for (let i = 0; i < nx; i++) {
        const px = 10 + 0.4 * i
        const py = 20 + 0.9 * j
        const pz = 30 + 2.5 * k
        voxels[k * ny * nx + j * nx + i] = px + 2 * py + 3 * pz
      }
    }
  }
  const header: VolumeHeader = {
    protocol: 'volume-v1',
    seriesId: 'series-1',
    dataVersion: 'vol-ver-1',
    byteOrder: 'little',
    dtype: 'float32',
    shapeKji: [nz, ny, nx],
    fullShapeKji: [nz, ny, nx],
    lodStrideKji: [1, 1, 1],
    kjiToPatient,
    patientToKji,
    frameOfReferenceUid: '2.25.1',
    unit: 'HU',
    rescaleSlope: 1,
    rescaleIntercept: 0,
    monochrome1: false,
    byteLength: voxels.byteLength,
    quantitativeFullResRequired: false
  }
  return encodeVolumeWire(header, voxels)
}

describe('Hybrid-Volume volume-v1 decoder, budget manager, and oblique reslicer', () => {
  it('decodes volume-v1 and enforces peak byte budget before allocation', () => {
    const wire = makeTestVolume(6, 8, 8)
    const volume = decodeHttpVolume(wire, 1024 * 1024)
    expect(volume.header.shapeKji).toEqual([6, 8, 8])
    expect(volume.byteLength).toBe(6 * 8 * 8 * 4)
    expect(requiresFullResQuantification(volume)).toBe(false)

    expect(() => decodeHttpVolume(wire, 512)).toThrow(/exceeds budget/)

    const budget = new VolumeBudgetManager(2048)
    budget.put('a', volume)
    budget.put('b', volume)
    expect(budget.size).toBe(1)
    expect(budget.get('a')).toBeUndefined()
    expect(budget.get('b')).toBe(volume)
  })

  it('matches quantitative Isotome MPR at missing neighbors, integer centers and bounds', () => {
    const volume = decodeHttpVolume(makeTestVolume(3, 3, 3))
    const identity = [[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0], [0, 0, 0, 1]] as const
    const grid = { ...volume, header: { ...volume.header, patientToKji: identity, kjiToPatient: identity } }
    grid.voxels.set(Array.from({ length: 27 }, (_, index) => index))
    grid.voxels[13] = NaN
    // Reference: isotome_core.sampling.reslice_plane with the server's
    // constant-NaN boundary and renormalize_missing=False.
    const cases: Array<[readonly [number, number, number], number]> = [
      [[.5, .5, .5], NaN],
      [[0, 0, 0], NaN], // the upper corner is missing even though its weight is zero
      [[2, .5, .5], 20],
      [[2, 2, 2], 26],
      [[2.0000005, 2, 2], 26],
      [[2.000002, 2, 2], NaN],
      [[-.0000005, 2, 2], 8],
      [[-.000002, 2, 2], NaN]
    ]
    for (const [centerPatient, expected] of cases) {
      const frame = resliceVolumePlane(grid, {
        centerPatient, rowDirectionPatient: [0, 1, 0], colDirectionPatient: [1, 0, 0],
        normalPatient: [0, 0, 1], width: 1, height: 1, spacingRowMm: 1, spacingColMm: 1
      }, { viewId: 'quantitative-mpr' })
      expect(frame.layers[0].values[0], String(centerPatient)).toBe(expected)
    }
  })

  it('matches golden LPS pixel-center mapping and oblique trilinear ground truth', () => {
    const { pixelToPatient, patientToPixel } = buildPlaneMatrices({
      centerPatient: [10 + 0.8, 20 + 1.8, 30],
      rowDirectionPatient: [0, 1, 0],
      colDirectionPatient: [1, 0, 0],
      normalPatient: [0, 0, 1],
      width: 5,
      height: 5,
      spacingRowMm: 0.9,
      spacingColMm: 0.4
    })
    // Pixel (col=3, row=2) -> (11.2, 21.8, 30.0) mm
    const p32 = [
      pixelToPatient[0][0] * 3 + pixelToPatient[0][1] * 2 + pixelToPatient[0][3],
      pixelToPatient[1][0] * 3 + pixelToPatient[1][1] * 2 + pixelToPatient[1][3],
      pixelToPatient[2][0] * 3 + pixelToPatient[2][1] * 2 + pixelToPatient[2][3]
    ]
    expect(p32[0]).toBeCloseTo(11.2, 9)
    expect(p32[1]).toBeCloseTo(21.8, 9)
    expect(p32[2]).toBeCloseTo(30.0, 9)
    const eye = multiplyMatrix4(pixelToPatient, patientToPixel)
    expect(eye[0][0]).toBeCloseTo(1, 9)
    expect(eye[1][1]).toBeCloseTo(1, 9)
    expect(eye[2][2]).toBeCloseTo(1, 9)

    const volume = decodeHttpVolume(makeTestVolume(6, 8, 8))
    const frame = resliceVolumePlane(
      volume,
      {
        centerPatient: [10 + 0.4 * 3.5, 20 + 0.9 * 3.5, 30 + 2.5 * 2.5],
        rowDirectionPatient: [0, 1, 0],
        colDirectionPatient: [1, 0, 0],
        normalPatient: [0, 0, 1],
        width: 4,
        height: 4,
        spacingRowMm: 0.9,
        spacingColMm: 0.4
      },
      { viewId: 'v-mpr' }
    )
    expect(frame.header.protocol).toBe('slice-v1')
    const values = frame.layers[0].values as Float32Array
    const geom = frame.header.geometry
    const m = geom.pixelToPatient!
    const col = 2
    const row = 1
    const wx = m[0][0] * col + m[0][1] * row + m[0][3]
    const wy = m[1][0] * col + m[1][1] * row + m[1][3]
    const wz = m[2][0] * col + m[2][1] * row + m[2][3]
    expect(values[row * 4 + col]).toBeCloseTo(wx + 2 * wy + 3 * wz, 3)
  })

  it('distinguishes slice positions, slab sampling, and LOD representations', () => {
    const volume = decodeHttpVolume(makeTestVolume())
    const pose = { centerPatient:[10,20,30], rowDirectionPatient:[0,1,0], colDirectionPatient:[1,0,0],
      normalPatient:[0,0,1], width:1, height:1, spacingRowMm:1, spacingColMm:1 } as const
    const meta = {viewId:'view'}
    const base = resliceVolumePlane(volume,pose,meta)
    for (const alt of [resliceVolumePlane(volume,{...pose,centerPatient:[10,20,32.5]},meta),
      resliceVolumePlane(volume,{...pose,slabMode:'mip',slabThicknessMm:5},meta),
      resliceVolumePlane({...volume,header:{...volume.header,lodStrideKji:[2,1,1]}},pose,meta)]) {
      expect(alt.header.frameId).not.toBe(base.header.frameId)
      expect(alt.header.dataVersion).toBe(base.header.dataVersion)
    }
  })

  it('activates hybrid-volume through ImagingModeController and rejects curved CPR', async () => {
    const controller = new ImagingModeController('remote')
    const wire = makeTestVolume(4, 6, 6)
    controller.registerProvider(
      createHybridVolumeProvider({
        fetchVolume: async () => wire
      })
    )

    const planarSnap: ViewportSemanticSnapshot = {
      viewId: 'view-1',
      seriesId: 'series-1',
      viewType: 'MPR',
      sourceIdentity: 's1',
      dataVersion: 'vol-ver-1',
      frameId: 'f1',
      sliceIndex: 0,
      patientCenterLps: [10, 20, 30],
      geometryKind: 'planar',
      windowWidth: 400,
      windowCenter: 40,
      pseudocolorPreset: 'bw',
      petUnit: 'HU',
      transform: { zoom: 1, panX: 0, panY: 0, rotationDegrees: 0, flipX: false, flipY: false },
      measurementCount: 1
    }

    const okResult = await controller.switchMode('hybrid-volume', [planarSnap])
    expect(okResult.ok).toBe(true)
    expect(controller.mode.value).toBe('hybrid-volume')

    const curvedRejected = await controller.switchMode(
      'hybrid-volume',
      [{ ...planarSnap, geometryKind: 'curved' }],
      { force: true }
    )
    expect(curvedRejected.ok).toBe(false)
    expect(curvedRejected.reason).toContain('planar')
  })
})
