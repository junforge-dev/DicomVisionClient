import { readFile } from 'node:fs/promises'
import { expect, test, type BrowserContext, type Page } from '@playwright/test'

test('without a directory picker a custom preference downloads the original bytes', async ({ page, baseURL }) => {
  await page.route('**/export-storage-test', route => route.fulfill({ contentType: 'text/html', body: '<title>Download test</title>' }))
  await page.goto(new URL('/export-storage-test', baseURL).href)
  let downloads = 0
  page.on('download', () => downloads++)
  const download = page.waitForEvent('download')
  const result = await page.evaluate(async () => {
    Object.defineProperty(window, 'showDirectoryPicker', { configurable: true, value: undefined })
    const modulePath = '/src/platform/exporting.ts'
    const api = await import(modulePath)
    const stopped = new AbortController()
    stopped.abort()
    const outcome = await api.saveBinaryFile({
      data: Uint8Array.of(99), fileName: 'cancelled.bin', mimeType: 'application/octet-stream',
      preference: { locationMode: 'custom' }, signal: stopped.signal
    }).then(() => 'saved', (error: Error) => error.name)
    const file = await api.saveBinaryFile({
      data: Uint8Array.of(0, 127, 128, 255), fileName: 'test.bin', mimeType: 'application/octet-stream',
      preference: { locationMode: 'custom' }
    })
    return [api.canChooseCustomExportDirectory(), outcome, file.mode]
  })
  expect(result).toEqual([false, 'AbortError', 'download'])
  const saved = await download
  expect(saved.suggestedFilename()).toBe('test.bin')
  expect([...await readFile((await saved.path())!)]).toEqual([0, 127, 128, 255])
  expect(downloads).toBe(1)
})

async function openStorage(context: BrowserContext, baseURL: string, pages: Page[]) {
  // OPFS gives each browser context a real private filesystem without touching user files.
  await context.route('**/export-storage-test', route => route.fulfill({ contentType: 'text/html', body: '<title>Export storage test</title>' }))
  for (const tab of pages) {
    await tab.goto(new URL('/export-storage-test', baseURL).href)
    // A fake picker cannot make a browser persist directory handles in
    // IndexedDB. Cover the real download path above on those browsers.
    const picker = await tab.evaluate(() => 'showDirectoryPicker' in window)
    if (test.info().project.name === 'web-chrome') expect(picker).toBe(true)
    test.skip(!picker, 'Directory picker unavailable on this browser')
    await tab.evaluate(async () => {
      const dir = await navigator.storage.getDirectory()
      Object.defineProperty(window, 'showDirectoryPicker', { configurable: true, value: async () => dir })
      const modulePath = '/src/platform/exporting.ts'
      const { chooseCustomExportDirectory } = await import(modulePath)
      await chooseCustomExportDirectory()
    })
  }
}

test('parallel exports from two tabs keep distinct files in the chosen directory', async ({ page, context, baseURL }) => {
  const peer = await context.newPage()
  await openStorage(context, baseURL!, [page, peer])
  async function save(tab: typeof page, marker: number) {
    return tab.evaluate(async n => {
      const modulePath = '/src/platform/exporting.ts'
      const { saveBinaryFile } = await import(modulePath)
      return Promise.all(Array.from({ length: 4 }, (_, i) => saveBinaryFile({
        data: Uint8Array.of(n + i), fileName: 'slice.bin', mimeType: 'application/octet-stream',
        preference: { locationMode: 'custom' }
      })))
    }, marker)
  }
  await page.evaluate(async () => {
    const dir = await navigator.storage.getDirectory()
    const existing = await (await dir.getFileHandle('slice.bin', { create: true })).createWritable()
    await existing.write('original')
    await existing.close()
    await dir.getDirectoryHandle('slice-1.bin', { create: true })
  })
  const saved = (await Promise.all([save(page, 1), save(peer, 5)])).flat()
  expect(saved.every(result => result.mode === 'filesystem')).toBe(true)
  expect(new Set(saved.map(result => result.filePath)).size).toBe(8)
  const bytes = await page.evaluate(async paths => {
    const dir = await navigator.storage.getDirectory()
    return Promise.all(paths.map(async path => {
      const file = await (await dir.getFileHandle(path.split('/').pop()!)).getFile()
      return new Uint8Array(await file.arrayBuffer())[0]
    }))
  }, saved.map(result => result.filePath as string))
  expect(bytes).toEqual([1, 2, 3, 4, 5, 6, 7, 8])
  expect(await page.evaluate(async () => {
    const dir = await navigator.storage.getDirectory()
    return [await (await (await dir.getFileHandle('slice.bin')).getFile()).text(),
      (await dir.getDirectoryHandle('slice-1.bin')).kind]
  })).toEqual(['original', 'directory'])
})

test('a previously prepared export keeps its directory after another tab changes preferences', async ({ page, context, baseURL }) => {
  const peer = await context.newPage()
  await openStorage(context, baseURL!, [page, peer])
  const captured = await page.evaluateHandle(async () => {
    const modulePath = '/src/platform/exporting.ts'
    return (await import(modulePath)).captureExportDirectory({ locationMode: 'custom' })
  })
  await peer.evaluate(async () => {
    const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle('other', { create: true })
    Object.defineProperty(window, 'showDirectoryPicker', { value: async () => dir })
    const modulePath = '/src/platform/exporting.ts'
    await (await import(modulePath)).chooseCustomExportDirectory()
  })
  const outcome = await page.evaluate(async directory => {
    const modulePath = '/src/platform/exporting.ts'
    const { saveExportedFile } = await import(modulePath)
    await saveExportedFile({ data: Uint8Array.of(42), fileName: 'prepared.bin', mimeType: 'application/octet-stream',
      exportPreference: { locationMode: 'custom' }, directory })
    const root = await navigator.storage.getDirectory()
    const expected = await (await root.getFileHandle('prepared.bin')).getFile()
    const other = await root.getDirectoryHandle('other')
    return [new Uint8Array(await expected.arrayBuffer())[0],
      await other.getFileHandle('prepared.bin').then(() => 'exists', e => e.name)]
  }, captured)
  expect(outcome).toEqual([42, 'NotFoundError'])
})

test('cancelling while waiting for directory permission does not reserve or write a file', async ({ page, context, baseURL }) => {
  await openStorage(context, baseURL!, [page])
  const result = await page.evaluate(async () => {
    const dir = await navigator.storage.getDirectory()
    let checking!: () => void, resume!: () => void
    const started = new Promise<void>(resolve => { checking = resolve })
    const allowed = new Promise<void>(resolve => { resume = resolve })
    Object.defineProperty(FileSystemHandle.prototype, 'queryPermission', { value: async () => {
      checking()
      await allowed
      return 'granted'
    } })
    const modulePath = '/src/platform/exporting.ts'
    const { saveBinaryFile } = await import(modulePath)
    const request = new AbortController()
    const outcome = saveBinaryFile({ data: Uint8Array.of(42), fileName: 'cancelled.bin',
      mimeType: 'application/octet-stream', preference: { locationMode: 'custom' }, signal: request.signal })
      .then(() => 'saved', (e: DOMException) => e.name)
    await started
    request.abort()
    resume()
    return [await outcome, await dir.getFileHandle('cancelled.bin').then(() => 'exists', e => e.name)]
  })
  expect(result).toEqual(['AbortError', 'NotFoundError'])
})

for (const stage of ['open', 'write', 'committed'] as const) {
  test(`cancellation respects the commit boundary: ${stage}`, async ({ page, context, baseURL }) => {
    await openStorage(context, baseURL!, [page])
    const result = await page.evaluate(async stage => {
      const root = await navigator.storage.getDirectory()
      const controller = new AbortController()
      let release!: () => void, entered!: () => void
      const held = new Promise<void>(resolve => { release = resolve })
      const started = new Promise<void>(resolve => { entered = resolve })
      const open = FileSystemFileHandle.prototype.createWritable
      FileSystemFileHandle.prototype.createWritable = async function (...args) {
        const stream = await open.apply(this, args)
        if (stage === 'open') { entered(); await held }
        else if (stage === 'write') {
          const write = stream.write.bind(stream)
          stream.write = async data => { await write(data); entered(); await held }
        } else {
          const close = stream.close.bind(stream)
          stream.close = async () => { await close(); entered(); await held }
        }
        return stream
      }
      const modulePath = '/src/platform/exporting.ts'
      const { saveBinaryFile } = await import(modulePath)
      const saving = saveBinaryFile({ data: Uint8Array.of(42), fileName: 'reserved.bin',
        mimeType: 'application/octet-stream', preference: { locationMode: 'custom' }, signal: controller.signal })
        .then(() => 'saved', (error: DOMException) => error.name)
      await started
      controller.abort()
      release()
      const outcome = await saving
      const file = await (await root.getFileHandle('reserved.bin')).getFile()
      return [outcome, [...new Uint8Array(await file.arrayBuffer())]]
    }, stage)
    expect(result).toEqual(stage === 'committed' ? ['saved', [42]] : ['AbortError', []])
  })
}
