import { expect, test } from '@playwright/test'
import { fixturePath } from './support/fixturePath'
import { confirmWebUpload } from './web-upload'

test('mobile MPR arrow survives a tool change and can only be edited on the correct slice', async ({ page, isMobile, browserName }) => {
  test.skip(!isMobile, 'Uses the phone layout')
  const remoteText: string[] = []
  page.on('websocket', socket => socket.on('framesent', ({ payload }) => {
    if (typeof payload !== 'string' || !payload.includes('"view_operation"')) return
    const [, edit] = JSON.parse(payload.slice(payload.indexOf('[')))
    if (edit?.opType === 'annotation' && edit.expectedFrameId && edit.text) remoteText.push(edit.text)
  }))
  await page.goto('/m')
  const file = page.waitForEvent('filechooser')
  await page.getByTestId('mobile-load-local').tap()
  await (await file).setFiles(fixturePath('e2e-mpr-sr-series'))
  await confirmWebUpload(page)
  await page.getByTestId('mobile-title-series-button').tap()
  await page.getByTestId('mobile-open-mpr').tap()

  const pane = page.getByTestId('mobile-mpr-primary')
  const image = pane.locator('img.viewer-image-buffer--active:visible, canvas.viewer-numeric-slice:visible').first()
  await expect(image).toBeVisible()
  const annotate = page.getByTestId('mobile-tool-annotate')
  const crosshair = page.getByTestId('mobile-tool-crosshair')
  await annotate.tap()
  // A resized thumbnail can remain visible until the full plane arrives.
  await expect.poll(() => image.evaluate(node => {
    const bounds = node.getBoundingClientRect()
    if (node instanceof HTMLImageElement) {
      return node.complete && Math.abs(node.naturalWidth - bounds.width) <= 1 &&
        Math.abs(node.naturalHeight - bounds.height) <= 1
    }
    const ratio = Math.min(2, window.devicePixelRatio || 1)
    return node instanceof HTMLCanvasElement && node.width === Math.round(bounds.width * ratio) &&
      node.height === Math.round(bounds.height * ratio)
  })).toBe(true)
  const box = (await image.boundingBox())!
  const point = (t: number) => ({ x: box.x + box.width * (.25 + .39 * t), y: box.y + box.height * (.4 + .18 * t) })
  if (browserName === 'chromium') {
    const session = await page.context().newCDPSession(page)
    try {
      await session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point(0)] })
      for (let i = 1; i <= 6; i++) {
        await session.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [point(i / 6)] })
      }
      await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    } finally {
      await session.detach()
    }
  } else {
    const start = point(0)
    const end = point(1)
    await page.mouse.move(start.x, start.y)
    await page.mouse.down()
    await page.mouse.move(end.x, end.y, { steps: 6 })
    await page.mouse.up()
  }

  const input = pane.locator('[data-annotation-ui-root] input:visible')
  // Small focused text fields can leave iPhone Safari zoomed after editing,
  // hiding the outer toolbar. Keep browser zoom available for accessibility.
  await expect(input).toBeVisible()
  expect(await input.evaluate(node => parseFloat(getComputedStyle(node).fontSize))).toBeGreaterThanOrEqual(16)
  await input.tap()
  await input.pressSequentially('Known MPR Arrow', { delay: 18 })
  await expect(input).toHaveValue('Known MPR Arrow')
  await crosshair.tap()
  const label = pane.getByText('Known MPR Arrow', { exact: true })
  await expect(label).toBeVisible()
  // No intermediate text may trigger a new bitmap while the editor is active.
  if (await image.evaluate(node => node instanceof HTMLImageElement)) {
    expect(remoteText).toEqual(['Known MPR Arrow'])
  }

  const slider = page.getByTestId('mobile-slice-range')
  const current = Number(await slider.inputValue())
  const midpoint = point(.5)
  const selectArrow = async (text: string) => {
    await page.touchscreen.tap(midpoint.x, midpoint.y)
    await expect(input).toHaveValue(text)
  }
  // Leave and return once with no selection and once with the editor open.
  for (const editing of [false, true]) {
    if (editing) {
      await annotate.tap()
      await selectArrow('Known MPR Arrow')
    }
    await slider.press('ArrowRight')
    await expect(slider).toHaveValue(String(current + 1))
    await expect(input).toHaveCount(0)
    await expect(label).toHaveCount(0)
    await slider.press('ArrowLeft')
    await expect(slider).toHaveValue(String(current))
    await expect(label).toBeVisible()
  }
  await selectArrow('Known MPR Arrow')
  await input.fill('Updated MPR Arrow')
  await crosshair.tap()
  const updated = pane.getByText('Updated MPR Arrow', { exact: true })
  await expect(updated).toBeVisible()
  await annotate.tap()
  await selectArrow('Updated MPR Arrow')
  const controls = pane.locator('[data-annotation-ui-root] > button')
  await expect(controls).toHaveCount(3)
  await controls.last().tap()
  await expect(input).toHaveCount(0)
  await crosshair.tap()
  await expect(updated).toHaveCount(0)
  await expect(label).toHaveCount(0)
})
