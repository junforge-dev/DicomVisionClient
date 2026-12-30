// @vitest-environment node
import { execFileSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, expect, it } from 'vitest'

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'dv-server-stage-'))
  roots.push(root)
  const source = join(root, 'build', 'DicomVisionServer')
  const target = join(root, 'dist-server', 'DicomVisionServer')
  const script = join(root, 'scripts', 'stage-server-bundle.mjs')
  mkdirSync(join(root, 'scripts'))
  copyFileSync(resolve('scripts/stage-server-bundle.mjs'), script)
  mkdirSync(join(source, '_internal', 'libs'), { recursive: true })
  writeFileSync(join(source, 'DicomVisionServer'), 'server')
  const stage = (path: string) => execFileSync(process.execPath, [script, '--bundle-path', path])
  return { root, source, target, stage }
}

it.skipIf(process.platform === 'win32')('keeps relative codec links usable after removing the build tree', () => {
  const { root, source, target, stage } = fixture()
  writeFileSync(join(source, '_internal', 'libs', 'codec.dylib'), 'decoder')
  symlinkSync('libs/codec.dylib', join(source, '_internal', 'codec.dylib'))
  stage(source)
  renameSync(source, join(root, 'moved'))
  const link = join(target, '_internal', 'codec.dylib')
  expect(readlinkSync(link)).toBe('libs/codec.dylib')
  expect(readFileSync(link, 'utf8')).toBe('decoder')
})

it('accepts the parent directory and keeps the staged bundle when given its own path', () => {
  const { root, target, stage } = fixture()
  stage(join(root, 'build'))
  stage(target)
  expect(readFileSync(join(target, 'DicomVisionServer'), 'utf8')).toBe('server')
})

it.skipIf(process.platform === 'win32')('rejects external library links even with Mac signing disabled', () => {
  const { root } = fixture()
  const server = join(root, 'DicomVision.app', 'Contents', 'Resources', 'server')
  mkdirSync(server, { recursive: true })
  writeFileSync(join(server, 'DicomVisionServer'), 'server')
  writeFileSync(join(root, 'external'), 'external')
  symlinkSync(join(root, 'external'), join(server, 'codec.dylib'))
  const context = { appOutDir: root, electronPlatformName: 'darwin', packager: { appInfo: { productFilename: 'DicomVision' } } }
  const run = () => execFileSync(process.execPath, ['-e', 'require("./scripts/mac-after-pack.cjs")(JSON.parse(process.argv[1]))', JSON.stringify(context)], {
    env: { ...process.env, DICOM_VISION_MAC_SIGN_MODE: 'never' }, stdio: 'pipe'
  })
  expect(run).toThrow(/Non-portable server link/)
})
