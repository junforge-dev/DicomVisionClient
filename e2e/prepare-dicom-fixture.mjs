import { mkdir, rm } from 'node:fs/promises'
import { basename, dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { execFileSync } from 'node:child_process'

const clientRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const pairedServerDirectory = basename(clientRoot).replace('Client', 'Server')
const serverRoot = resolve(
  process.env.DICOM_VISION_E2E_SERVER_ROOT ?? resolve(clientRoot, '..', pairedServerDirectory)
)
const fixtureRoot = process.env.DICOM_VISION_E2E_FIXTURE_ROOT ?? resolve(clientRoot, 'test-results')
const targetDirectory = resolve(fixtureRoot, 'e2e-dicom-series')

await rm(targetDirectory, { recursive: true, force: true })
await mkdir(dirname(targetDirectory), { recursive: true })
if (process.env.VITE_CLIENT_SLICE_RENDERING === '1') {
  execFileSync(resolve(serverRoot, '.venv/bin/python'), [resolve(clientRoot, 'e2e/prepare-numeric-fixture.py'), targetDirectory], { cwd: serverRoot, stdio: 'inherit' })
} else {
  execFileSync(resolve(serverRoot, '.venv/bin/python'), [resolve(clientRoot, 'e2e/prepare-numeric-fixture.py'), targetDirectory, '--qa-only'], { cwd: serverRoot, stdio: 'inherit' })
  execFileSync(resolve(serverRoot, '.venv/bin/python'), [resolve(serverRoot, 'scripts/create_demo.py'), targetDirectory], { cwd: serverRoot, stdio: 'inherit' })
  const mprTarget = resolve(fixtureRoot, 'e2e-mpr-series')
  await rm(mprTarget, { recursive: true, force: true })
  execFileSync(resolve(serverRoot, '.venv/bin/python'), [resolve(clientRoot, 'e2e/prepare-mpr-fixture.py'), mprTarget], { cwd: serverRoot, stdio: 'inherit' })
}
