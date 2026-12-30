import { shallowReactive, type InjectionKey } from 'vue'
import {
  createDefaultMprMipConfig, mprProjectionFrame, type MprMipConfig, type MprProjectionFrame,
  type MprViewportKey, type ViewerTabItem
} from '../../../types/viewer'
import { MPR_VIEWPORT_KEYS } from './fourDPhaseState'

// A frame can arrive before its acknowledgement. Require both, independently
// for each changed plane. null is an older positive ACK, false is unconfirmed.
export type SamplingReceipt = (revision: number | null | false) => void
export const MPR_SLAB_READING: InjectionKey<ReturnType<typeof createMprSlabReading>> = Symbol('mpr-slab-reading')
type PlaneOwner = {
  tab: string
  series: string
  revision?: string
  phase?: number
  key: MprViewportKey
}
type Intent = PlaneOwner & { target: MprProjectionFrame }
type FrameWait = PlaneOwner & {
  before?: MprProjectionFrame | null
  painted?: MprProjectionFrame
  paintedRevision?: number
  minimum?: number | null
  timer?: ReturnType<typeof setTimeout>
}
type Entry = FrameWait & Intent & { state: 'moving' | 'waiting' | 'accepted' | 'disconnected' | 'refresh' }
type Scroll = FrameWait & { receipts: number; disconnected?: boolean }

function same(a: MprProjectionFrame | null | undefined, b: MprProjectionFrame) {
  return a?.algorithm === b.algorithm && a.thickness === b.thickness
}

export function createMprSlabReading(
  tabByKey: (key: string) => ViewerTabItem | undefined,
  recover: (key: string) => void,
  activeTab?: () => ViewerTabItem | null,
  warnScroll?: (key: string) => void
) {
  const pending = shallowReactive(new Map<string, Entry>())
  const scrolling = shallowReactive(new Map<string, Scroll>())
  const drafts = shallowReactive(new Map<string, Intent>())
  function owner(id: string, e: PlaneOwner) {
    const tab = tabByKey(e.tab)
    return tab?.seriesId === e.series && tab.sourceRevision === e.revision &&
      tab.fourDPhaseIndex === e.phase && tab.viewportViewIds?.[e.key] === id ? tab : undefined
  }
  function origin(tab: ViewerTabItem, key: MprViewportKey): PlaneOwner {
    return { tab: tab.key, series: tab.seriesId, revision: tab.sourceRevision, phase: tab.fourDPhaseIndex, key }
  }
  // Slider edits can remain local throughout a long drag. Keep their lifetime
  // separate so a cancel before the first send restores the previous request.
  function draft(key: MprViewportKey, config: MprMipConfig) {
    const tab = activeTab?.()
    const id = tab?.viewportViewIds?.[key]
    if (!tab || !id) return
    const target = mprProjectionFrame(id, key, config)
    if (!target || same(mprProjectionFrame(id, key, tab.mprMipConfig), target)) return
    const item = { ...origin(tab, key), target }
    drafts.set(id, item)
    return () => { if (drafts.get(id) === item) drafts.delete(id) }
  }
  function finish(id: string) {
    clearTimeout(pending.get(id)?.timer)
    pending.delete(id)
  }
  function painted(id: string, e: FrameWait) {
    const tab = owner(id, e)
    const frame = e.painted
    if (!tab || !frame || frame !== tab.viewportProjections?.[e.key] ||
        frame.source !== tab.viewportImages?.[e.key] || frame.provisional || frame === e.before) return
    if (e.minimum != null && (e.paintedRevision ?? -1) < e.minimum) return
    return frame
  }
  function check(id: string, e: Entry) {
    const frame = painted(id, e)
    if (frame && (e.state === 'refresh' || (e.state === 'accepted' && same(frame, e.target)))) finish(id)
  }
  function finishScroll(id: string) {
    clearTimeout(scrolling.get(id)?.timer)
    scrolling.delete(id)
  }
  function expireScroll(id: string, e: Scroll) {
    if (scrolling.get(id) !== e) return
    finishScroll(id)
    if (owner(id, e)) warnScroll?.(e.tab)
  }
  function armScroll(id: string, e: Scroll) {
    clearTimeout(e.timer)
    e.timer = setTimeout(() => expireScroll(id, e), 10_000)
  }
  function checkScroll(id: string, e: Scroll) {
    if (e.receipts > 0 || e.disconnected) return
    if (e.minimum === undefined) expireScroll(id, e)
    else if (painted(id, e)) finishScroll(id)
  }
  // A wheel burst may render as just one group. Never wait to send another
  // step. Use the highest applied revision, even if the last step was rejected.
  function scroll(tab: ViewerTabItem, key: MprViewportKey): SamplingReceipt | undefined {
    const id = tab.viewportViewIds?.[key]
    if (!id) return
    const current = scrolling.get(id)
    const beforeRevision = tab.viewportMprImageRevisions?.[key]
    const e: Scroll = current && current.key === key && owner(id, current) === tab ? current :
      { ...origin(tab, key), before: tab.viewportProjections?.[key], receipts: 0 }
    if (e.disconnected) return
    if (current !== e) {
      clearTimeout(current?.timer)
      scrolling.set(id, e)
    }
    e.receipts++
    armScroll(id, e)
    return revision => {
      if (scrolling.get(id) !== e || e.disconnected || !owner(id, e)) return
      e.receipts--
      // A legacy ACK has no revision. A resize can repaint the current
      // revision; require actual progress when the frames are versioned.
      if (revision !== false) {
        const applied = revision ?? (beforeRevision == null ? null : beforeRevision + 1)
        if (applied == null) e.minimum ??= null
        else e.minimum = Math.max(e.minimum ?? 0, applied)
      }
      checkScroll(id, e)
    }
  }
  function recordPaint(id: string, source: string, e: FrameWait) {
    const tab = owner(id, e)
    const frame = tab?.viewportProjections?.[e.key]
    if (!frame || source !== frame.source || source !== tab?.viewportImages?.[e.key]) return
    e.painted = frame
    e.paintedRevision = tab.viewportMprImageRevisions?.[e.key]
    return true
  }
  function present(id: string, source: string) {
    if (!source) return
    const step = scrolling.get(id)
    if (step && !step.disconnected && recordPaint(id, source, step)) checkScroll(id, step)
    const e = pending.get(id)
    if (e && e.state !== 'disconnected' && recordPaint(id, source, e)) check(id, e)
  }
  function refresh(id: string, e: Entry) {
    clearTimeout(e.timer)
    pending.set(id, { ...e, state: 'refresh', before: owner(id, e)?.viewportProjections?.[e.key], painted: undefined })
  }
  function begin(tab: ViewerTabItem, config: MprMipConfig, phase: 'move' | 'end'): SamplingReceipt | undefined {
    const entries = new Map<string, Entry>()
    for (const key of MPR_VIEWPORT_KEYS) {
      const id = tab.viewportViewIds?.[key]
      // A request can precede the initial view image. That first frame may
      // still describe the original single slice.
      if (!id) continue
      const before = tab.viewportProjections?.[key]
      const target = mprProjectionFrame(id, key, config)
      const previous = mprProjectionFrame(id, key, tab.mprMipConfig ?? createDefaultMprMipConfig())
      const outstanding = pending.get(id)
      if (!target || (!(outstanding && owner(id, outstanding)) && same(previous, target) &&
          (!before || same(before, target)))) continue
      clearTimeout(outstanding?.timer)
      const e: Entry = { ...origin(tab, key), target, before, state: phase === 'move' ? 'moving' : 'waiting' }
      pending.set(id, e)
      entries.set(id, e)
    }
    if (!entries.size) return
    function retry() {
      let reload = false
      for (const [id, e] of entries) {
        if (pending.get(id) !== e || !owner(id, e)) continue
        refresh(id, e)
        reload = true
      }
      // Re-fetch the real applied settings. Never replay an uncertain edit.
      if (reload) recover(tab.key)
    }
    for (const entry of entries.values()) entry.timer = setTimeout(retry, 10_000)
    if (phase !== 'end') return
    return revision => {
      if (revision === false) return retry()
      for (const [id, e] of entries) {
        if (pending.get(id) !== e || e.state !== 'waiting') continue
        e.state = 'accepted'
        e.minimum = revision
        check(id, e)
      }
    }
  }
  return {
    begin, draft, present, scroll,
    pending(id: string | null | undefined): number | 'scroll' | null {
      if (!id) return null
      const edit = drafts.get(id)
      if (edit && owner(id, edit)) return edit.target.thickness
      const e = pending.get(id)
      if (e && owner(id, e)) return e.target.thickness
      const step = scrolling.get(id)
      return step && owner(id, step) ? 'scroll' : null
    },
    release(id: string) { drafts.delete(id); finish(id); finishScroll(id) },
    clear() {
      drafts.clear()
      for (const id of scrolling.keys()) finishScroll(id)
      for (const id of pending.keys()) finish(id)
    },
    disconnect() {
      drafts.clear()
      // Leave the deadline running in case this connection never recovers.
      for (const e of scrolling.values()) e.disconnected = true
      for (const [id, e] of pending) {
        clearTimeout(e.timer)
        pending.set(id, { ...e, state: 'disconnected' })
      }
    },
    reconnect() {
      // Rebinding renders the active server state with a new socket.
      for (const [id, e] of scrolling) {
        if (!e.disconnected) continue
        const tab = owner(id, e)
        if (!tab) { finishScroll(id); continue }
        const step = { ...origin(tab, e.key), before: tab.viewportProjections?.[e.key], receipts: 0, minimum: null }
        scrolling.set(id, step)
        armScroll(id, step)
      }
      for (const [id, e] of pending) if (e.state === 'disconnected') refresh(id, e)
    }
  }
}
