// Usage: node e2e/check-ct-ai-consent-desktop.mjs <packaged executable> <QA directory>
import { _electron as electron, expect } from '@playwright/test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const [executablePath, qa] = process.argv.slice(2)
assert.ok(executablePath && qa, 'Pass the packaged executable and QA output directory')
await mkdir(qa, { recursive: true })
const evidence = await mkdtemp(join(qa, 'ct-ai-consent-desktop.'))
const profile = await mkdtemp(join(tmpdir(), 'dv-ct-ai-consent-'))
const env = { ...process.env, DICOM_VISION_USER_DATA_DIR: profile }
for (const key of ['ELECTRON_RENDERER_URL', 'DICOM_VISION_SERVER_ORIGIN', 'DICOM_VISION_LOCAL_AI_BACKEND_ORIGIN',
  'DICOM_VISION_LOCAL_AI_CAPABILITY', 'LOCAL_AI_CAPABILITY', 'LOCAL_AI_PYTHON_PATH', 'LOCAL_AI_WEIGHTS_PATH',
  'DICOMVISION_RADIOMICS_PYTHON', 'DICOMVISION_NODULE_PYTHON', 'DICOMVISION_NODULE_BUNDLE']) delete env[key]
const requests = [], cancellations = []
let app

async function settings(firstLaunch = false) {
  app = await electron.launch({ executablePath, env, timeout: 60000 })
  await app.evaluate(({ app }, dir) => {
    if (!app.isPackaged || process.arch !== 'arm64' || app.getPath('userData') !== dir)
      throw Error('Expected isolated packaged arm64 app')
  }, profile)
  const page = await app.firstWindow({ timeout: 60000 })
  page.on('request', req => {
    const path = new URL(req.url()).pathname
    if (/^\/api\/v1\/(?:ai\/|segmentation\/nodules)/.test(path)) requests.push(path)
  })
  await expect.poll(() => page.evaluate(async () => (await window.viewerApi.getBackendStatus()).ready),
    { timeout: 60000 }).toBe(true)
  if (firstLaunch) await page.locator('.app-initial-locale').getByRole('button', { name: /简体中文/ }).click()
  await page.getByRole('button', { name: /打开设置|Open Settings/ }).first().click()
  await page.getByTestId('settings-group-dataSource').click()
  await page.getByTestId('settings-section-localAi').click()
  return page
}

// Observe completion of the original IPC handlers, not just a repainted button.
// Refuse to spawn any installer if cancellation regresses; no downloads or host AI locks.
async function observeNative() {
  await app.evaluate(({ ipcMain, dialog }) => {
    const obs = globalThis.__ctConsent = { prompts: 0, cancelled: [], settled: [], spawnAttempts: [] }
    const child = process.getBuiltinModule('node:child_process')
    const spawn = child.ChildProcess.prototype.spawn
    child.ChildProcess.prototype.spawn = function (options) {
      const install = options.args?.find(arg => /^--install-/.test(arg))
      if (install) { obs.spawnAttempts.push(install); throw Error('Installer launch forbidden in consent test') }
      return spawn.call(this, options)
    }
    dialog.showMessageBox = async (_owner, options) => {
      if (!['安装或验证', 'Install or verify'].includes(options.buttons?.[1]) || obs.answer)
        throw Error('Unexpected native confirmation')
      obs.prompts++
      return new Promise(resolve => {
        obs.answer = () => { delete obs.answer; resolve({ response: 1, checkboxChecked: false }) }
      })
    }
    for (const [tool, channel] of Object.entries({
      install: 'viewer:local-ai-install-with-progress',
      cancel: 'viewer:local-ai-cancel-radiomics-install'
    })) {
      const original = ipcMain._invokeHandlers.get(channel)
      if (!original) throw Error('Packaged IPC handler missing: ' + channel)
      ipcMain.removeHandler(channel)
      ipcMain.handle(channel, async (event, ...args) => {
        const result = await original(event, ...args)
        if (tool === 'cancel') obs.cancelled.push(args)
        else obs.settled.push({ tool: args[0], result })
        return result
      })
    }
  })
}

async function assertNoGeneration() {
  const entries = await readdir(profile)
  assert.ok(!entries.includes('AI-tools') && !entries.includes('local-ai-host.json'),
    'Fresh profile must not acquire a managed generation or active environment')
}

try {
  assert.deepEqual(await readdir(profile), [])
  const page = await settings(true)
  const panel = page.getByTestId('local-ai-settings'), toggle = page.getByTestId('ct-ai-enabled')
  const origin = () => page.evaluate(async () => (await window.viewerApi.getBackendStatus()).origin)
  const initialOrigin = await origin()
  await expect(toggle).not.toBeChecked()
  for (const id of ['totalseg-install', 'ai-configure', 'ai-probe', 'nodules-install', 'nodules-probe'])
    await expect(panel.getByTestId(id)).toBeDisabled()
  for (const id of ['radiomics-install', 'radiomics-probe', 'ai-connect'])
    await expect(panel.getByTestId(id)).toBeEnabled()
  await panel.screenshot({ path: join(evidence, 'default-off.png') })
  await observeNative()
  for (const [index, tool] of ['totalseg', 'nodules'].entries()) {
    await toggle.check()
    await panel.getByTestId(tool + '-install').click()
    await expect.poll(() => app.evaluate(() => globalThis.__ctConsent.prompts)).toBe(index + 1)
    await toggle.uncheck()
    await expect.poll(() => app.evaluate(() => globalThis.__ctConsent.cancelled.at(-1))).toEqual([tool])
    await app.evaluate(() => { globalThis.__ctConsent.answer() })
    const settled = { tool, result: false }
    await expect.poll(() => app.evaluate(() => globalThis.__ctConsent.settled.at(-1))).toEqual(settled)
    assert.deepEqual(await app.evaluate(() => globalThis.__ctConsent.spawnAttempts), [])
    assert.equal(await origin(), initialOrigin)
    await assertNoGeneration()
    await expect(toggle).not.toBeChecked()
    cancellations.push(settled)
  }
  await app.close(); app = null
  const reopened = await settings()
  await expect(reopened.getByTestId('ct-ai-enabled')).not.toBeChecked()
  await reopened.getByTestId('ct-ai-enabled').check()
  await app.close(); app = null
  const optedIn = await settings()
  await expect(optedIn.getByTestId('ct-ai-enabled')).toBeChecked()
  await expect(optedIn.getByTestId('nodules-install')).toBeEnabled()
  await optedIn.getByTestId('local-ai-settings').screenshot({ path: join(evidence, 'restored-opt-in.png') })
  await assertNoGeneration()
  assert.deepEqual(requests, [])
  await writeFile(join(evidence, 'result.json'), JSON.stringify({
    packaged: true, arch: 'arm64', freshProfileDefaultOff: true, radiomicsControlsEnabled: true,
    cancellations, installerSpawnAttempts: 0, originalBackendOrigin: initialOrigin,
    backendUnchangedAfterBothCancellations: true, managedGenerationCreated: false,
    restoredOff: true, restoredOn: true, rendererAiRequests: requests
  }, null, 2) + '\n')
  console.log('Packaged CT AI consent checks passed:', evidence)
} finally {
  try { await app?.close() } finally { await rm(profile, { recursive: true, force: true }) }
}
