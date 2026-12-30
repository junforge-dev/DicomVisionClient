// Called only from scripts/verify_windows_desktop.py on a disposable Windows VM.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { open, readFile, stat } from 'node:fs/promises'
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

// Restrict CI output to known milestones. Backend and IPC messages can contain
// paths, command lines, private profile contents and individual DICOM tags.
const milestones = [
  ['initialized', /application initialized env=/i],
  ['lifespan', /Waiting for application startup/i],
  ['vtk', /vtk(?:Win32|OpenGL|Render|Generic|Error|[ :])|OpenGL (?:version|support|context)|wglCreateContext/i],
  ['renderer', /3D transport configuration/i],
  ['started', /Application startup complete/i],
  ['listening', /Uvicorn running on/i],
  ['import', /(?:ModuleNotFoundError|ImportError|DLL load failed)/],
  ['traceback', /Traceback \(most recent call last\)/],
  ['socket', /WinError 100(?:13|48|49|61)|address already in use/i]
]

export function classifyStartup(status, log) {
  const message = status.error || ''
  const exit = message.match(/^Backend exited before becoming ready\. Exit code:\s*(-?\d{1,10})$/)
  const result = status.ready && !status.error && !status.starting ? 'ready'
    : exit ? 'exited'
    : message.startsWith('Timed out waiting for backend') ? 'service-timeout'
    : message.includes('executable was not found') ? 'missing'
    : message ? 'startup-error' : 'probe-timeout'
  return {
    result, starting: status.starting === true, ready: status.ready === true,
    exit: exit ? '0x' + (Number(exit[1]) >>> 0).toString(16).padStart(8, '0') : null,
    logged: log.length > 0, log: milestones.filter(([, pattern]) => pattern.test(log)).map(([key]) => key)
  }
}

export function canIsolateLegacyRenderer(phase, summary) {
  if (!['baseline', 'rollback'].includes(phase) || !['exited', 'service-timeout', 'probe-timeout'].includes(summary.result)) return false
  if (summary.health === 'ok' || summary.log.some(key => ['renderer', 'started', 'listening', 'import', 'socket'].includes(key))) return false
  return summary.log.includes('lifespan') || summary.log.includes('vtk') || summary.exit === '0xc0000005'
}

class StartupFailure extends Error {
  constructor(summary) {
    super('Installed backend did not become ready: ' + summary.result)
    this.summary = summary
  }
}

async function backendLog(path, offset) {
  const file = await open(path, 'r').catch(() => null)
  if (!file) return ''
  try {
    const bytes = Buffer.alloc(128 * 1024)
    const { bytesRead } = await file.read(bytes, 0, bytes.length, offset)
    return bytes.toString('utf8', 0, bytesRead)
  } finally {
    await file.close()
  }
}

export async function waitForStartup(readStatus, limit = 100000) {
  const started = Date.now()
  const origins = new Set()
  while (true) {
    const status = await readStatus()
    origins.add(status.origin)
    const ms = Date.now() - started
    if (status.ready || (status.error && !status.starting) || ms >= limit)
      return { status, ms, origins: origins.size }
    await new Promise(resolve => setTimeout(resolve, 300))
  }
}

async function directHealth(origin) {
  if (!/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(origin)) return 'unavailable'
  try {
    const reply = await fetch(origin + '/health', { redirect: 'error', signal: AbortSignal.timeout(5000) })
    return reply.status === 200 && (await reply.json()).status === 'ok' ? 'ok' : 'bad-response'
  } catch (error) {
    return error.cause?.code === 'ECONNREFUSED' ? 'refused' : 'unreachable'
  }
}

async function startup(page, phase, isolated, path, offset) {
  const { status, ms, origins } = await waitForStartup(() => page.evaluate(() => window.viewerApi.getBackendStatus()))
  const summary = classifyStartup(status, await backendLog(path, offset))
  summary.health = await directHealth(status.origin)
  console.error('Reader startup', JSON.stringify({ phase, isolated, ms, origins, ...summary }))
  if (summary.result !== 'ready') throw new StartupFailure(summary)
  assert.equal(summary.health, 'ok')
  return status.origin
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

async function exercise([phase, executablePath, profile, folder], isolated = false) {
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
  const log = join(profile, 'logs', 'backend.log')
  const offset = await stat(log).then(file => file.size, () => 0)
  const env = isolatedEnvironment(process.env, profile)
  if (isolated) {
    assert.equal(version, '3.6.0')
    env.VTK_RENDER_PROCESS_ENABLED = 'true'
  }
  const app = await electron.launch({
    executablePath, cwd: dirname(executablePath), timeout: 60000,
    env,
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
    if (baseline && !isolated) await page.locator('.app-initial-locale').getByRole('button', { name: /English/ }).click()
    await expect(page.locator('.app-initial-locale')).toHaveCount(0)
    origin = await startup(page, phase, isolated, log, offset)
    checkListener(origin, processInfo.pid, server)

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
  console.log(isolated ? 'isolated' : 'default', phase, 'passed')
}

if (process.argv[1] && resolve(process.argv[1]).toLowerCase() === fileURLToPath(import.meta.url).toLowerCase()) {
  const args = process.argv.slice(2)
  try {
    await exercise(args)
  } catch (error) {
    if (!(error instanceof StartupFailure) || !canIsolateLegacyRenderer(args[0], error.summary)) throw error
    // 3.6.0 runs its VTK check before HTTP startup. An isolated comparison
    // still has to pass every reader assertion. Never retry the candidate.
    console.error('::warning::3.6.0 default startup failed. Retrying with its separate VTK worker.')
    await exercise(args, true)
  }
}
