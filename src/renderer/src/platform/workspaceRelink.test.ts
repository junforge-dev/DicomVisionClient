import { afterEach, describe, expect, it, vi } from 'vitest'
import { viewerRuntime, type ViewerRuntimeApi } from './runtime'
import { chooseWorkspaceDirectory } from './workspaceRelink'

const local = () => 'http://127.0.0.1:8000'
const remote = () => 'https://viewer.example'
const desktop: ViewerRuntimeApi = { ...viewerRuntime, platform: 'desktop', folderSourceMode: 'desktop-picker' }
const signal = () => new AbortController().signal

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('desktop workspace relink', () => {
  it('submits the verbatim directory from the single-directory dialog', async () => {
    const path = '/studies/series 1 '
    const chooseWorkspaceDirectoryFromDialog = vi.fn(async () => path)
    vi.stubGlobal('viewerApi', { chooseWorkspaceDirectoryFromDialog })
    const submit = vi.fn()
    const active = signal()
    await chooseWorkspaceDirectory(desktop, local, submit, active)
    expect(chooseWorkspaceDirectoryFromDialog).toHaveBeenCalledExactlyOnceWith()
    expect(submit).toHaveBeenCalledExactlyOnceWith({ kind: 'path', path }, active)
  })

  it.each([remote(), 'http://localhost.example', 'http://localhost@remote.example', 'file:///tmp'])(
    'blocks %s before prompting', async (backend) => {
      const chooseWorkspaceDirectoryFromDialog = vi.fn()
      vi.stubGlobal('viewerApi', { chooseWorkspaceDirectoryFromDialog })
      const submit = vi.fn()
      await expect(chooseWorkspaceDirectory(desktop, () => backend, submit, signal())).rejects.toThrow()
      expect(chooseWorkspaceDirectoryFromDialog).not.toHaveBeenCalled()
      expect(submit).not.toHaveBeenCalled()
    }
  )

  it('does not fall back to the mixed picker when the directory bridge is missing', async () => {
    const chooseFolder = vi.fn()
    const chooseExportDirectory = vi.fn()
    vi.stubGlobal('viewerApi', { chooseFolder, chooseExportDirectory })
    const submit = vi.fn()
    await expect(chooseWorkspaceDirectory({ ...desktop, chooseFolder }, local, submit, signal())).rejects.toThrow()
    expect(chooseFolder).not.toHaveBeenCalled()
    expect(chooseExportDirectory).not.toHaveBeenCalled()
    expect(submit).not.toHaveBeenCalled()
  })

  it('does nothing when the dialog is dismissed', async () => {
    vi.stubGlobal('viewerApi', { chooseWorkspaceDirectoryFromDialog: async () => null })
    const submit = vi.fn()
    await chooseWorkspaceDirectory(desktop, local, submit, signal())
    expect(submit).not.toHaveBeenCalled()
  })

  it('guards a switch even to another loopback origin', async () => {
    let backend = local()
    vi.stubGlobal('viewerApi', { chooseWorkspaceDirectoryFromDialog: async () => {
      backend = 'http://localhost:8001'
      return '/picked'
    } })
    const submit = vi.fn()
    await expect(chooseWorkspaceDirectory(desktop, () => backend, submit, signal())).rejects.toThrow()
    expect(submit).not.toHaveBeenCalled()
  })

  it('aborts before opening and ignores a late dialog result after abort', async () => {
    let finish!: (path: string) => void
    const chooseWorkspaceDirectoryFromDialog = vi.fn(() => new Promise<string>(resolve => { finish = resolve }))
    vi.stubGlobal('viewerApi', { chooseWorkspaceDirectoryFromDialog })
    const submit = vi.fn()
    const controller = new AbortController()
    const pending = chooseWorkspaceDirectory(desktop, local, submit, controller.signal)
    controller.abort()
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' })
    finish('/late')
    await expect(chooseWorkspaceDirectory(desktop, local, submit, controller.signal)).rejects.toMatchObject({ name: 'AbortError' })
    expect(chooseWorkspaceDirectoryFromDialog).toHaveBeenCalledTimes(1)
    expect(submit).not.toHaveBeenCalled()
  })
})

function browserDialog() {
  let input!: HTMLInputElement
  vi.spyOn(HTMLInputElement.prototype, 'click').mockImplementation(function (this: HTMLInputElement) { input = this })
  return {
    input: () => input,
    select(files: File[]) {
      Object.defineProperty(input, 'files', { value: files })
      input.dispatchEvent(new Event('change'))
    }
  }
}

function pickedFile() {
  const file = new File(['dicom'], 'slice.dcm')
  Object.defineProperty(file, 'webkitRelativePath', { value: 'picked/slice.dcm' })
  return file
}

describe('browser workspace relink', () => {
  it('submits only folder-picker Files, including on a remote demo backend', async () => {
    const dialog = browserDialog()
    const submit = vi.fn()
    const active = signal()
    const pending = chooseWorkspaceDirectory({ ...viewerRuntime, folderSourceMode: 'server-sample' }, remote, submit, active)
    expect(dialog.input().type).toBe('file')
    expect(dialog.input().hasAttribute('webkitdirectory')).toBe(true)
    const file = pickedFile()
    dialog.select([file])
    await pending
    expect(submit).toHaveBeenCalledExactlyOnceWith({ kind: 'files', files: [{ file, relativePath: 'picked/slice.dcm' }] }, active)
  })

  it('does not submit a file-only fallback or a dismissed dialog', async () => {
    const dialog = browserDialog()
    const submit = vi.fn()
    const pending = chooseWorkspaceDirectory(viewerRuntime, remote, submit, signal())
    dialog.select([new File(['dicom'], 'slice.dcm')])
    await pending
    const dismissed = chooseWorkspaceDirectory(viewerRuntime, remote, submit, signal())
    dialog.input().dispatchEvent(new Event('cancel'))
    await dismissed
    expect(submit).not.toHaveBeenCalled()
  })

  it('does not upload after an origin switch', async () => {
    const dialog = browserDialog()
    const submit = vi.fn()
    let backend = remote()
    const pending = chooseWorkspaceDirectory(viewerRuntime, () => backend, submit, signal())
    backend = 'https://other.example'
    dialog.select([pickedFile()])
    await expect(pending).rejects.toThrow()
    expect(submit).not.toHaveBeenCalled()
  })

  it('ignores a late browser selection after abort', async () => {
    const dialog = browserDialog()
    const submit = vi.fn()
    const controller = new AbortController()
    const pending = chooseWorkspaceDirectory(viewerRuntime, remote, submit, controller.signal)
    controller.abort()
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' })
    dialog.select([pickedFile()])
    await Promise.resolve()
    expect(submit).not.toHaveBeenCalled()
  })
})
