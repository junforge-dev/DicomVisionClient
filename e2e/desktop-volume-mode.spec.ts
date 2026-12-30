import { execFileSync } from 'node:child_process'
import { expect, test, type Locator } from '@playwright/test'
import { serverPython, serverRoot } from './support/checkoutPaths'
import { confirmWebUpload } from './web-upload'

function createVolume(path: string, modality: 'CT' | 'PT' | 'MR' | 'CBCT') {
  execFileSync(serverPython, ['-c', `
from pathlib import Path
import sys
import numpy as np
from tests.support.dicom_phantoms import write_ct_series, write_pet_bqml_series, write_mr_series

root = Path(sys.argv[1])
z, y, x = np.indices((28, 42, 52))
body = ((x-23)/19)**2 + ((y-22)/13)**2 + ((z-14)/10)**2 < 1
focus = ((x-30)/8)**2 + ((y-30)/7)**2 + ((z-15)/5)**2 < 1
if sys.argv[2] == 'PT':
    write_pet_bqml_series(root, np.where(body, 2100 + 47*x + 63*y + 39*z, 0) + 8800*focus)
elif sys.argv[2] == 'MR':
    write_mr_series(root, np.where(body, 2100 + 47*x + 63*y + 39*z, 0) + 8800*focus,
                    slope=.0000025, window=(.03125, .014))
elif sys.argv[2] == 'CBCT':
    from pydicom import dcmread
    series = write_ct_series(root, np.where(body, 2100 + 47*x + 63*y + 39*z, 0) + 8800*focus)
    for path in series.paths:
        ds = dcmread(path)
        ds.Modality = 'CBCT'
        ds.RescaleSlope, ds.RescaleIntercept = 1.75, 6400.125
        ds.WindowWidth, ds.WindowCenter = 22000.0, 15120.5
        ds.save_as(path, enforce_file_format=True)
else:
    write_ct_series(root, np.where(body, 220 + 11*x + 8*y + 4*z, -1000))
`, path, modality], { cwd: serverRoot })
}

async function readRaster(image: Locator) {
  return image.evaluate((element: HTMLImageElement) => {
    const canvas = document.createElement('canvas')
    canvas.width = element.naturalWidth
    canvas.height = element.naturalHeight
    const ctx = canvas.getContext('2d')!
    ctx.drawImage(element, 0, 0)
    const rgb = ctx.getImageData(0, 0, canvas.width, canvas.height).data
    let total = 0
    for (let i = 0; i < rgb.length; i += 4) total += rgb[i] + rgb[i + 1] + rgb[i + 2]
    return total
  })
}

for (const modality of ['PT', 'CT', 'MR'] as const) {
  test(`desktop ${modality} controls wait for the rendered image and restore the initial volume`, async ({ page, isMobile }, info) => {
    test.skip(isMobile, 'Desktop toolbar')
    const source = info.outputPath('series')
    createVolume(source, modality)
    const pet = modality === 'PT'
    const mr = modality === 'MR'
    const held: Array<() => void> = []
    let hold = true
    let changed = false
    let received = false
    let reset = false
    await page.routeWebSocket(/\/socket\.io\//, client => {
      const server = client.connectToServer()
      client.onMessage(data => {
        if (typeof data === 'string' && data.includes('"opType":"reset"')) reset = true
        if (typeof data === 'string' && data.includes('view_operation') &&
            data.includes(pet ? '"blendMode":"mip"' : mr ? '"subOpType":"mrMip"' : '"render3dMode":"surface"')) changed = true
        server.send(data)
      })
      server.onMessage(data => {
        if (!hold || !changed) return client.send(data)
        if (typeof data !== 'string') received = true
        held.push(() => client.send(data))
      })
    })
    await page.setViewportSize({ width: 1440, height: 850 })
    await page.goto('/')
    await page.locator('.app-initial-locale').getByRole('button', { name: /English/ }).click()
    await page.getByRole('button', { name: 'Upload DICOM', exact: true }).click()
    const chooser = page.waitForEvent('filechooser')
    await page.getByRole('button', { name: /Upload Folder/i }).click()
    await (await chooser).setFiles(source)
    await confirmWebUpload(page)
    await page.locator('.series-list-card > button').first().dblclick()
    await expect(page.locator('img.viewer-image-buffer--active:visible, canvas.viewer-numeric-slice:visible').first()).toBeVisible()
    await page.getByRole('button', { name: '3D', exact: true }).first().click()
    await expect(page.locator('.viewer-orientation-cube').first()).toBeVisible()
    const image = page.locator('img.viewer-image-buffer--active:visible').first()
    await expect(image).toBeVisible()
    if (mr) await expect(page.getByTitle(/Render options/)).toHaveCount(0)
    await page.getByTitle(mr ? /Preset options/ : /Render options/).click()
    const panel = page.locator('.viewer-toolbar-dock__tool-panel-body:visible')
    const vr = panel.getByRole('radio', { name: mr ? /MR-Default/ : /VR/ })
    const target = panel.getByRole('radio', { name: pet ? /PET MIP/ : mr ? /MR-MIP/ : /Surface/ })
    await expect(vr).toBeChecked()
    await expect.poll(() => readRaster(image)).toBeGreaterThan(0)
    await expect(page.getByTitle('Hide Bed', { exact: true })).toHaveCount(modality === 'CT' ? 1 : 0)
    const before = await readRaster(image)
    await target.getByText(pet ? 'PET MIP' : mr ? 'MR-MIP' : 'Surface', { exact: true }).click()
    await expect.poll(() => changed).toBe(true)
    await expect.poll(() => received).toBe(true)
    await expect(vr).toBeChecked()
    await expect(target).not.toBeChecked()
    expect(await readRaster(image)).toBe(before)
    hold = false
    held.forEach(send => send())
    await expect(target).toBeChecked()
    const after = await readRaster(image)
    expect(after).toBeGreaterThan(0)
    expect(after).not.toBe(before)
    if (mr) {
      await page.getByTitle(/Reset options/).click()
      await panel.locator('.viewer-toolbar-dock-panel-content__option', { hasText: 'Reset View' }).click({ position: { x: 24, y: 24 } })
      await expect.poll(() => reset).toBe(true)
      await page.getByTitle(/Preset options/).click()
    } else {
      await vr.getByText(pet ? 'PET VR' : 'VR', { exact: true }).click()
    }
    await expect(vr).toBeChecked()
    expect(await readRaster(image)).toBe(before)

    if (mr) {
      await page.getByTitle('Params', { exact: true }).click()
      const layer = page.locator('.volume-config-panel__scroll > div:has(input:checked)').first()
      const level = layer.locator('input[type=range]').nth(1)
      const start = Number(await level.getAttribute('aria-valuetext'))
      expect(start).toBeGreaterThan(0)
      expect(start).toBeLessThan(0.01)
      const displayed = await image.getAttribute('src')
      await level.press('ArrowRight')
      await expect.poll(async () => Number(await level.getAttribute('aria-valuetext'))).toBeGreaterThan(start)
      expect(Number(await level.getAttribute('aria-valuetext')) - start).toBeLessThan(0.0001)
      await expect.poll(() => image.getAttribute('src')).not.toBe(displayed)
      // Switching from a preset to manual transfer settings must retain the
      // source intensity scale, even when the entire MR range is below one.
      expect(await readRaster(image)).toBeGreaterThan(before / 4)
    }
  })
}

test('desktop CBCT uses source thresholds and preserves the last image after a rejected edit', async ({ page, isMobile }, info) => {
  test.skip(isMobile, 'Desktop toolbar')
  const source = info.outputPath('series')
  createVolume(source, 'CBCT')
  const submitted: number[] = []
  const confirmed: number[] = []
  page.on('websocket', socket => {
    for (const direction of ['framesent', 'framereceived'] as const) {
      socket.on(direction, ({ payload }) => {
        if (typeof payload !== 'string' || !payload.includes('"surfaceConfig"')) return
        const [kind, data] = JSON.parse(payload.slice(payload.indexOf('[')))
        if (kind === 'view_operation' && data.opType === 'surfaceConfig') submitted.push(data.surfaceConfig.isoValue)
        if (kind === 'image_update' && data.render3dMode === 'surface' && data.surfaceConfig) {
          confirmed.push(data.surfaceConfig.isoValue)
        }
      })
    }
  })
  await page.setViewportSize({ width: 1440, height: 850 })
  await page.goto('/')
  await page.locator('.app-initial-locale').getByRole('button', { name: /English/ }).click()
  await page.getByRole('button', { name: 'Upload DICOM', exact: true }).click()
  const chooser = page.waitForEvent('filechooser')
  await page.getByRole('button', { name: /Upload Folder/i }).click()
  await (await chooser).setFiles(source)
  await confirmWebUpload(page)
  await page.locator('.series-list-card > button').first().dblclick()
  await expect(page.locator('img.viewer-image-buffer--active:visible, canvas.viewer-numeric-slice:visible').first()).toBeVisible()
  await page.getByRole('button', { name: '3D', exact: true }).first().click()
  await expect(page.locator('.viewer-orientation-cube').first()).toBeVisible()
  const image = page.locator('img.viewer-image-buffer--active:visible').first()
  await expect(image).toBeVisible()
  await expect(page.getByTitle('Hide Bed', { exact: true })).toHaveCount(0)
  await page.getByTitle(/Render options/).click()
  const panel = page.locator('.viewer-toolbar-dock__tool-panel-body:visible')
  await panel.getByText('Surface', { exact: true }).click()
  await page.getByTitle('Surface Params', { exact: true }).click()
  const input = page.getByRole('spinbutton', { name: 'Iso Value', exact: true })
  await expect(input).toBeVisible()
  const start = confirmed.at(-1)!
  expect(start).toBeGreaterThan(4000)
  const current = () => input.evaluate((el: HTMLInputElement) => el.valueAsNumber)
  expect(await current()).toBe(start)
  const before = await readRaster(image)
  expect(before).toBeGreaterThan(0)
  await input.fill('7781.5')
  await input.press('Escape')
  expect(await current()).toBe(start)
  expect(submitted).toEqual([])
  await input.fill('999999')
  await input.press('Enter')
  await expect(page.getByText(/Could not confirm the surface settings/)).toBeVisible()
  expect(await current()).toBe(start)
  expect(await readRaster(image)).toBe(before)
  await input.fill(String(start - 1.25))
  await input.press('Enter')
  await expect.poll(() => confirmed.at(-1)).toBeCloseTo(start - 1.25, 6)
  await expect.poll(current).toBeCloseTo(start - 1.25, 6)
  await input.fill(String(start + .125))
  await input.blur()
  await expect.poll(() => confirmed.at(-1)).toBeCloseTo(start + .125, 6)
  await expect.poll(current).toBeCloseTo(start + .125, 6)
  expect(submitted).toEqual([999999, start - 1.25, start + .125])
  expect(await readRaster(image)).toBeGreaterThan(0)
})
