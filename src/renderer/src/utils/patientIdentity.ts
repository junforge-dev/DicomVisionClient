import type { FolderSeriesItem } from '../types/viewer'

const placeholderIds = new Set([
  'unknown', 'anonymous', 'anon', 'deidentified', 'de-identified', 'n/a', 'none', 'null', '-', '?',
  '未知', '匿名', '不详', '未提供', 'desconhecido', 'anônimo', 'anónimo'
])

export function hasUsablePatientId(value: string | null | undefined): boolean {
  const id = value?.trim()
  return Boolean(id && !/^0+$/.test(id) && !placeholderIds.has(id.normalize('NFC').toLowerCase()))
}

export function validStudyUid(series: FolderSeriesItem): string | null {
  return validDicomUid(series.studyInstanceUid)
}

export function validDicomUid(value: string | null | undefined): string | null {
  const uid = value?.trim()
  if (!uid || uid.length > 64 || !/[1-9]/.test(uid)) return null
  return /^(?:0|[1-9][0-9]*)(?:\.(?:0|[1-9][0-9]*))+$/.test(uid) ? uid : null
}

// The server checks the entire series and its issuing authority. A withheld
// grouping is a refusal. Older services send no field and can only identify
// a study. Visible fields may split conflicting rows, never join studies.
export function patientGroupKey(series: FolderSeriesItem): string {
  const group = series.patientGroupId
  const uid = validStudyUid(series)
  if (!uid || (group !== undefined && (typeof group !== 'string' || !group.trim()))) {
    return JSON.stringify(['series', series.seriesId])
  }
  const id = series.patientId?.trim() || ''
  const name = series.patientName?.trim() || ''
  const study = group && hasUsablePatientId(id) ? null : uid
  return JSON.stringify(['patient', group, study, id, name])
}

export function hasCompatibleFusionContext(source: FolderSeriesItem, candidate: FolderSeriesItem): boolean {
  const uid = validStudyUid(source)
  return Boolean(uid && uid === validStudyUid(candidate) && patientGroupKey(source) === patientGroupKey(candidate))
}
