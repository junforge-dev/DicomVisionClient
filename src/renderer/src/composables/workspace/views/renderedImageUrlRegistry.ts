import { resolveRenderedImageBlobPart } from './renderedImageObjectUrl'
import { copyExportFrame, tagEvidence, type PresentedExportFrame, type PresentedFrameIdentity } from '../../../rendering/presentedExportFrame'

interface RenderedImageUrlRegistryOptions {
  createObjectUrl?: typeof URL.createObjectURL
  revokeObjectUrl?: typeof URL.revokeObjectURL
}

interface RenderedImageObjectUrlRecord {
  owner?: { viewId: string; dataVersion?: string | null }
  liveFrame?: { viewId: string; identity: PresentedFrameIdentity }
  exportFrame?: {
    viewId: string
    exportFrameToken: string
    presentation?: { viewportKey: string; frame: PresentedExportFrame }
  }
  leaseCount: number
  revokeObjectUrl: typeof URL.revokeObjectURL
  revokeRequested: boolean
}

const renderedImageObjectUrlRecords = new Map<string, RenderedImageObjectUrlRecord>()

export function renderedImageOwner(source: string) {
  return renderedImageObjectUrlRecords.get(source)?.owner
}

export function renderedFrameIdentity(source: string, viewId: string): PresentedFrameIdentity | null {
  const record = renderedImageObjectUrlRecords.get(source)
  const frame = record?.liveFrame
  return frame && !record?.revokeRequested && frame.viewId === viewId
    ? { ...frame.identity } : null
}

export function renderedExportToken(source: string, viewId: string): string | null {
  const record = renderedImageObjectUrlRecords.get(source)
  return record && !record.revokeRequested && record.exportFrame?.viewId === viewId
    ? record.exportFrame.exportFrameToken : null
}

export function invalidateRenderedExportToken(source: string | null | undefined): void {
  const record = source && renderedImageObjectUrlRecords.get(source)
  if (record) {
    delete record.exportFrame
    delete record.liveFrame
  }
}

export function bindRenderedExportOverlays(
  source: string, viewId: string, viewportKey: string,
  overlays: Pick<PresentedExportFrame, 'cornerInfo' | 'annotations' | 'measurements'>
): PresentedExportFrame | undefined {
  const record = renderedImageObjectUrlRecords.get(source)
  const wire = record?.exportFrame
  if (!wire || record?.revokeRequested || wire.viewId !== viewId) return
  // Keep the first resolved pane metadata for the lifetime of these pixels, including 4D cache revisits.
  wire.presentation ??= { viewportKey, frame: copyExportFrame({
    ...overlays, exportFrameToken: wire.exportFrameToken, cornerInfoFrameToken: wire.exportFrameToken
  }) }
  return wire.presentation.viewportKey === viewportKey ? wire.presentation.frame : undefined
}

export function isRenderedImageObjectUrl(imageSrc: string | null | undefined): imageSrc is string {
  return Boolean(imageSrc?.startsWith('blob:'))
}

export function retainRenderedImageObjectUrl(imageSrc: string | null | undefined): void {
  if (!isRenderedImageObjectUrl(imageSrc)) {
    return
  }
  const record = renderedImageObjectUrlRecords.get(imageSrc)
  if (record) {
    record.leaseCount += 1
  }
}

export function releaseRenderedImageObjectUrl(imageSrc: string | null | undefined): void {
  if (!isRenderedImageObjectUrl(imageSrc)) {
    return
  }
  const record = renderedImageObjectUrlRecords.get(imageSrc)
  if (!record) {
    return
  }
  record.leaseCount = Math.max(0, record.leaseCount - 1)
  if (record.leaseCount === 0 && record.revokeRequested) {
    renderedImageObjectUrlRecords.delete(imageSrc)
    record.revokeObjectUrl(imageSrc)
  }
}

export function createRenderedImageUrlRegistry(options: RenderedImageUrlRegistryOptions = {}) {
  // The URL already keeps this immutable Blob alive. Drop our reference at
  // revoke, even if the URL itself remains leased by a display or decoder.
  const ownedUrls = new Map<string, Blob | undefined>()
  const createObjectUrl = options.createObjectUrl ?? ((blob: Blob | MediaSource) => URL.createObjectURL(blob))
  const revokeObjectUrl = options.revokeObjectUrl ?? ((imageSrc: string) => URL.revokeObjectURL(imageSrc))

  function markOwned(imageSrc: string | null | undefined, blob?: Blob): void {
    if (isRenderedImageObjectUrl(imageSrc)) {
      if (!ownedUrls.has(imageSrc)) ownedUrls.set(imageSrc, blob)
      if (!renderedImageObjectUrlRecords.has(imageSrc)) {
        renderedImageObjectUrlRecords.set(imageSrc, {
          leaseCount: 0,
          revokeObjectUrl,
          revokeRequested: false
        })
      }
    }
  }

  function create(imageBinary: ArrayBuffer | Uint8Array, mimeType: string, frame?: {
    viewId?: string; frameId?: string | null; dataVersion?: string | null; exportFrameToken?: string | null
    slice_info?: { current: number; total: number }
    mtfPlane?: { sliceIndex: number; sopInstanceUid: string } | null
    sourceDataVersions?: Record<string, string>
    volumeClipToken?: string
    supportsFrameCheck?: boolean
    supportsSourceGeometryExport?: boolean
  }): string {
    const blob = new Blob([resolveRenderedImageBlobPart(imageBinary)], { type: mimeType })
    const imageSrc = createObjectUrl(blob)
    markOwned(imageSrc, blob)
    const record = renderedImageObjectUrlRecords.get(imageSrc)
    if (record && frame?.viewId) record.owner = { viewId: frame.viewId, dataVersion: frame.dataVersion }
    if (record && imageBinary.byteLength && frame?.viewId && typeof frame.frameId === 'string' && frame.frameId.trim() &&
        typeof frame.dataVersion === 'string' && frame.dataVersion.trim()) {
      record.liveFrame = { viewId: frame.viewId, identity: {
        mode: 'remote', frameId: frame.frameId, dataVersion: frame.dataVersion,
        ...tagEvidence(frame, false),
        ...(frame.volumeClipToken && { volumeClipToken: frame.volumeClipToken }),
        ...(frame.supportsFrameCheck === true && { supportsFrameCheck: true }),
        ...(frame.supportsSourceGeometryExport === true && { supportsSourceGeometryExport: true })
      } }
    }
    if (record && imageBinary.byteLength && frame?.viewId && typeof frame.exportFrameToken === 'string' && frame.exportFrameToken.trim()) {
      record.exportFrame = { viewId: frame.viewId, exportFrameToken: frame.exportFrameToken }
    }
    return imageSrc
  }

  async function clone(imageSrc: string | null | undefined): Promise<{ imageSrc: string | null; ownsImageSrc: boolean }> {
    const empty = { imageSrc: null, ownsImageSrc: false }
    if (!imageSrc) return empty
    if (!isRenderedImageObjectUrl(imageSrc)) {
      return { imageSrc, ownsImageSrc: false }
    }

    const blob = ownedUrls.get(imageSrc)
    const original = renderedImageObjectUrlRecords.get(imageSrc)
    if (!blob || !original || original.revokeRequested) return empty
    try {
      // The original view is released before the layout mounts. Use a new
      // URL and preserve only the source binding, never frame/export rights.
      const clonedImageSrc = createObjectUrl(blob)
      markOwned(clonedImageSrc, blob)
      const preview = renderedImageObjectUrlRecords.get(clonedImageSrc)
      if (preview && original.owner) preview.owner = { ...original.owner }
      return {
        imageSrc: clonedImageSrc,
        ownsImageSrc: true
      }
    } catch {
      return empty
    }
  }

  function revoke(imageSrc: string | null | undefined): void {
    if (!isRenderedImageObjectUrl(imageSrc)) {
      return
    }
    if (!ownedUrls.delete(imageSrc)) {
      return
    }
    const record = renderedImageObjectUrlRecords.get(imageSrc)
    if (!record) {
      revokeObjectUrl(imageSrc)
      return
    }
    record.revokeRequested = true
    if (record.leaseCount === 0) {
      renderedImageObjectUrlRecords.delete(imageSrc)
      record.revokeObjectUrl(imageSrc)
    }
  }

  function revokeMany(imageSrcs: Iterable<string | null | undefined>): void {
    for (const imageSrc of imageSrcs) {
      revoke(imageSrc)
    }
  }

  function revokeAll(): void {
    for (const imageSrc of [...ownedUrls.keys()]) {
      revoke(imageSrc)
    }
  }

  return {
    clone,
    create,
    markOwned,
    revoke,
    revokeAll,
    revokeMany
  }
}
