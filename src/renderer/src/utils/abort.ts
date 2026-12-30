/** A signal may support cancellation without the newer throwIfAborted() method. */
export function throwIfAborted(signal?: AbortSignal): void {
  if (!signal?.aborted) return
  if (signal.reason !== undefined) throw signal.reason
  throw new DOMException('Aborted', 'AbortError')
}
