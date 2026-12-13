import { tmpdir } from 'node:os'
import { resolve } from 'node:path'

export function fixturePath(...parts: string[]): string {
  const run = process.env.DICOM_VISION_E2E_RUN_ID
  if (!run || !/^[a-zA-Z0-9_-]+$/.test(run)) throw new Error('Missing or invalid Playwright run identity')
  return resolve(tmpdir(), `dicomvision-e2e-${run}`, 'test-results', ...parts)
}
