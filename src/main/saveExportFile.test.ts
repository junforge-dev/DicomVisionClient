// @vitest-environment node
import { lstat, mkdir, mkdtemp, open, readFile, readdir, rename, rm, symlink, writeFile } from 'node:fs/promises'
import type { FileHandle } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { saveExportFile } from './saveExportFile'

vi.mock(import('node:fs/promises'), async importOriginal => {
  const fs = await importOriginal()
  return { ...fs, writeFile: vi.fn(fs.writeFile) }
})

let root: string
let output: string
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'viewer-export-'))
  output = join(root, 'out')
})
afterEach(async () => {
  vi.mocked(writeFile).mockReset()
  vi.restoreAllMocks()
  await rm(root, { recursive: true, force: true })
})
const save = (fileName: string, data: Uint8Array | number[], directory = output) =>
  saveExportFile(directory, { fileName, data }, root)

it('gives every simultaneous save its own name and exact bytes', async () => {
  // Delay path-based writes one turn so a check-then-write cannot win by scheduling luck.
  const fs = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')
  vi.mocked(writeFile).mockImplementation(async (...args) => {
    await new Promise<void>(resolve => setImmediate(resolve))
    return fs.writeFile(...args)
  })
  const inputs = Array.from({ length: 32 }, (_, i) => Uint8Array.of(i, 255 - i))
  const results = await Promise.all(inputs.map(data => save('report.txt', data)))
  const names = results.map(r => basename(r.filePath))
  expect(new Set(names)).toEqual(new Set(inputs.map((_, i) => i ? `report-${i}.txt` : 'report.txt')))
  for (const [i, result] of results.entries()) {
    expect(result.directoryPath).toBe(output)
    expect(await readFile(result.filePath)).toEqual(Buffer.from(inputs[i]))
  }
})

it('preserves occupied files and directories and sanitizes before suffixing the last extension', async () => {
  await mkdir(join(output, 'QA-A.report-1.txt'), { recursive: true })
  const original = join(output, 'QA-A.report.txt')
  await writeFile(original, 'keep')
  const result = await save(' QA/:A.report.txt ', [7])
  expect(result.filePath).toBe(join(output, 'QA-A.report-2.txt'))
  expect(await readFile(original, 'utf8')).toBe('keep')
  expect(await readdir(join(output, 'QA-A.report-1.txt'))).toEqual([])
  expect((await save('  ', [])).filePath).toBe(join(output, 'dicomvision-export'))
})

it.skipIf(process.platform === 'win32')('treats a dangling symlink as occupied without creating its target', async () => {
  await mkdir(output)
  const link = join(output, 'notes')
  const missing = join(root, 'missing')
  await symlink(missing, link)
  expect((await save('notes', [1])).filePath).toBe(join(output, 'notes-1'))
  expect((await lstat(link)).isSymbolicLink()).toBe(true)
  await expect(lstat(missing)).rejects.toMatchObject({ code: 'ENOENT' })
})

it('rejects a protected requested name even when occupied, and a protected parent', async () => {
  const settings = join(root, 'local-ai-host.json')
  await writeFile(settings, 'keep')
  await expect(save('local-ai-host.json', [1], root)).rejects.toThrow('local_ai_unavailable')
  expect(await readFile(settings, 'utf8')).toBe('keep')
  await expect(lstat(join(root, 'local-ai-host-1.json'))).rejects.toMatchObject({ code: 'ENOENT' })
  const tools = join(root, 'AI-tools')
  await mkdir(tools)
  await expect(save('notes.txt', [1], tools)).rejects.toThrow('local_ai_unavailable')
  expect(await readdir(tools)).toEqual([])
})

it('propagates an invalid destination directory instead of retrying it as a collision', async () => {
  await writeFile(output, 'keep')
  await expect(save('notes.txt', [1])).rejects.toThrow()
  expect(await readFile(output, 'utf8')).toBe('keep')
})

it.each([false, true])('propagates a partial write error and cleans only its own file (replacement: %s)', async replaced => {
  await mkdir(output)
  const occupied = join(output, 'notes.txt')
  const partial = join(output, 'notes-1.txt')
  await writeFile(occupied, 'keep')
  const probe = await open(occupied, 'r')
  const prototype: FileHandle = Object.getPrototypeOf(probe)
  await probe.close()
  const error = Object.assign(new Error('write failed'), { code: 'ENOSPC' })
  vi.spyOn(prototype, 'writeFile').mockImplementationOnce(async function (this: FileHandle) {
    await this.write(Buffer.from([1]))
    if (replaced) {
      await rename(partial, join(output, 'moved'))
      await writeFile(partial, 'replacement', { flag: 'wx' })
    }
    throw error
  })
  await expect(save('notes.txt', [1, 2])).rejects.toBe(error)
  expect(await readFile(occupied, 'utf8')).toBe('keep')
  if (replaced) expect(await readFile(partial, 'utf8')).toBe('replacement')
  else await expect(lstat(partial)).rejects.toMatchObject({ code: 'ENOENT' })
})
