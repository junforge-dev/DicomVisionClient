import type { SliceHeader } from './protocol'

const PREFIX = 'dicomVision.numericMeasurements.v1:'

// Source identities, not server view IDs or upload paths, survive reopening.
export function measurementSeriesKey(header: SliceHeader): string | null {
  const meta = header.metadata
  if (!meta.studyInstanceUid || !meta.seriesInstanceUid) return null
  return PREFIX + JSON.stringify([meta.studyInstanceUid, meta.seriesInstanceUid,
    header.geometry.frameOfReferenceUid, meta.viewType ?? 'Stack'])
}

export function measurementFrameKey(header: SliceHeader): string {
  if (!measurementSeriesKey(header)) return header.frameId
  return JSON.stringify([header.metadata.sourceSopInstanceUid ?? null,
    header.metadata.sourceFrameNumber ?? null, header.geometry,
    header.metadata.mprMipConfig, header.layers.map(layer => [layer.key, layer.channels])])
}

export function readMeasurementRecords(key: string): unknown[] {
  const raw = localStorage.getItem(key)
  if (raw === null) return []
  const document = JSON.parse(raw)
  if (document.version !== 1 || !Array.isArray(document.records)) throw new Error('Invalid measurement storage')
  return document.records
}

export function writeMeasurementRecords(key: string, records: unknown[]): void {
  if (records.length) localStorage.setItem(key, JSON.stringify({ version: 1, records }))
  else localStorage.removeItem(key)
}
