import type { SourceKeyResponse, MaskPlaneReference, MaskSliceResponse } from '@shared/generated/backendApi'
import type { Affine2 } from '../slice/geometry'
import type { OverlayImageFrame } from '../../components/viewer/overlays/overlayGeometry'
import type { MprPlaneInfo } from '@shared/generated/backendApi'

export const sourceIdentity = (s: SourceKeyResponse): string => JSON.stringify([s.workspace_id, s.series_id, s.phase_id, s.data_revision])
export interface MaskFrameKey { sourceIdentity: string; frameId: string; geometryRevision: number; collectionRevision: number }
export interface MaskLayer { id: string; revision: number; pixels: Uint8Array }
export interface MaskFrame extends MaskFrameKey {
  sourceFingerprint?: string | null
  stablePhaseKey?: string | null
  sampleId: string; maskEpoch: number; width: number; height: number; layers: MaskLayer[]; pixelToLps?: number[][]
}
export interface PresentedMaskPlane {
  imageSrc?: string
  viewId: string
  seriesId: string
  reference: MaskPlaneReference
}
export const maskGeometryIdentity = (p: MprPlaneInfo | null | undefined): string => JSON.stringify(p &&
  [p.centerWorld, p.rowWorld, p.colWorld, p.normalWorld, p.outputShape, p.pixelSpacingRowMm, p.pixelSpacingColMm])
export interface NumericMaskPresentation {
  reference: MaskPlaneReference | null; matrix: Affine2; width: number; height: number; geometryIdentity: string; renderer: string
}
export const acceptMaskFrame = (current: MaskFrameKey, response: MaskFrameKey): boolean =>
  current.sourceIdentity === response.sourceIdentity && current.frameId === response.frameId &&
  current.geometryRevision === response.geometryRevision && current.collectionRevision === response.collectionRevision

export function decodeMaskFrame(r: MaskSliceResponse): MaskFrame {
  const size = r.width * r.height
  if (!Number.isSafeInteger(size) || size < 1 || size > 4194304 || r.layers.length > 128 || size * r.layers.length > 32 * 1024 * 1024) throw new Error('mask-slice-limit')
  const ids = new Set<string>()
  const layers = r.layers.map(layer => {
    if (ids.has(layer.mask_id) || layer.dtype !== 'uint8' || layer.encoding !== 'base64' || layer.data_base64.length > Math.ceil(size / 3) * 4) throw new Error('mask-slice-limit')
    ids.add(layer.mask_id)
    const raw = atob(layer.data_base64)
    if (raw.length !== size) throw new Error('mask-slice-limit')
    return { id: layer.mask_id, revision: layer.mask_revision, pixels: Uint8Array.from(raw, c => c.charCodeAt(0)) }
  })
  return { sourceIdentity: sourceIdentity(r.source_key), sourceFingerprint:r.source_fingerprint, stablePhaseKey:r.stable_phase_key,
    frameId: r.frame_id, geometryRevision: r.geometry_revision,
    collectionRevision: r.collection_revision, sampleId: r.sample_id, maskEpoch: r.mask_epoch, width: r.width, height: r.height, layers, pixelToLps: r.pixel_to_lps }
}

export class ByteCache<T> {
  private entries = new Map<string, T>()
  bytes = 0
  constructor(private limit: number, private count: number, private size: (value: T) => number) {}
  get(key: string): T | undefined {
    const value = this.entries.get(key)
    if (value !== undefined) { this.entries.delete(key); this.entries.set(key, value) }
    return value
  }
  set(key: string, value: T): void {
    const previous = this.entries.get(key)
    if (previous !== undefined) this.bytes -= this.size(previous)
    this.entries.delete(key)
    const bytes = this.size(value)
    if (bytes > this.limit) return
    this.entries.set(key, value); this.bytes += bytes
    while (this.entries.size > this.count || this.bytes > this.limit) {
      const oldest = this.entries.keys().next().value!
      this.bytes -= this.size(this.entries.get(oldest)!); this.entries.delete(oldest)
    }
  }
  clear(): void { this.entries.clear(); this.bytes = 0 }
  keys(): string[] { return [...this.entries.keys()] }
}

/** Cancellation discards pending work, never releases a running server sampler's slot. */
export class LatestMaskQueue {
  private running = new Set<string>()
  private pending = new Map<string, () => Promise<void>>()
  private waiters: (() => void)[] = []
  constructor(private concurrency = 2, private pendingLimit = 6) {}
  submit(key: string, work: () => Promise<void>): void {
    this.pending.set(key, work)
    while (this.pending.size > this.pendingLimit) this.pending.delete(this.pending.keys().next().value!)
    this.drain()
  }
  cancel(key: string): void { this.pending.delete(key); this.drain() }
  clear(): void { this.pending.clear(); this.drain() }
  idle(): Promise<void> { return !this.running.size && !this.pending.size ? Promise.resolve() : new Promise(r => this.waiters.push(r)) }
  private drain(): void {
    for (const [key, work] of this.pending) {
      if (this.running.size >= this.concurrency) break
      if (this.running.has(key)) continue
      this.pending.delete(key); this.running.add(key)
      void work().catch(() => undefined).finally(() => { this.running.delete(key); this.drain() })
    }
    if (!this.running.size && !this.pending.size) this.waiters.splice(0).forEach(r => r())
  }
}

export function legacyMaskMatrix(m: number[][], frame: OverlayImageFrame): Affine2 | null {
  if (!frame.naturalWidth || !frame.naturalHeight || !m?.[1]) return null
  const sx = frame.width / frame.naturalWidth, sy = frame.height / frame.naturalHeight
  const result: Affine2 = [m[0][0] * sx, m[1][0] * sy, m[0][1] * sx, m[1][1] * sy, frame.left + m[0][2] * sx, frame.top + m[1][2] * sy]
  // normalizeMprPlaneInfo converted both grids to outer edges. Mask texels are indexed by center.
  return result.every(Number.isFinite) ? [result[0], result[1], result[2], result[3], result[4] + (result[0] + result[2]) / 2, result[5] + (result[1] + result[3]) / 2] : null
}

export function compositeMasks(width: number, height: number, layers: MaskLayer[], metadata: { id: string; revision: number; visible: boolean; color: string }[], mode: 'fill' | 'outline'): Uint8ClampedArray {
  const rgba = new Uint8ClampedArray(width * height * 4)
  for (const mask of metadata) {
    if (!mask.visible) continue
    const layer = layers.find(l => l.id === mask.id && l.revision === mask.revision)
    if (!layer || !/^#[a-f\d]{6}$/i.test(mask.color)) continue
    const color = [1, 3, 5].map(i => parseInt(mask.color.slice(i, i + 2), 16))
    const pixels = layer.pixels
    for (let i = 0; i < pixels.length; i++) {
      if (!pixels[i]) continue
      if (mode === 'outline' && i >= width && i < pixels.length - width && i % width > 0 && i % width < width - 1 && pixels[i - 1] && pixels[i + 1] && pixels[i - width] && pixels[i + width]) continue
      rgba[i * 4] = color[0]; rgba[i * 4 + 1] = color[1]; rgba[i * 4 + 2] = color[2]; rgba[i * 4 + 3] = 255
    }
  }
  return rgba
}
