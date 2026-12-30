import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createDefaultMprMipConfig, mprProjectionFrame, type MprViewportKey, type ViewerTabItem } from '../../../types/viewer'
import { createMprSlabReading } from './mprSlabReading'

const plane = 'mpr-sag'
const keys = ['mpr-ax', 'mpr-cor', plane] as const
function config(mm: number) {
  const next = createDefaultMprMipConfig()
  next.enabled = true
  next.viewports[plane].thickness = mm
  return next
}
function setup() {
  const tab = { key: 'a', seriesId: 'study', viewType: 'MPR', mprMipConfig: config(10),
    viewportViewIds: { 'mpr-ax': 'ax', 'mpr-sag': 'sag', 'mpr-cor': 'cor' },
    viewportImages: {}, viewportProjections: {}, viewportMprImageRevisions: {} } as unknown as ViewerTabItem
  const recover = vi.fn()
  const warn = vi.fn()
  const guard = createMprSlabReading(key => key === tab.key ? tab : undefined, recover, undefined, warn)
  const paint = (mm: number, revision: number, preview = false, key: MprViewportKey = plane, source = 'frame-' + revision) => {
    const id = tab.viewportViewIds![key]!
    const c = config(mm)
    c.viewports[key].thickness = mm
    tab.viewportImages![key] = source
    tab.viewportProjections![key] = mprProjectionFrame(source, key, c, preview)
    tab.viewportMprImageRevisions![key] = revision
    guard.present(id, source)
  }
  const submit = (mm: number, phase: 'end'|'move' = 'end') => {
    const c = config(mm)
    const ack = guard.begin(tab, c, phase)
    tab.mprMipConfig = c
    return ack
  }
  for (const key of keys) paint(10, 1, false, key)
  return { tab, guard, submit, paint, recover, warn }
}

describe('pending MPR slice changes', () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers() })
  it('guards only the scrolled pane from dispatch, including before any frame or receipt', () => {
    const { tab, guard, paint, recover } = setup()
    const ack = guard.scroll(tab, plane)!
    expect(guard.pending('sag')).toBe('scroll')
    expect(guard.pending('ax')).toBeNull()
    paint(10, 2, false, 'mpr-ax')
    paint(10, 1, false, plane, 'resized')
    ack(2)
    expect(guard.pending('sag')).toBe('scroll')
    paint(10, 2, true)
    expect(guard.pending('sag')).toBe('scroll')
    paint(10, 2)
    expect(guard.pending('sag')).toBeNull()
    expect(recover).not.toHaveBeenCalled()
  })
  it('allows consecutive scrolls, including an unchanged edge image, and a real paint before the ACK', () => {
    const { tab, guard, paint } = setup()
    const a = guard.scroll(tab, plane)!
    const b = guard.scroll(tab, plane)!
    paint(10, 2, false, plane, 'frame-1')
    b(3)
    a(2)
    expect(guard.pending('sag')).toBe('scroll')
    paint(10, 3, false, plane, 'frame-1')
    expect(guard.pending('sag')).toBeNull()
    const c = guard.scroll(tab, plane)!
    paint(10, 4)
    expect(guard.pending('sag')).toBe('scroll')
    c(4)
    expect(guard.pending('sag')).toBeNull()
  })
  it('retains an accepted request if a later one fails and an independent slab change while scrolling', () => {
    const { tab, guard, submit, paint } = setup()
    submit(40)!(2)
    const first = guard.scroll(tab, plane)!
    const next = guard.scroll(tab, plane)!
    next(false)
    first(3)
    expect(guard.pending('sag')).toBe(40)
    paint(40, 2)
    expect(guard.pending('sag')).toBe('scroll')
    paint(40, 3)
    expect(guard.pending('sag')).toBeNull()
  })
  it('ignores previous connections, closed panes, and different phases borrowing the same view', () => {
    const { tab, guard, paint, warn } = setup()
    tab.viewType = '4D'
    tab.fourDPhaseIndex = 0
    const old = guard.scroll(tab, plane)!
    guard.disconnect()
    old(9)
    paint(10, 9)
    expect(guard.pending('sag')).toBe('scroll')
    guard.reconnect()
    paint(10, 1, true)
    expect(guard.pending('sag')).toBe('scroll')
    paint(10, 1)
    expect(guard.pending('sag')).toBeNull()
    const stale = guard.scroll(tab, plane)!
    tab.fourDPhaseIndex = 1
    expect(guard.pending('sag')).toBeNull()
    guard.scroll(tab, plane)!(3)
    stale(false)
    expect(guard.pending('sag')).toBe('scroll')
    guard.release('sag')
    guard.scroll(tab, 'mpr-ax')
    guard.clear()
    vi.runAllTimers()
    expect(warn).not.toHaveBeenCalled()
    expect(guard.pending('ax')).toBeNull()
  })
  it('does not let the same revision on a resize qualify as a new slice with a legacy positive ACK', () => {
    const { tab, guard, paint } = setup()
    guard.scroll(tab, plane)!(null)
    paint(10, 1, false, plane, 'new-size')
    expect(guard.pending('sag')).toBe('scroll')
    paint(10, 2)
    expect(guard.pending('sag')).toBeNull()
  })
  it.each(['rejected','lost-receipt','lost-image','disconnected','lost-rebind'])('releases %s without automatic repeats', kind => {
    const { tab, guard, warn, recover } = setup()
    const ack = guard.scroll(tab, plane)!
    if (kind === 'rejected') ack(false)
    if (kind === 'lost-image') ack(2)
    if (kind === 'disconnected') guard.disconnect()
    if (kind === 'lost-rebind') { guard.disconnect(); guard.reconnect() }
    if (kind !== 'rejected') vi.advanceTimersByTime(12_000)
    expect(guard.pending('sag')).toBeNull()
    expect(warn).toHaveBeenCalledExactlyOnceWith(tab.key)
    expect(recover).not.toHaveBeenCalled()
  })
})

describe('slab readout ownership', () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers() })
  it('guards only changed planes and waits for the matching presentation after the terminal command', () => {
    const { guard, submit, paint } = setup()
    submit(16, 'move')
    expect(guard.pending('sag')).toBe(16)
    expect(guard.pending('ax')).toBeNull()
    paint(16, 2, true)
    const ack = submit(40)!
    ack(4)
    paint(40, 3)
    paint(40, 4, true)
    paint(40, 5, false, 'mpr-cor')
    expect(guard.pending('sag')).toBe(40)
    paint(40, 4)
    expect(guard.pending('sag')).toBeNull()
  })
  it('does not accept a late ACK after A → B → A or paint from another source', () => {
    const { guard, submit, paint, tab } = setup()
    const a = submit(40)!
    submit(16)!
    const b = submit(40)!
    paint(40, 2)
    a(2)
    expect(guard.pending('sag')).toBe(40)
    b(4)
    tab.viewportImages![plane] = 'new-image'
    guard.present('sag', 'frame-2')
    expect(guard.pending('sag')).toBe(40)
    paint(40, 4)
    expect(guard.pending('sag')).toBeNull()
  })
  it('does not allow an early view-opening frame or a newer metadata message to confirm an older paint', () => {
    const { guard, submit, paint, tab } = setup()
    tab.viewportImages![plane] = ''
    tab.viewportProjections![plane] = null
    const receipt = submit(20)!
    expect(guard.pending('sag')).toBe(20)
    paint(20, 2)
    tab.viewportMprImageRevisions![plane] = 3
    receipt(3)
    expect(guard.pending('sag')).toBe(20)
    paint(20, 3)
    expect(guard.pending('sag')).toBeNull()
  })
  it('keeps zero-thickness requests locked and does not let a cached phase or a new registration resolve them', () => {
    const { guard, tab, submit, paint } = setup()
    tab.viewType = '4D'
    tab.fourDPhaseIndex = 1
    tab.sourceRevision = 'registered'
    const receipt = submit(0)!
    receipt(2)
    expect(guard.pending('sag')).toBe(0)
    tab.fourDPhaseIndex = 2
    paint(0, 2)
    expect(guard.pending('sag')).toBeNull()
    tab.fourDPhaseIndex = 1
    tab.sourceRevision = 'other'
    paint(0, 3)
    expect(guard.pending('sag')).toBeNull()
    tab.sourceRevision = 'registered'
    expect(guard.pending('sag')).toBe(0)
    paint(0, 4)
    expect(guard.pending('sag')).toBeNull()
  })
  it('a genuine paint can precede its own ACK but not be replaced by a later preview', () => {
    const { guard, submit, paint } = setup()
    const ack = submit(20)!
    paint(20, 2)
    paint(18, 3, true)
    ack(2)
    expect(guard.pending('sag')).toBe(20)
    paint(20, 4)
    expect(guard.pending('sag')).toBeNull()
    const next = submit(40)!
    paint(40, 5)
    next(5)
    expect(guard.pending('sag')).toBeNull()
  })
  it('supports an older server lacking a revision ACK, and cancellation to a previously shown value', () => {
    const { guard, submit, paint } = setup()
    submit(16, 'move')
    paint(16, 2, true)
    submit(10)!(null)
    expect(guard.pending('sag')).toBe(10)
    paint(10, 3)
    expect(guard.pending('sag')).toBeNull()
  })
  it('rejects stale presentation and stale receipts across a borrowed view ID', () => {
    const { guard, submit, paint, tab } = setup()
    const old = submit(40)!
    guard.release('sag')
    tab.seriesId = 'other'
    tab.mprMipConfig = config(10)
    const now = submit(40)!
    old(2)
    paint(40, 2)
    expect(guard.pending('sag')).toBe(40)
    now(3)
    paint(40, 3)
    expect(guard.pending('sag')).toBeNull()
    const late = submit(10)!
    guard.clear()
    late(false)
    expect(guard.pending('sag')).toBeNull()
  })
  it.each(['rejection','timeout','reconnect'])('recovers on a fresh real frame after %s without replaying the edit', kind => {
    const { guard, submit, paint, recover } = setup()
    const ack = submit(40)!
    paint(16, 2, true)
    if (kind === 'timeout') vi.advanceTimersByTime(12_000)
    if (kind === 'rejection') ack(false)
    if (kind === 'reconnect') {
      guard.disconnect()
      ack(2)
      paint(40, 2)
      expect(guard.pending('sag')).toBe(40)
      guard.reconnect()
    } else expect(recover).toHaveBeenCalledTimes(1)
    paint(16, 3, true)
    expect(guard.pending('sag')).not.toBeNull()
    paint(10, 4)
    expect(guard.pending('sag')).toBeNull()
  })
})
