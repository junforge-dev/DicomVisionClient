import { shallowReactive, type InjectionKey } from 'vue'
import type { FusionPaneKey, ViewerTabItem } from '../../../types/viewer'
import type { SamplingReceipt } from './mprSlabReading'
import {
  FUSION_CT_AXIAL_PANE_KEY, FUSION_OVERLAY_AXIAL_PANE_KEY, FUSION_PANE_KEYS, FUSION_PET_CORONAL_MIP_PANE_KEY,
  isFusionPaneKey
} from './viewerWorkspaceTabs'

function gridPosition(label: string | undefined) {
  const match = label?.trim().match(/^(\d+)\s*\/\s*(\d+)$/)
  if (!match) return
  const current = Number(match[1]), total = Number(match[2])
  if (Number.isSafeInteger(total) && current > 0 && current <= total) return { current, total }
}

// Axial scroll commands always move the CT grid. The nearest PET source
// plane can repeat, have a different total, or run in the opposite direction.
export function fusionNavigationLabel(tab: ViewerTabItem, key: string): string {
  if (!isFusionPaneKey(key)) return ''
  if (key === FUSION_PET_CORONAL_MIP_PANE_KEY) return tab.fusionSliceLabels?.[key] ?? ''
  const revision = tab.fusionImageRevisions?.[key]
  for (const axis of [FUSION_CT_AXIAL_PANE_KEY, FUSION_OVERLAY_AXIAL_PANE_KEY]) {
    const candidate = tab.fusionImageRevisions?.[axis]
    if (candidate === null || candidate !== revision) continue
    const label = tab.fusionSliceLabels?.[axis]?.trim()
    if (label && gridPosition(label)) return label
  }
  return ''
}

export const FUSION_READING: InjectionKey<ReturnType<typeof createFusionReading>> = Symbol('fusion-reading')

type Wait = {
  key: FusionPaneKey
  tab: string
  receipts: number
  minimum?: number
  color?: string
  requested?: { current: number; total: number }
  timer?: ReturnType<typeof setTimeout>
}

// The scroll delta addresses CT space. The returned PET slice can have a
// different index and total. Match the applied group revision to each pane's
// own paint, never the group header last updated by one of its siblings.
export function createFusionReading(tabByView: (id: string) => ViewerTabItem | undefined, warn: (id: string) => void) {
  const pending = shallowReactive(new Map<string, Wait>())
  const painted = new Map<string, string>()
  const labels = shallowReactive(new Map<string, string>())
  // A rebind can return the same frame ID. An image load, a local numeric
  // repaint or a late receipt must not stand in for a new socket result.
  // All panes need a reply. A collapsed desktop reference has no canvas
  // dimensions, so only its own reads wait for it to paint on expansion.
  const reconnect = shallowReactive(new Map<string, { source: string; version: string; revision: number } | null>())
  const expanded = new Map<string, FusionPaneKey>()
  const awaitingPaint = shallowReactive(new Set<string>())
  function checkReconnect(tab: ViewerTabItem) {
    const visible = expanded.get(tab.key)
    let group: { version: string; revision: number } | undefined
    for (const pane of FUSION_PANE_KEYS) {
      const id = tab.fusionViewIds?.[pane]
      if (!id) continue
      const result = reconnect.get(id)
      if (!result || result.revision !== tab.fusionImageRevisions?.[pane]) return
      group ??= result
      if (result.version !== group.version || result.revision !== group.revision) return
      const { source } = result
      if (source !== tab.fusionImages?.[pane]) return
      if (source !== painted.get(id) && !(visible && visible !== pane && source.startsWith('slice:'))) return
    }
    for (const id of Object.values(tab.fusionViewIds ?? {})) {
      if (!id) continue
      if (reconnect.get(id)?.source !== painted.get(id)) awaitingPaint.add(id)
      reconnect.delete(id)
    }
  }
  function finish(id: string) {
    clearTimeout(pending.get(id)?.timer)
    pending.delete(id)
  }
  function check(id: string, tab: ViewerTabItem) {
    const entry = pending.get(id)
    if (!entry || entry.receipts || entry.tab !== tab.key || entry.minimum == null) return
    const key = entry.key
    if (tab.fusionViewIds?.[key] !== id || painted.get(id) !== tab.fusionImages?.[key]) return
    if ((tab.fusionImageRevisions?.[key] ?? -1) < entry.minimum) return
    if (entry.color && tab.fusionPseudocolorPresets?.[key] !== entry.color) return
    finish(id)
  }
  function begin(tab: ViewerTabItem, keys: FusionPaneKey[], color?: string, delta?: number): SamplingReceipt | undefined {
    const entries = new Map<string, Wait>()
    for (const key of keys) {
      const id = tab.fusionViewIds?.[key]
      const image = tab.fusionImages?.[key]
      if (!id || !image) continue
      const previous = pending.get(id)
      // Numeric palettes are applied in the browser and guarded by paintPending.
      if (color && (image.startsWith('slice:') || (previous?.color ?? tab.fusionPseudocolorPresets?.[key]) === color)) continue
      const entry: Wait = previous ?? shallowReactive({ tab: tab.key, key, receipts: 0 })
      if (color) entry.color = color
      if (delta) {
        const base = entry.requested ?? gridPosition(fusionNavigationLabel(tab, key))
        if (base) entry.requested = { total: base.total, current: Math.max(1, Math.min(base.current + delta, base.total)) }
      }
      entry.receipts++
      clearTimeout(entry.timer)
      entry.timer = setTimeout(() => {
        if (pending.get(id) !== entry) return
        finish(id)
        warn(id)
      }, 10_000)
      pending.set(id, entry)
      entries.set(id, entry)
    }
    if (!entries.size) return
    const legacyMinimum = (tab.fusionInfo?.revision ?? -1) + 1
    return revision => {
      for (const [id, entry] of entries) {
        if (pending.get(id) !== entry) continue
        const current = tabByView(id)
        if (!current || current.key !== entry.tab || current.fusionViewIds?.[entry.key] !== id) {
          finish(id)
          continue
        }
        entry.receipts--
        if (revision !== false) entry.minimum = Math.max(entry.minimum ?? 0, revision ?? legacyMinimum)
        if (!entry.receipts && entry.minimum == null) {
          finish(id)
          warn(id)
        } else check(id, current)
      }
    }
  }
  return {
    expand(tab: ViewerTabItem, key: FusionPaneKey | null) {
      if (!key) {
        expanded.delete(tab.key)
        return
      }
      expanded.set(tab.key, key)
      if (reconnect.has(tab.fusionViewIds?.[key] ?? '')) checkReconnect(tab)
    },
    disconnect(tabs: ViewerTabItem[]) {
      for (const id of pending.keys()) finish(id)
      painted.clear()
      awaitingPaint.clear()
      reconnect.clear()
      for (const tab of tabs) {
        if (tab.viewType !== 'PETCTFusion') continue
        for (const id of Object.values(tab.fusionViewIds ?? {})) if (id) reconnect.set(id, null)
      }
    },
    recovering(id?: string | null) { return !!id && reconnect.has(id) },
    received(id: string, source: string, dataVersion?: string | null) {
      if (!source || !reconnect.has(id)) return
      const tab = tabByView(id)
      const key = FUSION_PANE_KEYS.find(pane => tab?.fusionViewIds?.[pane] === id)
      if (!tab || !key || tab.fusionImages?.[key] !== source) return
      const revision = tab.fusionImageRevisions?.[key]
      if (revision == null) return
      reconnect.set(id, { source, version: dataVersion ?? '', revision })
      checkReconnect(tab)
    },
    palette: (tab: ViewerTabItem, keys: FusionPaneKey[], color: string) => begin(tab, keys, color),
    scroll: (tab: ViewerTabItem, delta?: number) =>
      begin(tab, FUSION_PANE_KEYS.filter(k => k !== FUSION_PET_CORONAL_MIP_PANE_KEY), undefined, delta),
    requested(id: string | undefined, total: number) {
      const step = id ? pending.get(id)?.requested : undefined
      return step?.total === total ? step.current : undefined
    },
    pending(id?: string | null) {
      if (id && (reconnect.has(id) || awaitingPaint.has(id))) return 'reconnect'
      const entry = id && pending.get(id)
      return entry ? entry.color ? 'palette' : 'scroll' : null
    },
    label: (id?: string) => id ? labels.get(id) : undefined,
    present(id: string, key: FusionPaneKey, source: string) {
      const tab = tabByView(id)
      if (tab?.fusionViewIds?.[key] !== id || tab.fusionImages?.[key] !== source) return
      painted.set(id, source)
      awaitingPaint.delete(id)
      // PET may paint before the matching CT result. Only update a label
      // while its own source is still the one on the screen.
      for (const pane of FUSION_PANE_KEYS) {
        const view = tab.fusionViewIds?.[pane]
        if (!view || !painted.has(view) || painted.get(view) !== tab.fusionImages?.[pane]) continue
        const label = fusionNavigationLabel(tab, pane)
        if (label) labels.set(view, label)
        else if (view === id) labels.delete(view)
      }
      if (reconnect.has(id)) checkReconnect(tab)
      check(id, tab)
    },
    release(id: string) {
      finish(id)
      painted.delete(id)
      labels.delete(id)
      reconnect.delete(id)
      awaitingPaint.delete(id)
    },
    clear() {
      for (const id of pending.keys()) finish(id)
      painted.clear()
      labels.clear()
      reconnect.clear()
      expanded.clear()
      awaitingPaint.clear()
    }
  }
}
