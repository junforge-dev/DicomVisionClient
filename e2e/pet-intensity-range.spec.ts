import { execFileSync } from 'node:child_process'
import { expect, test } from '@playwright/test'
import { serverPython, serverRoot } from './support/checkoutPaths'
import { confirmWebUpload } from './web-upload'

for (const mpr of [false, true]) {
  test(`standalone PET ${mpr ? 'MPR' : '2D'} keeps both displayed limits and resets in the active unit`, async ({ page, isMobile }, info) => {
    const commands: Array<Record<string, unknown>> = []
    page.on('websocket', socket => socket.on('framesent', ({ payload }) => {
      if (typeof payload !== 'string' || !payload.includes('"opType":"petConfig"')) return
      const start = payload.indexOf('["view_operation",')
      if (start >= 0) commands.push(JSON.parse(payload.slice(start))[1])
    }))
    const source = info.outputPath('pet-window-fixture')
    execFileSync(serverPython, ['-c', `
from pathlib import Path
import sys
import numpy as np
from tests.support.dicom_phantoms import write_pet_bqml_series

z, y, x = np.indices((17, 49, 65))
bg = np.where(x < 32, 0, 1200)
values = np.where((abs(x-32) <= 4) & (abs(y-24) <= 4), 20000, bg)
write_pet_bqml_series(Path(sys.argv[1]), values)
`, source], { cwd: serverRoot })
    if (isMobile) await page.setViewportSize({ width: 320, height: 568 })
    await page.goto(isMobile ? '/m' : '/')
    if (!isMobile) {
      await page.locator('.app-initial-locale').getByRole('button', { name: /简体中文/ }).click()
      await page.getByRole('button', { name: '上传 DICOM', exact: true }).click()
    }
    const files = page.waitForEvent('filechooser')
    await (isMobile ? page.getByTestId('mobile-load-local') : page.getByRole('button', { name: /上传文件夹/ })).click()
    await (await files).setFiles(source)
    await confirmWebUpload(page, isMobile)
    if (isMobile) {
      await page.getByTestId(mpr ? 'mobile-open-mpr' : 'mobile-open-pet').first().tap()
    } else {
      await page.locator('.series-list-card > button').first().dblclick()
      if (mpr) await page.getByRole('button', { name: 'MPR', exact: true }).click()
    }
    const viewport = page.locator(mpr ? '.viewer-viewport[data-viewport-key="mpr-ax"]' : '.viewer-viewport:visible').first()
    const image = viewport.locator('canvas.viewer-numeric-slice:visible, img.viewer-image-buffer--active:visible').first()
    await expect(image).toBeVisible()
    // The 9×9 central patch is uniformly 20 kBq/mL on every layer.
    // Read the underlying presented raster, independent of sheet and crosshair overlays.
    const centre = () => image.evaluate(node => {
      const element = node as HTMLImageElement | HTMLCanvasElement
      const canvas = document.createElement('canvas')
      const ctx = canvas.getContext('2d', { willReadFrequently: true })!
      const w = 'naturalWidth' in element ? element.naturalWidth : element.width
      const h = 'naturalHeight' in element ? element.naturalHeight : element.height
      if (!w || !h) return []
      ctx.drawImage(element, Math.floor(w / 2), Math.floor(h / 2), 1, 1, 0, 0, 1, 1)
      return Array.from(ctx.getImageData(0, 0, 1, 1).data).slice(0, 3)
    })
    const expectHotIron = async (sample: number, low: number, high: number) => {
      const normalized = Math.max(0, Math.min(1, (sample - low) / (high - low)))
      const x = Math.floor(normalized * 255) / 255 // 256-entry palette
      const rgb = [2 * x, 2 * x - 1, 4 * x - 3].map(k => Math.round(255 * Math.min(1, Math.max(0, k))))
      await expect.poll(centre, { message: 'Hot iron at 20 kBq/mL' }).toEqual(rgb)
    }
    const suv = 20_000 * 70_000 / (350_000_000 * 2 ** (-1200 / 6586.2))
    const open = async () => {
      if (isMobile) {
        await page.getByTestId('mobile-more-button').tap()
        await page.getByTestId('mobile-sheet-tab-display').tap()
        await page.getByTestId('mobile-display-pet-range').tap()
      } else {
        await page.getByTitle('PET 强度范围 选项', { exact: true }).first().click()
      }
    }
    await open()
    const low = page.getByTestId('pet-range-low')
    const high = page.getByTestId('pet-range-high')
    const commit = page.getByTestId('pet-range-apply')
    const unit = page.getByTestId('pet-range-unit')
    const select = async (key: string, label: RegExp) => {
      if (isMobile) {
        await unit.selectOption(key)
        await expect(unit).toHaveValue(key)
      } else {
        const option = page.locator('.viewer-toolbar-dock-panel-content__pet-unit-grid [role=radio]:visible').filter({ hasText: label }).first()
        await option.click()
        await expect(option).toHaveAttribute('aria-checked', 'true')
      }
      await expect(low).toBeEnabled()
    }
    const range = async (a: string, b: string) => {
      await low.fill(a)
      await high.fill(b)
      await expect(commit).toBeEnabled()
      if (isMobile) await commit.tap()
      else await commit.click()
      await expect(commit).toBeDisabled()
      await expect(low).toHaveValue(a)
      await expect(high).toHaveValue(b)
    }
    await expect(low).toBeVisible()
    await high.fill('')
    await expect(commit).toBeDisabled()
    await low.fill('20')
    await high.fill('2')
    await expect(commit).toBeDisabled()
    await range('-2.5', '8.5')
    await expect(viewport).toContainText(/SUVbw:-2\.50--8\.50/)
    await expectHotIron(suv, -2.5, 8.5)
    if (isMobile) await page.setViewportSize({ width: 568, height: 320 })
    await select('kBqml', /kBq\/ml/i)
    await expect.poll(async () => Number(await high.inputValue())).toBeCloseTo(20, 3)
    await range('1.25', '42')
    await expect(viewport).toContainText(/PET:1\.25--42\.00/)
    await expectHotIron(20, 1.25, 42)
    await page.getByTestId('pet-range-auto').click()
    await expect.poll(async () => Number(await high.inputValue())).toBeCloseTo(20, 3)
    await expect(low).toHaveValue('0')
    await expectHotIron(20, 0, 20)
    await select('SUL', /SUL/)
    await expect(viewport).toContainText(/SUL:/)
    await select('SUVbw', /SUVbw/)
    await range('0.75', '3.25')
    if (isMobile) await page.locator('.mobile-shell__sheet-close').tap()
    await expect(viewport).toContainText(/SUVbw:0\.75--3\.25/)
    await expect(image).toBeVisible()
    await expectHotIron(suv, .75, 3.25)
    const checked = commands.filter(c => c.expectedPetUnit !== undefined)
    if (await image.evaluate(node => node.tagName === 'IMG') || mpr) {
      expect(checked.filter(c => c.petUnit).map(c => c.petUnit)).toEqual(['kBqml', 'SUL', 'SUVbw'])
    }
    for (const op of checked) {
      expect(op.expectedDataVersion).toBeTruthy()
      expect(op.numericSliceContext).toBeUndefined()
      if (op.petUnit) {
        expect(op.petWindowMin).toBeUndefined()
        expect(op.petWindowMax).toBeUndefined()
      }
    }
  })
}
