import { inject, onScopeDispose, provide, shallowReactive, type InjectionKey } from 'vue'
import type { SliceHeader } from '../../../rendering/slice/protocol'
import { getSliceViewport } from '../../../rendering/slice/runtime'
import type { ViewerTabItem } from '../../../types/viewer'
import { parseSliceLabel } from './useKeySliceStars'

// The tab receives a decoded frame before the canvas draws it. Keep the last
// painted position local to this viewer, independent of requested navigation.
type Paint = { header: SliceHeader }
const key: InjectionKey<Map<string, Paint>> = Symbol('paintedStack')

export function sameStack(shown: SliceHeader, next: SliceHeader | undefined): boolean {
  return !!next && next.viewId === shown.viewId && next.dataVersion === shown.dataVersion &&
    next.metadata.seriesId === shown.metadata.seriesId && next.metadata.viewType === shown.metadata.viewType &&
    next.metadata.slice_info?.total === shown.metadata.slice_info?.total
}

export function usePaintedStack() {
  const parent = inject(key, null)
  const paints = parent ?? shallowReactive(new Map<string, Paint>())
  if (!parent) provide(key, paints)

  function paintedHeader(viewId: string | null | undefined) {
    const shown = viewId ? paints.get(viewId)?.header : undefined
    return shown && sameStack(shown, getSliceViewport(shown.viewId)?.frame.header) ? shown : undefined
  }

  function paintedLabel(viewId: string | null | undefined, incoming: string): string {
    const info = paintedHeader(viewId)?.metadata.slice_info
    return info && incoming ? `${info.current + 1} / ${info.total}` : incoming
  }

  // The incoming position can size a slider before the first draw. Only
  // the canvas can confirm which numeric plane a star would refer to.
  function starIndex({ imageSrc, viewId, seriesId, sliceLabel }: Pick<ViewerTabItem, 'imageSrc' | 'viewId' | 'seriesId' | 'sliceLabel'>): number | null {
    if (!imageSrc || !seriesId) return null
    if (!imageSrc.startsWith('slice:')) return parseSliceLabel(sliceLabel)?.index ?? null
    if (!imageSrc.startsWith(`slice:${viewId}:`)) return null
    const metadata = paintedHeader(viewId)?.metadata
    return metadata?.seriesId === seriesId ? metadata.slice_info?.current ?? null : null
  }

  return { paintedLabel, starIndex }
}

export function useReportStackPaint() {
  const paints = inject(key, null)
  let own: Paint | undefined
  function report(header: SliceHeader | null): void {
    if (!paints || header === own?.header) return
    // A replacement canvas may have already drawn the same frame.
    if (own && own.header.viewId !== header?.viewId && paints.get(own.header.viewId) === own) {
      paints.delete(own.header.viewId)
    }
    own = header ? { header } : undefined
    if (own) paints.set(own.header.viewId, own)
  }
  onScopeDispose(() => report(null))
  return report
}
