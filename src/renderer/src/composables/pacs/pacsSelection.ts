import type { PacsSeriesItem, PacsStudyItem } from '@shared/generated/backendApi'
import { hasUsablePatientId } from '../../utils/patientIdentity'
import type { LoadFolderResponse, PacsSeriesDownloadJob } from '../../services/typedApi'

type Patient = Pick<PacsStudyItem, 'patientId' | 'patientName' | 'patientIdIssuer' | 'patientIdScope'>

export class PacsSelectionError extends Error {
  constructor() { super('PACS selection mismatch') }
}

export class PacsAmbiguousNameError extends PacsSelectionError {}

function nameForms(name: string): string[] {
  return name.split('=').map(part => part.normalize('NFC').replace(/[\s^]+/g, ' ').trim().toUpperCase()).filter(Boolean)
}

// Send only the selected fields, never the raw response or the search text.
export function patientFields(item: Patient): Patient {
  const result: Patient = {}
  for (const field of ['patientId', 'patientName', 'patientIdIssuer'] as const) {
    const value = item[field]?.trim()
    if (value) result[field] = value
  }
  if (item.patientIdScope && Object.keys(item.patientIdScope).length) result.patientIdScope = item.patientIdScope
  return result
}

interface PatientEvidence {
  patient: Patient
  requireCommonName: boolean
  firstName?: string
  commonNames?: string[]
}

// Keep just the evidence needed for another page of this search. Do not
// retain the raw replies, rows from other workspaces or any credentials.
export function createPacsPageHistory() {
  return {
    studies: new Map<string, PatientEvidence>(),
    series: new Map<string, Pick<PacsSeriesItem, 'studyInstanceUid' | 'modality' | 'numberOfSeriesRelatedInstances'>>()
  }
}

type PageHistory = ReturnType<typeof createPacsPageHistory>

// Older servers can copy the study name into a series even when the DIMSE
// row (or the DICOM JSON PN) names a different patient. Raw names may only
// narrow the visible selection. Never send them or use them as a new label.
function rawNameForms(raw?: PacsSeriesItem['raw']): string[][] {
  if (!raw) return []
  const forms: string[][] = []
  const collect = (value: unknown) => {
    if (value == null || value === '') return
    if (typeof value !== 'string') throw new PacsSelectionError()
    const parts = nameForms(value)
    if (parts.length) forms.push(parts)
  }
  collect(raw.PatientName)
  const tag = raw['00100010']
  if (typeof tag === 'object' && tag !== null) {
    const values = (tag as { Value?: unknown }).Value
    if (values != null && (!Array.isArray(values) || values.length > 1)) throw new PacsSelectionError()
    const value: unknown = Array.isArray(values) ? values[0] : undefined
    if (value && typeof value === 'object') {
      const row = value as Record<string,unknown>
      const parts = [row.Alphabetic, row.Ideographic, row.Phonetic].filter(part => part != null)
      if (parts.some(part => typeof part !== 'string')) throw new PacsSelectionError()
      collect(parts.join('='))
    } else collect(value)
  } else collect(tag)
  return forms
}

// Missing fields carry no contradictory evidence, but must not reset what a
// previous group established. Without a usable ID, require a common DICOM
// PN representation across the whole selection, not just adjacent pairs.
function mergePatient(items: (Patient & Pick<PacsSeriesItem, 'raw'>)[], previous?: PatientEvidence): PatientEvidence {
  let patient = previous?.patient ?? {}
  const rows = items.map(item => ({ item, rawNames: rawNameForms(item.raw) }))
  const requireCommonName = !!previous?.requireCommonName || rows.some(({item,rawNames}) =>
    !hasUsablePatientId(item.patientId) && (item.patientName?.trim() || rawNames.length))
  let firstName = previous?.firstName
  let commonNames = previous?.commonNames
  for (const { item, rawNames } of rows) {
    const incoming = patientFields(item)
    for (const key of ['patientId', 'patientIdIssuer'] as const) {
      if (patient[key] && incoming[key] && patient[key] !== incoming[key]) throw new PacsSelectionError()
    }
    if (incoming.patientName) {
      firstName ??= incoming.patientName
      rawNames.unshift(nameForms(incoming.patientName))
    }
    for (const forms of rawNames) {
      commonNames = commonNames ? commonNames.filter(name => forms.includes(name)) : forms
      if (requireCommonName && !commonNames.length) throw new PacsSelectionError()
    }
    if (patient.patientIdScope && incoming.patientIdScope) {
      for (const [key, parts] of Object.entries(incoming.patientIdScope)) {
        const existing = patient.patientIdScope[key]
        if (existing && JSON.stringify(existing) !== JSON.stringify(parts)) throw new PacsSelectionError()
      }
      incoming.patientIdScope = { ...patient.patientIdScope, ...incoming.patientIdScope }
    }
    patient = { ...patient, ...incoming }
  }
  // A later series query or download must not reintroduce an alias that
  // matched just one of the rows from the preceding response.
  if (requireCommonName && commonNames) {
    if (!firstName || !commonNames.length) throw new PacsSelectionError()
    const matching = new Set(commonNames)
    patient.patientName = firstName.split('=').filter(form => nameForms(form).some(name => matching.has(name))).join('=')
  }
  return { patient, requireCommonName, firstName, commonNames: firstName ? commonNames : undefined }
}

export function checkedStudies(items: PacsStudyItem[], history?: PageHistory): PacsStudyItem[] {
  const studies = new Map<string, PacsStudyItem[]>()
  for (const item of items) {
    if (!item.studyInstanceUid?.trim()) throw new PacsSelectionError()
    const group = studies.get(item.studyInstanceUid)
    if (group) group.push(item)
    else studies.set(item.studyInstanceUid, [item])
  }
  const verified = new Map<string, PatientEvidence>()
  const rows = [...studies].map(([uid, group]) => {
    const evidence = mergePatient(group, history?.studies.get(uid))
    verified.set(uid, evidence)
    const {raw: _raw, ...row} = group[0]!
    return { ...row, ...evidence.patient }
  })
  if (history) for (const [uid, evidence] of verified) history.studies.set(uid, evidence)
  return rows
}

function declaredCount(item: Pick<PacsSeriesItem, 'numberOfSeriesRelatedInstances'>): number | undefined {
  const count = item.numberOfSeriesRelatedInstances
  return typeof count === 'number' && Number.isSafeInteger(count) && count > 0 ? count : undefined
}

// A number of images or frames in the preview is not an instance count.
export function seriesRequest(item: PacsSeriesItem) {
  // A legacy study can carry several names into a series with no original PN.
  // Wait for the series query to narrow them before allowing any image transfer.
  if (!hasUsablePatientId(item.patientId) && new Set(nameForms(item.patientName ?? '')).size > 1) {
    throw new PacsAmbiguousNameError()
  }
  const expectedInstanceCount = declaredCount(item)
  return {
    ...patientFields(item),
    studyInstanceUid: item.studyInstanceUid,
    seriesInstanceUid: item.seriesInstanceUid,
    ...(expectedInstanceCount ? { expectedInstanceCount } : {})
  }
}

export function checkedSeries(study: PacsStudyItem, items: PacsSeriesItem[], history?: PageHistory): PacsSeriesItem[] {
  const rows = new Map<string, PacsSeriesItem>()
  const uid = study.studyInstanceUid
  const evidence = mergePatient([study, ...items], history?.studies.get(uid))
  const { patient, requireCommonName } = evidence
  for (const item of items) {
    if (item.studyInstanceUid !== uid || !item.seriesInstanceUid?.trim()) throw new PacsSelectionError()
    const previous = rows.get(item.seriesInstanceUid) ?? history?.series.get(item.seriesInstanceUid)
    if (previous && previous.studyInstanceUid !== uid) throw new PacsSelectionError()
    const known = previous && declaredCount(previous)
    const count = declaredCount(item)
    if (known && count && count !== known) throw new PacsSelectionError()
    const modality = item.modality?.trim().toUpperCase()
    const knownModality = previous?.modality?.trim().toUpperCase()
    if (knownModality && modality && knownModality !== modality) throw new PacsSelectionError()
    rows.set(item.seriesInstanceUid, {
      ...item,
      ...(known && !count ? { numberOfSeriesRelatedInstances: known } : {}),
      ...(modality || knownModality ? { modality: modality || knownModality } : {})
    })
  }
  // Commit a page only after every row passed, including the last one.
  if (history) {
    history.studies.set(uid, evidence)
    for (const [id, { studyInstanceUid, modality, numberOfSeriesRelatedInstances }] of rows) {
      history.series.set(id, { studyInstanceUid, modality, numberOfSeriesRelatedInstances })
    }
  }
  return [...rows.values()].map(({ raw: _raw, ...item }) => ({
    ...item, ...patient, ...(!requireCommonName && item.patientName?.trim() ? { patientName: item.patientName.trim() } : {})
  }))
}

export function seriesFingerprint(item: PacsSeriesItem): string {
  return JSON.stringify([item.studyInstanceUid, item.seriesInstanceUid, item.modality?.trim().toUpperCase(), patientFields(item), item.numberOfSeriesRelatedInstances])
}

export function checkedDownload(job: PacsSeriesDownloadJob, requested: PacsSeriesItem): LoadFolderResponse {
  const receipt = job.studyInstanceUid === requested.studyInstanceUid && job.seriesInstanceUid === requested.seriesInstanceUid
  if ((job.studyInstanceUid != null || job.seriesInstanceUid != null) && !receipt) throw new PacsSelectionError()

  const list = job.seriesList ?? []
  const matches = list.filter(item => item.seriesInstanceUid === requested.seriesInstanceUid)
  // A presentation state can update an existing image without a separate visible PR series.
  const linked = receipt && requested.modality === 'PR' && !matches.length
  const primary = linked ? list.find(item => item.seriesId === job.seriesId) : matches[0]
  if (!primary || job.status !== 'succeeded') throw new PacsSelectionError()
  // Other studies in the workspace can appear here as registration updates.
  const groups = linked ? [primary] : matches
  if (groups.some(row => row.studyInstanceUid !== requested.studyInstanceUid)) throw new PacsSelectionError()
  mergePatient([requested, ...groups])
  return {
    seriesId: linked ? null : primary.seriesId,
    seriesList: [primary, ...list.filter(row => row !== primary)],
    changedSeriesIds: job.changedSeriesIds,
    removedSeriesIds: job.removedSeriesIds,
    retiredMaskSeriesIds: job.retiredMaskSeriesIds,
    registrationRevision: job.registrationRevision,
    registrationRecovery: job.registrationRecovery
  }
}
