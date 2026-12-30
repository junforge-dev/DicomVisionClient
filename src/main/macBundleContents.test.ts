// @vitest-environment node
import { execFileSync } from 'node:child_process'
import { chmodSync, cpSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'

let folder: string, original: string, extracted: string
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'dv-mac-contents-'))
  original = join(folder, 'from dmg.app')
  extracted = join(folder, 'from zip.app')
  mkdirSync(join(original, 'Contents', 'Resources', 'server'), { recursive: true })
  writeFileSync(join(original, 'Contents', 'Resources', 'server', 'reader'), 'test', { mode: 0o755 })
  writeFileSync(join(original, 'Contents', 'Resources', 'app.asar'), 'viewer')
  cpSync(original, extracted, { recursive: true })
})
afterEach(() => rmSync(folder, { recursive: true, force: true }))

function check() {
  const code = `
    import { pathToFileURL } from 'node:url'
    const { describeApp, compareApps } = await import(pathToFileURL(process.argv[1]).href)
    compareApps(describeApp(process.argv[2]), describeApp(process.argv[3]))
  `
  return execFileSync(process.execPath, ['--input-type=module', '-e', code,
    resolve('scripts/mac-bundle-contents.mjs'), original, extracted], { stdio: 'pipe' })
}

it('accepts matching bundle contents and ignores timestamps', () => {
  expect(() => check()).not.toThrow()
})
it.each(['replace', 'extra', 'missing'])('rejects a different packaged file (%s)', action => {
  const path = join(extracted, 'Contents', 'Resources', 'server', 'reader')
  if (action === 'extra') writeFileSync(path + '.bak', 'test')
  if (action === 'replace') writeFileSync(path, 'same')
  if (action === 'missing') rmSync(path)
  expect(() => check()).toThrow(/Bundle mismatch.*reader/)
})
it.skipIf(process.platform === 'win32')('checks executable permissions', () => {
  chmodSync(join(extracted, 'Contents', 'Resources', 'server', 'reader'), 0o644)
  expect(() => check()).toThrow(/Bundle mismatch.*reader/)
})
it.skipIf(process.platform === 'win32')('checks relative link targets without following the tree twice', () => {
  for (const dir of [original, extracted]) symlinkSync('Contents/Resources', join(dir, 'Current'))
  expect(() => check()).not.toThrow()
  rmSync(join(extracted, 'Current'))
  symlinkSync('Contents', join(extracted, 'Current'))
  expect(() => check()).toThrow(/Bundle mismatch.*Current/)
})
it.skipIf(process.platform === 'win32')('rejects links outside the app', () => {
  symlinkSync('..', join(extracted, 'outside'))
  expect(() => check()).toThrow(/Non-portable link/)
})
