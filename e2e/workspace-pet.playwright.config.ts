import { tmpdir } from 'node:os'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { defineConfig, devices } from '@playwright/test'

const client = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const server = resolve(process.env.DICOM_VISION_E2E_SERVER_ROOT ?? resolve(client, '../DicomVisionServer'))
const apiPort = 18573
const webPort = 14573
const api = `http://127.0.0.1:${apiPort}`
const web = `http://127.0.0.1:${webPort}`

export default defineConfig({
  testDir: '.',
  testMatch: 'workspace-pet-roundtrip.spec.ts',
  outputDir: resolve(tmpdir(), 'dicomvision-workspace-pet'),
  timeout: 90_000,
  workers: 1,
  reporter: 'list',
  projects: [{ name: 'pet-roundtrip-chrome', use: {
    ...devices['Desktop Chrome'], channel: 'chrome', headless: false, baseURL: web,
    viewport: { width: 1600, height: 960 }, screenshot: 'only-on-failure', trace: 'retain-on-failure'
  } }],
  webServer: [
    {
      command: `"${resolve(server, '.venv/bin/python')}" -m uvicorn app.main:app --host 127.0.0.1 --port ${apiPort} --lifespan off`,
      cwd: server,
      env: { VTK_RENDER_PROCESS_ENABLED: 'false', LOG_LEVEL: 'WARNING' },
      url: `${api}/health`, reuseExistingServer: false, timeout: 120_000
    },
    {
      command: `npm run dev:web -- --host 127.0.0.1 --port ${webPort} --strictPort`,
      cwd: client,
      env: { VITE_BACKEND_ORIGIN: api, VITE_WEB_APP_MODE: 'demo-web', VITE_CLIENT_SLICE_RENDERING: '1' },
      url: web, reuseExistingServer: false, timeout: 120_000
    }
  ]
})
