import { expect, test, type Locator, type Page } from '@playwright/test'
import { fixturePath } from './support/fixturePath'
import { expectMobilePacs, mobileSourceActions } from './support/mobileSources'
import { confirmWebUpload, pickSeriesFiles } from './web-upload'

test.beforeEach(async ({ isMobile }) => {
  test.skip(!isMobile, 'Uses touch input and mobile navigation')
})

test('a landscape phone opens the touch workspace from the installed start URL', async ({ page }) => {
  await page.setViewportSize({ width: 932, height: 430 })
  await page.goto('/?layout=touch#entry')
  await expect(page).toHaveURL(/\/m\?layout=touch#entry$/)
  await expect(page.getByTestId('mobile-brand-title')).toBeVisible()
  await expect(page.getByTestId('mobile-load-local')).toBeInViewport()
  await page.setViewportSize({ width: 430, height: 932 })
  await expect(page.getByTestId('mobile-load-local')).toBeInViewport()
  await page.getByTestId('mobile-load-local').tap({ trial: true })
})

async function uploadStudy(page: Page, requestedSeries?: string) {
  const fixture = requestedSeries ?? (process.env.VITE_CLIENT_SLICE_RENDERING === '1' ? 'e2e-dicom-series' : 'e2e-mpr-series')
  const count = fixture === 'e2e-pet-series' ? 16 : fixture === 'e2e-mpr-series' ? 27 : 32
  await pickSeriesFiles(page, fixturePath(fixture), count, true)
  await confirmWebUpload(page)
}

async function fullyReachable(control: Locator) {
  await expect(control).toBeVisible()
  await expect(control).toBeInViewport({ ratio: 0.99 })
  await expect.poll(() => control.evaluate(element => {
    const rect = element.getBoundingClientRect()
    return element.contains(document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2))
  })).toBe(true)
}

async function readableTools(page: Page) {
  const labels = page.locator('.mobile-shell__tool > span')
  await expect(labels.first()).toBeVisible()
  await expect.poll(() => labels.evaluateAll(spans => spans.filter(span => {
    const button = span.closest('button')!.getBoundingClientRect()
    return span.scrollWidth > span.clientWidth || span.scrollHeight > span.clientHeight ||
      button.width < 43.9 || button.left < 0 || button.right > innerWidth
  }).map(span => span.textContent))).toEqual([])
}

async function fullHeightReading(page: Page) {
  const pane = page.locator('.mobile-shell__viewer')
  await expect.poll(() => pane.evaluate(el => {
    const rect = el.getBoundingClientRect()
    const panel = document.querySelector('.mobile-shell__toolbar')!.getBoundingClientRect()
    return rect.height >= innerHeight - 1 && rect.width >= 280 &&
      rect.right <= panel.left + 1 && panel.right <= innerWidth + 1
  })).toBe(true)
}

test('a single study opens unobscured and both MPR references stay usable after rotation', async ({ page }) => {
  await page.setViewportSize({ width: 568, height: 320 })
  await page.goto('/m')
  for (const action of mobileSourceActions) {
    await fullyReachable(page.getByTestId(action))
  }
  await expect(page.getByTestId('mobile-open-pacs')).toHaveCount(expectMobilePacs ? 1 : 0)
  await uploadStudy(page)
  const header = page.getByTestId('mobile-title-series-button')
  await expect(header).toBeVisible()
  const image = page.locator('canvas.viewer-numeric-slice:visible, img.viewer-image-buffer--active:visible')
  await expect(image.first()).toBeVisible()
  await expect(page.locator('.mobile-shell__sheet')).toBeHidden()
  await readableTools(page)
  await fullHeightReading(page)
  const slice = page.getByTestId('mobile-slice-range')
  const original = await slice.inputValue()
  await fullyReachable(page.getByTestId('mobile-tool-measure'))
  await page.getByTestId('mobile-tool-measure').tap()
  const back = page.locator('.mobile-shell__submenu-back')
  await fullyReachable(back)
  for (const action of ['line', 'rect', 'ellipse', 'angle', 'curve', 'freeform']) {
    await fullyReachable(page.getByTestId('mobile-tool-measure-' + action))
  }
  await fullHeightReading(page)
  await back.tap()
  await expect(slice).toHaveValue(original)
  await header.tap()
  const open = page.getByTestId('mobile-open-mpr')
  await fullyReachable(open)
  await open.tap()
  const host = page.getByTestId('mobile-mpr-viewport')
  await expect(host).toBeVisible()
  const references = page.getByTestId('mobile-mpr-reference-switch')
  const toggle = page.getByTestId('mobile-mpr-reference-toggle')
  await page.getByTestId('mobile-settings-button').tap()
  await page.getByTestId('mobile-settings-nav-interface').tap()
  await page.getByTestId('mobile-settings-locale').getByText('English', { exact: true }).tap()
  await page.getByTestId('mobile-settings-close').tap()
  await expect(page.getByTestId('mobile-tool-measure')).toHaveText('Measure')
  for (const [width, height] of [[568, 320], [320, 568], [390, 844], [844, 390]]) {
    await page.setViewportSize({ width, height })
    await readableTools(page)
    if (width > height) await fullHeightReading(page)
    await expect(references).toHaveCount(2)
    await fullyReachable(references.first())
    await fullyReachable(references.last())
    await fullyReachable(toggle)
    const mainBounds = (await page.getByTestId('mobile-mpr-primary').boundingBox())!
    for (const target of [references.first(), references.last(), toggle]) {
      const bounds = (await target.boundingBox())!
      expect(bounds.x >= mainBounds.x + mainBounds.width || bounds.y >= mainBounds.y + mainBounds.height).toBe(true)
    }
    const next = await references.last().getAttribute('data-viewport-key')
    expect(next).toBeTruthy()
    await references.last().tap()
    const main = page.getByTestId('mobile-mpr-primary').locator(`.viewer-viewport[data-viewport-key="${next}"]`)
    await expect(main).toBeVisible()
    await expect(main.locator('canvas.viewer-numeric-slice:visible, img.viewer-image-buffer--active:visible').first()).toBeVisible()
    await toggle.tap()
    await expect(references).toHaveCount(0)
    await toggle.tap()
    await expect(references).toHaveCount(2)
  }
})

test('window values stay readable and the editor owns keyboard input after rotation', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 })
  await page.goto('/m')
  await uploadStudy(page)
  await expect(page.locator('canvas.viewer-numeric-slice:visible, img.viewer-image-buffer--active:visible').first()).toBeVisible()
  const more = page.getByTestId('mobile-more-button')
  await more.press('Enter')
  const values = page.getByTestId('mobile-window-preset').locator('small')
  await expect(values.first()).toBeVisible()
  expect(await values.evaluateAll(labels => labels.filter(el => el.scrollWidth > el.clientWidth + 1)
    .map(el => el.textContent))).toEqual([])
  await page.keyboard.press('Escape')
  await page.getByTestId('mobile-settings-button').tap()
  await page.getByTestId('mobile-settings-nav-interface').tap()
  await page.getByTestId('mobile-settings-locale').getByText('English', { exact: true }).tap()
  await page.getByTestId('mobile-settings-close').tap()
  await more.press('Enter')
  for (const action of ['mobile-window-add-custom', 'mobile-window-reset']) {
    const control = page.getByTestId(action)
    await fullyReachable(control)
    expect.soft(await control.locator('strong').evaluate(el =>
      el.scrollWidth <= el.clientWidth + 1 && el.scrollHeight <= el.clientHeight + 1), action).toBe(true)
  }
  await page.setViewportSize({ width: 568, height: 320 })
  const add = page.getByTestId('mobile-window-add-custom')
  await fullyReachable(add)
  await add.press('Space')
  const modal = page.getByTestId('mobile-window-custom-dialog')
  await expect(modal).toBeVisible()
  await page.keyboard.press('Tab')
  expect(await modal.evaluate(el => el.contains(document.activeElement))).toBe(true)
  await fullyReachable(page.getByTestId('mobile-window-custom-confirm'))
  await page.keyboard.press('Escape')
  await expect(modal).toBeHidden()
  await expect(add).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(page.locator('.mobile-shell__sheet')).toBeHidden()
  await expect(more).toBeFocused()
})

test('file selection stays local until the destination is reviewed and cancelled picks can be retried', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 })
  await page.goto('/m')
  const uploads: string[] = []
  page.on('request', r => {
    if (new URL(r.url()).pathname.endsWith('/dicom/upload')) uploads.push(r.method())
  })
  for (const exit of ['cancel', 'escape']) {
    const pick = page.waitForEvent('filechooser')
    const opener = page.getByTestId('mobile-load-files')
    if (exit === 'cancel') await opener.tap()
    else {
      await opener.focus()
      await opener.press('Enter')
    }
    const picker = await pick
    expect(picker.isMultiple()).toBe(true)
    await picker.setFiles({ name: 'private-name.dcm', mimeType: 'application/dicom', buffer: Buffer.from('synthetic') })
    const review = page.getByTestId('web-upload-review')
    await expect(review).toBeVisible()
    await expect(review.getByTestId('web-upload-origin')).toHaveText(
      'http://127.0.0.1:' + (process.env.DICOM_VISION_E2E_BACKEND_PORT ?? '18080')
    )
    await expect(review).not.toContainText('private-name')
    await fullyReachable(page.getByTestId('web-upload-confirm'))
    if (exit === 'cancel') await page.getByTestId('web-upload-cancel').tap()
    else await page.keyboard.press('Escape')
    await expect(review).toBeHidden()
    await expect(page.getByTestId('mobile-load-local')).toBeEnabled()
    if (exit === 'escape') await expect(opener).toBeFocused()
    expect(uploads).toEqual([])
  }
})

test('a keyboard user can return to the current series after cancelling a second file selection', async ({ page, browserName }) => {
  await page.setViewportSize({ width: 568, height: 320 })
  await page.goto('/m')
  await uploadStudy(page)
  const series = page.getByTestId('mobile-title-series-button')
  await expect(series).toBeVisible()
  const title = await series.innerText()
  await series.press('Enter')
  const opener = page.getByTestId('mobile-series-load-files')
  // The series title may appear before the initial upload finishes opening.
  await expect(opener).toBeEnabled()
  await opener.focus()
  await expect(opener).toBeFocused()
  const pick = page.waitForEvent('filechooser')
  await opener.press('Space')
  await (await pick).setFiles({ name: 'second.dcm', mimeType: 'application/dicom', buffer: Buffer.from('synthetic') })
  const review = page.getByTestId('web-upload-review')
  await expect(review).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(review).toBeHidden()
  await expect(opener).toBeFocused()
  await page.keyboard.press(browserName === 'webkit' ? 'Alt+Tab' : 'Tab')
  await expect(page.getByTestId('mobile-series-load-local')).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(series).toBeFocused()
  await expect(series).toHaveText(title)
})

test('3D orientation and clipping keep their reset actions on screen after rotation', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/m')
  await uploadStudy(page)
  await page.getByTestId('mobile-title-series-button').tap()
  await page.getByTestId('mobile-open-3d').tap()
  const cube = page.locator('.viewer-orientation-cube')
  await expect(cube).toBeVisible()
  await expect(page.locator('img.viewer-image-buffer--active:visible').first()).toBeVisible()
  for (const [name, panel] of [['volumeOrientation', 'orientation'], ['volumeClip', 'clip']]) {
    await page.getByTestId('mobile-tool-' + name).tap()
    const reset = page.getByTestId('mobile-tool-volume-' + panel + '-reset')
    for (const [width, height] of [[390, 844], [568, 320], [320, 568]]) {
      await page.setViewportSize({ width, height })
      await fullyReachable(reset)
      await expect.poll(() => cube.evaluate(element => {
        const top = element.closest('.viewer-viewport')!.querySelector('.viewer-corner-block--topRight')
        return !top || top.getBoundingClientRect().bottom <= element.getBoundingClientRect().top
      })).toBe(true)
      if (panel === 'orientation') {
        const labels = page.locator('.mobile-shell__orientation-option-label')
        await expect(labels).toHaveCount(6)
        await expect.poll(() => labels.evaluateAll(items => items.every(item => {
          const container = item.parentElement!
          const suffix = item.querySelector('.mobile-shell__orientation-option-suffix')!
          return container.scrollWidth <= container.clientWidth + 1 &&
            suffix.getBoundingClientRect().height <= 16
        }))).toBe(true)
      }
    }
    await reset.tap()
    await expect(reset).toBeHidden()
    await expect(cube).toBeVisible()
  }
})

async function holdNextDecodedImage(raster: Locator) {
  // Hold the load event on the next image only, after the real browser
  // decoder ran but before the double-buffered viewer commits its pixels.
  await raster.evaluate(node => {
    const observer = new MutationObserver(() => {
      const image = node.parentElement?.querySelector<HTMLImageElement>('.viewer-image-preload')
      if (!image) return
      observer.disconnect()
      image.addEventListener('load', event => {
        event.stopImmediatePropagation()
        image.dataset.testDecoded = 'yes'
      }, { once: true, capture: true })
    })
    observer.observe(node.parentElement!, { childList: true })
  })
}

async function openMobileVolume(page: Page, requestedSeries?: string) {
  await page.setViewportSize({ width: 750, height: 338 })
  await page.goto('/m')
  await uploadStudy(page, requestedSeries)
  await page.getByTestId('mobile-title-series-button').tap()
  await page.getByTestId('mobile-open-3d').tap()
  const cube = page.locator('.viewer-orientation-cube')
  await expect(cube).toBeVisible()
  return cube
}

test('volume zoom and pan persist on the same image after release', async ({ page, browserName }) => {
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.name))
  const frames: Array<{
    viewId: string
    dataVersion: string
    frameId: string
    slice_info: { current: number; total: number }
    transform: { zoom: number; offsetX: number; offsetY: number }
  }> = []
  page.on('websocket', socket => socket.on('framereceived', ({ payload }) => {
    if (typeof payload !== 'string' || !payload.includes('["image_update",')) return
    const [, frame] = JSON.parse(payload.slice(payload.indexOf('[')))
    if (frame.canvasSize && !frame.fastPreview) frames.push(frame)
  }))
  await openMobileVolume(page)
  const raster = page.getByTestId('mobile-volume-viewport').locator('img.viewer-image-buffer--active:visible')
  await expect(raster).toBeVisible()
  await expect.poll(() => frames.length).toBeGreaterThan(0)
  const source = frames.at(-1)!
  expect(source.viewId).toBeTruthy()
  expect(source.dataVersion).toBeTruthy()
  const resolution = await raster.evaluate((image: HTMLImageElement) => [image.naturalWidth, image.naturalHeight])
  const pixels = () => raster.evaluate((image: HTMLImageElement) => {
    const canvas = document.createElement('canvas')
    canvas.width = 120
    canvas.height = 80
    const context = canvas.getContext('2d')!
    context.drawImage(image, 0, 0, canvas.width, canvas.height)
    return canvas.toDataURL()
  })
  const session = browserName === 'chromium' ? await page.context().newCDPSession(page) : null
  try {
    for (const action of ['zoom', 'pan', 'pinch', 'two-finger pan']) {
      if (action === 'zoom' || action === 'pan') await page.getByTestId('mobile-tool-' + action).tap()
      const before = frames.at(-1)!
      const visible = await pixels()
      const box = (await raster.boundingBox())!
      const x = box.x + box.width / 2
      const y = box.y + box.height / 2
      const points = (t: number) => {
        const dx = action.includes('pan') ? 32 * t : 0
        if (action === 'pan' || action === 'zoom') return [{ x: x + dx, y: y - 32 * t }]
        const radius = 40 + (action === 'pinch' ? 16 * t : 0)
        return [{ id: 1, x: x + dx - radius, y }, { id: 2, x: x + dx + radius, y }]
      }
      if (session) {
        await session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: points(0) })
        for (let step = 1; step <= 6; step++) {
          await session.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: points(step / 6) })
        }
        await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
      } else {
        // WebKit does not offer the Chromium multi-touch driver. Test the
        // browser's pointer handlers and the resulting server-side transform.
        const samples = Array.from({ length: 7 }, (_, step) => points(step / 6))
        await page.evaluate(async samples => {
          const targets = samples[0].map(p => document.elementFromPoint(p.x, p.y))
          if (targets.some(el => !el)) throw new Error('Missing volume pointer target')
          function send(type: string, points: typeof samples[number]) {
            points.forEach((p, i) => {
              targets[i]!.dispatchEvent(new PointerEvent(type, {
                pointerType: 'touch', pointerId: 100 + i, isPrimary: i === 0,
                clientX: p.x, clientY: p.y, buttons: type === 'pointerup' ? 0 : 1,
                bubbles: true, cancelable: true
              }))
            })
          }
          send('pointerdown', samples[0])
          for (const step of samples.slice(1)) {
            await new Promise(requestAnimationFrame)
            send('pointermove', step)
          }
          send('pointerup', samples[samples.length - 1])
        }, samples)
      }
      await expect.poll(() => {
        const transform = frames.at(-1)!.transform
        return action.includes('pan')
          ? transform.offsetX - before.transform.offsetX > 24
          : transform.zoom > before.transform.zoom * 1.1
      }, { message: action }).toBe(true)
      await expect.poll(() => raster.evaluate((image: HTMLImageElement) => [image.naturalWidth, image.naturalHeight])).toEqual(resolution)
      await expect.poll(async () => (await pixels()) !== visible).toBe(true)
      const last = frames.at(-1)!
      if (action === 'pinch') {
        // The same 80 → 112 CSS pixel spread must work in tall and short panes.
        expect(last.transform.zoom / before.transform.zoom).toBeCloseTo(112 / 80, 2)
      }
      expect(last.frameId).toBeTruthy()
      expect(last.frameId).not.toBe(before.frameId)
      expect(last.viewId).toBe(source.viewId)
      expect(last.dataVersion).toBe(source.dataVersion)
      expect(last.slice_info).toEqual(source.slice_info)
      expect(errors).toEqual([])
    }
  } finally {
    await session?.detach()
  }
})

test('all six volume presets expose the face actually under a touch', async ({ page }) => {
  const cube = await openMobileVolume(page)
  for (const face of ['L', 'R', 'S', 'I', 'P', 'A']) {
    await page.getByTestId('mobile-tool-volumeOrientation').tap()
    await page.getByTestId('mobile-tool-volume-orientation-' + face).tap()
    await expect.poll(() => cube.evaluate(element => {
      const rect = element.getBoundingClientRect()
      return document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2)
        ?.closest('button')?.textContent?.trim()
    })).toBe(face)
    await expect(cube.getByRole('button')).toHaveCount(1)
    await expect(cube.getByRole('button')).toHaveText(face)
  }
})

test('portrait 3D orientation picker exposes every face without scrolling or reducing the image', async ({ page }) => {
  const cube = await openMobileVolume(page)
  const toolbar = page.getByRole('navigation').filter({ has: page.getByTestId('mobile-tool-volumeOrientation') })
  const picker = page.getByTestId('mobile-inline-tool-panel')
  for (const [width, height] of [[320, 568], [390, 844], [430, 932]]) {
    await page.setViewportSize({ width, height })
    const open = page.getByTestId('mobile-tool-volumeOrientation')
    await fullyReachable(open)
    const before = await toolbar.boundingBox()
    await open.tap()
    await expect(picker).toBeVisible()
    for (const face of ['A', 'P', 'L', 'R', 'S', 'I', 'reset']) {
      const button = page.getByTestId('mobile-tool-volume-orientation-' + face)
      await fullyReachable(button)
      const box = await button.boundingBox()
      expect(box?.height).toBeGreaterThanOrEqual(40)
    }
    await fullyReachable(page.getByTestId('mobile-inline-tool-back'))
    expect(await toolbar.boundingBox()).toEqual(before)
    await page.getByTestId('mobile-tool-volume-orientation-I').tap()
    await expect(cube.getByRole('button')).toHaveText('I')
    await open.tap()
    await page.getByTestId('mobile-tool-volume-orientation-reset').tap()
    await expect(cube.getByRole('button')).toHaveText('A')
    await expect(picker).toBeHidden()
  }
})

test('keyboard navigation enters the 3D direction picker and returns to its trigger', async ({ page, browserName }) => {
  const cube = await openMobileVolume(page)
  await page.setViewportSize({ width: 390, height: 844 })
  const trigger = page.getByTestId('mobile-tool-volumeOrientation')
  await fullyReachable(trigger)
  await trigger.focus()
  await page.keyboard.press('Enter')
  await expect(page.getByTestId('mobile-inline-tool-back')).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(trigger).toBeFocused()
  await expect(trigger).toHaveAttribute('aria-expanded', 'false')
  await page.keyboard.press('Space')
  await expect(trigger).toHaveAttribute('aria-expanded', 'true')
  // Mobile WebKit's default Tab navigation skips buttons. Option+Tab includes them.
  const nextControl = browserName === 'webkit' ? 'Alt+Tab' : 'Tab'
  await page.keyboard.press(nextControl)
  await expect(page.getByTestId('mobile-tool-volume-orientation-A')).toBeFocused()
  await page.keyboard.press(nextControl)
  await page.keyboard.press('Enter')
  await expect(cube.getByRole('button')).toHaveText('P')
  await expect(trigger).toBeFocused()
})

test('3D controls follow the visible frame through both network and image decoder delays', async ({ page }) => {
  const held: Array<() => void> = []
  let waiting = false
  let attachment = false
  await page.routeWebSocket(/\/socket\.io\//, client => {
    const server = client.connectToServer()
    client.onMessage(data => {
      if (typeof data === 'string' && data.includes('orientation:L')) waiting = true
      server.send(data)
    })
    server.onMessage(data => {
      if (!waiting) return client.send(data)
      if (typeof data !== 'string') attachment = true
      held.push(() => client.send(data))
    })
  })
  const cube = await openMobileVolume(page)
  const raster = page.locator('img.viewer-image-buffer--active:visible').first()
  const current = await raster.getAttribute('src')
  expect(current).toBeTruthy()
  const tool = page.getByTestId('mobile-tool-volumeOrientation')
  const icon = tool.locator('[data-orientation-face-icon]')
  await expect(cube).toHaveText('A')
  await holdNextDecodedImage(raster)
  await tool.tap()
  await page.getByTestId('mobile-tool-volume-orientation-L').tap()
  await expect.poll(() => attachment).toBe(true)
  await expect(raster).toHaveAttribute('src', current!)
  await expect(cube).toHaveText('A')
  await expect(icon).toHaveText('A')
  waiting = false
  for (const deliver of held.splice(0)) deliver()
  const decoded = page.locator('img.viewer-image-preload[data-test-decoded="yes"]')
  await expect(decoded).toHaveCount(1)
  await expect(raster).toHaveAttribute('src', current!)
  await expect(cube).toHaveText('A')
  await expect(icon).toHaveText('A')
  await decoded.dispatchEvent('load')
  await expect(raster).not.toHaveAttribute('src', current!)
  await expect(cube).toHaveText('L')
  await expect(icon).toHaveText('L')
})

test('volume mode follows the decoded image when an older image is still visible', async ({ page }) => {
  await openMobileVolume(page)
  const raster = page.locator('img.viewer-image-buffer--active:visible').first()
  const current = await raster.getAttribute('src')
  expect(current).toBeTruthy()
  const showModes = page.getByTestId('mobile-tool-color')
  await showModes.tap()
  const surface = page.getByTestId('mobile-volume-render-mode').filter({ hasText: 'Surface' })
  await expect(surface).toHaveAttribute('aria-checked', 'false')
  await holdNextDecodedImage(raster)
  await surface.tap()
  const decoded = page.locator('img.viewer-image-preload[data-test-decoded="yes"]')
  await expect(decoded).toHaveCount(1)
  await showModes.tap()
  await expect(raster).toHaveAttribute('src', current!)
  await expect(surface).toHaveAttribute('aria-checked', 'false')
  await decoded.dispatchEvent('load')
  await expect(raster).not.toHaveAttribute('src', current!)
  await expect(surface).toHaveAttribute('aria-checked', 'true')
})

test('PET volume offers VR and MIP without CT-only presets, material or bed controls', async ({ page }) => {
  const cube = await openMobileVolume(page, 'e2e-pet-series')
  await expect(page.getByTestId('mobile-tool-volumeRemoveBed')).toHaveCount(0)
  await expect(page.getByTestId('mobile-tool-volumeParams')).toHaveCount(0)
  await fullyReachable(page.getByTestId('mobile-tool-volumeClip'))
  const mode = page.getByTestId('mobile-volume-render-mode')
  const open = page.getByTestId('mobile-tool-color')
  const raster = page.locator('img.viewer-image-buffer--active:visible').first()
  for (const text of ['MIP', 'VR']) {
    const current = await raster.getAttribute('src')
    expect(current).toBeTruthy()
    await open.tap()
    await expect(mode).toHaveCount(2)
    await expect(page.getByTestId('mobile-volume-preset')).toHaveCount(0)
    const next = mode.filter({ hasText: text })
    await expect(next).toHaveAttribute('aria-checked', 'false')
    await holdNextDecodedImage(raster)
    await next.tap()
    const decoded = page.locator('img.viewer-image-preload[data-test-decoded="yes"]')
    await expect(decoded).toHaveCount(1)
    await open.tap()
    await expect(raster).toHaveAttribute('src', current!)
    await expect(next).toHaveAttribute('aria-checked', 'false')
    await decoded.dispatchEvent('load')
    await expect(raster).not.toHaveAttribute('src', current!)
    await expect(next).toHaveAttribute('aria-checked', 'true')
    await page.locator('.mobile-shell__sheet-close').tap()
    await expect(cube).toHaveText('A')
  }
})

test('MR volumes use MR presets and omit bone surface controls', async ({ page }) => {
  await openMobileVolume(page, 'e2e-mr-series')
  await expect(page.getByTestId('mobile-tool-volumeRemoveBed')).toHaveCount(0)
  await page.getByTestId('mobile-tool-color').tap()
  await expect(page.getByTestId('mobile-volume-render-mode')).toHaveCount(0)
  await expect(page.getByTestId('mobile-volume-projection')).toContainText('VR')
  await expect(page.getByTestId('mobile-volume-preset').locator('strong')).toHaveText(['MR-Default', 'MR-MIP', 'MR-Angio'])
})

for (const scenario of ['MR volume', 'CT surface'] as const) {
  test(`3D preset tracks the image after decoding the next ${scenario}`, async ({ page }) => {
    const mr = scenario === 'MR volume'
    await openMobileVolume(page, mr ? 'e2e-mr-series' : undefined)
    const raster = page.locator('img.viewer-image-buffer--active:visible').first()
    const tools = page.getByTestId('mobile-tool-color')
    if (!mr) {
      const initial = await raster.getAttribute('src')
      await tools.tap()
      await page.getByTestId('mobile-volume-render-mode').filter({ hasText: 'Surface' }).tap()
      await expect(raster).not.toHaveAttribute('src', initial!)
    }
    const original = await raster.getAttribute('src')
    expect(original).toBeTruthy()
    await tools.tap()
    const options = page.getByTestId('mobile-volume-preset')
    const current = options.filter({ hasText: mr ? 'MR-Default' : 'Bone' })
    const next = options.filter({ hasText: mr ? 'MR-MIP' : 'Soft Tissue' })
    await expect(current).toHaveAttribute('aria-checked', 'true')
    await expect(next).toHaveAttribute('aria-checked', 'false')
    await holdNextDecodedImage(raster)
    await next.tap()
    const decoded = page.locator('img.viewer-image-preload[data-test-decoded="yes"]')
    await expect(decoded).toHaveCount(1)
    await tools.tap()
    await expect(raster).toHaveAttribute('src', original!)
    await expect(current).toHaveAttribute('aria-checked', 'true')
    await expect(next).toHaveAttribute('aria-checked', 'false')
    if (mr) await expect(page.getByTestId('mobile-volume-projection')).toContainText('VR')
    await decoded.dispatchEvent('load')
    await expect(raster).not.toHaveAttribute('src', original!)
    await expect(current).toHaveAttribute('aria-checked', 'false')
    await expect(next).toHaveAttribute('aria-checked', 'true')
    if (mr) await expect(page.getByTestId('mobile-volume-projection')).toContainText('MIP')
  })
}

test('an unopened panel does not compete with the first slice and a late import respects Back', async ({ page }) => {
  const panel = /\/(?:MobileSettingsOverlay|PacsBrowserDialog|MtfCurveDialog)(?:-[^/]+[.](?:js|css)|[.]vue)$/
  const started: string[] = []
  page.on('request', request => {
    const { pathname } = new URL(request.url())
    if (panel.test(pathname)) started.push(pathname)
  })
  const requests: string[] = []
  let resume!: () => void
  const gate = new Promise<void>(resolve => { resume = resolve })
  // Hold the dev module, or the real CSS load notification used by the
  // production import. WebKit can bypass route handlers for preloads.
  await page.route(url => panel.test(url.pathname) && url.pathname.endsWith('.vue') &&
    !url.searchParams.has('type'), async route => {
    requests.push(new URL(route.request().url()).pathname)
    await gate
    await route.continue()
  })
  try {
    await page.goto('/m')
    await uploadStudy(page)
    const slider = page.getByTestId('mobile-slice-range')
    await expect(slider).toBeEnabled()
    await expect(page.locator('canvas.viewer-numeric-slice:visible, img.viewer-image-buffer--active:visible').first()).toBeVisible()
    const initial = await slider.inputValue()
    expect(started).toEqual([])
    const loaded = await page.evaluate(() => performance.getEntriesByType('resource')
      .map(entry => new URL(entry.name).pathname))
    expect(loaded.filter(path => panel.test(path))).toEqual([])
    expect(requests).toEqual([])
    await page.evaluate(() => {
      document.addEventListener('load', function hold(event) {
        const link = event.target
        if (!(link instanceof HTMLLinkElement) || link.rel !== 'stylesheet' ||
            !/\/MobileSettingsOverlay-[^/]+[.]css$/.test(new URL(link.href).pathname)) return
        event.stopImmediatePropagation()
        document.removeEventListener('load', hold, true)
        link.dataset.delayPanel = 'loaded'
        window.addEventListener('release-settings', () => link.dispatchEvent(new Event('load')), { once: true })
      }, true)
    })
    const settings = page.getByTestId('mobile-settings-button')
    await settings.tap()
    await fullyReachable(page.getByTestId('mobile-dialog-cancel'))
    const styles = page.locator('link[data-delay-panel="loaded"]')
    await expect.poll(async () => requests.length + await styles.count()).toBe(1)
    if (requests.length) expect(requests[0]).toContain('MobileSettingsOverlay')
    await page.getByTestId('mobile-dialog-cancel').tap()
    await expect(page.getByTestId('mobile-dialog-wait')).toBeHidden()
    if (requests.length) {
      const response = page.waitForResponse(r => new URL(r.url()).pathname === requests[0])
      resume()
      expect((await response).ok()).toBe(true)
    } else {
      await page.evaluate(() => window.dispatchEvent(new Event('release-settings')))
    }
    await fullyReachable(settings)
    await expect(page.getByTestId('mobile-settings-close')).toBeHidden()
    await settings.tap()
    await page.getByTestId('mobile-settings-close').tap()
    await fullyReachable(settings)
    await expect(slider).toHaveValue(initial)
    expect(requests.length + await styles.count()).toBe(1)
  } finally {
    resume()
  }
})

// Dev builds have no hashed chunks. An extra static dependency exercises the
// same browser failure and retry path there without replacing any UI code.
for (const kind of ['script', 'stylesheet']) {
  test('a temporary ' + kind + ' failure allows one explicit settings retry without losing the loaded slice', async ({ page }) => {
    const requested: number[] = []
    const uploads: string[] = []
    page.on('request', request => {
      if (request.method() === 'POST' && new URL(request.url()).pathname === '/api/v1/dicom/upload') uploads.push(request.url())
    })
    const target = kind === 'script' ? 'assets/mobileSettings-11111111.js' : 'assets/mobileSettings-11111111.css'
    await page.route('**/' + target, route => {
      const status = requested.length ? 200 : 503
      requested.push(status)
      return route.fulfill({
        status, headers: { 'cache-control': 'no-store' },
        contentType: kind === 'script' ? 'text/javascript' : 'text/css',
        body: status === 503 ? '' : kind === 'script' ? 'export {}' : '.retry-sample { opacity: 1 }'
      })
    })
    await page.goto('/m')
    await uploadStudy(page)
    const slider = page.getByTestId('mobile-slice-range')
    await expect(slider).toBeEnabled()
    const pixels = page.locator('canvas.viewer-numeric-slice:visible, img.viewer-image-buffer--active:visible').first()
    await expect(pixels).toBeVisible()
    const first = await slider.inputValue()
    await page.evaluate(fixture => {
      const key = 'viewer-pane-assets'
      const meta = document.head.querySelector<HTMLMetaElement>(`meta[name="${key}"]`) ?? document.createElement('meta')
      const data = meta.content ? JSON.parse(meta.content) : { files: [], panes: { MobileSettingsOverlay: [] } }
      data.panes.MobileSettingsOverlay.push(data.files.push(fixture) - 1)
      meta.name = key
      meta.content = JSON.stringify(data)
      if (!meta.isConnected) document.head.appendChild(meta)
    }, target)
    await page.getByTestId('mobile-settings-button').tap()
    const retry = page.getByTestId('mobile-dialog-retry')
    await fullyReachable(retry)
    expect(requested).toEqual([503])
    await retry.tap()
    const close = page.getByTestId('mobile-settings-close')
    await fullyReachable(close)
    expect(requested).toEqual([503, 200])
    await close.tap()
    await expect(slider).toHaveValue(first)
    await expect(pixels).toBeVisible()
    expect(uploads).toHaveLength(1)
  })
}
