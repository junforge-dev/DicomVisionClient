import { describe, expect, it } from 'vitest'
import type { FolderSeriesItem } from '../../types/viewer'
import { buildSeriesTreeGroups } from './seriesGrouping'

type SeriesGroupFixture = Partial<FolderSeriesItem> & {
  accessionNumber?: string | null
  patientName?: string | null
  studyDate?: string | null
  studyDescription?: string | null
}

function createSeries(overrides: SeriesGroupFixture): FolderSeriesItem {
  return {
    folderPath: '',
    instanceCount: 20,
    modality: 'CT',
    patientId: 'patient-a',
    seriesDescription: 'Series A',
    seriesId: 'series-a',
    seriesInstanceUid: 'series-uid-a',
    studyInstanceUid: '1.2.3.4',
    thumbnailSrc: '',
    width: 512,
    height: 512,
    ...overrides
  } as FolderSeriesItem
}

describe('seriesGrouping', () => {
  it('formats patient names and study dates without showing technical identifiers', () => {
    const groups = buildSeriesTreeGroups(
      [
        createSeries({
          accessionNumber: 'ACC-1',
          patientName: 'Tag^Tester',
          studyDate: '20260519',
          studyDescription: 'Chest CT',
          studyInstanceUid: '1.2.3.4.5.6'
        })
      ],
      'en-US'
    )

    expect(groups).toHaveLength(1)
    expect(groups[0].title).toBe('Tag Tester')
    expect(groups[0].subtitle).toBe('')
    expect(groups[0].studies[0].title).toBe('2026-05-19')
    expect(groups[0].studies[0].subtitle).toBe('Chest CT \u00b7 Accession ACC-1')
    expect(groups[0].studies[0].title).not.toContain('1.2.3')
    expect(groups[0].studies[0].subtitle).not.toContain('1.2.3')
  })

  it('groups by patient and study, then sorts studies by newest date first', () => {
    const groups = buildSeriesTreeGroups(
      [
        createSeries({
          seriesId: 'old-series',
          seriesInstanceUid: 'old-series-uid',
          studyInstanceUid: '1.2.3.5',
          patientGroupId: 'server-group',
          studyDate: '20260518'
        }),
        createSeries({
          seriesId: 'new-series',
          seriesInstanceUid: 'new-series-uid',
          studyInstanceUid: '1.2.3.6',
          patientGroupId: 'server-group',
          studyDate: '20260520'
        })
      ],
      'en-US'
    )

    expect(groups).toHaveLength(1)
    expect(groups[0].count).toBe(2)
    expect(groups[0].studies.map((study) => study.title)).toEqual(['2026-05-20', '2026-05-18'])
  })

  it('keeps studies separate even when names, dates, descriptions and accessions coincide', () => {
    const shared = { patientGroupId: 'verified', patientName: 'Name', studyDate: '20250316', studyDescription: 'Exam', accessionNumber: 'ACC-0' }
    const rows = [
      createSeries({ ...shared, seriesId: 'a', studyInstanceUid: '1.2.3' }),
      createSeries({ ...shared, seriesId: 'b', studyInstanceUid: '1.2.4' }),
      createSeries({ ...shared, seriesId: 'c', studyInstanceUid: '1.2.3', studyDescription: 'Alternate' })
    ]
    const groups = buildSeriesTreeGroups(rows, 'en-US')
    expect(groups).toHaveLength(1)
    expect(groups[0].studies.map(g => g.series.map(s => s.seriesId))).toEqual([['a', 'c'], ['b']])
    expect(groups[0].studies[0].key).not.toBe(groups[0].studies[1].key)
  })

  it.each(['UNKNOWN', '000', '', 'anonymous', '匿名', 'Desconhecido', 'ANÓNIMO', 'N/A'])(
    'never joins separate studies by placeholder %s, even with a repeated token', patientId => {
      for (const patientGroupId of [undefined, null, 'reused']) {
        const common = { patientId, patientGroupId, patientName: 'Equal', studyDate: '20251101', accessionNumber: 'shared' }
        const rows = [
          createSeries({ ...common, seriesId: 'a', studyInstanceUid: '1.2.3' }),
          createSeries({ ...common, seriesId: 'b', studyInstanceUid: '1.2.4' })
        ]
        expect(buildSeriesTreeGroups(rows, 'zh-CN')).toHaveLength(2)
      }
    }
  )

  it('never uses the first patient name for a conflicting or blank name or ID', () => {
    const rows = ['Test^Alpha', '', 'Test^Beta'].map((patientName, index) => createSeries({
      patientId: 'UNKNOWN', seriesId: String(index), patientName
    }))
    const groups = buildSeriesTreeGroups(rows, 'en-US')
    expect(groups.map(g => g.title)).toEqual(['Test Alpha', 'Unknown Patient', 'Test Beta'])
    expect(buildSeriesTreeGroups([...rows, createSeries({ ...rows[0], seriesId: 'other', patientId: 'real' })], 'en-US')).toHaveLength(4)
  })

  it('distinguishes a legacy study from unverified and conflicting issuer groups', () => {
    const first = createSeries({ seriesId: 'a', patientName: 'Visible' })
    const next = { ...first, seriesId: 'b' }
    expect(buildSeriesTreeGroups([first, next], 'en-US')).toHaveLength(1)
    expect(buildSeriesTreeGroups([first, { ...next, studyInstanceUid: '2.4' }], 'en-US')).toHaveLength(2)
    for (const [a, b] of [[null, null], ['', ''], ['site-a', 'site-b'], ['site-a', undefined]]) {
      const groups = buildSeriesTreeGroups([{ ...first, patientGroupId: a }, { ...next, patientGroupId: b }], 'en-US')
      expect(groups).toHaveLength(2)
      expect(new Set(groups.map(g => g.key)).size).toBe(2)
    }
  })

  it.each(['', '1', '0.0', '1.02.3', '1.2.', '1.a.3', '1.' + '7'.repeat(63)])(
    'does not join studies with incomplete or malformed UID %s', studyInstanceUid => {
      const rows = ['a', 'b'].map(seriesId => createSeries({ patientId: '', seriesId, studyInstanceUid }))
      expect(buildSeriesTreeGroups(rows, 'zh-CN')).toHaveLength(2)
    }
  )

  it('uses localized fallback labels when patient and study fields are missing', () => {
    const groups = buildSeriesTreeGroups(
      [
        createSeries({
          patientId: '',
          patientName: '',
          studyDate: '',
          studyDescription: '',
          studyInstanceUid: ''
        })
      ],
      'zh-CN'
    )

    expect(groups[0].title).toBe('\u672a\u77e5\u60a3\u8005')
    expect(groups[0].studies[0].title).toBe('\u672a\u77e5\u68c0\u67e5')
    expect(groups[0].studies[0].subtitle).toBe('')
  })

  it('uses a localized accession label and omits empty accession values', () => {
    const groups = buildSeriesTreeGroups(
      [
        createSeries({
          accessionNumber: '0',
          patientName: 'Tester',
          seriesId: 'with-accession',
          patientGroupId: 'site-a',
          studyInstanceUid: '1.2.3.1',
          studyDate: '20260724',
          studyDescription: ''
        }),
        createSeries({
          accessionNumber: '',
          patientName: 'Tester',
          seriesId: 'without-accession',
          patientGroupId: 'site-a',
          studyInstanceUid: '1.2.3.2',
          studyDate: '20260723',
          studyDescription: ''
        })
      ],
      'zh-CN'
    )

    expect(groups[0].studies[0].subtitle).toBe('\u68c0\u67e5\u53f7 0')
    expect(groups[0].studies[1].subtitle).toBe('')
  })
})
