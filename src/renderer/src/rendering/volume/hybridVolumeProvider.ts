import type { ImagingProvider, ViewportSemanticSnapshot } from '../modes/imagingMode'
import { decodeHttpVolume, requiresFullResQuantification, VolumeBudgetManager, type VolumeData } from './protocol'

const HYBRID_VOLUME_UNSUPPORTED_VIEWS = new Set(['3D', '4D'])

export interface HybridVolumeProviderOptions {
  budgetManager?: VolumeBudgetManager
  fetchVolume?: (seriesId: string, maxBytes: number, signal: AbortSignal) => Promise<ArrayBuffer>
}

export function createHybridVolumeProvider(options: HybridVolumeProviderOptions = {}): ImagingProvider {
  const budgetManager = options.budgetManager ?? new VolumeBudgetManager()
  const activeSeriesByView = new Map<string, string>()

  return {
    mode: 'hybrid-volume',
    supportsView(snapshot: ViewportSemanticSnapshot) {
      if (HYBRID_VOLUME_UNSUPPORTED_VIEWS.has(String(snapshot.viewType).toUpperCase())) {
        return { supported: false, reason: `hybrid-volume does not support viewType ${snapshot.viewType}` }
      }
      if (snapshot.geometryKind !== 'planar') {
        return { supported: false, reason: `hybrid-volume requires planar geometry, got ${snapshot.geometryKind}` }
      }
      return { supported: true }
    },
    async activate(snapshot, signal) {
      if (signal.aborted) return { ok: false, reason: 'switch-cancelled' }
      let volume: VolumeData | undefined = budgetManager.get(snapshot.seriesId)
      if (volume && volume.header.dataVersion !== snapshot.dataVersion) volume = undefined
      if (!volume && options.fetchVolume) {
        const buffer = await options.fetchVolume(snapshot.seriesId, budgetManager.maxBytes, signal)
        if (signal.aborted) return { ok: false, reason: 'switch-cancelled' }
        volume = decodeHttpVolume(buffer, budgetManager.maxBytes)
        if (volume.header.seriesId !== snapshot.seriesId || volume.header.dataVersion !== snapshot.dataVersion) {
          return { ok: false, reason: `source-version-mismatch:${snapshot.viewId}` }
        }
        budgetManager.put(snapshot.seriesId, volume)
      }
      if (!volume) return { ok: false, reason: `volume-unavailable:${snapshot.seriesId}` }
      activeSeriesByView.set(snapshot.viewId, snapshot.seriesId)
      return {
        ok: true,
        frameId: snapshot.frameId ?? undefined,
        dataVersion: volume.header.dataVersion,
        sourceIdentity: snapshot.sourceIdentity,
        geometryKind: snapshot.geometryKind,
        unit: volume.header.unit
      }
    },
    deactivate(viewId: string) {
      const seriesId = activeSeriesByView.get(viewId)
      activeSeriesByView.delete(viewId)
      if (!seriesId) return
      const stillInUse = Array.from(activeSeriesByView.values()).includes(seriesId)
      if (!stillInUse) {
        budgetManager.delete(seriesId)
      }
    }
  }
}

export { requiresFullResQuantification }
