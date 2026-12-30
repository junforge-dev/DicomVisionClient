import assert from 'node:assert/strict'
import test from 'node:test'
import {
  canIsolateLegacyRenderer, checkSettings, classifyStartup, isolatedEnvironment, marker,
  seedLegacySettings, waitForStartup
} from '../e2e/check-installed-windows.mjs'

const legacy = () => seedLegacySettings({
  locale: 'en-US', hasSelectedInitialLocale: true, themeId: 'clinical-light',
  pacsPreference: { profiles: [{}] }
})

test('legacy settings must be present before migration and cleaned at every later launch', () => {
  const settings = legacy()
  checkSettings(settings, 'clinical-light', true)
  assert.throws(() => checkSettings(settings, 'clinical-light'))
  for (const p of settings.pacsPreference.profiles) p.password = p.bearerToken = ''
  checkSettings(settings, 'clinical-light')
  for (const mutate of [
    s => { s.themeId = 'industrial-utility' },
    s => { s.customWindowPresets = [] },
    s => { s.pacsPreference.profiles[1].bearerToken = 'left-over' },
    s => { s.pacsPreference.profiles[0].allowEmptyPassword = true },
    s => { s.pacsPreference.profiles[0].username = '' }
  ]) {
    const modified = structuredClone(settings)
    mutate(modified)
    assert.throws(() => checkSettings(modified, 'clinical-light'))
  }
})

test('the installed app only inherits system paths and the isolated profile', () => {
  const env = isolatedEnvironment({
    Path: 'system', SystemRoot: 'windows', HTTPS_PROXY: 'example', GH_TOKEN: 'not-for-the-app',
    DICOM_VISION_SERVER_ORIGIN: 'http://127.0.0.1:8200', ELECTRON_RENDERER_URL: 'example',
    DICOM_VISION_USER_DATA_DIR: 'old', DICOM_VISION_LOCAL_AI_CAPABILITY: 'example',
    VTK_RENDER_PROCESS_ENABLED: 'true', NODE_USE_ENV_PROXY: '1'
  }, 'temporary')
  assert.deepEqual(env, {
    Path: 'system', SystemRoot: 'windows', HTTP_PROXY: 'http://127.0.0.1:1', HTTPS_PROXY: 'http://127.0.0.1:1',
    NO_PROXY: 'localhost,127.0.0.1', DICOM_VISION_USER_DATA_DIR: 'temporary'
  })
})

test('a final startup error terminates polling immediately and diagnostics omit raw log and IPC data', async () => {
  const failed = {
    ready: false, starting: false, origin: 'http://127.0.0.1:8001',
    error: 'Backend exited before becoming ready. Exit code: -1073741819'
  }
  let reads = 0
  const attempt = await waitForStartup(() => { assert.equal(++reads, 1); return failed })
  const summary = classifyStartup(attempt.status,
    'Waiting for application startup.\nUnexpected private text\nvtkWin32OpenGLRenderWindow')
  assert.deepEqual(summary, {
    result: 'exited', starting: false, ready: false, exit: '0xc0000005', logged: true, log: ['lifespan', 'vtk']
  })
  assert.equal(canIsolateLegacyRenderer('baseline', summary), true)
  assert.equal(canIsolateLegacyRenderer('rollback', summary), true)
  assert.equal(canIsolateLegacyRenderer('upgrade', summary), false)
  assert.equal(canIsolateLegacyRenderer('restart', summary), false)
  assert.equal(canIsolateLegacyRenderer('baseline', { ...summary, health: 'ok' }), false)
  assert.equal(classifyStartup({ ready: true, starting: false }, '').result, 'ready')
  const pending = await waitForStartup(() => ({ starting: true }), 0)
  assert.equal(classifyStartup(pending.status, '').result, 'probe-timeout')
})

test('missing services, import and socket failures and post-startup errors cannot switch rendering modes', () => {
  const timeout = { error: 'Timed out waiting for backend at http://127.0.0.1:5000' }
  const log = 'Waiting for application startup.\n'
  const summary = classifyStartup(timeout, log)
  assert.equal(summary.result, 'service-timeout')
  assert.doesNotMatch(JSON.stringify(summary), /127\.0\.0\.1/)
  assert.equal(canIsolateLegacyRenderer('baseline', summary), true)
  assert.equal(canIsolateLegacyRenderer('baseline', classifyStartup(timeout, '')), false)
  for (const failure of ['ImportError', 'WinError 10048', '3D transport configuration', 'Application startup complete']) {
    assert.equal(canIsolateLegacyRenderer('baseline', classifyStartup(timeout, log + failure)), false)
  }
  const missing = classifyStartup({ error: 'Embedded backend executable was not found.' }, log)
  assert.equal(missing.result, 'missing')
  assert.equal(canIsolateLegacyRenderer('baseline', missing), false)
})

test('the pixel probe distinguishes all markers and rejects an empty or saturated canvas', () => {
  function sample(from, to) {
    const data = new Uint8ClampedArray(96 * 96 * 4)
    for (let y = 24; y < 72; y++) data.fill(255, (y * 96 + from) * 4, (y * 96 + to) * 4)
    const context = { drawImage() {}, getImageData: () => ({ data }) }
    return marker({ ownerDocument: { createElement: () => ({ getContext: () => context }) } })
  }
  assert.equal(sample(16, 30), 'left')
  assert.equal(sample(41, 55), 'middle')
  assert.equal(sample(66, 80), 'right')
  assert.equal(sample(0, 0), 'invalid')
  assert.equal(sample(0, 96), 'invalid')
})
