import { basename, dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

// Start the API and run desktop comparisons with the same server checkout.
export const clientRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const pairedServerDirectory = basename(clientRoot).replace('Client', 'Server')
export const serverRoot = resolve(
  process.env.DICOM_VISION_E2E_SERVER_ROOT ?? resolve(clientRoot, '..', pairedServerDirectory)
)
export const serverPython = resolve(
  serverRoot, process.platform === 'win32' ? '.venv/Scripts/python.exe' : '.venv/bin/python'
)
