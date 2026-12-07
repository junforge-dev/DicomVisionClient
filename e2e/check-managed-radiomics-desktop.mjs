// Explicit packaged-app smoke: downloads the real runtime into an isolated test profile.
import { _electron as electron, expect } from '@playwright/test'
import { mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, sep } from 'node:path'
import assert from 'node:assert/strict'

const executablePath = process.argv[2]
const tool = process.argv[3] ?? 'radiomics'
assert.ok(['radiomics','totalseg','nodules'].includes(tool))
const total = tool === 'totalseg'
const nodules = tool === 'nodules'
if (!executablePath) throw Error('Pass the packaged DicomVision executable')
const profile = await mkdtemp(join(tmpdir(), 'dv-managed-desktop-'))
console.log('Isolated desktop profile:', profile)
const env = { ...process.env, DICOM_VISION_USER_DATA_DIR: profile }
for (const key of ['DICOM_VISION_SERVER_ORIGIN','DICOM_VISION_LOCAL_AI_BACKEND_ORIGIN','DICOM_VISION_LOCAL_AI_CAPABILITY',
  'DICOMVISION_RADIOMICS_PYTHON','DICOMVISION_NODULE_PYTHON','DICOMVISION_NODULE_BUNDLE',
  'LOCAL_AI_CAPABILITY','LOCAL_AI_PYTHON_PATH','LOCAL_AI_WEIGHTS_PATH','ELECTRON_RENDERER_URL']) delete env[key]
const app = await electron.launch({executablePath, env, timeout:60000})
try {
  const page = await app.firstWindow({timeout:60000})
  const ctRequests = []
  page.on('request', request => {
    const path = new URL(request.url()).pathname
    if (/^\/api\/v1\/(?:ai(?:\/|$)(?!radiomics(?:\/|$))|segmentation\/nodules(?:\/|$))/.test(path))
      ctRequests.push(path)
  })
  await expect.poll(() => page.evaluate(async () => (await window.viewerApi?.getBackendStatus())?.ready), {timeout:60000}).toBe(true)
  const initial = await page.evaluate(() => window.viewerApi.getBackendStatus())
  await app.evaluate(({ app }, expected) => {
    if (!app.isPackaged || app.getPath('userData') !== expected) throw Error('Expected a packaged application with a fresh test profile')
  }, profile)
  await page.locator('.app-initial-locale').getByRole('button', {name:/简体中文/}).click()
  await page.getByRole('button', {name:/打开设置|Open Settings/}).first().click()
  await page.getByTestId('settings-group-dataSource').click()
  await page.getByTestId('settings-section-localAi').click()
  // Acknowledge just the two known native prompts. No installer or service calls are mocked.
  await app.evaluate(({dialog}, checkNoduleDiskPrompt) => {
    globalThis.__dvPrompts = []
    dialog.showMessageBox = async (_owner, options) => {
      const button = options.buttons?.[1]
      const action = ['安装或验证','Install or verify'].includes(button) ? 'install' :
        ['重启本地服务','Restart local service'].includes(button) ? 'restart' : null
      if (!action) throw Error('Unexpected native prompt')
      if (checkNoduleDiskPrompt && action === 'install' && !options.message?.includes('4 GiB'))
        throw Error('Missing 4 GiB disk requirement in the detector installation prompt')
      globalThis.__dvPrompts.push(action)
      return {response:1, checkboxChecked:false}
    }
  }, nodules)
  const probePath = total ? '/api/v1/ai/probe' : `/api/v1/ai/${tool}/probe`
  const probes = []
  const probeResponses = []
  page.on('response', response => {
    const url = new URL(response.url())
    if (url.pathname === probePath && response.request().method() === 'POST') {
      probes.push({ origin:url.origin, status:response.status() })
      probeResponses.push(response)
    }
  })
  const generationPath = join(profile,'AI-tools',tool,'current.json')
  const generationId = async () => JSON.parse(await readFile(generationPath,'utf8')).generation
  const hostSettings = async () => JSON.parse(await readFile(join(profile,'local-ai-host.json'),'utf8'))
  const install = page.getByTestId(`${tool}-install`)
  const enabled = page.getByTestId('ct-ai-enabled')
  await expect(enabled).not.toBeChecked()
  if (total || nodules) {
    await expect(install).toBeDisabled()
    await enabled.check()
    await expect(install).toBeEnabled()
  }
  assert.deepEqual(probes,[])
  assert.deepEqual(ctRequests, [], 'Entering settings or opting in must not request CT AI')
  await install.click()
  const status = total ? page.getByTestId('local-ai-settings') : page.getByTestId(`${tool}-status`)
  const ready = total ? '分割环境就绪' : '体模检查通过'
  await expect(install).toBeEnabled({timeout:720000})
  await expect(status).toContainText(total ? '2.18.0' : nodules ? 'MONAI' : 'PyRadiomics 3.1.0', {timeout:10000})
  await expect(status).toContainText(ready)
  const settings = await hostSettings()
  const generation = await generationId()
  assert.match(generation,/^[a-f0-9]{32}$/)
  const base = join(profile,'AI-tools',tool,generation)
  if (total) {
    assert.ok(settings.pythonPath.startsWith(join(base,'venv') + sep))
    assert.equal(settings.weightsPath, join(base,'models'))
    await expect(status.locator('dd').last()).toHaveText('117')
  } else if (nodules) {
    assert.equal(settings.nodulePythonPath,join(base,'venv',process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python'))
    assert.equal(settings.noduleBundlePath,join(base,'models'))
  } else assert.ok(settings.radiomicsPythonPath.startsWith(join(base,'venv') + sep))
  assert.deepEqual(await app.evaluate(() => globalThis.__dvPrompts),['install','restart'])
  const active = await page.evaluate(() => window.viewerApi.getBackendStatus())
  assert.notEqual(active.origin, initial.origin)
  assert.deepEqual(probes,[{origin:active.origin,status:200}])
  await install.click()
  await expect(install).toBeEnabled({timeout:120000})
  await expect(status).toContainText(ready)
  assert.equal((await page.evaluate(() => window.viewerApi.getBackendStatus())).origin, active.origin)
  const nativePrompts = await app.evaluate(() => globalThis.__dvPrompts)
  assert.deepEqual(nativePrompts,['install','restart','install'])
  assert.equal(await generationId(), generation)
  assert.deepEqual(await hostSettings(), settings)
  assert.deepEqual(probes,Array(2).fill({origin:active.origin,status:200}))
  let runtime
  if (nodules) {
    await page.getByTestId('nodules-probe').click()
    await expect.poll(() => probes.length,{timeout:120000}).toBe(3)
    assert.deepEqual(probes.at(-1),{origin:active.origin,status:200})
    await expect(status).toContainText(ready)
    for (const response of probeResponses) {
      const report = await response.json()
      assert.equal(report.model,'lung_nodule_ct_detection')
      assert.equal(report.bundle_version,'0.6.10')
      assert.ok(report.devices.includes('cpu'))
      assert.match(report.monai_version,/^\d+\.\d+/)
      assert.match(report.torch_version,/^\d+\.\d+/)
      if (runtime) assert.deepEqual(report,runtime)
      runtime = report
    }
    for (const value of [runtime.bundle_version,runtime.monai_version,runtime.torch_version,'cpu'])
      await expect(status).toContainText(value)
  }
  await expect(page.getByTestId('local-ai-settings')).not.toContainText('请连接本地 AI 会话')
  await page.getByTestId('local-ai-settings').screenshot({path:join(profile,`${tool}-ready.png`)})
  const readyText = await status.innerText()
  await expect(enabled).toBeChecked({checked:total || nodules})
  if (total || nodules) {
    const caps = page.waitForResponse(r => r.url() === active.origin + '/api/v1/ai/capabilities')
    await page.getByTestId('ai-connect').click()
    assert.equal((await caps).status(), 200)
  } else assert.deepEqual(ctRequests, [], 'Standalone radiomics must not request CT AI')
  await writeFile(join(profile,`${tool}-evidence.json`),JSON.stringify({
    tool,generation,initialOrigin:initial.origin,restartedOrigin:active.origin,
    probes,runtime,nativePrompts,readyText,ctAiEnabled:total || nodules,...(nodules ? { verifiedDiskPrompt: '4 GiB' } : {})
  },null,2))
  console.log('Packaged installation, session restart, and same-runtime reuse passed:', profile)
} finally {
  await app.close()
}
