const retainedCode = 'A retained DICOM code may contain selected identifying information'

/** The direct endpoint returns HTTP 422. The queued endpoint reports a failed job.
 * Only the exact server refusal is safe to translate. Never display its raw text. */
export function isRetainedCodeRefusal(error: unknown): boolean {
  const failure = error as {
    status?: unknown
    error?: unknown
    response?: { status?: unknown; data?: unknown }
  } | null
  if (failure?.status === 'failed') return failure.error === retainedCode
  if (failure?.response?.status !== 422) return false
  let body = failure.response.data
  // Axios keeps the download response type for error bodies, including across Electron realms.
  if (Object.prototype.toString.call(body) === '[object ArrayBuffer]' || ArrayBuffer.isView(body)) {
    const bytes = body as ArrayBuffer | ArrayBufferView
    if (bytes.byteLength > 8192) return false
    try { body = JSON.parse(new TextDecoder().decode(bytes)) }
    catch { return false }
  }
  return (body as { detail?: unknown } | null)?.detail === retainedCode
}
