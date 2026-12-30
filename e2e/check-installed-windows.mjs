// Called only from scripts/verify_windows_desktop.py on a disposable Windows VM.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFile, stat } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const preset = {
  id: 'custom-upgrade', ww: 321, wl: 46,
  accent: 'linear-gradient(135deg,#7dd3fc,#f8fafc)',
  labels: { 'zh-CN': '升级测试', 'en-US': 'Upgrade fixture' }
}

export function seedLegacySettings(settings) {
  const account = {
    ...settings.pacsPreference.profiles[0], protocol: 'dicomweb', enabled: false,
    baseUrl: 'http://127.0.0.1:1', username: 'fixture', password: '', bearerToken: ''
  }
  return {
    ...settings, customWindowPresets: [preset],
    pacsPreference: {
      ...settings.pacsPreference, activeProfileId: 'example-basic', enabled: false,
      profiles: [
        { ...account, id: 'example-basic', authType: 'basic', password: 'synthetic-was-password' },
        { ...account, id: 'example-bearer', authType: 'bearer', bearerToken: 'synthetic-was-token' }
      ]
    }
  }
}

export function checkSettings(settings, theme, legacy = false) {
  assert.equal(settings.locale, 'en-US')
  assert.equal(settings.hasSelectedInitialLocale, true)
  assert.equal(settings.themeId, theme)
  assert.deepEqual(settings.customWindowPresets, [preset])
  assert.equal(settings.pacsPreference.activeProfileId, 'example-basic')
  const profiles = settings.pacsPreference.profiles
  assert.equal(profiles.length, 2)
  for (const [index, authType] of ['basic', 'bearer'].entries()) {
    const profile = profiles[index]
    assert.equal(profile.id, 'example-' + authType)
    assert.equal(profile.authType, authType)
    assert.equal(profile.username, 'fixture')
    assert.equal(profile.baseUrl, 'http://127.0.0.1:1')
    assert.equal(profile.password, legacy && index === 0 ? 'synthetic-was-password' : '')
    assert.equal(profile.bearerToken, legacy && index === 1 ? 'synthetic-was-token' : '')
  }
  if (!legacy) assert.doesNotMatch(JSON.stringify(settings), /synthetic-was-|allowEmptyPassword/)
}

export function marker(canvas) {
  const sample = canvas.ownerDocument.createElement('canvas')
  sample.width = sample.height = 96
  const context = sample.getContext('2d')
  context.drawImage(canvas, 0, 0, 96, 96)
  const rgba = context.getImageData(0, 0, 96, 96).data
  let count = 0, x = 0
  for (let i = 0; i < rgba.length; i += 4) {
    if (rgba[i] < 192 || rgba[i + 1] < 192 || rgba[i + 2] < 192 || rgba[i + 3] < 240) continue
    x += (i / 4) % 96
    count++
  }
  if (count < 32 || count > 1500) return 'invalid'
  return x / count < 42 ? 'left' : x / count > 54 ? 'right' : 'middle'
}

export function isolatedEnvironment(env, profile) {
  // Never forward runner credentials, server overrides or application data.
  const keep = /^(systemroot|windir|comspec|path|pathext|psmodulepath|temp|tmp|username|userprofile|homedrive|homepath|appdata|localappdata|programdata|programfiles.*|commonprogramfiles.*|public|processor_architecture|number_of_processors|os|computername)$/i
  return {
    ...Object.fromEntries(Object.entries(env).filter(([key]) => keep.test(key))),
    DICOM_VISION_USER_DATA_DIR: profile,
    HTTP_PROXY: 'http://127.0.0.1:1', HTTPS_PROXY: 'http://127.0.0.1:1', NO_PROXY: 'localhost,127.0.0.1'
  }
}

function checkListener(origin, pid, executable) {
  assert.match(origin, /^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/)
  // A healthy process already listening on the development port cannot pass.
  const script = [
    "$ErrorActionPreference = 'Stop'",
    '$sockets = @(Get-NetTCPConnection -State Listen -LocalPort $env:DV_PORT)',
    'if ($sockets.Count -ne 1 -or $sockets[0].LocalAddress -ne "127.0.0.1") { throw "Non-private listener" }',
    '$owner = Get-CimInstance Win32_Process -Filter "ProcessId = $($sockets[0].OwningProcess)"',
    'if ($owner.ExecutablePath -ne $env:DV_SERVER -or $owner.ParentProcessId -ne $env:DV_PID) { throw "Not the embedded server" }'
  ].join('\n')
  execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
    timeout: 30000, env: { ...process.env, DV_SERVER: executable, DV_PORT: new URL(origin).port, DV_PID: String(pid) }
  })
}

async function exercise([phase, executablePath, profile, folder]) {
  assert.equal(process.platform, 'win32')
  assert.equal(process.env.RUNNER_ENVIRONMENT, 'github-hosted')
  assert.ok(['baseline', 'upgrade', 'restart', 'rollback'].includes(phase))
  const { _electron: electron, expect: playwrightExpect } = await import('@playwright/test')
  const expect = playwrightExpect.configure({ timeout: 30000 })
  const baseline = phase === 'baseline'
  const version = baseline || phase === 'rollback' ? '3.6.0' : '3.6.1'
  const theme = baseline || phase === 'upgrade' ? 'clinical-light' : 'aurora'
  const server = join(dirname(executablePath), 'resources', 'server', 'DicomVisionServer.exe')
  async function saved() {
    const store = (await stat(join(profile, 'preferences'))).isFile() ? 'preferences-store' : 'preferences'
    return JSON.parse(await readFile(join(profile, store, 'ui-preferences.json'), 'utf8'))
  }
  const app = await electron.launch({
    executablePath, cwd: dirname(executablePath), timeout: 60000,
    env: isolatedEnvironment(process.env, profile),
    args: [
      '--disable-background-networking', '--disable-component-update', '--disable-sync',
      '--proxy-server=http://127.0.0.1:1', '--proxy-bypass-list=127.0.0.1;localhost',
      ...[1, 2, 3].map(index => join(folder, 'IM000' + index + '.dcm'))
    ]
  })
  let origin
  try {
    const page = await app.firstWindow({ timeout: 60000 })
    const errors = []
    page.on('pageerror', error => errors.push(error.name))
    const processInfo = await app.evaluate(({ app }) => ({
      packaged: app.isPackaged, version: app.getVersion(), arch: process.arch,
      profile: app.getPath('userData'), executable: process.execPath, pid: process.pid
    }))
    assert.equal(processInfo.packaged, true)
    assert.equal(processInfo.version, version)
    assert.equal(processInfo.arch, 'x64')
    assert.equal(resolve(processInfo.profile).toLowerCase(), resolve(profile).toLowerCase())
    assert.equal(resolve(processInfo.executable).toLowerCase(), resolve(executablePath).toLowerCase())
    await expect(page.locator('#app[data-v-app] .app-main-layout')).toBeVisible()
    assert.equal(fileURLToPath(page.url()).toLowerCase(),
      join(dirname(executablePath), 'resources/app.asar/out/renderer/index.html').toLowerCase())
    if (baseline) await page.locator('.app-initial-locale').getByRole('button', { name: /English/ }).click()
    await expect(page.locator('.app-initial-locale')).toHaveCount(0)
    await expect.poll(() => page.evaluate(async () => (await window.viewerApi.getBackendStatus()).ready),
      { timeout: 100000 }).toBe(true)
    const status = await page.evaluate(() => window.viewerApi.getBackendStatus())
    assert.ok(status.ready && !status.error && !status.starting)
    origin = status.origin
    checkListener(origin, processInfo.pid, server)
    const response = await fetch(origin + '/health', { redirect: 'error', signal: AbortSignal.timeout(5000) })
    assert.equal(response.status, 200)
    assert.equal((await response.json()).status, 'ok')

    const cards = page.locator('.series-list-card')
    await expect(cards).toHaveCount(1)
    await expect(cards).toContainText(/80x64\s*\|\s*3(?![0-9])/)
    const pixels = page.locator('canvas.viewer-numeric-slice:visible')
    await expect(pixels).toHaveCount(1)
    for (const [key, slice, side] of [['Home', '1', 'left'], ['End', '3', 'right'], ['Home', '1', 'left']]) {
      await page.keyboard.press(key)
      await expect(page.locator('.stack-slice-slider:visible')).toHaveValue(slice)
      await expect(page.locator('.viewer-corner-line:visible').filter({
        hasText: new RegExp('^Im:\\s*' + slice + '\\s*/\\s*3$')
      })).toBeVisible()
      await expect.poll(() => pixels.evaluate(marker)).toBe(side)
    }

    if (!baseline) {
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme)
      await expect(page.locator('.v-application')).toHaveClass(new RegExp('v-theme--' + theme))
      checkSettings(await page.evaluate(() => window.viewerApi.loadUiPreferences()), theme)
    }
    // Set a real preference in each version. The candidate change must
    // survive its own restart and the subsequent installation of 3.6.0.
    if (baseline || phase === 'upgrade') {
      await page.getByRole('button', { name: /Open Settings/i }).first().click()
      const next = baseline ? 'clinical-light' : 'aurora'
      const choice = page.locator('.settings-theme-option').filter({ hasText: baseline ? /Clinical Light/ : /Aurora Dark/ })
      await choice.click()
      await expect(choice).toHaveAttribute('aria-checked', 'true')
      await expect(page.locator('html')).toHaveAttribute('data-theme', next)
      await expect.poll(() => saved().then(value => value.themeId, () => undefined)).toBe(next)
      if (baseline) {
        const seed = seedLegacySettings(await saved())
        await page.evaluate(value => window.viewerApi.saveUiPreferences(value), seed)
      }
    }
    assert.deepEqual(errors, [])
    assert.equal((await page.evaluate(() => window.viewerApi.getBackendStatus())).origin, origin)
  } finally {
    await app.close()
  }
  checkSettings(await saved(), phase === 'upgrade' ? 'aurora' : theme, baseline)
  await expect.poll(async () => {
    try {
      await fetch(origin + '/health', { redirect: 'manual', signal: AbortSignal.timeout(1500) })
      return 'still serving'
    } catch (error) {
      return error.cause?.code
    }
  }).toBe('ECONNREFUSED')
  console.log(phase, 'passed')
}

if (process.argv[1] && resolve(process.argv[1]).toLowerCase() === fileURLToPath(import.meta.url).toLowerCase()) {
  await exercise(process.argv.slice(2))
}
