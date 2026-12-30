import type { SliceCache } from './cache'
import type { SliceFrame } from './protocol'

// A fast transfer can finish between wheel events. For overlapping slower
// transfers, allow about one display tick of jitter on the last input interval.
const FAST_TRANSFER_MS = 40
// A held range can run far ahead of a slow transfer. Pointer release bypasses the pause.
const SLOW_TRANSFER_MS = 180
const RANGE_PAUSE_MS = 120
const settleDelay = (interval: number) => Math.min(RANGE_PAUSE_MS, Math.max(72, interval + 20))

interface Target { key: string; index: number; generation: number; time: number }

/** One per Stack/PET viewport. Coalesce overlapping transfers and slow range scrubs. */
export class StackNavigation {
  private slow = false
  private drag?: { target?: number }
  private active?: Target & { controller: AbortController }
  private pending?: Target & { timer: ReturnType<typeof setTimeout>; extended: boolean }

  constructor(
    private cache: SliceCache,
    private fetch: (index: number, generation: number, signal: AbortSignal) => Promise<SliceFrame>,
    private present: (frame: SliceFrame) => void,
    private failure: (error: unknown) => void
  ) {}

  beginRangeDrag() {
    if (!this.slow || this.active || this.pending || this.drag) return
    const drag: { target?: number } = {}
    this.drag = drag
    return {
      // A local wheel dispatch reaches request() synchronously. Claim only
      // its intended layer, never another input while the pointer is down.
      move: (index: number, dispatch: () => void) => {
        drag.target = index
        try { dispatch() } finally { drag.target = undefined }
      },
      // Range inputs round the thumb position to a layer. A pointer can
      // still be moving while no input event fires. Extend just this one
      // target once, without ever delaying pointer release.
      motion: () => {
        const pending = this.pending
        if (this.drag !== drag || !pending || pending.extended) return
        const remaining = RANGE_PAUSE_MS - (performance.now() - pending.time)
        if (remaining <= 0) return
        clearTimeout(pending.timer)
        pending.timer = setTimeout(() => this.flush(), remaining)
        pending.extended = true
      },
      finish: (commit: boolean): boolean => {
        if (this.drag !== drag) return false
        this.drag = undefined
        if (commit) this.flush()
        else if (this.active || this.pending) {
          this.cancel()
          return true // The caller must restore the last displayed index.
        }
        return false
      }
    }
  }

  request(key: string, index: number, generation: number): void {
    if (this.drag) {
      if (this.drag.target !== index) this.cancel()
      else this.drag.target = undefined
    }
    const cached = this.cache.get(key)
    if (cached) {
      this.clearPending()
      this.abort()
      this.present(cached)
      return
    }
    if (this.active?.key === key) { this.clearPending(); return }
    if (this.pending?.key === key) return

    const target = { key, index, generation, time: performance.now() }
    const previous = this.pending ?? this.active
    if (!previous && !this.drag) {
      void this.load(target)
      return
    }
    if (this.active && (this.drag || target.time - this.active.time >= FAST_TRANSFER_MS)) this.abort()
    this.clearPending()
    const delay = previous ? settleDelay(target.time - previous.time) : RANGE_PAUSE_MS
    const timer = setTimeout(() => this.flush(), delay)
    this.pending = { ...target, timer, extended: delay === RANGE_PAUSE_MS }
  }

  private clearPending(): void {
    if (this.pending) clearTimeout(this.pending.timer)
    this.pending = undefined
  }
  private abort(): void {
    const active = this.active
    this.active = undefined
    active?.controller.abort()
  }
  cancel(): void { this.drag = undefined; this.clearPending(); this.abort() }

  private flush(): void {
    const target = this.pending
    if (!target) return
    this.clearPending()
    this.abort()
    // Another viewport might have put this layer in the shared cache meanwhile.
    const cached = this.cache.get(target.key)
    if (cached) this.present(cached)
    else void this.load({ ...target, time: performance.now() })
  }

  private async load(target: Target): Promise<void> {
    const controller = new AbortController()
    this.active = { ...target, controller }
    let frame: SliceFrame
    try {
      frame = await this.fetch(target.index, target.generation, controller.signal)
    } catch (error) {
      if (controller.signal.aborted) return
      this.active = undefined
      if (!this.pending) this.failure(error)
      return
    }
    if (controller.signal.aborted) return
    this.active = undefined
    const elapsed = performance.now() - target.time
    this.slow = elapsed >= SLOW_TRANSFER_MS
    this.cache.put(target.key, frame)
    if (!this.pending) this.present(frame)
    else if (elapsed < FAST_TRANSFER_MS) this.flush()
  }
}
