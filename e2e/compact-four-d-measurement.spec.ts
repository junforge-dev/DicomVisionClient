import { execFileSync } from 'node:child_process'
import { resolve } from 'node:path'
import { expect, test, type Locator } from '@playwright/test'
import { clientRoot, serverPython, serverRoot } from './support/checkoutPaths'
import { confirmWebUpload } from './web-upload'

async function reachable(control: Locator) {
  // Centre keyboard destinations rather than stopping with a clipped focus outline.
  await control.evaluate(el => el.scrollIntoView({ block: 'center', inline: 'nearest' }))
  await expect(control).toBeInViewport({ ratio: 0.98 })
  await expect.poll(() => control.evaluate(el => {
    const { left, top, width, height } = el.getBoundingClientRect()
    return height >= 32 && el.contains(document.elementFromPoint(left + width / 2, top + height / 2))
  })).toBe(true)
}

test('short 4D dock keeps phase selection, measurements and reset reachable', async ({ page, isMobile }, info) => {
  test.skip(isMobile, 'Desktop dock only')
  const folder = info.outputPath('compact-phases')
  execFileSync(serverPython, [resolve(clientRoot, 'e2e/prepare-nodule-4d.py'), folder], { cwd: serverRoot })
  await page.setViewportSize({ width: 1280, height: 720 })
  await page.goto('/')
  await page.locator('.app-initial-locale').getByRole('button', { name: /简体中文/ }).click()
  await page.getByRole('button', { name: '上传 DICOM', exact: true }).click()
  const chooser = page.waitForEvent('filechooser')
  await page.getByRole('button', { name: /上传文件夹/ }).click()
  await (await chooser).setFiles(folder)
  await confirmWebUpload(page)
  await page.getByText('Respiratory nodule QA', { exact: true }).click({ button: 'right' })
  await page.getByText('呼吸相位播放', { exact: true }).click()

  const phase = page.getByRole('button', { name: /^选择 4D 第 1 帧:/ })
  await phase.click()
  await expect(phase).toHaveAttribute('aria-current', 'true')
  const stage = page.locator('.viewer-viewport[data-viewport-key="mpr-ax"]:visible')
  const image = stage.locator('canvas.viewer-numeric-slice:visible, img.viewer-image-buffer--active:visible').first()
  await expect(image).toBeVisible()
  const before = await phase.boundingBox()
  await page.getByTitle('测量 选项', { exact: true }).click()
  const tools = page.getByTestId('viewer-toolbar-dock-measure-options')
  await expect(tools).toBeVisible()
  const rectangle = tools.getByRole('radio', { name: '矩形', exact: true })
  await expect(rectangle).toBeInViewport({ ratio: 0.98 })
  expect(Math.abs((await phase.boundingBox())!.y - before!.y)).toBeLessThan(1)
  await rectangle.click()
  const box = (await image.boundingBox())!
  await page.mouse.move(box.x + box.width * .42, box.y + box.height * .43)
  await page.mouse.down()
  await page.mouse.move(box.x + box.width * .56, box.y + box.height * .55, { steps: 6 })
  await page.mouse.up()
  const metric = stage.locator('.font-mono:visible').filter({ hasText: /^(Mean|平均|Area|面积)/ }).first()
  await expect(metric).toBeVisible()

  const reset = page.getByTestId('viewer-toolbar-dock-measure-reset-measurements')
  for (const [width, height] of [[1024, 600], [1366, 768], [1440, 900], [1280, 720]]) {
    await page.setViewportSize({ width, height })
    await reachable(phase)
    await reachable(tools.getByRole('radio').last())
    await reachable(reset)
    await reachable(rectangle)
    await expect(metric).toBeVisible()
    await expect.poll(() => metric.evaluate(line => {
      const label = line.parentElement!
      const overlay = label.parentElement!
      const shape = overlay.querySelector('svg g rect[vector-effect]')
      if (!shape) return false
      const f = overlay.getBoundingClientRect()
      const a = label.getBoundingClientRect()
      const b = shape.getBoundingClientRect()
      return a.width > 0 && b.width > 0 && a.height > 0 && b.height > 0 &&
        a.left >= f.left && a.right <= f.right && a.top >= f.top && a.bottom <= f.bottom &&
        label.scrollWidth <= label.clientWidth + 1 &&
        (a.right <= b.left || a.left >= b.right || a.bottom <= b.top || a.top >= b.bottom)
    }), { message: `ROI and its statistics must remain visible at ${width}×${height}` }).toBe(true)
  }
  await reset.click()
  await expect(metric).toBeHidden()
  await expect(phase).toHaveAttribute('aria-current', 'true')
})
