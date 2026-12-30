import { describe, expect, it } from 'vitest'
import type { PacsSeriesItem, PacsStudyItem, SeriesSummary } from '@shared/generated/backendApi'
import type { PacsSeriesDownloadJob } from '../../services/typedApi'
import { checkedDownload, checkedSeries, checkedStudies, createPacsPageHistory, PacsSelectionError, patientFields, seriesFingerprint, seriesRequest } from './pacsSelection'

const study: PacsStudyItem = {
  studyInstanceUid: '1.2.3', patientId: 'one', patientName: 'Sample^Person', patientIdIssuer: 'Clinic',
  patientIdScope: { UniversalEntityID: ['ISO', '1.2.34'] }
}
const series: PacsSeriesItem = { studyInstanceUid: '1.2.3', seriesInstanceUid: '1.2.4', modality: 'CT' }
const item: SeriesSummary = { ...series, patientId: 'one', seriesId: 'found', instanceCount: 9, folderPath: '/example' }
const job: PacsSeriesDownloadJob = {
  jobId: 'one', status: 'succeeded', createdAt: '', statusUrl: '', seriesId: 'found', seriesList: [item],
  registrationRevision: 'five', registrationRecovery: { activeSeriesIds: ['found'], seriesList: [] }
}

it('binds the chosen patient to every request, preserving missing evidence and adding series details', () => {
  const [merged] = checkedSeries(study, [{
    ...series, patientName: 'Person', patientId: 'one', patientIdIssuer: '',
    patientIdScope: { TypeOfPatientID: ['TEXT'] }, raw: { details: 'ignored' }
  }])
  expect(patientFields(merged!)).toEqual({
    patientId: 'one', patientName: 'Person', patientIdIssuer: 'Clinic',
    patientIdScope: { UniversalEntityID: ['ISO', '1.2.34'], TypeOfPatientID: ['TEXT'] }
  })
  expect(patientFields(series)).toEqual({})
  expect(checkedStudies([study, study])).toHaveLength(1)
})

it.each([
  { patientId: 'another' }, { patientIdIssuer: 'Other' }, { patientName: 'Other' },
  { patientIdScope: { UniversalEntityID: ['ISO', '2.3.4'] } }
])('rejects disjoint study evidence in replies %j', conflict => {
  expect(() => checkedSeries(study, [{ ...series, ...conflict }])).toThrow()
  expect(() => checkedStudies([study, { studyInstanceUid: study.studyInstanceUid, ...conflict }])).toThrow()
})

it('cannot bridge conflicting issuers through missing values or repeated UIDs', () => {
  const first = { ...series, patientIdIssuer: 'one' }
  const last = { ...series, patientIdIssuer: 'another', seriesInstanceUid: '1.2.5' }
  expect(() => checkedSeries({ studyInstanceUid: '1.2.3' }, [first, series, last])).toThrow()
  expect(() => checkedSeries(study, [{ ...series, studyInstanceUid: '1.2.9' }])).toThrow()
  expect(checkedSeries(study, [{ ...series, patientName: 'Sample Person=其他' }])).toHaveLength(1)
  expect(seriesFingerprint({ ...series, ...patientFields(study) })).not.toBe(seriesFingerprint(series))
})

it('preserves registration updates while putting the selected series first', () => {
  const related = { ...item, seriesId: 'related', seriesInstanceUid: '1.2.77' }
  expect(checkedDownload({ ...job, seriesId: 'related', seriesList: [related, item] }, { ...series, ...patientFields(study) }))
    .toEqual({ seriesId: 'found', seriesList: [item, related], registrationRevision: 'five', registrationRecovery: job.registrationRecovery })
})

it.each([
  { studyInstanceUid: 'wrong' }, { seriesInstanceUid: 'wrong' },
  { seriesList: [{ ...item, seriesInstanceUid: 'wrong' }] },
  { seriesList: [{ ...item, patientId: 'wrong' }] },
  { seriesList: [{ ...item, studyInstanceUid: 'wrong' }] },
  { seriesList: [] }
])('will not open a mismatched or empty PACS download', patch => {
  expect(() => checkedDownload({ ...job, ...patch }, { ...series, ...patientFields(study) })).toThrow()
})

it('requires verified receipts to update a linked GSPS target without opening it', () => {
  const gsps = { ...series, modality: 'PR', seriesInstanceUid: '1.2.9' }
  expect(() => checkedDownload(job, gsps)).toThrow()
  const receipt = { ...job, studyInstanceUid: gsps.studyInstanceUid, seriesInstanceUid: gsps.seriesInstanceUid }
  expect(checkedDownload(receipt, gsps)).toMatchObject({ seriesId: null, seriesList: [item] })
})

it.each([0, -1, 1.2, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1, undefined, null])(
  'omits unavailable or invalid instance counts %s', numberOfSeriesRelatedInstances => {
    expect(seriesRequest({ ...series, numberOfSeriesRelatedInstances })).not.toHaveProperty('expectedInstanceCount')
  }
)

it('does not lose a known count on duplicate replies and rejects contradictory totals', () => {
  const counted = { ...series, numberOfSeriesRelatedInstances: 12 }
  for (const rows of [[counted, series], [series, counted]]) {
    const [row] = checkedSeries(study, rows)
    expect(seriesRequest(row!)).toEqual({ ...patientFields(study), studyInstanceUid: '1.2.3', seriesInstanceUid: '1.2.4', expectedInstanceCount: 12 })
  }
  expect(() => checkedSeries(study, [counted, { ...series, numberOfSeriesRelatedInstances: 11 }])).toThrow()
})

describe('split PACS downloads', () => {
  const empty = { ...series, seriesId: 'empty', folderPath: '/example', instanceCount: 1 }
  const rowA = { ...empty, seriesId: 'A' }
  const rowB = { ...empty, seriesId: 'B' }

  it.each([
    { field: 'patient ID', first: { patientId: 'one' }, last: { patientId: 'two' } },
    {
      field: 'issuer with the same patient ID',
      first: { patientId: 'one', patientIdIssuer: 'North' },
      last: { patientId: 'one', patientIdIssuer: 'South' }
    },
    {
      field: 'global authority with the same local issuer',
      first: { patientId: 'one', patientIdIssuer: 'Clinic', patientIdScope: { UniversalEntityID: ['ISO', '1.2.3'] } },
      last: { patientId: 'one', patientIdIssuer: 'Clinic', patientIdScope: { UniversalEntityID: ['ISO', '1.2.4'] } }
    },
    { field: 'name when IDs are missing', first: { patientName: 'Example^A' }, last: { patientName: 'Example^B' } }
  ])('rejects a conflicting $field across groups even when another group lacks evidence', ({ first, last }) => {
    const a = { ...rowA, ...first }
    const b = { ...rowB, ...last }
    for (const groups of [[a, empty, b], [b, empty, a], [empty, b, a]]) {
      for (const receipt of [{}, { studyInstanceUid: series.studyInstanceUid, seriesInstanceUid: series.seriesInstanceUid }]) {
        const result = { ...job, ...receipt, seriesId: groups[0]!.seriesId, seriesList: groups }
        expect(() => checkedDownload(result, series)).toThrow(PacsSelectionError)
      }
    }
  })

  it('keeps compatible groups and unrelated registry updates without merging their identities', () => {
    const a = { ...rowA, patientId: 'one', patientIdIssuer: 'Clinic', patientName: 'Sample^Person' }
    const b = { ...rowB, patientId: 'one', patientIdIssuer: 'Clinic', patientName: 'Sample Person=其他' }
    const other = { ...item, seriesId: 'elsewhere', seriesInstanceUid: '8.9', studyInstanceUid: '8.10', patientId: 'two' }
    const result = checkedDownload({ ...job, seriesId: other.seriesId, seriesList: [other, a, empty, b] }, series)
    expect(result).toMatchObject({ seriesId: a.seriesId, seriesList: [a, other, empty, b], registrationRecovery: job.registrationRecovery })
  })
})

it.each([
  { names: ['Alpha', 'Alpha=Beta', 'Beta'] },
  { names: ['Alpha=Beta', 'Alpha=Gamma', 'Beta=Gamma'] }
])('does not bridge missing-ID names through alternate PN forms across groups %j', ({ names }) => {
  const rows = names.map((patientName, index) => ({
    ...item, ...series, patientName, patientId: null, seriesId: String(index)
  }))
  for (const order of [rows, [...rows].reverse(), [rows[1]!, rows[0]!, rows[2]!], [rows[0]!, rows[2]!, rows[1]!],
    [rows[1]!, rows[2]!, rows[0]!], [rows[2]!, rows[0]!, rows[1]!]]) {
    expect(() => checkedStudies(order)).toThrow(PacsSelectionError)
    expect(() => checkedSeries({ studyInstanceUid: '1.2.3' }, order)).toThrow(PacsSelectionError)
    expect(() => checkedDownload({ ...job, seriesList: order }, series)).toThrow(PacsSelectionError)
  }
})

it('keeps a name from a group without ID when later groups supply an ID', () => {
  const rows = [
    { ...item, ...series, seriesId: 'a', patientId: null, patientName: 'Alpha' },
    { ...item, ...series, seriesId: 'b', patientId: 'one', patientName: 'Alpha' },
    { ...item, ...series, seriesId: 'c', patientId: 'one', patientName: 'Beta' }
  ]
  expect(() => checkedStudies(rows)).toThrow(PacsSelectionError)
  expect(() => checkedSeries({ studyInstanceUid: '1.2.3' }, rows)).toThrow(PacsSelectionError)
  expect(() => checkedDownload({ ...job, seriesList: rows }, series)).toThrow(PacsSelectionError)
  const withIds = rows.map(row => ({ ...row, patientId: 'one' }))
  expect(checkedDownload({ ...job, seriesList: withIds }, series).seriesList).toEqual(withIds)
  const aliases = rows.map((row, i) => ({ ...row, patientName: ['José^A', 'José A=其他', 'JOSÉ^A'][i]! }))
  expect(checkedDownload({ ...job, seriesList: aliases }, series).seriesList).toEqual(aliases)
})

it('forwards just the shared name representation to queries and downloads when a patient ID is missing', () => {
  const first = { ...series, patientName: 'Sample^X=Y' }
  const second = { ...series, patientName: 'Y=Z' }
  for (const rows of [[first, second], [second, first]]) {
    const [selected] = checkedStudies(rows)
    expect(patientFields(selected!)).toEqual({ patientName: 'Y' })
    expect(() => checkedSeries(selected!, [{ ...series, patientName: 'Z' }])).toThrow(PacsSelectionError)
    const [candidate] = checkedSeries(selected!, rows)
    expect(seriesRequest(candidate!)).toMatchObject({ patientName: 'Y' })
    expect(() => checkedDownload({ ...job, seriesList: [{ ...item, patientName: 'Sample X' }] }, candidate!))
      .toThrow(PacsSelectionError)
  }
})

it('checks only the visible page using all known patient evidence from the same query', () => {
  const pages = createPacsPageHistory()
  const first = { ...series, patientName: 'One=Two', patientIdIssuer: 'Clinic' }
  const next = { ...series, seriesInstanceUid: '1.2.5', patientName: 'Two=Three' }
  const selected = { studyInstanceUid: series.studyInstanceUid }
  checkedStudies([selected], pages)
  checkedSeries(selected, [first], pages)
  expect(checkedSeries(selected, [next], pages)).toEqual([{ ...next, patientName: 'Two', patientIdIssuer: 'Clinic' }])
  expect(() => checkedSeries(selected, [{ ...next, patientName: 'Three' }], pages)).toThrow(PacsSelectionError)
  expect(() => checkedStudies([{ ...selected, patientIdIssuer: 'Elsewhere' }], pages)).toThrow(PacsSelectionError)
  expect(checkedStudies([{ ...selected, patientIdIssuer: 'Elsewhere' }], createPacsPageHistory())).toHaveLength(1)
})

it('keeps known modality and count between pages and rejects an entire conflicting page', () => {
  const pages = createPacsPageHistory()
  const first = { ...series, numberOfSeriesRelatedInstances: 2 }
  const partial = { studyInstanceUid: study.studyInstanceUid, seriesInstanceUid: series.seriesInstanceUid }
  checkedSeries(study, [first], pages)
  expect(checkedSeries(study, [partial], pages)[0]).toMatchObject(first)
  expect(() => checkedSeries(study, [{ ...first, modality: 'MR' }], pages)).toThrow(PacsSelectionError)
  expect(() => checkedSeries(study, [{ ...first, numberOfSeriesRelatedInstances: 1 }], pages)).toThrow(PacsSelectionError)
  const other = { ...first, seriesInstanceUid: '1.2.5' }
  expect(() => checkedSeries(study, [other, { ...first, modality: 'PT' }], pages)).toThrow(PacsSelectionError)
  expect(checkedSeries(study, [{ ...other, modality: 'PT' }], pages)[0]?.modality).toBe('PT')
  expect(() => checkedSeries(study, [other], pages)).toThrow(PacsSelectionError)
})

it('does not mark a new modality as previously downloaded based on a reused series UID', () => {
  expect(seriesFingerprint(series)).not.toBe(seriesFingerprint({ ...series, modality: 'MR' }))
  expect(seriesFingerprint(series)).toBe(seriesFingerprint({ ...series, modality: 'ct ' }))
})

describe('legacy PACS name evidence', () => {
  const selection = { studyInstanceUid: series.studyInstanceUid, patientName: 'Sample^X=Y' }
  const candidate = { ...series, patientName: selection.patientName }
  const result = (patientName: string) => ({ ...job, seriesList: [{ ...item, patientId: null, patientName }] })

  it.each([
    { PatientName: 'Y=Hidden' },
    { '00100010': { vr: 'PN', Value: [{ Alphabetic: 'Y', Ideographic: 'Hidden' }] } }
  ])('keeps only the name common to the visible selection and legacy series response %#', raw => {
    const history = createPacsPageHistory()
    const [chosen] = checkedSeries(selection, [{ ...candidate, raw }], history)
    expect(seriesRequest(chosen!).patientName).toBe('Y')
    expect(chosen).not.toHaveProperty('raw')
    expect(JSON.stringify([...history.studies])).not.toContain('Hidden')
    expect(checkedDownload(result('Y'), chosen!).seriesId).toBe('found')
    expect(() => checkedDownload(result('Sample^X'), chosen!)).toThrow(PacsSelectionError)
    expect(() => checkedSeries(selection, [{ ...candidate, raw: { PatientName:'Sample^X' } }], history)).toThrow(PacsSelectionError)
  })

  it('does not expose a PN form from raw data in place of the selected label', () => {
    const [selected] = checkedStudies([{...selection, raw: { PatientName: 'y=Hidden' }}])
    expect(selected).toEqual({studyInstanceUid: selection.studyInstanceUid, patientName:'Y'})
    expect(() => checkedStudies([{...selection, raw: { PatientName: 'Hidden' }}])).toThrow(PacsSelectionError)
    expect(() => checkedSeries(selection,[{ ...candidate, raw: { PatientName: 'Hidden' } }])).toThrow(PacsSelectionError)
  })

  it('retains the visible alias when the records have the same patient ID', () => {
    const [selected] = checkedSeries(study, [{ ...candidate, patientId: 'one', raw: { PatientName: 'Other' } }])
    expect(seriesRequest(selected!)).toMatchObject({ patientId:'one', patientName:'Sample^X=Y' })
    expect(selected).not.toHaveProperty('raw')
  })
})

it('queries alternate PN forms but stops before requesting images if an unnumbered series still has multiple names', () => {
  const request = { ...series, patientName: 'Example=Other' }
  const [selected] = checkedStudies([request])
  expect(patientFields(selected!).patientName).toBe(request.patientName)
  const [unresolved] = checkedSeries(selected!, [request])
  expect(() => seriesRequest(unresolved!)).toThrow(PacsSelectionError)
  expect(seriesRequest({...unresolved!, patientId:'known'}).patientId).toBe('known')
  expect(seriesRequest({...series, patientName:'Ex^A=ex a'}).patientName).toBe('Ex^A=ex a')
})

describe('shared and placeholder identifiers', () => {
  it.each(['000', ' Unknown ', 'anonymous', 'Anon', 'deidentified', 'de-identified', 'N/A', 'none',
    'null', '-', '?', '未知', '匿名', '不详', '未提供', 'desconhecido', 'ANÔNIMO', 'anónimo'])(
    'requires a common name for %s across pages, raw rows and download receipts', patientId => {
      const owner = { ...study, patientId, patientName: 'Alpha' }
      const other = { patientId, patientName: 'Beta' }
      const history = createPacsPageHistory()
      checkedStudies([owner], history)
      expect(() => checkedStudies([{ ...owner, ...other }], history)).toThrow(PacsSelectionError)
      expect(() => checkedSeries(owner, [{ ...series, ...other }])).toThrow(PacsSelectionError)
      for (const raw of [{ PatientName: 'Beta' }, { '00100010': { vr: 'PN', Value: [{ Alphabetic: 'Beta' }] } }]) {
        expect(() => checkedSeries(owner, [{ ...series, ...owner, raw }])).toThrow(PacsSelectionError)
      }
      const [selected] = checkedSeries(owner, [{ ...series, ...owner }])
      expect(() => checkedDownload({ ...job, seriesList: [{ ...item, ...other }] }, selected!)).toThrow(PacsSelectionError)
      expect(() => seriesRequest({ ...series, patientId, patientName: 'Alpha=Beta' })).toThrow(PacsSelectionError)
      const [shared] = checkedSeries({ ...owner, patientName: 'Alpha=Beta' }, [
        { ...series, patientId, patientName: 'Beta=Gamma' }
      ])
      expect(seriesRequest(shared!)).toMatchObject({ patientId: patientId.trim(), patientName: 'Beta' })
    }
  )
  it.each(['001', 'ANON-371', '000-001'])('keeps known patient numbers and aliases for %s', patientId => {
    const [selected] = checkedSeries({ ...study, patientId }, [{ ...series, patientId, patientName: 'Other' }])
    expect(seriesRequest(selected!)).toMatchObject({ patientId, patientName: 'Other' })
  })
})
