export function asFileBlob(data: Blob | Uint8Array, type: string): Blob {
  if (data instanceof Blob) return data
  // The Blob constructor already snapshots normal array buffers, including
  // subarrays. Only a shared buffer needs a separate non-shared view.
  const view = data.buffer instanceof ArrayBuffer
    ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
    : new Uint8Array(data)
  return new Blob([view], { type })
}
