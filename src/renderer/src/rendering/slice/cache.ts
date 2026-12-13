import type { SliceFrame } from './protocol'

export class SliceCache {
  private frames = new Map<string, SliceFrame>()
  private size = 0
  constructor(readonly limitBytes: number) {}
  get byteLength(): number { return this.size }
  get(key: string): SliceFrame | undefined {
    const frame = this.frames.get(key)
    if (frame) { this.frames.delete(key); this.frames.set(key, frame) }
    return frame
  }
  put(key: string, frame: SliceFrame): void {
    const old = this.frames.get(key)
    if (old) { this.size -= old.byteLength; this.frames.delete(key) }
    if (frame.byteLength > this.limitBytes) return
    while (this.size + frame.byteLength > this.limitBytes && this.frames.size) {
      const oldest = this.frames.entries().next().value!
      this.frames.delete(oldest[0]); this.size -= oldest[1].byteLength
    }
    this.frames.set(key, frame); this.size += frame.byteLength
  }
  clear(): void { this.frames.clear(); this.size = 0 }
  removeSeries(seriesId: string): void {
    for (const [key, frame] of this.frames) {
      if (frame.header.metadata.seriesId === seriesId) {
        this.frames.delete(key)
        this.size -= frame.byteLength
      }
    }
  }
}

/** One running request and one replaceable pending request per viewport. */
export class LatestSliceQueue<T> {
  private running = false
  private pending: { key: string; value: T; generation: number } | null = null
  private generation = 0
  private closed = false
  constructor(
    private cache: SliceCache,
    private fetch: (value: T, generation: number) => Promise<SliceFrame>,
    private present: (frame: SliceFrame) => void,
    private failure: (error: unknown) => void
  ) {}
  request(key: string, value: T): void {
    if (this.closed) return
    const generation = ++this.generation
    const cached = this.cache.get(key)
    if (cached) { this.pending = null; this.present(cached); return }
    this.pending = { key, value, generation }
    void this.drain()
  }
  private async drain(): Promise<void> {
    if (this.running || this.closed) return
    this.running = true
    try {
      while (this.pending && !this.closed) {
        const request = this.pending
        this.pending = null
        try {
          const frame = await this.fetch(request.value, request.generation)
          if (this.closed) return
          this.cache.put(request.key, frame)
          if (request.generation === this.generation) this.present(frame)
        } catch (error) {
          if (!this.closed && request.generation === this.generation) this.failure(error)
        }
      }
    } finally { this.running = false }
  }
  invalidate(): void { this.pending = null; this.generation++ }
  dispose(): void { this.closed = true; this.invalidate() }
}
