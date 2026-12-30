import { expect, type Page, type Request } from '@playwright/test'
import { readFile, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { fixturePath } from './fixturePath'

export const originalSeriesFolder = fixturePath('e2e-four-d-series', '0')

// Re-register the same acquisition from another viewer in this isolated
// test workspace. Removing the first plane in display order shifts every index.
export async function replaceOriginalSeries(
  page: Page,
  uploadReq: Request,
  series: { seriesId: string, dataVersion: string, instanceCount: number }
) {
  expect(series.instanceCount).toBe(16)
  expect(series.dataVersion).toMatch(/^volume::[0-9a-f]{64}$/)
  const folder = originalSeriesFolder
  const files = (await readdir(folder)).filter(name => name.endsWith('.dcm')).sort().slice(0, -1)
  expect(files).toHaveLength(15)
  const form = new FormData()
  for (const file of files) {
    const data = new Uint8Array(await readFile(join(folder, file)))
    form.append('files', new File([data], file, { type: 'application/dicom' }))
    form.append('relativePaths', '0/' + file)
  }
  const workspace = uploadReq.headers()['x-dicomvision-workspace-id']
  expect(workspace).toBeTruthy()
  const next = await page.request.post(uploadReq.url(), {
    headers: { 'X-DicomVision-Workspace-Id': workspace, 'X-DicomVision-Registration': 'peer:1:0' }, multipart: form
  })
  expect(next.ok()).toBeTruthy()
  const fresh = (await next.json()).seriesList[0]
  expect(fresh.seriesId).toBe(series.seriesId)
  expect(fresh.instanceCount).toBe(15)
  expect(fresh.dataVersion).not.toBe(series.dataVersion)
}
