import { execFileSync } from 'node:child_process'
import { expect, test, type Locator } from '@playwright/test'
import { serverRoot, serverPython } from './support/checkoutPaths'
import { confirmWebUpload } from './web-upload'

// Keep the expected point independent of MprPlaneInfo. Read the actual decoded
// white fiducials, including letterboxing, rather than repeating its transform.
async function readOffsets(pane: Locator) {
  return pane.evaluate(root => {
    const visible = [...root.querySelectorAll<HTMLCanvasElement | HTMLImageElement>(
      'canvas.viewer-numeric-slice, img.viewer-image-buffer--active'
    )].filter(e => e.getBoundingClientRect().width > 0 && getComputedStyle(e).visibility !== 'hidden')
    const src = visible[0]
    if (!src) return null
    const width = src instanceof HTMLImageElement ? src.naturalWidth : src.width
    const height = src instanceof HTMLImageElement ? src.naturalHeight : src.height
    const rect = src.getBoundingClientRect()
    const scale = Math.min(rect.width / width, rect.height / height)
    if (!width || !height || !scale || Math.abs(rect.width - scale * width) > 1 ||
        Math.abs(rect.height - scale * height) > 1) return null
    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    const ctx = canvas.getContext('2d')!
    ctx.drawImage(src, 0, 0)
    const values = ctx.getImageData(0, 0, width, height).data
    const centers = [[0, 0, 0], [0, 0, 0]]
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const i = 4*(y*width+x)
        if (values[i+3] < 192 || values[i] < 127 || values[i+1] < 127 || values[i+2] < 127) continue
        if ((x < width/2) !== (y < height/2)) continue
        const sum = centers[Number(x > width/2)]
        sum[0] += x+.5
        sum[1] += y+.5
        sum[2]++
      }
    }
    const shapes = [root.querySelector('ellipse[data-voi-id="marker"]'), root.querySelector('[data-region-id="threshold"]')]
    if (centers.some(v => v[2] < 9) || shapes.some(e => !e)) return null
    return centers.map(([x, y, n], i) => {
      const shape = shapes[i]!.getBoundingClientRect()
      const dx = shape.left + shape.width/2 - (rect.left + rect.width/2 + (x/n - width/2) * scale)
      const dy = shape.top + shape.height/2 - (rect.top + rect.height/2 + (y/n - height/2) * scale)
      return Math.hypot(dx, dy)
    })
  })
}

test('mobile MPR keeps VOI and threshold regions centered on the same two fiducials across rotations', async ({ page, isMobile }, info) => {
  test.skip(!isMobile, 'Rotating phone layout')
  const folder = info.outputPath('fiducials')
  execFileSync(serverPython, ['-B', '-c', `
import numpy as np
import sys
from pathlib import Path
from tests.support.dicom_phantoms import write_ct_series
z, y, x = np.mgrid[-20:21, -40:41, -80:81]
on_edge = np.abs(np.abs([3*z, 1.5*y, .75*x]) - 18) <= 2.4
a = np.where(on_edge.sum(axis=0) >= 2, 980, -980).astype(np.int16)
write_ct_series(Path(sys.argv[1]), a, spacing_zyx_mm=(3, 1.5, .75))
`, folder], { cwd: serverRoot })
  const portrait = {width: 390, height: 844}
  await page.setViewportSize(portrait)
  await page.goto('/m')
  const chooser = page.waitForEvent('filechooser')
  await page.getByTestId('mobile-load-local').tap()
  await (await chooser).setFiles(folder)
  await confirmWebUpload(page)
  if (!await page.getByTestId('mobile-open-mpr').isVisible()) await page.getByTestId('mobile-title-series-button').tap()
  await page.getByTestId('mobile-open-mpr').tap()
  const pane = page.getByTestId('mobile-mpr-primary')
  const numeric = process.env.VITE_CLIENT_SLICE_RENDERING === '1'
  await expect(pane.locator(numeric ? 'canvas.viewer-numeric-slice' : 'img.viewer-image-buffer--active').first()).toBeVisible()
  await page.getByTestId('mobile-more-button').tap()
  await page.getByTestId('mobile-sheet-tab-segmentation').tap()
  page.once('dialog', async dialog => {
    expect(dialog.message()).toMatch(/旧版分割文件|older file/i)
    await dialog.accept()
  })
  const select = page.waitForEvent('filechooser')
  await page.getByTestId('mpr-segmentation-import').tap()
  const payload = {
    kind: 'dicomvision.mpr-segmentation', version: 1,
    items: {
      thresholdRegions: [{
        id: 'threshold', label: 'Threshold', enabled: true, color: '#ff00ff',
        thresholdMode: 'hu', thresholdHu: 42, thresholdPercentile: 80, componentMode: 'all',
        box: {
          centerWorld: [78,78,60], rowWorld: [0,1,0], colWorld: [1,0,0], normalWorld: [0,0,1],
          widthMm: 12, heightMm: 12, depthMm: 5, sourceViewport: 'mpr-ax'
        }
      }],
      voiSpheres: [{id:'marker', label:'Marker', enabled:true, centerWorld:[42,42,60], radiusMm:6, color:'#00ffff'}]
    }
  }
  await (await select).setFiles({
    name:'marker.dvsseg.json', mimeType:'application/json', buffer:Buffer.from(JSON.stringify(payload))
  })
  await expect(page.getByTestId('mpr-threshold-select-threshold')).toBeVisible()
  await page.locator('.mobile-shell__sheet-close').tap()
  for (const size of [portrait, {width: 844, height: 390}, {width: 568, height: 320}, portrait]) {
    await page.setViewportSize(size)
    await expect.poll(async () => {
      // With reference views and a tool rail the primary pane can remain
      // taller than it is wide. Wait for the real layout before testing pixels.
      const bounds = await pane.boundingBox()
      const tools = await page.locator('.mobile-shell__toolbar').boundingBox()
      if (!bounds || !tools || !bounds.width || !bounds.height) return false
      return size.width > size.height
        ? bounds.height >= size.height - 1 && bounds.x + bounds.width <= tools.x + 1
        : bounds.width > tools.width / 2 && bounds.y + bounds.height <= tools.y + 1
    }).toBe(true)
    await expect.poll(async () => {
      const offsets = await readOffsets(pane)
      return offsets ? Math.max(...offsets) : Infinity
    }).toBeLessThan(.8)
  }
})
