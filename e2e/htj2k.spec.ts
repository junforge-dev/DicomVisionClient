import { confirmWebUpload } from './web-upload'
import { execFileSync } from 'node:child_process'
import { basename, resolve } from 'node:path'
import { expect, test } from '@playwright/test'
import { fixturePath } from './support/fixturePath'

const server = process.env.DICOM_VISION_E2E_SERVER_ROOT
  ?? resolve(process.cwd(), '..', basename(process.cwd()).replace('Client', 'Server'))
const python = resolve(server, process.platform === 'win32' ? '.venv/Scripts/python.exe' : '.venv/bin/python')

for (const suffix of [201, 202, 203]) {
  test(`HTJ2K .${suffix} imports, scrolls and displays the expected CT slices`, async ({ page, isMobile }, testInfo) => {
    const numeric = process.env.VITE_CLIENT_SLICE_RENDERING === '1'
    const folder = fixturePath(`htj2k-${testInfo.project.name}-${suffix}`)
    const references = JSON.parse(execFileSync(python, [
      resolve('e2e/prepare-htj2k.py'), folder, `1.2.840.10008.1.2.4.${suffix}`
    ], { cwd: server, encoding: 'utf8' })) as { sop: string; sha256: string }[]
    const errors: string[] = []
    page.on('pageerror', error => errors.push(error.message))
    page.on('console', msg => {
      if (msg.type() === 'error' || (msg.type() === 'warning' && msg.text().includes('[Vue warn]'))) errors.push(msg.text())
    })
    await page.goto(isMobile ? '/m' : '/')
    await expect(page).toHaveTitle(/DICOM\s*Vision/i)
    if (!isMobile) {
      await page.locator('.app-initial-locale').getByRole('button', { name: /简体中文/ }).click()
      await page.getByRole('button', { name: '上传 DICOM', exact: true }).click()
    }
    const chooser = page.waitForEvent('filechooser')
    if (isMobile) await page.getByTestId('mobile-load-local').click()
    else await page.getByRole('button', { name: /上传文件夹/ }).click()
    await (await chooser).setFiles(folder)
    await confirmWebUpload(page)
    if (isMobile) {
      await expect(page.getByTestId('mobile-title-series-button')).toBeVisible()
    } else {
      await page.getByText('HTJ2K test CT', { exact: true }).first().dblclick()
    }

    const surface = page.locator(numeric ? 'canvas.viewer-numeric-slice:visible' : 'img.viewer-image-buffer--active:visible').first()
    await expect(surface).toBeVisible()
    if (isMobile) {
      const close = page.locator('.mobile-shell__sheet-close')
      if (await close.isVisible()) await close.tap()
      await expect(close).toBeHidden()
    }
    const read = () => surface.evaluate(async (el: HTMLCanvasElement | HTMLImageElement) => {
      const canvas = el instanceof HTMLCanvasElement ? el : document.createElement('canvas')
      if (el instanceof HTMLImageElement) {
        if (!el.complete || !el.naturalWidth) return null
        canvas.width = el.naturalWidth
        canvas.height = el.naturalHeight
        canvas.getContext('2d')!.drawImage(el, 0, 0)
      }
      const context = canvas.getContext('2d')!
      // Sample inside the square image. Wide and tall viewports both have black margins.
      const half = Math.min(canvas.width, canvas.height) * 0.32
      const gray = (offset: number) => context.getImageData(canvas.width / 2, canvas.height / 2 + offset, 1, 1).data[0]
      const gradient = gray(-half) < 80 && gray(0) > 105 && gray(0) < 150 && gray(half) > 175
      if (el instanceof HTMLImageElement) return { gradient }
      const { getSliceViewport } = await import('/src/rendering/slice/runtime.ts')
      const frame = getSliceViewport(el.dataset.viewId!)?.frame
      if (!frame) return null
      const { values, descriptor } = frame.layers[0]
      const data = new Uint8Array(values.buffer, values.byteOffset, values.byteLength)
      const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', data))
      return {
        sop: frame.header.metadata.sourceSopInstanceUid,
        unit: descriptor.unit,
        length: data.byteLength,
        sha256: Array.from(hash, x => x.toString(16).padStart(2, '0')).join(''),
        gradient
      }
    })
    for (const [key, index] of [['Home', 0], ['End', 2], ['ArrowLeft', 1]] as const) {
      if (isMobile) await page.getByTestId('mobile-slice-range').press(key)
      else await page.keyboard.press(key)
      await expect(page.getByText(new RegExp(`^Im:\\s*${index + 1}\\s*/\\s*3$`)).first()).toBeVisible()
      const expected = numeric ? { ...references[index], unit: 'HU', length: 64 * 64 * 4 } : {}
      await expect.poll(read).toMatchObject({ ...expected, gradient: true })
    }
    await page.screenshot({ path: testInfo.outputPath('htj2k.png'), animations: 'disabled', scale: 'css' })
    if (suffix === 203 && !isMobile) {
      await page.getByText('HTJ2K test CT', { exact: true }).first().click({ button: 'right' })
      await page.getByTestId('series-context-compatibility').click()
      await expect(page.getByText('已记录有损压缩', { exact: true })).toBeVisible()
      await expect(page.getByText('HTJ2K 可能使用有损压缩', { exact: true })).toHaveCount(0)
      await expect(page.getByText(/DICOM 标签 \(0028,2110\) 为 01/)).toBeVisible()
      await page.screenshot({ path: testInfo.outputPath('htj2k-warning.png'), animations: 'disabled' })
    }
    await expect(page.locator('vite-error-overlay')).toHaveCount(0)
    expect(errors).toEqual([])
  })
}
