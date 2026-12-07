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
  options: ParsePureClientDicomOptions & { documents?: Map<string, PureClientSliceDocument> } = {}
): PureClientSliceDocument {
  const doc = parsePureClientDicom(buffer, { ...options, viewId })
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
