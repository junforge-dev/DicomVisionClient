import { expect, test } from '@playwright/test'
import { fixturePath } from './support/fixturePath'
import { confirmWebUpload } from './web-upload'

test('changing the number of slice digits leaves the mobile range fixed', async ({ page, isMobile }) => {
  test.skip(!isMobile)
  await page.setViewportSize({ width: 320, height: 568 })
  await page.goto('/m')
  const picker = page.waitForEvent('filechooser')
  await page.getByTestId('mobile-load-local').tap()
  await (await picker).setFiles(fixturePath('e2e-four-d-series', '0'))
  await confirmWebUpload(page)
  const slider = page.getByTestId('mobile-slice-range')
  const shown = page.locator('.mobile-shell__slice-copy strong')
  await expect(slider).toHaveAttribute('max', '16')
  await page.evaluate(() => document.fonts.ready.then(() => true))
  for (const size of [{ width: 320, height: 568 }, { width: 568, height: 320 }]) {
    await page.setViewportSize(size)
    let start: number | undefined
    let length: number | undefined
    for (const target of [1, 16, 1]) {
      await expect(slider).toBeInViewport({ ratio: 0.99 })
      const box = (await slider.boundingBox())!
      await slider.tap({ position: { x: target === 1 ? 3 : box.width - 3, y: box.height / 2 } })
      await expect(slider).toHaveValue(String(target))
      await expect(shown).toHaveText(target + ' / 16')
      await expect(page.locator('.viewer-corner-block--topLeft')).toContainText('Im: ' + target + '/16')
      const settled = (await slider.boundingBox())!
      start ??= settled.x
      length ??= settled.width
      expect(settled.x).toBeCloseTo(start, 1)
      expect(settled.width).toBeCloseTo(length, 1)
      expect(settled.x + settled.width).toBeLessThanOrEqual(size.width)
    }
  }
})

test('a slow mobile range drag holds uncached transfers until release and cancels a discarded target', async ({ page, isMobile }) => {
  test.skip(!isMobile || process.env.VITE_CLIENT_SLICE_RENDERING !== '1')
  await page.goto('/m')
  const picker = page.waitForEvent('filechooser')
  await page.getByTestId('mobile-load-local').tap()
  await (await picker).setFiles(fixturePath('e2e-four-d-series', '0'))
  await confirmWebUpload(page)
  const slider = page.getByTestId('mobile-slice-range')
  const shown = page.locator('.mobile-shell__slice-copy strong')
  await expect(slider).toHaveAttribute('max', '16')
  await expect(page.locator('canvas.viewer-numeric-slice:visible').first()).toBeInViewport()
  const requests: number[] = []
  await page.route('**/view/slice', async route => {
    requests.push(route.request().postDataJSON().sliceIndex + 1)
    if (requests.length === 1) await new Promise(resolve => setTimeout(resolve, 230))
    await route.continue()
  })
  const target = (await slider.inputValue()) === '1' ? 16 : 1
  await slider.press(target === 16 ? 'End' : 'Home')
  await expect(shown).toHaveText(target + ' / 16')
  expect(requests).toEqual([target])
  async function move(type: 'pointerup' | 'pointercancel', destination: number) {
    await slider.evaluate(async (input: HTMLInputElement, args) => {
      const fire = (name: string) => input.dispatchEvent(new PointerEvent(name, { bubbles: true }))
      fire('pointerdown')
      for (const layer of [4, 5, args.destination]) {
        input.value = String(layer)
        input.dispatchEvent(new Event('input', { bubbles: true }))
        await new Promise(resolve => requestAnimationFrame(resolve))
      }
      fire(args.type)
    }, { type, destination })
  }
  await move('pointercancel', 6)
  await expect(slider).toHaveValue(String(target))
  await expect(shown).toHaveText(target + ' / 16')
  await move('pointerup', 7)
  await expect(shown).toHaveText('7 / 16')
  await expect(page.locator('.viewer-corner-block--topLeft')).toContainText('Im: 7/16')
  expect(requests).toEqual([target, 7])
})

test('a pending mobile range commit cannot undo a newer canvas step', async ({ page, isMobile }) => {
  test.skip(!isMobile)
  await page.goto('/m')
  const picker = page.waitForEvent('filechooser')
  await page.getByTestId('mobile-load-local').tap()
  await (await picker).setFiles(fixturePath('e2e-four-d-series', '0'))
  await confirmWebUpload(page)
  const slider = page.getByTestId('mobile-slice-range')
  const shown = page.locator('.mobile-shell__slice-copy strong')
  await expect(slider).toHaveAttribute('max', '16')
  const image = page.locator('canvas.viewer-numeric-slice:visible, img.viewer-image-buffer--active:visible').first()
  await expect(image).toBeInViewport()
  const pixels = () => image.evaluate((node: HTMLCanvasElement | HTMLImageElement) => {
    if (node instanceof HTMLCanvasElement) return node.toDataURL()
    if (!node.complete || !node.naturalWidth) return null
    const canvas = document.createElement('canvas')
    canvas.width = node.naturalWidth
    canvas.height = node.naturalHeight
    canvas.getContext('2d')!.drawImage(node, 0, 0)
    return canvas.toDataURL()
  })
  const before = await pixels()
  expect(before).toBeTruthy()
  const start = Number(await slider.inputValue())
  const step = start > 8 ? -1 : 1
  const target = start + step
  const requests: number[] = []
  page.on('request', request => {
    if (new URL(request.url()).pathname.endsWith('/view/slice')) {
      requests.push(request.postDataJSON().sliceIndex + 1)
    }
  })
  await slider.evaluate((input: HTMLInputElement, direction) => {
    const fire = (name: string) => input.dispatchEvent(new PointerEvent(name, { bubbles: true }))
    fire('pointerdown')
    input.value = String(Number(input.value) + 3 * direction)
    input.dispatchEvent(new Event('input', { bubbles: true }))
    document.querySelector('canvas.viewer-numeric-slice, img.viewer-image-buffer--active')!.dispatchEvent(new WheelEvent('wheel', {
      bubbles: true, cancelable: true, deltaY: direction * 120
    }))
    fire('pointerup')
    input.dispatchEvent(new Event('change', { bubbles: true }))
  }, step)
  await expect(shown).toHaveText(target + ' / 16')
  await expect(slider).toHaveValue(String(target))
  await expect(page.locator('.viewer-corner-block--topLeft')).toContainText('Im: ' + target + '/16')
  await expect.poll(async () => {
    const current = await pixels()
    return !!current && current !== before
  }).toBe(true)
  expect(requests).toEqual(process.env.VITE_CLIENT_SLICE_RENDERING === '1' ? [target] : [])
})
