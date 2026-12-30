import { describe, expect, it } from 'vitest'
import type { MprSegmentationConfig, MprThresholdRegion, MprVoiSphere } from '../../../types/viewer'
import {
  MPR_SEGMENTATION_SIDECAR_KIND,
  buildMprSegmentationSidecar,
  buildMprSegmentationSidecarFileName,
  mergeMprSegmentationSidecarItems,
  parseMprSegmentationSidecarPayload,
  parseMprSegmentationSidecarText
} from './mprSegmentationSidecar'

function createRegion(patch: Partial<MprThresholdRegion> = {}): MprThresholdRegion {
  return {
    id: 'r1',
    enabled: true,
    label: 'Threshold 1',
    thresholdHu: 320,
    thresholdMode: 'hu',
    thresholdPercentile: 80,
    color: '#ff4df8',
    box: {
      centerWorld: [1, 2, 3],
      rowWorld: [0, 1, 0],
      colWorld: [0, 0, 1],
      normalWorld: [1, 0, 0],
      widthMm: 20,
      heightMm: 30,
      depthMm: 8,
      sourceViewport: 'mpr-ax'
    },
    stats: {
      huMean: 100,
      huMin: 10,
      huMax: 500,
      huStdDev: 4,
      volumeCm3: 2.5,
      sampleCount: 25,
      effectiveThresholdHu: 320
    },
    ...patch
  }
}

function createVoi(patch: Partial<MprVoiSphere> = {}): MprVoiSphere {
  return {
    id: 'v1',
    enabled: true,
    label: 'VOI 1',
    centerWorld: [4, 5, 6],
    radiusMm: 12,
    color: '#22d3ee',
    stats: {
      huMean: 50,
      huMin: 20,
      huMax: 80,
      huStdDev: 2,
      volumeCm3: 7,
      sampleCount: 42
    },
    ...patch
  }
}

function createConfig(): MprSegmentationConfig {
  const region = createRegion()
  const voi = createVoi()
  return {
    enabled: true,
    clientRevision: 4,
    selectedRegionId: region.id,
    selectedVoi: false,
    selectedVoiId: null,
    thresholdRegions: [region],
    voiSpheres: [voi],
    voiSphere: voi
  }
}

describe('mprSegmentationSidecar', () => {
  it('recognizes the earlier PET percentile spelling without changing the selected CT algorithm', () => {
    const config = createConfig()
    config.thresholdRegions = [createRegion({ thresholdMode: 'percentile', thresholdPercentile: 38 })]
    const file = buildMprSegmentationSidecar({ config })
    expect(parseMprSegmentationSidecarPayload(file, { pet: true }).thresholdRegions[0]).toMatchObject({
      thresholdMode: 'percentMax', thresholdPercentMax: 38
    })
    expect(parseMprSegmentationSidecarPayload(file, { pet: false }).thresholdRegions[0]).toMatchObject({
      thresholdMode: 'percentile', thresholdPercentile: 38
    })
  })

  it('uses the selected absolute threshold unit without copying labels, warnings or source metadata', () => {
    const config = createConfig()
    config.intensityContext = { modality: 'PT', unit: 'SUVbw', valueType: 'SUVbw', label: 'display-only', warnings: ['site-only'] }
    config.thresholdRegions = [
      createRegion({ thresholdMode: 'absolute', thresholdValue: 3.625 }),
      createRegion({ id: 'r2', thresholdMode: 'percentMax', thresholdPercentMax: 40 })
    ]
    const file = buildMprSegmentationSidecar({ config })
    expect(parseMprSegmentationSidecarPayload(file, { pet: true }).source?.intensityUnit).toBe('SUVbw')
    expect(file.items.thresholdRegions[0]).toMatchObject({ thresholdHu: 3.625, thresholdValue: 3.625 })
    expect(JSON.stringify(file)).not.toMatch(/display-only|site-only/)
    expect(buildMprSegmentationSidecar({ config, selectedThresholdRegionIds: ['r2'] }).source).not.toHaveProperty('intensityUnit')
    delete file.items.thresholdRegions[0].thresholdValue
    expect(() => parseMprSegmentationSidecarPayload(file, { pet: true })).toThrow()
  })

  it('builds a selected-items sidecar without stats', () => {
    const sidecar = buildMprSegmentationSidecar({
      appVersion: '1.2.3',
      config: {
        ...createConfig(),
        thresholdRegions: [createRegion(), createRegion({ id: 'r2' })],
        voiSpheres: [createVoi(), createVoi({ id: 'v2' })]
      },
      createdAt: new Date('2026-06-16T10:20:30.000Z'),
      selectedThresholdRegionIds: ['r2'],
      selectedVoiSphereIds: ['v1'],
      source: {
        seriesId: 'series-a',
        seriesLabel: 'Chest CT',
        viewType: 'MPR'
      }
    })

    expect(sidecar.kind).toBe(MPR_SEGMENTATION_SIDECAR_KIND)
    expect(sidecar.version).toBe(1)
    expect(sidecar.createdAt).toBe('2026-06-16T10:20:30.000Z')
    expect(sidecar.appVersion).toBe('1.2.3')
    expect(sidecar.source).toEqual({
      seriesId: 'series-a',
      seriesLabel: 'Chest CT',
      viewType: 'MPR'
    })
    expect(sidecar.items.thresholdRegions.map((region) => region.id)).toEqual(['r2'])
    expect(sidecar.items.voiSpheres.map((sphere) => sphere.id)).toEqual(['v1'])
    expect(sidecar.items.thresholdRegions[0]).not.toHaveProperty('stats')
    expect(sidecar.items.voiSpheres[0]).not.toHaveProperty('stats')
  })

  it.each(['percentMax', 'absolute', 'percentile', 'hu'] as const)(
    'keeps %s settings and volume identity across export, import and merge', (thresholdMode) => {
      const config = createConfig()
      const settings = {
        thresholdMode,
        thresholdValue: 0.125,
        thresholdPercentMax: 7.5,
        thresholdPercentile: 83,
        componentMode: 'all' as const
      }
      const source = { seriesId: 'test', dataVersion: 'volume::' + 'a'.repeat(64), viewType: 'MPR' as const }
      config.thresholdRegions = [createRegion(settings)]
      const file = buildMprSegmentationSidecar({ config, source })
      expect(file.items.thresholdRegions[0]).toMatchObject(settings)
      const parsed = parseMprSegmentationSidecarText(JSON.stringify(file))
      expect(parsed.source).toEqual(source)
      expect(parsed.thresholdRegions[0]).toMatchObject(settings)
      expect(mergeMprSegmentationSidecarItems(config, parsed).config.thresholdRegions[1]).toMatchObject(settings)
    }
  )

  it.each([
    { componentMode: 'unknown' },
    { thresholdMode: 'unavailable' },
    { thresholdMode: 'percentMax' },
    { thresholdMode: 'percentMax', thresholdPercentMax: null },
    { thresholdMode: 'percentile', thresholdPercentile: -1 },
    { thresholdValue: 'wrong' },
    { box: { ...createRegion().box, centerWorld: [1, 2, null] } },
    { box: { ...createRegion().box, rowWorld: [0, 0, 0] } },
    { box: { ...createRegion().box, depthMm: -1 } }
  ])('rejects invalid region data without silently replacing it with defaults: %j', (patch) => {
    const file = buildMprSegmentationSidecar({ config: createConfig() })
    Object.assign(file.items.thresholdRegions[0]!, patch)
    expect(() => parseMprSegmentationSidecarPayload(file)).toThrow()
  })

  it.each([{ centerWorld: [1, 2] }, { radiusMm: 0 }, { radiusMm: '4' }, { centerWorld: null }])(
    'rejects an invalid sphere even if valid threshold regions exist: %j', (patch) => {
      const file = buildMprSegmentationSidecar({ config: createConfig() })
      Object.assign(file.items.voiSpheres[0]!, patch)
      expect(() => parseMprSegmentationSidecarPayload(file)).toThrow()
    }
  )

  it.each([
    { rowWorld: [1, 0, 0] },
    { rowWorld: [0, 0, 3] },
    { colWorld: [-1, 0, 0] },
    { colWorld: [0, 1, 1] },
    { normalWorld: [1, 0.3, 0] }
  ])('rejects colliding or skewed directions before importing a box: %j', patch => {
    const file = buildMprSegmentationSidecar({ config: createConfig() })
    Object.assign(file.items.thresholdRegions[0].box, patch)
    expect(() => parseMprSegmentationSidecarPayload(file)).toThrow()
    const config = createConfig()
    Object.assign(config.thresholdRegions[0].box, patch)
    expect(() => buildMprSegmentationSidecar({ config })).toThrow()
  })
  it.each([-1, 1])('accepts oblique orthogonal directions in either orientation (%s)', sign => {
    const file = buildMprSegmentationSidecar({ config: createConfig() })
    Object.assign(file.items.thresholdRegions[0].box, {
      rowWorld: [0, 3, 4], colWorld: [0, 4, -3], normalWorld: [sign, 0, 0]
    })
    const [result] = parseMprSegmentationSidecarPayload(file).thresholdRegions
    expect(result.box.rowWorld[1]).toBeCloseTo(0.6)
    expect(result.box.colWorld[2]).toBeCloseTo(-0.6)
    expect(result.box.normalWorld[0]).toBe(sign)
  })

  it('validates sidecar kind and version', () => {
    expect(() => parseMprSegmentationSidecarPayload({ kind: 'other', version: 1, items: {} })).toThrow(
      'Unsupported segmentation file type.'
    )
    expect(() => parseMprSegmentationSidecarPayload({ kind: MPR_SEGMENTATION_SIDECAR_KIND, version: 99, items: {} })).toThrow(
      'Unsupported segmentation file version.'
    )
    expect(() => parseMprSegmentationSidecarText('{')).toThrow('Segmentation file is not valid JSON.')
  })

  it('parses rect-only, VOI-only, and mixed sidecars', () => {
    const rectOnly = parseMprSegmentationSidecarPayload({
      kind: MPR_SEGMENTATION_SIDECAR_KIND,
      version: 1,
      items: {
        thresholdRegions: [createRegion()],
        voiSpheres: []
      }
    })
    expect(rectOnly.thresholdRegions).toHaveLength(1)
    expect(rectOnly.voiSpheres).toHaveLength(0)

    const voiOnly = parseMprSegmentationSidecarPayload({
      kind: MPR_SEGMENTATION_SIDECAR_KIND,
      version: 1,
      items: {
        thresholdRegions: [],
        voiSpheres: [createVoi()]
      }
    })
    expect(voiOnly.thresholdRegions).toHaveLength(0)
    expect(voiOnly.voiSpheres).toHaveLength(1)

    const mixed = parseMprSegmentationSidecarPayload({
      kind: MPR_SEGMENTATION_SIDECAR_KIND,
      version: 1,
      items: {
        thresholdRegions: [createRegion()],
        voiSpheres: [createVoi()]
      }
    })
    expect(mixed.thresholdRegions).toHaveLength(1)
    expect(mixed.voiSpheres).toHaveLength(1)
  })

  it('rejects empty sidecars', () => {
    expect(() => parseMprSegmentationSidecarPayload({
      kind: MPR_SEGMENTATION_SIDECAR_KIND,
      version: 1,
      items: {
        thresholdRegions: [],
        voiSpheres: []
      }
    })).toThrow('Segmentation file has no valid items.')
  })

  it('merges imported items with deterministic ID conflict suffixes', () => {
    const current = createConfig()
    const imported = {
      thresholdRegions: [createRegion(), createRegion({ id: 'r1' })],
      voiSpheres: [createVoi(), createVoi({ id: 'v1' })]
    }

    const result = mergeMprSegmentationSidecarItems(current, imported)

    expect(result.importedThresholdRegionIds).toEqual(['r1-2', 'r1-3'])
    expect(result.importedVoiSphereIds).toEqual(['v1-2', 'v1-3'])
    expect(result.skippedThresholdRegionCount).toBe(0)
    expect(result.skippedVoiSphereCount).toBe(0)
    expect(result.config.enabled).toBe(true)
    expect(result.config.clientRevision).toBe(5)
    expect(result.config.selectedRegionId).toBe('r1-2')
    expect(result.config.selectedVoi).toBe(false)
    expect(result.config.thresholdRegions.map((region) => region.id)).toEqual(['r1', 'r1-2', 'r1-3'])
    expect(result.config.voiSpheres.map((sphere) => sphere.id)).toEqual(['v1', 'v1-2', 'v1-3'])
    expect(result.config.thresholdRegions[1]?.stats).toBeNull()
    expect(result.config.voiSpheres[1]?.stats).toBeNull()
  })

  it('respects merge capacity limits and reports skipped items', () => {
    const current = {
      ...createConfig(),
      thresholdRegions: [createRegion({ id: 'r1' }), createRegion({ id: 'r2' })],
      voiSpheres: [createVoi({ id: 'v1' })]
    }
    const result = mergeMprSegmentationSidecarItems(
      current,
      {
        thresholdRegions: [createRegion({ id: 'r3' }), createRegion({ id: 'r4' })],
        voiSpheres: [createVoi({ id: 'v2' }), createVoi({ id: 'v3' })]
      },
      {
        maxThresholdRegions: 3,
        maxVoiSpheres: 1
      }
    )

    expect(result.importedThresholdRegionIds).toEqual(['r3'])
    expect(result.importedVoiSphereIds).toEqual([])
    expect(result.skippedThresholdRegionCount).toBe(1)
    expect(result.skippedVoiSphereCount).toBe(2)
    expect(result.config.thresholdRegions.map((region) => region.id)).toEqual(['r1', 'r2', 'r3'])
    expect(result.config.voiSpheres.map((sphere) => sphere.id)).toEqual(['v1'])
  })

  it('uses a stable default file name', () => {
    expect(buildMprSegmentationSidecarFileName(new Date(2026, 5, 16, 9, 8, 7))).toBe(
      'dicomvision-mpr-segmentation-20260616-090807.dvsseg.json'
    )
  })
})

describe('two-sided CT thresholds', () => {
  const version = 'volume::' + 'd'.repeat(64)
  function bounded() {
    const config = createConfig()
    config.supportsUpperThreshold = true
    config.intensityContext = { modality: 'CT', valueType: 'HU', unit: 'HU', quantitative: true }
    config.thresholdRegions = [createRegion({ thresholdMode: 'hu', thresholdHu: -30, thresholdValue: -30, upperThreshold: 45.5 })]
    return buildMprSegmentationSidecar({ config, source: { dataVersion: version } })
  }

  it('uses a distinct format so older readers cannot silently discard the upper limit', () => {
    const input = bounded()
    expect(input.version).toBe(2)
    expect(input.source).toMatchObject({ dataVersion: version, intensityUnit: 'HU' })
    const result = parseMprSegmentationSidecarPayload(input)
    expect(result.thresholdRegions[0]).toMatchObject({ upperThreshold: 45.5, thresholdValue: -30 })
    expect(result.thresholdRegions[0]).not.toHaveProperty('stats')
    expect(() => parseMprSegmentationSidecarPayload({ ...input, version: 1 })).toThrow()
    expect(() => parseMprSegmentationSidecarPayload(input, { pet: true })).toThrow()
    expect(() => parseMprSegmentationSidecarPayload({ ...input, source: { ...input.source, intensityUnit: 'SUVbw' } })).toThrow()
    expect(() => parseMprSegmentationSidecarPayload({ ...input, source: { intensityUnit: 'HU' } })).toThrow()
    expect(() => mergeMprSegmentationSidecarItems(createConfig(), result)).toThrow()
    const actual = mergeMprSegmentationSidecarItems({
      ...createConfig(), supportsUpperThreshold: true,
      intensityContext: { modality: 'CT', unit: 'HU', valueType: 'HU', quantitative: true }
    }, result)
    expect(actual.config.thresholdRegions.at(-1)?.upperThreshold).toBe(45.5)
    expect(buildMprSegmentationSidecar({ config: createConfig() }).version).toBe(1)
  })

  it('rejects a lost, reversed, forged or non-finite range rather than changing the selection', () => {
    const file = bounded()
    for (const upper of [undefined, null, -30, -31, 3072, true, '10', NaN]) {
      const items = { ...file.items, thresholdRegions: [{ ...file.items.thresholdRegions[0], upperThreshold: upper }] }
      expect(() => parseMprSegmentationSidecarPayload({ ...file, items })).toThrow()
    }
  })
})
