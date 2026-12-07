// node e2e/check-managed-progress-desktop.mjs <packaged executable> <QA dir> [<private tools root>]
// Without a seed this exercises real preload/UI with synthetic IPC input, never an installer.
import assert from 'node:assert/strict'
import { constants } from 'node:fs'
import { cp, mkdir, mkdtemp, readFile, readdir, readlink, realpath, symlink, unlink, writeFile } from 'node:fs/promises'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { _electron as electron, expect } from '@playwright/test'

const [executablePath, output, seed] = process.argv.slice(2)
assert.ok(executablePath && output, 'Pass the packaged executable and QA directory')
const mode = seed ? 'real-reuse' : 'fixture'
await mkdir(output,{recursive:true})
const evidence = await mkdtemp(join(resolve(output), mode + '-'))
const profile = join(evidence,'profile')
await mkdir(profile)
const env = {...process.env, DICOM_VISION_USER_DATA_DIR:profile, HTTPS_PROXY:'http://127.0.0.1:1', NO_PROXY:'localhost,127.0.0.1'}
for (const key of ['ELECTRON_RENDERER_URL','DICOM_VISION_SERVER_ORIGIN','DICOM_VISION_LOCAL_AI_BACKEND_ORIGIN',
  'DICOM_VISION_LOCAL_AI_CAPABILITY','LOCAL_AI_CAPABILITY','DICOMVISION_RADIOMICS_PYTHON']) delete env[key]

let generation
if (seed) {
  const original = await realpath(join(seed,'radiomics'))
  const target = join(profile,'AI-tools','radiomics')
  const current = await readFile(join(original,'current.json'),'utf8')
  generation = JSON.parse(current).generation
  assert.match(generation,/^[a-f0-9]{32}$/)
  const source = join(original,generation), copy = join(target,generation)
  assert.equal(await realpath(source),source)
  await mkdir(target,{recursive:true})
  await cp(source,copy,{recursive:true,verbatimSymlinks:true,mode:constants.COPYFILE_FICLONE})
  // uv embeds absolute interpreter paths. Rebase only the private copy, never the seed.
  for (const dir of ['python','venv/bin']) {
    for (const entry of await readdir(join(copy,dir),{withFileTypes:true})) {
      if (!entry.isSymbolicLink()) continue
      const link = join(copy,dir,entry.name), destination = await readlink(link)
      if (!destination.startsWith('/')) continue
      assert.ok(destination.startsWith(source+sep))
      await unlink(link)
      await symlink(relative(dirname(link),join(copy,relative(source,destination))),link)
    }
  }
  const cfg = join(copy,'venv/pyvenv.cfg')
  await writeFile(cfg,(await readFile(cfg,'utf8')).replaceAll(source,copy))
  assert.ok((await realpath(join(copy,'venv/bin/python'))).startsWith(copy+sep))
  await writeFile(join(target,'current.json'),current)
}
console.log(mode,evidence)
const app = await electron.launch({executablePath,env,timeout:60000})
try {
  await app.evaluate(({app},profile) => {
    if (!app.isPackaged || app.getPath('userData') !== profile) throw Error('Expected isolated packaged profile')
  },profile)
  const page = await app.firstWindow()
  await expect.poll(() => page.evaluate(async () => (await window.viewerApi.getBackendStatus()).ready),{timeout:60000}).toBe(true)
  await page.locator('.app-initial-locale').getByRole('button',{name:/简体中文/}).click()
  await page.getByRole('button',{name:/打开设置|Open Settings/}).first().click()
  await page.getByTestId('settings-group-dataSource').click()
  await page.getByTestId('settings-section-localAi').click()
  const panel = page.getByTestId('local-ai-settings'), enabled = panel.getByTestId('ct-ai-enabled')
  await expect(enabled).not.toBeChecked()
  assert.equal(await page.evaluate(() => typeof window.viewerApi.localAi.installWithProgress),'function')
  if (!seed) {
    await app.evaluate(({ipcMain}) => {
      const channel = 'viewer:local-ai-install-with-progress', cancel = 'viewer:local-ai-cancel-radiomics-install'
      for (const name of [channel,cancel]) {
        if (!ipcMain._invokeHandlers.has(name)) throw Error('Missing production IPC handler')
        ipcMain.removeHandler(name)
      }
      ipcMain.handle(channel,(event,tool,id) => new Promise(resolve => {
        globalThis.progressFixture = { tool, send: p => event.sender.send('viewer:local-ai-install-progress:'+id,p), resolve }
      }))
      ipcMain.handle(cancel,(_event,tool) => {
        if (tool !== globalThis.progressFixture.tool) throw Error('Cancellation targeted another tool')
        globalThis.progressFixture.send({stage:'repair',received:999,total:1000})
        globalThis.progressFixture.resolve(false)
        delete globalThis.progressFixture
      })
    })
    const emit = p => app.evaluate((_electron,p) => globalThis.progressFixture.send(p),p)
    const observed = {}
    for (const [tool,stage] of Object.entries({radiomics:'pyradiomics',totalseg:'model-297',nodules:'model-nodules'})) {
      if (tool !== 'radiomics') await enabled.check()
      await panel.getByTestId(tool+'-install').click()
      await expect.poll(() => app.evaluate(() => globalThis.progressFixture?.tool)).toBe(tool)
      const progress = panel.getByTestId(tool+'-progress')
      await emit({stage,received:2048}); await expect(progress).toContainText('当前文件: 2 KiB')
      await expect(progress).not.toContainText('%')
      await emit({stage,received:2048,total:8192}); await expect(progress).toContainText('25%')
      observed[tool] = await progress.innerText()
      await panel.screenshot({path:join(evidence,tool+'-fixture.png')})
      await emit({stage,received:8192,total:8192}); await expect(progress).toContainText('100%')
      await emit({stage:'verification'}); await expect(progress).toContainText('验证安装环境')
      await expect(progress).not.toContainText('%')
      await panel.getByTestId(tool+'-cancel').click()
      await expect(progress).toHaveCount(0); await expect(panel.getByTestId(tool+'-install')).toBeEnabled()
    }
    await writeFile(join(evidence,'observed.json'),JSON.stringify({mode,observed},null,2))
  } else {
    await app.evaluate(({dialog}) => {
      globalThis.progressPrompts = []
      dialog.showMessageBox = async (_owner,options) => {
        const button = options.buttons?.[1]
        if (!['安装或验证','Install or verify','重启本地服务','Restart local service'].includes(button)) throw Error('Unexpected native prompt')
        globalThis.progressPrompts.push(button)
        return {response:1,checkboxChecked:false}
      }
    })
    const oldOrigin = await page.evaluate(async () => (await window.viewerApi.getBackendStatus()).origin)
    const probes = []
    page.on('response',r => {
      if (new URL(r.url()).pathname === '/api/v1/ai/radiomics/probe' && r.request().method() === 'POST') probes.push(r)
    })
    await panel.getByTestId('radiomics-install').click()
    const progress = panel.getByTestId('radiomics-progress')
    await expect(progress).toHaveText('验证安装环境',{timeout:30000})
    await panel.screenshot({path:join(evidence,'verification.png')})
    await expect(panel.getByTestId('radiomics-status')).toContainText('体模检查通过',{timeout:90000})
    await expect(enabled).not.toBeChecked()
    const origin = await page.evaluate(async () => (await window.viewerApi.getBackendStatus()).origin)
    assert.notEqual(origin,oldOrigin)
    assert.equal(probes.length,1); assert.equal(probes[0].status(),200)
    assert.equal(new URL(probes[0].url()).origin,origin)
    const {versions,preset} = await probes[0].json()
    assert.equal(versions.PyRadiomics,'3.1.0')
    assert.equal(JSON.parse(await readFile(join(profile,'AI-tools/radiomics/current.json'),'utf8')).generation,generation)
    const prompts = await app.evaluate(() => globalThis.progressPrompts)
    assert.equal(prompts.length,2)
    await panel.screenshot({path:join(evidence,'verified.png')})
    await writeFile(join(evidence,'observed.json'),JSON.stringify({mode,generation,stage:'verification',versions,preset,
      probeHttp:200,oldOrigin,origin,prompts,ctAiEnabled:false},null,2))
  }
  console.log('PASS',mode,evidence)
} finally { await app.close() }
