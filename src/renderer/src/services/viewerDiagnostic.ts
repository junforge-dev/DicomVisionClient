/**
 * Only pass a constant operation label. A transport exception can contain an entire
 * request, including annotations, workspace identifiers or local file paths.
 */
export function viewerDiagnostic(operation: string, error: unknown): string {
  const status = (error as { response?: { status?: unknown } } | null)?.response?.status
  return typeof status === 'number' && Number.isInteger(status) && status >= 400 && status < 600
    ? `${operation} (HTTP ${status})`
    : operation
}
