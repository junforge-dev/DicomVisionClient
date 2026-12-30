import { describe, expect, it } from 'vitest'
import type { FolderSeriesItem, FourDPhasesResponse } from '../../../types/viewer'
import {
  mergeFourDManifestIntoSeriesList,
  mergeFourDSeriesMetadataIntoSeriesList,
  normalizeFourDManifestResponse,
  resolveFourDPhasePlan
} from './fourDPhaseManifest'

function createSeries(seriesId: string, overrides: Partial<FolderSeriesItem> = {}): FolderSeriesItem {
  return {
    seriesId,
    studyInstanceUid: 'study-1',
    seriesInstanceUid: seriesId,
    seriesDescription: seriesId,
    modality: 'CT',
    instanceCount: 1,
    folderPath: '',
    ...overrides
  } as FolderSeriesItem
}

function createManifest(overrides: Partial<FourDPhasesResponse> = {}): FourDPhasesResponse {
  return {
    seriesId: 'root',
    isFourDSeries: true,
    fourDPhaseCount: 2,
    fourDPhases: [
      { phaseIndex: 0, label: 'P0', seriesId: 'phase-0' },
      { phaseIndex: 1, label: 'P1', seriesId: 'phase-1' }
    ],
    ...overrides
  }
}

describe('fourDPhaseManifest', () => {
  it('does not reconstruct cached phases after an explicit conflict unless the live manifest clears it', () => {
    const conflict = createSeries('root', {
      isFourDSeries: true,
      fourDPhases: createManifest().fourDPhases,
      viewCapabilities: { '4d': { supported: false, blockedCode: 'phase-source-conflict' } }
    })
    expect(resolveFourDPhasePlan(conflict, null)).toMatchObject({ phaseCount: 0, phaseItems: [] })
    expect(resolveFourDPhasePlan(conflict, createManifest({ viewCapability: { supported: true } })).phaseCount).toBe(2)
  })

  it('normalizes backend manifest responses with contiguous phases', () => {
    expect(
      normalizeFourDManifestResponse(
        {
          isFourDSeries: true,
          fourDPhases: [
            { phaseIndex: 3, label: 'Late', seriesId: 'late', stablePhaseKey:'a'.repeat(64) },
            { phaseIndex: 1, label: 'Early', seriesId: 'early', stablePhaseKey:'invalid' }
          ]
        },
        'fallback'
      )
    ).toEqual({
      seriesId: 'fallback',
      isFourDSeries: true,
      fourDPhaseCount: 2,
      fourDPhases: [
        { phaseIndex: 0, label: 'Early', seriesId: 'early', imageSrc: '', viewportImages: {}, status: 'pending' },
        { phaseIndex: 1, label: 'Late', seriesId: 'late', imageSrc: '', viewportImages: {}, status: 'pending', stablePhaseKey:'a'.repeat(64) }
      ]
    })
  })

  it('merges canonical manifest metadata into root and phase series', () => {
    const merged = mergeFourDManifestIntoSeriesList(
      [createSeries('root'), createSeries('phase-0'), createSeries('phase-1'), createSeries('other')],
      'root',
      createManifest()
    )

    expect(merged.find((series) => series.seriesId === 'root')?.isFourDSeries).toBe(true)
    expect(merged.find((series) => series.seriesId === 'phase-0')?.fourDPhaseCount).toBe(2)
    expect(merged.find((series) => series.seriesId === 'phase-1')?.fourDPhases?.[1]?.seriesId).toBe('phase-1')
    expect(merged.find((series) => series.seriesId === 'other')?.isFourDSeries).toBeUndefined()
  })

  it('propagates a failed 4D capability even when older phase metadata already exists', () => {
    const blockedCapability = {
      supported: false,
      blockedCode: 'phase-mpr-unavailable',
      blockedReason: 'Phase 25% requires resampling.'
    }
    const merged = mergeFourDManifestIntoSeriesList(
      [
        createSeries('root', {
          isFourDSeries: true,
          fourDPhaseCount: 2,
          fourDPhases: createManifest().fourDPhases
        })
      ],
      'root',
      createManifest({
        isFourDSeries: false,
        fourDPhaseCount: 0,
        fourDPhases: [],
        viewCapability: blockedCapability
      })
    )

    expect(merged[0]?.viewCapabilities?.['4d']).toEqual(blockedCapability)
    expect(merged[0]).toMatchObject({ isFourDSeries: false, fourDPhases: null, fourDPhaseCount: null })
  })

  it('retires the withdrawn group without reviving cached or synthetic phases', () => {
    const previous = createManifest()
    const unrelated = createSeries('other', { isFourDSeries: true, fourDPhaseCount: 10 })
    const original = ['phase-0', 'phase-1'].map(id =>
      createSeries(id, { ...previous, seriesId: id, viewCapabilities: { '4d': { supported: true } } })
    )
    const withdrawn = createManifest({
      seriesId: 'phase-0', isFourDSeries: false, fourDPhaseCount: 0, fourDPhases: []
    })
    const merged = mergeFourDManifestIntoSeriesList([...original, unrelated], 'phase-0', withdrawn)
    for (const item of merged.slice(0, 2)) {
      expect(item).toMatchObject({ isFourDSeries: false, fourDPhases: null, fourDPhaseCount: null })
      expect(item.viewCapabilities?.['4d']?.supported).not.toBe(true)
    }
    expect(merged[2]).toBe(unrelated)
    for (const series of [original[0], merged[0]]) {
      expect(resolveFourDPhasePlan(series, withdrawn)).toMatchObject({ phaseItems: [], phaseCount: 0 })
    }
  })

  it('accepts legacy responses omitting the flag when the phases are unambiguous', () => {
    expect(normalizeFourDManifestResponse({ fourDPhases: createManifest().fourDPhases }, 'root'))
      .toMatchObject({ isFourDSeries: true, fourDPhaseCount: 2 })
  })

  it('does not prefer stale cross-series mapping over current stable keys', () => {
    const old = createSeries('root', { fourDPhases: createManifest().fourDPhases })
    const live = createManifest({
      fourDPhases: [
        { phaseIndex: 0, label: 'A', seriesId: 'root', stablePhaseKey: 'a'.repeat(64) },
        { phaseIndex: 1, label: 'B', seriesId: 'root', stablePhaseKey: 'b'.repeat(64) }
      ]
    })
    const updated = mergeFourDManifestIntoSeriesList([old], 'root', live)
    expect(updated[0].fourDPhases?.[1].stablePhaseKey).toBe('b'.repeat(64))
    expect(resolveFourDPhasePlan(old, live).phaseItems[1].seriesId).toBe('root')
  })

  it('keeps richer existing phase metadata when backend manifest is less specific', () => {
    const existingPhases = [
      { phaseIndex: 0, label: 'Existing P0', seriesId: 'phase-0' },
      { phaseIndex: 1, label: 'Existing P1', seriesId: 'phase-1' }
    ]
    const merged = mergeFourDManifestIntoSeriesList(
      [
        createSeries('root', {
          isFourDSeries: true,
          fourDPhaseCount: 2,
          fourDPhases: existingPhases
        })
      ],
      'root',
      createManifest({
        fourDPhases: [
          { phaseIndex: 0, label: 'Fallback P0', seriesId: null },
          { phaseIndex: 1, label: 'Fallback P1', seriesId: null }
        ]
      })
    )

    expect(merged[0]?.fourDPhases).toBe(existingPhases)
  })

  it('propagates metadata from a newly loaded phase series to an existing phase mate', () => {
    const phaseManifest = createManifest({
      seriesId: 'phase-1',
      fourDPhases: [
        { phaseIndex: 0, label: 'P0', seriesId: 'phase-0' },
        { phaseIndex: 1, label: 'P1', seriesId: 'phase-1' }
      ]
    })

    const merged = mergeFourDSeriesMetadataIntoSeriesList(
      [createSeries('phase-0'), createSeries('phase-1')],
      [
        createSeries('phase-1', {
          isFourDSeries: phaseManifest.isFourDSeries,
          fourDPhaseCount: phaseManifest.fourDPhaseCount,
          fourDPhases: phaseManifest.fourDPhases
        })
      ]
    )

    expect(merged.find((series) => series.seriesId === 'phase-0')?.isFourDSeries).toBe(true)
    expect(merged.find((series) => series.seriesId === 'phase-0')?.fourDPhaseCount).toBe(2)
    expect(merged.find((series) => series.seriesId === 'phase-1')?.fourDPhases?.[0]?.seriesId).toBe('phase-0')
  })

  it('resolves backend, series, and default phase plans in priority order', () => {
    const series = createSeries('root', {
      fourDPhaseCount: 4,
      fourDPhases: [{ phaseIndex: 0, label: 'Series P0', seriesId: 'series-phase' }]
    })

    expect(resolveFourDPhasePlan(series, createManifest()).hasBackendManifest).toBe(true)
    expect(resolveFourDPhasePlan(series, null).phaseItems[0]?.label).toBe('Series P0')
    expect(resolveFourDPhasePlan(createSeries('empty'), null, 3).phaseCount).toBe(3)
  })
})
