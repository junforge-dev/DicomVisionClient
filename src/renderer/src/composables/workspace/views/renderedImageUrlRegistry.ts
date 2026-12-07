import { resolveRenderedImageBlobPart } from './renderedImageObjectUrl'
import { copyExportFrame, type PresentedExportFrame } from '../../../rendering/presentedExportFrame'

interface RenderedImageUrlRegistryOptions {
  createObjectUrl?: typeof URL.createObjectURL
  fetch?: typeof fetch
  revokeObjectUrl?: typeof URL.revokeObjectURL
}

interface RenderedImageObjectUrlRecord {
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

export function renderedExportToken(source: string, viewId: string): string | null {
  const record = renderedImageObjectUrlRecords.get(source)
  return record && !record.revokeRequested && record.exportFrame?.viewId === viewId
    ? record.exportFrame.exportFrameToken : null
}

export function invalidateRenderedExportToken(source: string | null | undefined): void {
  const record = source && renderedImageObjectUrlRecords.get(source)
  if (record) delete record.exportFrame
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
  const ownedUrls = new Set<string>()
  const createObjectUrl = options.createObjectUrl ?? ((blob: Blob | MediaSource) => URL.createObjectURL(blob))
  const revokeObjectUrl = options.revokeObjectUrl ?? ((imageSrc: string) => URL.revokeObjectURL(imageSrc))
  const fetchImpl = options.fetch ?? fetch

  function markOwned(imageSrc: string | null | undefined): void {
    if (isRenderedImageObjectUrl(imageSrc)) {
      ownedUrls.add(imageSrc)
      if (!renderedImageObjectUrlRecords.has(imageSrc)) {
        renderedImageObjectUrlRecords.set(imageSrc, {
          leaseCount: 0,
          revokeObjectUrl,
          revokeRequested: false
        })
      }
    }
  }

  function create(imageBinary: ArrayBuffer | Uint8Array, mimeType: string, frame?: { viewId?: string; exportFrameToken?: string | null }): string {
    const imageSrc = createObjectUrl(new Blob([resolveRenderedImageBlobPart(imageBinary)], { type: mimeType }))
    markOwned(imageSrc)
    const record = renderedImageObjectUrlRecords.get(imageSrc)
    if (record && imageBinary.byteLength && frame?.viewId && typeof frame.exportFrameToken === 'string' && frame.exportFrameToken.trim()) {
      record.exportFrame = { viewId: frame.viewId, exportFrameToken: frame.exportFrameToken }
    }
    return imageSrc
  }

  async function clone(imageSrc: string | null | undefined): Promise<{ imageSrc: string | null; ownsImageSrc: boolean }> {
    if (!imageSrc) {
      return { imageSrc: null, ownsImageSrc: false }
    }
    if (!isRenderedImageObjectUrl(imageSrc)) {
      return { imageSrc, ownsImageSrc: false }
    }

    try {
      const response = await fetchImpl(imageSrc)
      if (!response.ok) {
        return { imageSrc, ownsImageSrc: false }
      }
      const clonedImageSrc = createObjectUrl(await response.blob())
      markOwned(clonedImageSrc)
      return {
        imageSrc: clonedImageSrc,
        ownsImageSrc: true
      }
    } catch {
      return { imageSrc, ownsImageSrc: false }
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
    for (const imageSrc of [...ownedUrls]) {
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
