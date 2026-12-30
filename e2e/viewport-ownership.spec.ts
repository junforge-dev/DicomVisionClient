import { expect, test, type Page } from '@playwright/test'
import { fixturePath } from './support/fixturePath'
import { confirmWebUpload } from './web-upload'

// A previously scheduled resize can paint the next source. Pause at the
// moment a callback runs, including callbacks queued before the tab switch.
async function installFrameGate(page: Page) {
  await page.addInitScript(() => {
    const raf = window.requestAnimationFrame.bind(window)
    const cancel = window.cancelAnimationFrame.bind(window)
    const held = new Map<number, FrameRequestCallback>()
    let paused = false
    window.addEventListener('pause-presentation', () => { paused = true })
    window.addEventListener('resume-presentation', () => {
      paused = false
      held.forEach((cb, token) => raf(time => {
        if (held.delete(token)) cb(time)
      }))
    })
    window.requestAnimationFrame = callback => {
      const id = raf(time => {
        if (paused) held.set(id, callback)
        else callback(time)
      })
      return id
    }
    window.cancelAnimationFrame = token => {
      if (!held.delete(token)) cancel(token)
    }
  })
}

/** Let the next image reach the browser but hold its presentation callback.
 * This makes the interval between tab activation and the first new frame
 * testable without sleeps, backend changes or a particular GPU speed.
 */
async function holdPresentation(page: Page, numeric: boolean) {
  await page.evaluate(isCanvas => {
    if (isCanvas) {
      window.dispatchEvent(new Event('pause-presentation'))
    } else {
      const loaded = new Set<HTMLImageElement>()
      const hold = (e: Event) => {
        if (e.target instanceof HTMLImageElement && e.target.matches('.viewer-image-buffer')) {
          loaded.add(e.target)
          e.stopImmediatePropagation()
          e.target.dataset.loadHeld = 'true'
        }
      }
      document.addEventListener('load', hold, true)
      window.addEventListener('resume-presentation', () => {
        document.removeEventListener('load', hold, true)
        for (const image of loaded) {
          delete image.dataset.loadHeld
          if (image.isConnected) image.dispatchEvent(new Event('load'))
        }
      }, { once: true })
    }
  }, numeric)
}

for (const kind of ['Stack', 'MPR']) {
  test(kind + ' cannot present the previous patient under a new tab', async ({ page, isMobile }) => {
    await installFrameGate(page)
    await page.goto(isMobile ? '/m' : '/')
    if (!isMobile) {
      await page.locator('.app-initial-locale').getByRole('button', { name: /English/ }).click()
      await page.getByRole('button', { name: 'Upload DICOM', exact: true }).click()
    }
    const picker = page.waitForEvent('filechooser')
    if (isMobile) await page.getByTestId('mobile-load-local').tap()
    else await page.getByRole('button', { name: /Upload Folder/ }).click()
    await (await picker).setFiles(fixturePath('e2e-frame-owners'))
    await confirmWebUpload(page)
    // The multi-study phone importer opens the series sheet after first paint.
    if (isMobile) await expect(page.getByTestId('mobile-series-selector')).toHaveCount(2)
    const corners = page.locator('.viewer-corner-overlay:visible')
    const pixels = page.locator('img.viewer-image-buffer--active:visible, canvas.viewer-numeric-slice:visible')
    const count = kind === 'MPR' ? 3 : 1
    const phoneControl = async (name: string) => {
      const series = page.getByTestId('mobile-series-selector').filter({ hasText: 'Frame ' + name })
      if (!await series.isVisible()) await page.getByTestId('mobile-title-series-button').tap()
      if (await series.getAttribute('aria-expanded') !== 'true') await series.tap()
      return page.getByTestId('mobile-open-' + kind.toLowerCase())
    }
    const ready = async (name: string) => {
      await expect(pixels).toHaveCount(count)
      await expect(corners.first()).toContainText('Owner' + name)
      // Read the actual displayed pixel buffer, independently of its tab,
      // viewport ID and patient label. Each plane has an asymmetric marker.
      await expect.poll(() => pixels.evaluateAll(nodes => nodes.map(node => {
        const sample = document.createElement('canvas')
        sample.width = sample.height = 96
        const ctx = sample.getContext('2d')!
        ctx.drawImage(node as HTMLImageElement | HTMLCanvasElement, 0, 0, 96, 96)
        const rgba = ctx.getImageData(0, 0, 96, 96).data
        let weight = 0
        let horizontal = 0
        for (let i = 0; i < rgba.length; i += 4) {
          if (rgba[i] < 96) continue
          weight++
          horizontal += (i / 4) % 96
        }
        const x = horizontal / weight
        return x < 40 ? 'A' : x > 56 ? 'B' : 'indeterminate'
      }))).toEqual(Array(count).fill(name))
    }
    for (const name of ['B', 'A']) {
      if (isMobile) {
        await (await phoneControl(name)).tap()
      } else {
        await page.locator('.series-list-card').filter({ hasText: 'Frame ' + name }).locator('> button').first().dblclick()
        await expect(corners.first()).toContainText('Owner' + name)
        if (kind === 'MPR') await page.getByRole('button', { name: 'MPR', exact: true }).first().click()
      }
      await ready(name)
    }

    const previous = await pixels.evaluateAll(els => els.map(el => el.getAttribute('data-view-id')))
    const numeric = previous.every(Boolean)
    const target = isMobile
      ? await phoneControl('B')
      : page.getByRole('tablist').getByRole('tab').filter({ hasText: 'OwnerB' }).filter({ hasText: new RegExp(kind, 'i') })
    await target.focus()
    if (numeric) await page.evaluate(() => window.dispatchEvent(new Event('slice-gpu-restored')))
    await holdPresentation(page, numeric)
    try {
      await page.keyboard.press('Enter')
      if (numeric) {
        await expect.poll(() => page.locator('canvas.viewer-numeric-slice')
          .evaluateAll((els, ids) => els.filter(el => !ids.includes(el.getAttribute('data-view-id'))).length, previous)).toBe(count)
      } else {
        // A second render may already be preloading into a back buffer.
        // Each pane must have held its active image and no buffer may be visible.
        const held = page.locator('img.viewer-image-buffer--active[data-load-held]')
        await expect(held).toHaveCount(count)
        await expect(page.locator('img.viewer-image-buffer:visible')).toHaveCount(0)
        await expect(page.locator('img[data-load-held]:not([hidden])')).toHaveCount(0)
      }
      await expect(pixels).toHaveCount(0)
      await expect(corners.filter({ hasText: 'OwnerA' })).toHaveCount(0)
    } finally {
      await page.evaluate(() => window.dispatchEvent(new Event('resume-presentation')))
    }
    await ready('B')
  })
}
