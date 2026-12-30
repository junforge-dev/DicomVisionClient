import { isLocalAiOrigin } from '@shared/localAi'
import { throwIfAborted } from '../utils/abort'
import { toUploadItems, type DicomLoadSource, type ViewerRuntimeApi } from './runtime'

async function pickNativeDirectory(): Promise<DicomLoadSource | null> {
  const bridge = window.viewerApi
  if (!bridge?.chooseWorkspaceDirectoryFromDialog) throw new Error('Directory picker unavailable')
  const path = await bridge.chooseWorkspaceDirectoryFromDialog()
  return typeof path === 'string' && path.length ? { kind: 'path', path } : null
}

function pickBrowserDirectory(listeners: AbortSignal): Promise<DicomLoadSource | null> {
  return new Promise(resolve => {
    const input = document.createElement('input')
    input.type = 'file'
    input.multiple = true
    input.setAttribute('webkitdirectory', '')
    input.addEventListener('cancel', () => resolve(null), { signal: listeners })
    input.addEventListener('change', () => {
      const files = Array.from(input.files ?? [])
      // Browsers without directory support can fall back to an ordinary file picker.
      const items = files.every(file => file.webkitRelativePath?.includes('/')) ? toUploadItems(files) : []
      resolve(items.length ? { kind: 'files', files: items } : null)
    }, { signal: listeners })
    input.click()
  })
}

export async function chooseWorkspaceDirectory(
  runtime: ViewerRuntimeApi,
  origin: () => string,
  submit: (source: DicomLoadSource, signal: AbortSignal) => Promise<void>,
  signal: AbortSignal
): Promise<void> {
  throwIfAborted(signal)
  const selectedOrigin = origin()
  const desktop = runtime.platform === 'desktop'
  if (desktop && !isLocalAiOrigin(selectedOrigin)) throw new Error('A loopback backend is required')
  if (!runtime.canChooseFolder) throw new Error('Directory picker unavailable')

  const listeners = new AbortController()
  let source: DicomLoadSource | null
  try {
    const aborted = new Promise<never>((_, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { signal: listeners.signal })
    })
    source = await Promise.race([aborted, desktop ? pickNativeDirectory() : pickBrowserDirectory(listeners.signal)])
  } finally {
    listeners.abort()
  }
  throwIfAborted(signal)
  if (!source) return
  if (origin() !== selectedOrigin) throw new Error('Backend origin changed during directory selection')
  await submit(source, signal)
}
