import { confirmWebUpload } from './web-upload'
import { fixturePath } from './support/fixturePath'
import { expect, test } from '@playwright/test'

test('an old PET/CT contact cannot continue registration after the tool was closed and re-enabled', async ({ page, isMobile, browserName }) => {
  test.skip(!isMobile || browserName !== 'chromium')
  test.setTimeout(35_000)
  const phases: string[] = []
  page.on('websocket', socket => {
    socket.on('framesent', ({ payload }) => {
      if (typeof payload !== 'string' || !payload.includes('["view_operation",')) return
      const op = JSON.parse(payload.slice(payload.indexOf('[')))[1]
      if (op.opType === 'fusionRegistration' && op.subOpType === 'translate') {
        phases.push(op.actionType)
        console.log('registration', op.actionType, op.x, op.y)
      }
    })
  })
  await page.goto('/m')
  const picker = page.waitForEvent('filechooser')
  await page.getByTestId('mobile-load-local').tap()
  await (await picker).setFiles(fixturePath('e2e-gradient-fusion'))
  await confirmWebUpload(page)
  await page.getByTestId('mobile-open-petct-fusion').first().tap()
  const pane = page.getByTestId('mobile-petct-fusion-primary')
  await expect(pane).toHaveAttribute('data-fusion-pane-key', 'fusion-overlay-ax')
  await expect(pane.locator('canvas.viewer-numeric-slice:visible, img.viewer-image-buffer--active:visible').first()).toBeVisible()
  await page.getByTestId('mobile-tool-fusion').tap()
  const enable = page.getByTestId('mobile-tool-fusionRegistrationToggle')
  const translate = page.getByTestId('mobile-tool-fusionRegistrationTranslate')
  await enable.tap()
  await expect(translate).toBeEnabled()
  const box = (await pane.locator('.viewer-viewport').boundingBox())!
  const client = await page.context().newCDPSession(page)
  const contact = async (type: 'touchStart' | 'touchMove' | 'touchEnd', dx: number) => {
    await client.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [
      { id: 4, x: box.x + box.width * 0.45 + dx, y: box.y + box.height * 0.55 }
    ] })
  }
  await contact('touchStart', 0)
  await expect.poll(() => phases).toEqual(['start'])
  // Activate the toolbar independently, keeping the first contact on the viewport.
  await enable.evaluate((el: HTMLButtonElement) => el.click())
  await expect(translate).toBeDisabled()
  await enable.evaluate((el: HTMLButtonElement) => el.click())
  await expect(translate).toBeEnabled()
  await contact('touchMove', 26)
  await contact('touchEnd', 26)
  await contact('touchStart', 0)
  await contact('touchMove', 13)
  await expect.poll(() => phases.at(-1)).toBe('move')
  await contact('touchEnd', 13)
  await expect.poll(() => phases.at(-1)).toBe('end')
  expect(phases).toEqual(['start', 'start', 'move', 'end'])
})

test('short mobile fusion panes leave the display range and transform details reachable', async ({ page, isMobile }) => {
  test.skip(!isMobile)
  await page.setViewportSize({ width: 320, height: 480 })
  await page.goto('/m')
  const picker = page.waitForEvent('filechooser')
  await page.getByTestId('mobile-load-local').tap()
  await (await picker).setFiles(fixturePath('e2e-gradient-fusion'))
  await confirmWebUpload(page)
  await page.getByTestId('mobile-open-petct-fusion').first().tap()
  const pane = page.getByTestId('mobile-petct-fusion-primary')
  const toggle = page.getByTestId('mobile-petct-reference-toggle')
  const reference = page.getByTestId('mobile-petct-fusion-reference').first()
  for (const [width, height] of [[320, 480], [568, 320]]) {
    await page.setViewportSize({ width, height })
    await expect(pane).toHaveAttribute('data-fusion-pane-key', 'fusion-overlay-ax')
    await expect(toggle).toBeInViewport({ ratio: 1 })
    for (const field of [/^Zoom:/, /^Rot:/, /^(SUV\w*|PET):/]) {
      const line = pane.locator('.viewer-corner-line').filter({ hasText: field }).first()
      await expect(line).toBeVisible()
      const button = (await toggle.boundingBox())!
      await expect.poll(() => line.evaluate((el, button) => {
        const box = el.getBoundingClientRect()
        return box.right <= button.x || box.bottom <= button.y
      }, button)).toBe(true)
      if (!await line.evaluate(el => el.scrollWidth > el.clientWidth)) continue
      await expect(line).toHaveRole('button')
      await line.tap()
      const detail = pane.getByRole('tooltip')
      await expect(detail).toHaveText((await line.textContent())!)
      const rail = (await reference.boundingBox())!
      expect(await detail.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true)
      const box = (await detail.boundingBox())!
      expect(box.x + box.width <= rail.x || box.y + box.height <= rail.y).toBe(true)
    }
    await toggle.tap()
    await expect(toggle).toHaveAttribute('aria-pressed', 'false')
    await toggle.tap()
    await expect(toggle).toHaveAttribute('aria-pressed', 'true')
  }
})

test('mobile PET references and the collapsed toggle leave all direction markers visible', async ({ page, isMobile, browserName }) => {
  test.skip(!isMobile)
  test.setTimeout(45_000)
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/m')
  const picker = page.waitForEvent('filechooser')
  await page.getByTestId('mobile-load-local').tap()
  await (await picker).setFiles(fixturePath('e2e-gradient-fusion'))
  await confirmWebUpload(page)
  await page.getByTestId('mobile-open-petct-fusion').first().tap()
  const main = page.getByTestId('mobile-petct-fusion-primary')
  const toggle = page.getByTestId('mobile-petct-reference-toggle')
  const switches = page.getByTestId('mobile-petct-fusion-reference-switch')
  await page.locator('[data-fusion-pane-key="fusion-pet-cor-mip"]').getByTestId('mobile-petct-fusion-reference-switch').tap()
  await expect(main).toHaveAttribute('data-fusion-pane-key', 'fusion-pet-cor-mip')
  const markers = main.locator('.viewer-orientation-label:visible')
  await expect(markers).toHaveCount(4)
  const disjoint = async (a: typeof main, b: typeof main) => {
    const x = await a.boundingBox()
    const y = await b.boundingBox()
    return x && y && (x.x + x.width <= y.x || x.y + x.height <= y.y || y.x + y.width <= x.x || y.y + y.height <= x.y)
  }
  for (const [width, height] of [[390, 844], [320, 480], [568, 320], [480, 320], [844, 390]]) {
    await page.setViewportSize({ width, height })
    await toggle.tap()
    await expect(toggle).toHaveAttribute('aria-pressed', 'false')
    await expect(toggle).toBeInViewport({ ratio: 1 })
    await expect(markers).toHaveCount(4)
    for (const marker of await markers.all()) {
      await expect(marker).toBeInViewport({ ratio: 1 })
      await expect.poll(() => disjoint(marker, toggle)).toBe(true)
    }
    if (width === 320) {
      // Dropping on a corner must leave its reading accessible.
      const button = (await toggle.boundingBox())!
      const field = main.locator('.viewer-corner-block--bottomLeft .viewer-corner-line:visible').first()
      const corner = (await field.boundingBox())!
      await page.mouse.move(button.x + button.width / 2, button.y + button.height / 2)
      await page.mouse.down()
      await page.mouse.move(corner.x + 23, corner.y + corner.height / 2, { steps: 8 })
      await page.mouse.up()
      await expect(toggle).toHaveAttribute('aria-pressed', 'false')
      await expect.poll(() => disjoint(field, toggle)).toBe(true)
    }
    await toggle.tap()
    await expect(switches).toHaveCount(3)
    for (const control of [toggle, ...await switches.all()]) {
      // On WebKit the intersection rectangle can be rounded down to
      // 82px even when the entire 82.65625px control fits in its pane.
      if (browserName !== 'webkit') await expect(control).toBeInViewport({ ratio: 1 })
      await expect.poll(() => control.evaluate(el => {
        const r = el.getBoundingClientRect()
        if (r.left < 0 || r.top < 0 || r.right > innerWidth || r.bottom > innerHeight) return false
        const x = r.left + r.width/2, y = r.top + r.height/2
        return [[x, y], [r.left + 1, y], [r.right - 1, y], [x, r.top + 1], [x, r.bottom - 1]]
          .every(([u, v]) => el.contains(document.elementFromPoint(u, v)))
      })).toBe(true)
      await expect.poll(() => disjoint(main, control)).toBe(true)
    }
    // In narrow landscape the browser may retarget the release event when
    // a new image occupies the slot the user just touched.
    for (const key of ['fusion-pet-ax', 'fusion-ct-ax', 'fusion-overlay-ax', 'fusion-pet-cor-mip']) {
      const slot = page.locator(`[data-fusion-pane-key="${key}"]`)
      const target = slot.getByTestId('mobile-petct-fusion-reference-switch')
      const size = (await target.boundingBox())!
      expect(Math.min(size.width, size.height)).toBeGreaterThanOrEqual(44)
      await target.tap()
      await expect(main).toHaveAttribute('data-fusion-pane-key', key)
      await expect(main.locator('canvas.viewer-numeric-slice:visible, img.viewer-image-buffer--active:visible').first()).toBeVisible()
    }
  }
})
