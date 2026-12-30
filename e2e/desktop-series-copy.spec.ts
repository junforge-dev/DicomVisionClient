import { expect, test, type Page } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { originalSeriesFolder, replaceOriginalSeries } from './support/replaceOriginalSeries'
import { confirmWebUpload } from './web-upload'

const upload = '**/api/v1/dicom/upload'
const copy = '**/api/v1/dicom/deidentify/jobs'

async function openMenu(page: Page) {
  await page.goto('/')
  await page.locator('.app-initial-locale').getByRole('button', { name: /简体中文/ }).click()
  await page.getByRole('button', { name: '上传 DICOM', exact: true }).click()
  const chooser = page.waitForEvent('filechooser')
  await page.getByRole('button', { name: /上传文件夹/ }).click()
  await (await chooser).setFiles(originalSeriesFolder)
  const [reply] = await Promise.all([page.waitForResponse(upload), confirmWebUpload(page)])
  const data = await reply.json()
  const series = data.seriesList[0]
  expect(series.instanceCount).toBe(16)
  expect(series.dataVersion).toMatch(/^volume::[0-9a-f]{64}$/)
  await page.getByText('4D E2E 0%', { exact: true }).first().click({ button: 'right' })
  const action = page.getByTestId('series-context-deidentify')
  await expect(action).toBeEnabled()
  return { action, series, uploadReq: reply.request() }
}

test.describe('series metadata copy source', () => {
  test('keeps the selected source through the downloaded file', async ({ page, isMobile }, info) => {
    test.skip(isMobile)
    const { action, series } = await openMenu(page)
    const [job, binary, download] = await Promise.all([
      page.waitForResponse(copy),
      page.waitForResponse('**/api/v1/dicom/deidentify/jobs/*/artifact'),
      page.waitForEvent('download'),
      action.click()
    ])
    const result = await job.json()
    expect(job.request().postDataJSON()).toMatchObject({ seriesId: series.seriesId, expectedDataVersion: series.dataVersion })
    expect(result.dataVersion).toBe(series.dataVersion)
    expect(binary.url()).toContain('/' + result.jobId + '/artifact')
    expect(binary.headers()['x-dicomvision-data-version']).toBe(series.dataVersion)
    await download.saveAs(info.outputPath('selected.zip'))
    expect(await download.failure()).toBeNull()
    const data = await binary.body()
    expect(data.length).toBeGreaterThan(0)
    expect(data.equals(await readFile(info.outputPath('selected.zip')))).toBe(true)
  })

  test('refuses a stale open menu after a second viewer updates this series', async ({ page, isMobile }) => {
    test.skip(isMobile)
    const downloads: string[] = []
    page.on('download', file => downloads.push(file.suggestedFilename()))
    const { action, series, uploadReq } = await openMenu(page)
    await replaceOriginalSeries(page, uploadReq, series)
    const [reply] = await Promise.all([page.waitForResponse(copy), action.click()])
    expect(reply.request().postDataJSON().expectedDataVersion).toBe(series.dataVersion)
    expect(reply.status()).toBe(409)
    await expect(page.getByText(/请重新加载序列并核对/).first()).toBeVisible()
    expect(downloads).toHaveLength(0)
  })
})
