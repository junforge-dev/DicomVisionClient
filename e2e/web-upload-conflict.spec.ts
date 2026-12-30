import { readFile, writeFile } from 'node:fs/promises'
import { expect, test, type Page } from '@playwright/test'
import { fixturePath } from './support/fixturePath'

test('a conflicting upload leaves the measured image open and offers a separate empty tab', async ({ page, isMobile }, info) => {
  const files = ['IM0001.dcm', 'IM0002.dcm'].map(name => fixturePath('e2e-water-series', name))
  const changed = info.outputPath('IM0002.dcm')
  const bytes = await readFile(files[1])
  // The synthetic water series ends in uncompressed 128 × 144 × 16-bit PixelData.
  await writeFile(changed, bytes.fill(0, bytes.length - 128 * 144 * 2))
  const path = isMobile ? '/m' : '/'
  const reviews = page.getByTestId('web-upload-review')
  const image = 'canvas.viewer-numeric-slice:visible, img.viewer-image-buffer--active:visible'
  const requests: string[] = []
  page.context().on('request', request => {
    if (request.method() === 'POST' && request.url().endsWith('/dicom/upload')) {
      requests.push(request.headers()['x-dicomvision-workspace-id'])
    }
  })
  async function upload(target: Page, selected: string[], first = false, keyboard = false) {
    if (isMobile) {
      if (!first && !await target.getByTestId('mobile-series-load-files').isVisible()) {
        await target.getByTestId('mobile-title-series-button').tap()
      }
    } else {
      await target.getByRole('button', { name: '上传 DICOM', exact: true }).click()
    }
    const chooser = target.waitForEvent('filechooser')
    if (isMobile) {
      const opener = target.getByTestId(first ? 'mobile-load-files' : 'mobile-series-load-files')
      if (keyboard) await opener.press('Enter')
      else await opener.tap()
    } else await target.getByRole('button', { name: /^上传文件 / }).click()
    await (await chooser).setFiles(selected)
    await expect(target.getByTestId('web-upload-review')).toBeVisible()
    if (first) await expect(target.getByTestId('web-upload-retain')).toHaveCount(0)
    const response = target.waitForResponse('**/api/v1/dicom/upload')
    const confirm = target.getByTestId('web-upload-confirm')
    if (keyboard) await confirm.press('Enter')
    else await confirm.click()
    return response
  }
  if (isMobile) await page.setViewportSize({ width: 320, height: 568 })
  await page.goto(path + '?test=old#old')
  if (!isMobile) await page.locator('.app-initial-locale').getByRole('button', { name: /简体中文/ }).click()
  await page.evaluate(() => sessionStorage.setItem('test-original-tab', 'original'))
  const first = await upload(page, files, true)
  expect(first.status()).toBe(200)
  await expect(reviews).toBeHidden()
  if (isMobile) await expect(page.locator(image).first()).toBeVisible()
  else await expect(page.locator('.series-list-card')).toHaveCount(1)
  const conflict = await upload(page, [changed])
  expect(conflict.status()).toBe(200)
  expect((await conflict.json()).seriesList.map((s: { instanceCount: number }) => s.instanceCount).sort()).toEqual([1, 2])
  await expect(reviews).toBeHidden()
  const slider = isMobile ? page.getByTestId('mobile-slice-range') : page.locator('.stack-slice-slider')
  if (isMobile) {
    const row = page.locator('.mobile-shell__series-row').filter({ hasText: 'CT / 2' })
    const selector = row.getByTestId('mobile-series-selector')
    await expect(selector).toBeVisible()
    if (await selector.getAttribute('aria-expanded') !== 'true') await selector.tap()
    await row.getByTestId('mobile-open-stack').tap()
    await expect(page.locator('.mobile-shell__sheet')).toBeHidden()
    await expect(slider).toHaveAttribute('max', '2')
    await page.getByTestId('mobile-tool-measure').tap()
    await page.getByTestId('mobile-tool-measure-line').tap()
  } else {
    await page.locator('.series-list-card').getByText(/\|\s*2$/).dblclick()
    await expect(slider).toHaveAttribute('max', '2')
    await page.getByTitle('测量 选项', { exact: true }).click()
    await page.getByRole('radio', { name: '线段', exact: true }).click()
  }
  const frame = page.locator(image).first()
  await expect(frame).toBeVisible()
  const slice = await slider.inputValue()
  const bounds = (await frame.boundingBox())!
  const y = bounds.y + bounds.height / 2
  const measurement = page.locator('.font-mono.whitespace-nowrap:visible').filter({ hasText: /^\s*\d+(?:\.\d+)? mm\s*$/ })
  await expect(measurement).toHaveCount(0)
  await page.mouse.move(bounds.x + bounds.width * .4, y)
  await page.mouse.down()
  await page.mouse.move(bounds.x + bounds.width * .6, y, { steps: 8 })
  await page.mouse.up()
  await expect(measurement).toBeVisible()
  const value = await measurement.innerText()
  await page.screenshot({ path: info.outputPath('measured.png') })
  const blocked = await upload(page, files.slice(0, 1), false, true)
  expect(blocked.status()).toBe(409)
  expect(await blocked.json()).toMatchObject({ detail: { code: 'upload-source-conflict' } })
  await expect(reviews).toContainText(/影像来源冲突|Conflicting image sources/)
  await expect(reviews).not.toContainText('IM000')
  await expect(page.getByTestId('web-upload-confirm')).toHaveCount(0)
  await expect(page.getByTestId('web-upload-cancel')).toBeFocused()
  const open = page.getByTestId('web-upload-open-tab')
  await expect(open).toBeInViewport({ ratio: 0.99 })
  if (isMobile) {
    await page.screenshot({ path: info.outputPath('conflict-portrait.png') })
    await page.setViewportSize({ width: 568, height: 320 })
    await expect(open).toBeInViewport({ ratio: 0.99 })
  }
  await page.screenshot({ path: info.outputPath('conflict.png') })
  expect(requests[0]).toBeTruthy()
  expect(requests).toEqual(Array(3).fill(requests[0]))
  const next = page.context().waitForEvent('page')
  if (isMobile) await open.tap()
  else await open.click()
  const fresh = await next
  try {
    await expect(fresh).toHaveURL(new URL(path, page.url()).href)
    await expect(isMobile ? fresh.getByTestId('mobile-load-files') : fresh.getByRole('button', { name: '上传 DICOM', exact: true })).toBeVisible()
    expect(await fresh.evaluate(() => [
      window.opener === null, document.referrer, sessionStorage.getItem('test-original-tab')
    ])).toEqual([true, '', null])
    await expect(fresh.locator(image)).toHaveCount(0)
    expect(requests).toHaveLength(3)
    const retried = await upload(fresh, files, true)
    expect(retried.status()).toBe(200)
    expect((await retried.json()).seriesList).toMatchObject([{ instanceCount: 2 }])
    expect(requests).toHaveLength(4)
    expect(requests[3]).toBeTruthy()
    expect(requests[3]).not.toBe(requests[0])
  } finally {
    await fresh.close()
  }
  await page.keyboard.press('Escape')
  await expect(reviews).toBeHidden()
  if (isMobile) await expect(page.getByTestId('mobile-series-load-files')).toBeFocused()
  if (isMobile && await page.locator('.mobile-shell__sheet-close').isVisible()) {
    await page.locator('.mobile-shell__sheet-close').tap()
  }
  await expect(frame).toBeVisible()
  await expect(slider).toHaveAttribute('max', '2')
  await expect(slider).toHaveValue(slice)
  await expect(measurement).toBeVisible()
  await expect(measurement).toHaveText(value)
  expect(await page.evaluate(() => sessionStorage.getItem('dicomVision.workspaceId'))).toBe(requests[0])
  await page.screenshot({ path: info.outputPath('preserved.png') })
})
