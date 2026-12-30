import { execFileSync } from 'node:child_process'
import { resolve } from 'node:path'
import { expect, test, type Download, type Page, type Route, type TestInfo } from '@playwright/test'
import { mobileExportMenu, setup, signal } from './png-stack-fixture'

const numeric = process.env.VITE_CLIENT_SLICE_RENDERING === '1'
const backend = resolve(process.env.DICOM_VISION_E2E_SERVER_ROOT ?? '../DicomVisionServer')
const endpoint = '**/view/export'

async function exportDicom(page: Page, mobile: boolean) {
  if (mobile) {
    await mobileExportMenu(page)
    const capture = page.getByTestId('mobile-export-format').filter({hasText:'DICOM SC'})
    await expect(capture).toContainText(/患者信息|patient data/)
    await capture.getByText('DICOM SC', { exact: true }).click()
  } else {
    await page.getByTitle('导出 选项', { exact: true }).click()
    await page.getByRole('menuitem', { name: /^DICOM SC/ }).click({ position: { x: 18, y: 18 } })
  }
}

async function savedPolarity(download: Download, info: TestInfo, name: string) {
  const path = info.outputPath(name + '.dcm')
  await download.saveAs(path)
  return Number(execFileSync(resolve(backend, '.venv/bin/python'), ['-B', '-c', `
import sys, numpy as np, pydicom
from pydicom.uid import SecondaryCaptureImageStorage
ds=pydicom.dcmread(sys.argv[1])
assert ds.SOPClassUID==SecondaryCaptureImageStorage
a=ds.pixel_array[:,:,0].astype(float)
y,x=np.array(a.shape)//2
offset=max(4, int(min(x,y)/8))
left,right=(np.median(a[y-3:y+4,i-2:i+3]) for i in (x-offset,x+offset))
assert abs(right-left)>15, (left,right)
print(int(np.sign(right-left)))
`, path], { encoding: 'utf8' }))
}

test('current DICOM export honors the presented layer even if the network stalls during navigation', async ({page, isMobile}, info) => {
  await setup(page, isMobile, info, { defaultName: true })
  const downloads: Download[] = []
  page.on('download', file => downloads.push(file))
  const held: Route[] = []
  await page.route(endpoint, route => { held.push(route) }, { times: 1 })
  await exportDicom(page, isMobile)
  await expect.poll(() => held.length).toBe(1)
  const request = held[0].request()
  const payload = request.postDataJSON()
  expect(payload.exportFormat).toBe('dicom')
  const end = isMobile ? page.getByTestId('mobile-slice-range') : page.locator('.stack-slice-slider:visible')
  await end.press('End')
  await expect.poll(() => signal(page)).toMatchObject({ polarity: -1 })
  await expect(page.getByText(/^Im:\s*24\s*\/\s*24$/).first()).toBeVisible()
  const response = page.waitForResponse(r => r.request() === request)
  await held[0].continue()
  if (numeric) {
    expect((await response).status()).toBe(200)
    expect(payload.clientSnapshot.sliceIndex).toBe(1)
    expect(payload.expectedFrameId).toBeUndefined()
    await expect.poll(() => downloads.length).toBe(1)
    expect(await savedPolarity(downloads[0], info, 'snapshot')).toBe(1)
  } else {
    expect((await response).status()).toBe(409)
    expect(payload.expectedFrameId).toBeTruthy()
    expect(payload.clientSnapshot).toBeUndefined()
    await expect(page.getByText(/导出期间图像已切换|Displayed frame changed/i).first()).toBeVisible()
    expect(downloads).toHaveLength(0)
  }

  const good = page.waitForResponse(r => r.url().endsWith('/view/export'))
  const downloaded = page.waitForEvent('download')
  await exportDicom(page, isMobile)
  const live = await good
  expect(live.status()).toBe(200)
  if (!numeric) {
    const expected = live.request().postDataJSON().expectedFrameId
    expect(expected).toBeTruthy()
    expect(expected).not.toBe(payload.expectedFrameId)
    expect(live.headers()['x-dicomvision-export-frame-id']).toBe(expected)
  }
  expect(await savedPolarity(await downloaded, info, 'latest')).toBe(-1)
})

test('a proxy hiding the live DICOM acknowledgement prevents saving an unverified file', async ({page, isMobile}, info) => {
  test.skip(numeric, 'An immutable numeric snapshot has its own consistency checks')
  await setup(page, isMobile, info, { defaultName: true })
  const downloads: Download[] = []
  page.on('download', file => downloads.push(file))
  await page.route(endpoint, async route => {
    const response = await route.fetch()
    expect(response.status()).toBe(200)
    const headers = response.headers()
    delete headers['x-dicomvision-export-frame-id']
    await route.fulfill({ response, headers })
  })
  await exportDicom(page, isMobile)
  await expect(page.getByText(/服务端未确认当前帧|server did not confirm the displayed frame/i).first()).toBeVisible()
  expect(downloads).toHaveLength(0)
})

test('a failed DICOM export keeps sensitive backend details and request data out of notices and the console', async ({ page, isMobile }, info) => {
  await setup(page, isMobile, info, { defaultName: true })
  const downloads: Download[] = []
  page.on('download', file => downloads.push(file))
  const marker = 'SYNTHETIC-EXPORT-DETAIL'
  await page.route(endpoint, route => route.fulfill({ status: 400, json: { detail: marker } }))
  const diagnostic = page.waitForEvent('console', event =>
    event.type() === 'error' && event.text().startsWith('Failed to export current view.')
  )
  await exportDicom(page, isMobile)
  const entry = await diagnostic
  await expect(page.getByText(/导出失败|Export failed/i).first()).toBeVisible()
  expect.soft(entry.args()).toHaveLength(1)
  expect.soft(entry.text()).toBe('Failed to export current view. (HTTP 400)')
  await expect(page.getByText(marker)).toHaveCount(0)
  expect(downloads).toHaveLength(0)
})
