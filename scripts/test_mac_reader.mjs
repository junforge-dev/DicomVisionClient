import assert from 'node:assert/strict'
import { access, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, isAbsolute } from 'node:path'
import test from 'node:test'
import { clientRoot, getPackageVersion, resolveElectronBuilderCommand } from './mac-release-utils.mjs'
import { checkSmokeLaunch, runSmokeTest } from './verify-mac-artifact.mjs'

// The substitute has no UI. Write the observed values outside the disposable
// profile so the test can also confirm cleanup after success and failure.
async function fixture(t, receipt) {
  const root = await mkdtemp(join(tmpdir(), 'reader test-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const app = join(root, 'DicomVision.app')
  const executable = join(app, 'Contents/MacOS/DicomVision')
  await mkdir(dirname(executable), { recursive: true })
  await writeFile(executable, `#!/bin/sh
set -eu
printf '%s\\n' "$HOME" "$CFFIXED_USER_HOME" "$TMPDIR" "$PWD" "$DICOM_VISION_USER_DATA_DIR" "$DICOM_VISION_DESKTOP_SMOKE" "$@" > "$0.log"
test -z "\${DICOM_VISION_SERVER_ORIGIN:-}"
test -z "\${ELECTRON_RENDERER_URL:-}"
test -z "\${ELECTRON_RUN_AS_NODE:-}"
test -z "\${LOCAL_AI_PYTHON_PATH:-}"
test "$XDG_CONFIG_HOME" = "$HOME"
test "$XDG_CACHE_HOME" = "$HOME"
test "$XDG_DATA_HOME" = "$HOME"
test ! -e "$HOME/reader-startup.ok"
${receipt ? `printf '%s' '${receipt}' > "$HOME/reader-startup.ok"` : ''}
`, { mode: 0o700 })
  return { app, executable }
}

test('the reader receives both hidden-start switches, its own home and no inherited overrides', { skip: process.platform === 'win32' }, async t => {
  const { app, executable } = await fixture(t, getPackageVersion())
  const previous = process.env
  process.env = {
    ...previous, ELECTRON_RENDERER_URL: 'unused', ELECTRON_RUN_AS_NODE: '1', LOCAL_AI_PYTHON_PATH: 'unused',
    DICOM_VISION_SERVER_ORIGIN: 'unused', DICOM_VISION_USER_DATA_DIR: 'unused'
  }
  try {
    await runSmokeTest(app)
  } finally {
    process.env = previous
  }
  const [home, fixed, tmp, cwd, profile, smoke, ...args] = (await readFile(executable + '.log', 'utf8')).trim().split('\n')
  assert.ok(isAbsolute(home))
  assert.equal(dirname(home), await realpath(tmpdir()))
  assert.deepEqual([fixed, tmp, cwd, profile, smoke], [home, home, home, home, '1'])
  assert.ok(args.includes('--smoke-test'))
  assert.ok(args.includes('--user-data-dir=' + home))
  await assert.rejects(access(home), { code: 'ENOENT' })
})

test('a partial or inconsistent launch is rejected before execution', () => {
  const profile = join(tmpdir(), 'reader')
  const args = ['--smoke-test', '--user-data-dir=' + profile]
  const env = {
    HOME: profile, CFFIXED_USER_HOME: profile, TMPDIR: profile,
    XDG_CONFIG_HOME: profile, XDG_CACHE_HOME: profile, XDG_DATA_HOME: profile,
    DICOM_VISION_USER_DATA_DIR: profile, DICOM_VISION_DESKTOP_SMOKE: '1'
  }
  checkSmokeLaunch(profile, args, env)
  for (const key of Object.keys(env)) assert.throws(() => checkSmokeLaunch(profile, args, { ...env, [key]: '' }))
  for (const argument of args) assert.throws(() => checkSmokeLaunch(profile, [argument], env))
  assert.throws(() => checkSmokeLaunch(profile, [...args, '--user-data-dir=other'], env))
  assert.throws(() => checkSmokeLaunch('', args, env))
})

test('a clean exit alone and a stale version are insufficient', { skip: process.platform === 'win32' }, async t => {
  for (const value of ['', '0.0.0']) {
    const { app, executable } = await fixture(t, value)
    await assert.rejects(runSmokeTest(app), /startup was not confirmed/)
    const [home] = (await readFile(executable + '.log', 'utf8')).split('\n')
    await assert.rejects(access(home), { code: 'ENOENT' })
  }
})

test('a link in place of the reader cannot launch another copy', { skip: process.platform === 'win32' }, async t => {
  const { app, executable } = await fixture(t, '')
  const other = await fixture(t, getPackageVersion())
  await rm(executable)
  await symlink(other.executable, executable)
  await assert.rejects(runSmokeTest(app), /executable/)
  await assert.rejects(access(other.executable + '.log'), { code: 'ENOENT' })
})

test('the local builder isolates the Electron download from its DMG helper', () => {
  const mirror = 'https://github.com/electron/electron/releases/download/'
  const keep = {
    ELECTRON_BUILDER_BINARIES_MIRROR: 'https://tools.example.invalid/',
    npm_config_electron_builder_binaries_mirror: 'https://npm-tools.example.invalid/',
    CUSTOM_DMGBUILD_PATH: '/local/dmgbuild',
    HTTPS_PROXY: 'http://proxy.example.invalid/', ELECTRON_GET_USE_PROXY: '1',
    CSC_NAME: 'Example', DICOM_VISION_MAC_NOTARIZE_MODE: 'required'
  }
  const input = Object.freeze({
    ...keep, ELECTRON_MIRROR: mirror, npm_config_electron_mirror: 'https://npm.example.invalid/',
    NPM_CONFIG_ELECTRON_MIRROR: 'unused', npm_package_config_electron_mirror: 'unused'
  })
  const { command, baseArgs, env } = resolveElectronBuilderCommand(input)
  assert.equal(command, process.execPath)
  assert.deepEqual(baseArgs, [
    join(clientRoot, 'node_modules', 'electron-builder', 'cli.js'), '-c.electronDownload.mirror=' + mirror
  ])
  assert.deepEqual(env, keep)
})

test('no mirror means builder defaults, and npm-only Electron settings stay explicit', () => {
  const defaults = resolveElectronBuilderCommand({})
  assert.equal(defaults.baseArgs.length, 1)
  for (const name of ['npm_config_electron_mirror', 'NPM_CONFIG_ELECTRON_MIRROR', 'npm_package_config_electron_mirror']) {
    const { baseArgs, env } = resolveElectronBuilderCommand({
      [name]: 'https://runtime.example.invalid/', ELECTRON_CUSTOM_DIR: 'release',
      npm_config_electron_custom_filename: 'runtime.zip'
    })
    assert.deepEqual(baseArgs.slice(1), [
      '-c.electronDownload.mirror=https://runtime.example.invalid/',
      '-c.electronDownload.customDir=release', '-c.electronDownload.customFilename=runtime.zip'
    ])
    assert.deepEqual(env, {})
  }
})
