// @vitest-environment node
import { expect, it } from 'vitest'
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readPreferenceFile, writePreferenceFile } from './preferenceFile'

it('replaces complete preference files only and protects existing data on failure', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dv-prefs-'))
  const path = join(root, 'preferences.json')
  try {
    expect(await readPreferenceFile(path)).toBeNull()
    await writePreferenceFile(path, { locale: 'en-US' })
    await writePreferenceFile(path, { locale: 'zh-CN' })
    expect(await readPreferenceFile(path)).toEqual({ locale: 'zh-CN' })
    const circular: { self?: unknown } = {}
    circular.self = circular
    await expect(writePreferenceFile(path, circular)).rejects.toThrow()
    expect(await readPreferenceFile(path)).toEqual({ locale: 'zh-CN' })
    await writeFile(path, 'null')
    await expect(readPreferenceFile(path)).rejects.toThrow()
    await rm(path)
    await mkdir(path)
    await writeFile(join(path, 'existing'), 'old')
    await expect(writePreferenceFile(path, {})).rejects.toThrow()
    expect(await readFile(join(path, 'existing'), 'utf8')).toBe('old')
    expect(await readdir(root)).toEqual(['preferences.json'])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
