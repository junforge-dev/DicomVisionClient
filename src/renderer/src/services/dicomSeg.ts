import { api, getBackendOrigin } from './api'
import { getWorkspaceId, pinWorkspaceRequest } from './workspaceIdentity'
import type { SegDocument, SegEdit, SegSlice } from '@shared/generated/backendApi'

export type { SegDocument as SegInfo, SegSlice } from '@shared/generated/backendApi'

export class InvalidSegExportError extends Error {
  constructor() { super('The service returned an invalid DICOM SEG file.') }
}

export function openSegSource(seriesId: string) {
  const owner = { origin: getBackendOrigin(), workspace: getWorkspaceId() }
  const base = '/dicom/seg/' + encodeURIComponent(seriesId)
  return {
    async open(instanceIndex: number, signal: AbortSignal) {
      return (await api.get<SegDocument>(base + '/open', { ...pinWorkspaceRequest(owner, signal), timeout: 120000, params: { instanceIndex } })).data
    },
    async slice(instanceIndex: number, sliceIndex: number, revision: string, signal: AbortSignal) {
      return (await api.get<SegSlice>(base + '/slice', { ...pinWorkspaceRequest(owner, signal), timeout: 120000, params: { instanceIndex, sliceIndex, revision } })).data
    },
    async save(instanceIndex: number, revision: string, edits: SegEdit[], signal: AbortSignal) {
      const response = await api.post<ArrayBuffer>(base + '/export', { instanceIndex, revision, edits }, {
        ...pinWorkspaceRequest(owner, signal), responseType: 'arraybuffer', timeout: 120000,
      })
      const bytes = new Uint8Array(response.data)
      if (bytes.length <= 132 || new TextDecoder().decode(bytes.subarray(128, 132)) !== 'DICM') {
        throw new InvalidSegExportError()
      }
      return bytes
    },
  }
}
