import type { SliceHeader } from '../slice/protocol'
import type { ImagingProvider, ViewportSemanticSnapshot } from '../modes/imagingMode'
import { parsePureClientDicom, type ParsePureClientDicomOptions, type PureClientSliceDocument } from './dicomReader'

export interface PureClientStoreEntry {
  document: PureClientSliceDocument
}

const PURE_CLIENT_SUPPORTED_VIEWS = new Set(['STACK', 'COMPARE', 'COMPARESTACK'])

export interface PureClientProviderOptions {
  maxBytes?: number
  documents?: Map<string, PureClientSliceDocument>
}

export function loadLocalDicomBuffer(
  viewId: string,
  buffer: ArrayBuffer,
  options: ParsePureClientDicomOptions & { documents?: Map<string, PureClientSliceDocument>; sourceFrame?: SliceHeader } = {}
): PureClientSliceDocument {
  const doc = parsePureClientDicom(buffer, { ...options, viewId })
  const source = options.sourceFrame
  if (source) {
    const local = doc.frame.header.metadata
    if (source.viewId !== viewId || !source.dataVersion || !source.metadata.seriesId ||
        !source.metadata.slice_info || source.metadata.sourceFrameNumber !== 1 ||
        !local.sourceInstanceContentKey || source.metadata.sourceInstanceContentKey !== local.sourceInstanceContentKey ||
        source.metadata.sourceSopInstanceUid !== doc.sopInstanceUid) {
      throw new Error('Local DICOM file does not match the confirmed source frame')
    }
    doc.frame.header.dataVersion = source.dataVersion
    local.seriesId = source.metadata.seriesId
    local.slice_info = { ...source.metadata.slice_info }
  }
  options.documents?.set(viewId, doc)
  return doc
}

export function createPureClientProvider(options: PureClientProviderOptions = {}): ImagingProvider {
  const documents = options.documents ?? new Map<string, PureClientSliceDocument>()

  return {
    mode: 'pure-client',
    supportsView(snapshot: ViewportSemanticSnapshot) {
      if (!PURE_CLIENT_SUPPORTED_VIEWS.has(String(snapshot.viewType).toUpperCase())) {
        return { supported: false, reason: `pure-client does not support viewType ${snapshot.viewType}` }
      }
      if (snapshot.geometryKind === 'curved') {
        return { supported: false, reason: 'pure-client does not support curved CPR geometry' }
      }
      if (!documents.has(snapshot.viewId)) {
        return { supported: false, reason: `no local DICOM document loaded for ${snapshot.viewId}` }
      }
      return { supported: true }
    },
    async activate(snapshot, signal) {
      if (signal.aborted) return { ok: false, reason: 'switch-cancelled' }
      const doc = documents.get(snapshot.viewId)
      if (!doc) {
        return { ok: false, reason: `no local DICOM document loaded for ${snapshot.viewId}` }
      }
      const sourceIndex = doc.frame.header.metadata.slice_info?.current ?? 0
      if (snapshot.sliceIndex !== sourceIndex || snapshot.seriesId !== doc.frame.header.metadata.seriesId ||
          (snapshot.sourceInstanceContentKey && snapshot.sourceInstanceContentKey !== doc.frame.header.metadata.sourceInstanceContentKey)) {
        return { ok: false, reason: `source-mismatch:${snapshot.viewId}` }
      }
      return {
        ok: true,
        frameId: doc.frame.header.frameId,
        dataVersion: doc.frame.header.dataVersion,
        sourceIdentity: snapshot.sourceIdentity,
        geometryKind: doc.geometryKind,
        unit: doc.frame.layers[0]?.descriptor.unit ?? null
      }
    },
    deactivate(viewId: string) {
      void viewId
    }
  }
}
