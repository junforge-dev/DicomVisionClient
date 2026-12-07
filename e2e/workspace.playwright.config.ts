import { tmpdir } from 'node:os'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { defineConfig } from '@playwright/test'
import shared from '../playwright.config'

const client = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const server = resolve(process.env.DICOM_VISION_E2E_SERVER_ROOT ?? resolve(client, '../DicomVisionServer'))
const apiPort = Number(process.env.DICOM_VISION_E2E_BACKEND_PORT ?? 18483)
const webPort = Number(process.env.DICOM_VISION_E2E_WEB_PORT ?? 14483)
const api = `http://127.0.0.1:${apiPort}`
const web = `http://127.0.0.1:${webPort}`
const webDist = process.env.DICOM_VISION_E2E_WEB_DIST

export default defineConfig({
  testDir: '.',
  testMatch: 'workspace-document.spec.ts',
  outputDir: resolve(tmpdir(), `dicomvision-workspace-${webPort}`),
  reporter: 'list',
  workers: 1,
  use: { ...shared.use, baseURL: web },
  projects: shared.projects?.filter(project => project.name === 'web-chrome'),
  webServer: [
    {
      command: `"${resolve(server, '.venv/bin/python')}" -m uvicorn app.main:app --host 127.0.0.1 --port ${apiPort} --lifespan off`,
      cwd: server,
      env: { VTK_RENDER_PROCESS_ENABLED: 'false', LOG_LEVEL: 'WARNING' },
      url: `${api}/health`,
      reuseExistingServer: false,
      timeout: 120_000
    },
    {
      command: webDist
        ? `npm exec -- vite preview --config vite.web.config.ts --outDir "${resolve(webDist)}" --host 127.0.0.1 --port ${webPort} --strictPort`
        : process.env.DICOM_VISION_E2E_NO_HMR === '1'
          ? `node --input-type=module -e "import {createServer} from 'vite'; const s=await createServer({configFile:'vite.web.config.ts',server:{host:'127.0.0.1',port:${webPort},strictPort:true,hmr:false,watch:null}});await s.listen()"`
          : `npm run dev:web -- --host 127.0.0.1 --port ${webPort} --strictPort`,
      cwd: client,
      env: { VITE_BACKEND_ORIGIN: api, VITE_WEB_APP_MODE: 'demo-web' },
      url: web,
      reuseExistingServer: false,
      timeout: 120_000
    }
  ]
})
