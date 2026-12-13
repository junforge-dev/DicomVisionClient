import { dirname, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { defineConfig, devices } from '@playwright/test'

const client = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const server = resolve(process.env.DICOM_VISION_E2E_SERVER_ROOT ?? resolve(client, '../DicomVisionServer'))
const apiPort = Number(process.env.DICOM_VISION_E2E_BACKEND_PORT ?? 18683)
const webPort = Number(process.env.DICOM_VISION_E2E_WEB_PORT ?? 14683)
const api = `http://127.0.0.1:${apiPort}`
const web = `http://127.0.0.1:${webPort}`
// Playwright cleans outputDir at startup. Isolate every invocation's evidence.
process.env.MEASURED_STACK_RUN ??= new Date().toISOString().replace(/:/g, '-')
const run = resolve(process.env.DICOM_VISION_E2E_QA_ROOT ??
  resolve(tmpdir(), 'dicomvision-qa', 'measured-stack'), process.env.MEASURED_STACK_RUN)
const dist = resolve(run, 'dist')
const vite = `"${process.execPath}" "${resolve(client, 'node_modules/vite/bin/vite.js')}"`

export default defineConfig({
  testDir: '.', testMatch: 'workspace-measured-stack.spec.ts', workers: 1, retries: 0, timeout: 120_000,
  outputDir: resolve(run, 'results'),
  reporter: [['list'], ['html', { outputFolder: resolve(run, 'report'), open: 'never' }]],
  projects: [{ name: 'measured-stack-chrome', use: {
    ...devices['Desktop Chrome'], channel: 'chrome', headless: false, baseURL: web,
    viewport: { width: 1600, height: 960 }, screenshot: 'only-on-failure', trace: 'retain-on-failure'
  } }],
  webServer: [
    {
      command: `"${resolve(server, '.venv/bin/python')}" -m uvicorn app.main:app --host 127.0.0.1 --port ${apiPort} --lifespan off`,
      cwd: server, env: { VTK_RENDER_PROCESS_ENABLED: 'false', LOG_LEVEL: 'WARNING' },
      url: `${api}/health`, reuseExistingServer: false, timeout: 120_000
    },
    {
      command: `${vite} build --config vite.web.config.ts --outDir "${dist}" && ${vite} preview --config vite.web.config.ts --outDir "${dist}" --host 127.0.0.1 --port ${webPort} --strictPort`,
      cwd: client,
      env: { VITE_BACKEND_ORIGIN: api, VITE_WEB_APP_MODE: 'demo-web', VITE_CLIENT_SLICE_RENDERING: '1' },
      url: web, reuseExistingServer: false, timeout: 120_000
    }
  ]
})
