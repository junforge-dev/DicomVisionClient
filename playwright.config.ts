import { randomUUID } from 'node:crypto'
import { numericSliceMode } from './renderer-release'
import { fixturePath } from './e2e/support/fixturePath'
import { fileURLToPath } from 'node:url'
import { basename, dirname, resolve } from 'node:path'
import { defineConfig, devices } from '@playwright/test'

const clientRoot = dirname(fileURLToPath(import.meta.url))
const pairedServerDirectory = basename(clientRoot).replace('Client', 'Server')
const serverRoot = resolve(
  process.env.DICOM_VISION_E2E_SERVER_ROOT ?? resolve(clientRoot, '..', pairedServerDirectory)
)
process.env.VITE_CLIENT_SLICE_RENDERING = numericSliceMode
const runId = process.env.DICOM_VISION_E2E_RUN_ID ??= randomUUID()
const sampleDicomPath = fixturePath('e2e-dicom-series')
const prepareDicomFixtureScript = resolve(clientRoot, 'e2e/prepare-dicom-fixture.mjs')
const e2eBackendPort = Number(process.env.DICOM_VISION_E2E_BACKEND_PORT ?? 18080)
const e2eWebPort = Number(process.env.DICOM_VISION_E2E_WEB_PORT ?? 14173)
const e2eBackendOrigin = `http://127.0.0.1:${e2eBackendPort}`
const e2eWebOrigin = `http://127.0.0.1:${e2eWebPort}`
const radiomicsToken = process.env.DICOMVISION_E2E_RADIOMICS_TOKEN

export default defineConfig({
  testDir: './e2e',
  outputDir: resolve(clientRoot, 'test-results', runId),
  globalTeardown: './e2e/cleanup-fixtures.ts',
  fullyParallel: false,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  workers: 1,
  reporter: [['list'], ['html', { open: 'never' }]],
  use: {
    baseURL: e2eWebOrigin,
    channel: 'chrome',
    screenshot: 'only-on-failure',
    trace: 'retain-on-failure',
    video: 'off'
  },
  projects: [
    {
      name: 'web-chrome',
      use: { ...devices['Desktop Chrome'] }
    },
    {
      name: 'mobile-chrome',
      use: { ...devices['Pixel 7'] }
    }
  ],
  webServer: [
    {
      command: `"${process.execPath}" "${prepareDicomFixtureScript}" && "${resolve(serverRoot, '.venv/bin/python')}" -m uvicorn app.main:app --host 127.0.0.1 --port ${e2eBackendPort} --lifespan ${radiomicsToken ? 'on' : 'off'}`,
      cwd: serverRoot,
      env: {
        ...process.env,
        LOG_LEVEL: 'WARNING',
        ...(radiomicsToken ? { APP_PORT: String(e2eBackendPort), LOCAL_AI_CAPABILITY: radiomicsToken,
          LOCAL_AI_ALLOWED_ORIGINS: JSON.stringify([e2eWebOrigin]) } : {}),
        VTK_RENDER_PROCESS_ENABLED: 'false',
        DICOM_VISION_E2E_FIXTURE_ROOT: fixturePath(),
        WEB_SAMPLE_DICOM_PATH: sampleDicomPath
      },
      url: `${e2eBackendOrigin}/health`,
      reuseExistingServer: false,
      timeout: 120_000
    },
    {
      command: `npm run dev:web -- --host 127.0.0.1 --port ${e2eWebPort} --strictPort`,
      cwd: clientRoot,
      env: {
        ...process.env,
        VITE_BACKEND_ORIGIN: e2eBackendOrigin,
        DICOM_VISION_E2E_FIXTURE_ROOT: fixturePath(),
        VITE_MOBILE_SAMPLE_MODE: 'server-sample',
        VITE_WEB_APP_MODE: 'demo-web',
        VITE_WEB_USE_SERVER_SAMPLE: 'true'
      },
      url: e2eWebOrigin,
      reuseExistingServer: false,
      timeout: 120_000
    }
  ]
})
