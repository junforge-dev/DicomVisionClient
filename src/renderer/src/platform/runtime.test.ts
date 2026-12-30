import { describe, expect, it } from 'vitest'
import { isDicomUploadCandidate, resolvePageHostBackendOrigin, resolveWebBackendOriginForPage, toUploadItems, viewerRuntime } from './runtime'

it('offers no native environment configuration in Web runtime while remote viewing stays available', () => {
  expect(viewerRuntime.localAi).toBeNull()
  expect(resolveWebBackendOriginForPage('https://remote.test', 'https://viewer.test', 'https:')).toBe('https://remote.test')
})

describe('resolveWebBackendOriginForPage', () => {
  it.each(['', 'self', 'auto', 'same-origin'])('resolves %j only to the serving page', (mode) => {
    for (const origin of ['https://viewer.test:9443', 'http://127.0.0.1:8200']) {
      expect(resolveWebBackendOriginForPage(mode, origin, new URL(origin).protocol)).toBe(origin)
    }
    expect(() => resolveWebBackendOriginForPage(mode, null, undefined)).toThrow()
    expect(() => resolveWebBackendOriginForPage(mode, 'null', 'file:')).toThrow()
  })

  it('falls back to same-origin when an HTTPS page is configured with an insecure HTTP backend', () => {
    expect(
      resolveWebBackendOriginForPage(
        'http://111.228.1.213///',
        'https://dicom.zhaolin.online',
        'https:'
      )
    ).toBe('https://dicom.zhaolin.online')
  })

  it('keeps explicit HTTP backend origins for HTTP pages', () => {
    expect(
      resolveWebBackendOriginForPage(
        'http://111.228.1.213///',
        'http://111.228.1.213',
        'http:'
      )
    ).toBe('http://111.228.1.213')
  })

  it('keeps secure explicit backend origins', () => {
    expect(
      resolveWebBackendOriginForPage(
        'https://api.example.test/',
        'https://dicom.zhaolin.online',
        'https:'
      )
    ).toBe('https://api.example.test')
  })

  it('resolves page-host mode against the current page hostname and backend port', () => {
    expect(
      resolveWebBackendOriginForPage(
        'page-host',
        'http://10.241.133.38:5173',
        'http:',
        '10.241.133.38',
        8000
      )
    ).toBe('http://10.241.133.38:8000')
  })

  it('keeps the WebRTC worktree backend port when resolving a LAN page address', () => {
    expect(
      resolveWebBackendOriginForPage(
        'page-host',
        'http://192.168.139.3:5174',
        'http:',
        '192.168.139.3',
        8100
      )
    ).toBe('http://192.168.139.3:8100')
  })
})

describe('resolvePageHostBackendOrigin', () => {
  it('uses the page hostname so LAN clients connect back to the same Mac address', () => {
    expect(resolvePageHostBackendOrigin('http:', '192.168.139.3', 8000)).toBe('http://192.168.139.3:8000')
  })

  it('returns null when the page hostname is unavailable', () => {
    expect(resolvePageHostBackendOrigin('http:', '', 8000)).toBeNull()
  })
})

describe('DICOM upload candidates', () => {
  it('keeps normal, extensionless, and supported archive candidates while skipping unsupported byproducts', () => {
    const dicom = new File(['dicom'], 'slice.dcm')
    const extensionlessDicom = new File(['dicom'], 'IM0001')
    const zipArchive = new File(['zip'], 'study.zip')
    const sevenZipArchive = new File(['7z'], 'study.7z')
    const rarArchive = new File(['rar'], 'study.rar')
    const metadata = new File(['notes'], 'README.txt')

    expect(isDicomUploadCandidate(dicom)).toBe(true)
    expect(isDicomUploadCandidate(extensionlessDicom)).toBe(true)
    expect(isDicomUploadCandidate(zipArchive)).toBe(true)
    expect(isDicomUploadCandidate(sevenZipArchive)).toBe(true)
    expect(isDicomUploadCandidate(rarArchive)).toBe(true)
    expect(isDicomUploadCandidate(metadata)).toBe(false)
    expect(isDicomUploadCandidate(dicom, '__MACOSX/._slice.dcm')).toBe(false)
    expect(toUploadItems([dicom, extensionlessDicom, zipArchive, sevenZipArchive, rarArchive, metadata])).toHaveLength(5)
  })
})

it.each(['files', 'folder', 'archive'] as const)('cancelling a %s picker finishes the request and releases its input', async mode => {
  const result = viewerRuntime.chooseFolder(mode)
  const input = document.querySelector<HTMLInputElement>('input[type=file]')!
  expect(input).toBeTruthy()
  input.dispatchEvent(new Event('cancel'))
  expect(input.isConnected).toBe(false)
  await expect(result).resolves.toBeNull()
})

it('does not upload hidden folder contents, private files or common office documents', () => {
  const file = new File(['example'], 'IM0001')
  for (const path of ['.cache/IM0001', 'data/.hidden/image', 'a\\.git\\objects\\file', 'studies/notes.docx',
    'cases/measurements.XLSX', 'cases/key.pem', 'cases/backup.p12', 'cases/photo.jpg', 'cases/thumbs.png']) {
    expect(isDicomUploadCandidate(file, path), path).toBe(false)
  }
  expect(isDicomUploadCandidate(file, 'data/IMG0001')).toBe(true)
})

it('does not reintroduce a filtered file from a flat drop list', async () => {
  const file = new File(['example'], 'IM0001')
  const entry = { isFile: true, isDirectory: false, name: file.name, fullPath: '/.hidden/IM0001',
    file: (accept: (file: File) => void) => accept(file) }
  const dataTransfer = { items: [{ webkitGetAsEntry: () => entry }] } as unknown as DataTransfer
  await expect(viewerRuntime.resolveDroppedDicomSources({ dataTransfer, files: [file] })).resolves.toEqual([])
})

it.each(['file', 'directory'])('stops a dropped series instead of sending partial data after a %s read failure', async source => {
  const file = new File(['example'], 'IM0001')
  const readable = { isFile: true, isDirectory: false, name: file.name, file: (accept: (file: File) => void) => accept(file) }
  const failed = { ...readable, name: 'IM0002', file: (_: unknown, reject: (error: DOMException) => void) => reject(new DOMException('test')) }
  let first = true
  const folder = {
    name: 'series', isDirectory: true, isFile: false,
    createReader: () => ({ readEntries(accept: (items: unknown[]) => void, reject: (error: DOMException) => void) {
      if (first) {
        first = false
        accept(source === 'file' ? [readable, failed] : [readable])
      } else if (source === 'directory') reject(new DOMException('test'))
      else accept([])
    } })
  }
  const dataTransfer = { items: [{ webkitGetAsEntry: () => folder }] } as unknown as DataTransfer
  await expect(viewerRuntime.resolveDroppedDicomSources({ dataTransfer, files: [file] })).resolves.toEqual([])
})

it('accepts a flat file drop when the browser supplies files without filesystem entries', async () => {
  const file = new File(['dicom'], 'image.dcm')
  const dataTransfer = { items: [{ kind: 'file', webkitGetAsEntry: () => null, getAsFile: () => file }] } as unknown as DataTransfer
  await expect(viewerRuntime.resolveDroppedDicomSources({ dataTransfer, files: [file] })).resolves.toEqual([
    { kind: 'files', files: [{ file, relativePath: file.name }] }
  ])
})

it.each(['mixed', 'missing', 'partial'])('does not flatten a %s drop that could lose a directory or unreadable image', async mode => {
  const file = new File(['dicom'], 'image.dcm')
  const sibling = new File(['second'], 'other.dcm')
  const dataTransfer = { items: [
    { kind: 'file', webkitGetAsEntry: () => mode === 'mixed'
      ? { isFile: true, name: file.name, fullPath: '/.hidden/image.dcm', file: (callback: (f: File) => void) => callback(file) }
      : null, getAsFile: () => file },
    { kind: 'file', webkitGetAsEntry: () => null, getAsFile: () => mode === 'missing' ? null : sibling }
  ] } as unknown as DataTransfer
  const files = mode === 'partial' ? [file] : [file, sibling]
  await expect(viewerRuntime.resolveDroppedDicomSources({ dataTransfer, files })).resolves.toEqual([])
})
