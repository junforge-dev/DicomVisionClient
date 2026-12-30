import { readFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { expect, test } from '@playwright/test'
import { serverPython, serverRoot } from './support/checkoutPaths'
import { confirmWebUpload } from './web-upload'

test('an inclusive CT upper limit binds to its physical region through a save and reopen', async ({ page, isMobile }, info) => {
  const commands: Array<Record<string, unknown>> = []
  const commits: Array<Record<string, unknown>> = []
  let useWrongVolume = false
  let rejections = 0
  const versions = new Set<string>()
  let offline = false
  let disconnect: () => Promise<void> = async () => { throw new Error('No active test socket') }
  await page.routeWebSocket(/\/socket\.io\//, client => {
    if (offline) return client.close({ code: 1012 })
    const server = client.connectToServer()
    disconnect = async () => { await Promise.all([client.close({ code: 1012 }), server.close()]) }
    client.onMessage(payload => {
      if (typeof payload === 'string' && payload.includes('"opType":"mprSegmentation"')) {
        const start = payload.indexOf('["view_operation",')
        if (start >= 0) {
          const command = JSON.parse(payload.slice(start))[1]
          commands.push(command.mprSegmentationConfig)
          versions.add(command.expectedSegmentationDataVersion)
          if (command.actionType === 'end') commits.push(command.mprSegmentationConfig)
          if (useWrongVolume && command.expectedSegmentationDataVersion) {
            if (command.actionType === 'end') rejections++
            payload = payload.replace(command.expectedSegmentationDataVersion, 'volume::' + '0'.repeat(64))
          }
        }
      }
      server.send(payload)
    })
  })
  const source = info.outputPath('three-level-hu')
  execFileSync(serverPython, ['-c', `
import sys
from pathlib import Path
import numpy as np
from tests.support.dicom_phantoms import write_ct_series

z, y, x = np.indices((31, 31, 31)) - 15
inner = (abs(x) <= 1) & (abs(y) <= 1) & (abs(z) <= 1)
outer = (abs(x) <= 2) & (abs(y) <= 2) & (abs(z) <= 1)
# This one centre distinguishes a stale -400 setting from -100.0001.
sentinel = (z == 0) & (x == 4) & (y == 0)
pixels = np.select([inner, outer, sentinel], [201, 200, -200], default=-100)
write_ct_series(Path(sys.argv[1]), pixels, spacing_zyx_mm=(2., 2., 2.))
`, source], { cwd: serverRoot })
  if (isMobile) await page.setViewportSize({ width: 320, height: 568 })
  await page.goto(isMobile ? '/m' : '/')
  if (!isMobile) {
    await page.locator('.app-initial-locale').getByRole('button', { name: /简体中文/ }).click()
    await page.getByRole('button', { name: '上传 DICOM', exact: true }).click()
  }
  const chooser = page.waitForEvent('filechooser')
  await (isMobile ? page.getByTestId('mobile-load-local') : page.getByRole('button', { name: /上传文件夹/ })).click()
  await (await chooser).setFiles(source)
  await confirmWebUpload(page, isMobile)
  if (isMobile) {
    await page.getByTestId('mobile-open-mpr').click()
  } else {
    await page.locator('.series-list-card > button').first().dblclick()
    await page.getByRole('button', { name: 'MPR', exact: true }).click()
  }

  const pane = isMobile ? page.getByTestId('mobile-mpr-primary') : page.locator('[data-viewport-key="mpr-ax"]').first()
  await expect(pane.locator('canvas.viewer-numeric-slice:visible, img.viewer-image-buffer--active:visible').first()).toBeVisible()
  if (isMobile) {
    await page.getByTestId('mobile-more-button').click()
    await page.getByTestId('mobile-sheet-tab-segmentation').click()
  } else {
    await page.getByTitle('阈值分割 选项', { exact: true }).click()
  }

  const region = {
    id: 'interval', label: 'test', enabled: true, color: '#cc0033',
    thresholdMode: 'hu', thresholdHu: -100, thresholdPercentile: 80, componentMode: 'all',
    box: {
      centerWorld: [30, 30, 30], rowWorld: [1, 0, 0], colWorld: [0, 1, 0], normalWorld: [0, 0, 1],
      widthMm: 20, heightMm: 20, depthMm: 10, sourceViewport: 'mpr-ax'
    }
  }
  page.once('dialog', dialog => dialog.accept())
  async function load(payload: object) {
    const file = page.waitForEvent('filechooser', { timeout: 5000 })
    await page.getByTestId('mpr-segmentation-import').click()
    await (await file).setFiles({
      name: 'test.dvsseg.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(payload))
    })
  }
  await load({ kind: 'dicomvision.mpr-segmentation', version: 1, items: { thresholdRegions: [region] } })
  const metrics = page.getByTestId('mpr-threshold-metrics-interval')
  const expectCount = async (n: number) => {
    await expect(metrics.getByText(String(n), { exact: true })).toBeVisible()
    await expect(metrics).toContainText((n * 0.008).toFixed(2) + ' cm3')
    await expect(page.getByTestId('mpr-segmentation-processing')).toHaveCSS('opacity', '0')
  }
  // The lower boundary excludes the background. The upper one includes all 48 outer centres.
  await expectCount(75)
  // Excluding the central 3×3×3 cube leaves a ring in the current axial plane.
  const mask = () => pane.getByTestId('viewport-segmentation-highlight').first().evaluate(node => {
    const canvas = node as HTMLCanvasElement
    const ctx = canvas.getContext('2d')!
    const w = canvas.width
    const h = canvas.height
    const data = ctx.getImageData(0, Math.floor(h / 2), w, 1).data
    const marked = (i: number) => (data[4 * i + 3] ?? 0) !== 0
    let total = 0
    for (let i = 0; i < w; i++) if (marked(i)) total++
    return { centre: marked(Math.floor(w / 2)), painted: total > 0 }
  })
  await expect.poll(mask).toEqual({ centre: true, painted: true })
  const upper = page.getByTestId('mpr-hu-upper')
  await expect(upper).toBeVisible()
  await upper.evaluate(el => el.scrollIntoView({ block: 'center' }))
  const fieldLabel = page.locator('.mpr-segmentation-panel__adjust-row--threshold .mpr-segmentation-panel__adjust-label')
  await expect.poll(() => fieldLabel.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
  await page.screenshot({ path: info.outputPath('panel-portrait.png') })
  await upper.fill('-100')
  await expect(page.getByTestId('mpr-hu-upper-apply')).toBeDisabled()
  await upper.fill('200')
  await page.getByTestId('mpr-hu-upper-apply').click()
  await expectCount(48)
  await expect.poll(mask).toEqual({ centre: false, painted: true })
  await expect(page.getByTestId('mpr-threshold-summary-primary-interval')).toContainText('-100 < HU ≤ 200')
  if (isMobile) {
    await page.setViewportSize({ width: 568, height: 320 })
    await upper.evaluate(el => el.scrollIntoView({ block: 'center' }))
    await page.screenshot({ path: info.outputPath('panel-landscape.png') })
    await expect(upper).toHaveValue('200')
    await expectCount(48)
  }
  await page.getByTestId('mpr-segmentation-export').click()
  const submit = page.getByTestId('mpr-segmentation-export-confirm-submit')
  await expect(submit).toBeEnabled()
  const [download] = await Promise.all([page.waitForEvent('download', { timeout: 6000 }), submit.click()])
  const file = info.outputPath('saved.dvsseg.json')
  await download.saveAs(file)
  const saved = JSON.parse(readFileSync(file, 'utf8'))
  expect(saved.source.dataVersion).toMatch(/^volume::[a-f0-9]{64}$/)
  expect(saved.version).toBe(2)
  expect(saved.source.intensityUnit).toBe('HU')
  expect(saved.items.thresholdRegions[0]).toMatchObject({ upperThreshold: 200, thresholdHu: -100 })
  await page.getByTestId('mpr-hu-upper-clear').click()
  await expectCount(75)
  await expect.poll(mask).toEqual({ centre: true, painted: true })
  await page.getByTestId('mpr-threshold-delete-interval').click()
  await expect(metrics).toHaveCount(0)
  await expect.poll(() => commands.some(c => Array.isArray(c.thresholdRegions) && !c.thresholdRegions.length)).toBe(true)
  for (const command of commands) {
    expect(command).not.toHaveProperty('lowerValue')
    expect(command).not.toHaveProperty('upperValue')
    expect(command).not.toHaveProperty('supportsUpperThreshold')
    expect(command).not.toHaveProperty('supportsDataVersionCheck')
  }
  await load(saved)
  await expectCount(48)
  await expect.poll(mask).toEqual({ centre: false, painted: true })
  await expect(upper).toHaveValue('200')

  // With an upper bound below zero the first digits "-1" and "-10" are
  // invalid prefixes. Never clamp them to a neighbouring, plausible HU.
  const lower = page.locator('.mpr-segmentation-panel__adjust-row--threshold input[type=number]')
  const setLower = async (v: string) => {
    await lower.fill(v)
    await lower.press('Tab')
    await expect(lower).toHaveValue(v)
    await expect(page.getByTestId('mpr-segmentation-processing')).toHaveCSS('opacity', '0')
  }
  await setLower('-500')
  await expectCount(578)
  const setUpper = async (v: string) => {
    await upper.fill(v)
    await page.getByTestId('mpr-hu-upper-apply').click()
    await expect(upper).toHaveValue(v)
    await expect(page.getByTestId('mpr-segmentation-processing')).toHaveCSS('opacity', '0')
  }
  await setUpper('-100')
  await expectCount(530)
  await expect.poll(mask).toEqual({ centre: false, painted: true })
  const begin = commits.length
  await lower.fill('')
  if (isMobile) {
    await lower.pressSequentially('100.25')
    await expect(lower).toHaveValue('100.25')
    await page.getByTestId('mpr-hu-lower-sign').tap()
  } else {
    await lower.pressSequentially('-100.25')
    await lower.press('Tab')
  }
  await expect(lower).toHaveValue('-100.25')
  await expect.poll(() => commits.length).toBeGreaterThan(begin)
  for (const command of commits.slice(begin)) {
    expect(command.thresholdRegions).toMatchObject([
      { id: 'interval', thresholdHu: -100.25, thresholdValue: -100.25, upperThreshold: -100 }
    ])
  }
  await expectCount(529)
  await expect(page.getByTestId('mpr-threshold-summary-primary-interval')).toContainText('-100.25 < HU ≤ -100')
  await lower.fill('-100')
  await expect(lower).toHaveAttribute('aria-invalid', 'true')
  await lower.press('Tab')
  await expect(lower).toHaveValue('-100.25')
  await expectCount(529)
  // Removing only the upper limit must not move -100.25 up to -100.
  // The 529 centres at exactly -100 would silently disappear.
  const beforeClear = commits.length
  await page.getByTestId('mpr-hu-upper-clear').click()
  await expectCount(604)
  await expect(lower).toHaveValue('-100.25')
  await expect.poll(() => commits.length).toBeGreaterThan(beforeClear)
  const cleared = (commits.at(-1)!.thresholdRegions as unknown[])[0]
  expect(cleared).toMatchObject({ thresholdHu: -100.25, thresholdValue: -100.25 })
  expect(cleared).not.toHaveProperty('upperThreshold')
  const checkRepaint = async (input: typeof lower, resize = false) => {
    // Hold the completion notification of the next remote plane. Progress
    // from the server can finish well before the browser presents the bitmap.
    await expect(input).toBeEditable()
    const hold = await page.evaluateHandle(() => {
      const pending = new Set<HTMLImageElement>()
      const delay = (event: Event) => {
        const image = event.target
        if (!(image instanceof HTMLImageElement) || !image.closest('[data-testid="mobile-mpr-primary"]')) return
        event.stopImmediatePropagation()
        pending.add(image)
      }
      document.addEventListener('load', delay, true)
      return {
        ready: () => pending.size > 0,
        release: () => {
          document.removeEventListener('load', delay, true)
          for (const image of pending) image.dispatchEvent(new Event('load'))
        }
      }
    })
    try {
      if (resize) {
        await input.fill('225.5')
        await expect(input).toHaveAttribute('aria-invalid', 'true')
        await page.setViewportSize({ width: 390, height: 844 })
      } else {
        await input.fill('-400')
        await input.press('Tab')
      }
      await expect.poll(() => hold.evaluate(gate => gate.ready())).toBe(true)
      await expect(input).toBeDisabled()
      await expect(page.getByTestId('mpr-hu-lower-sign').first()).toBeDisabled()
    } finally {
      await hold.evaluate(gate => gate.release())
      await hold.dispose()
    }
    await expect(input).toBeEditable()
    await expect(input).toHaveValue(resize ? '225.5' : '-400')
  }
  const remotePhone = isMobile && await pane.locator('img.viewer-image-buffer--active:visible').count() > 0
  if (remotePhone) await checkRepaint(lower)
  else await setLower('-400')
  await expectCount(605)
  await expect(page.getByTestId('mpr-threshold-summary-primary-interval')).toContainText('HU > -400')
  expect(await lower.evaluate(el => (el as HTMLInputElement).validity.valid)).toBe(true)
  for (const value of ['-100.0001', '-100.25']) {
    await setLower(value)
    await expectCount(604)
    await expect(page.getByTestId('mpr-threshold-summary-primary-interval')).toContainText('HU > ' + value)
    expect(await lower.evaluate(el => (el as HTMLInputElement).validity.valid)).toBe(true)
  }
  // A rejected edit must not leave a plausible count or create an
  // export labelled with the newly presented volume. Exercise a real
  // rejection on the socket route, then check an intentional fresh edit.
  expect([...versions]).toEqual([saved.source.dataVersion])
  useWrongVolume = true
  await lower.fill('-100')
  await lower.press('Tab')
  const alert = page.getByTestId('mpr-segmentation-rejection')
  await expect(alert).toBeVisible()
  expect(rejections).toBeGreaterThan(0)
  await expect(page.getByTestId('mpr-segmentation-processing')).toHaveCSS('opacity', '0')
  await expect(page.getByTestId('mpr-segmentation-export')).toBeDisabled()
  await expect(metrics.getByText('604', { exact: true })).toHaveCount(0)
  useWrongVolume = false
  await setLower('-100.25')
  await expect(alert).toHaveCount(0)
  await expectCount(604)
  const downloadV1 = page.waitForEvent('download')
  await page.getByTestId('mpr-segmentation-export').click()
  await page.getByTestId('mpr-segmentation-export-confirm-submit').click()
  const v1 = info.outputPath('lower-only.dvsseg.json')
  await (await downloadV1).saveAs(v1)
  const lowerOnly = JSON.parse(readFileSync(v1, 'utf8'))
  expect(lowerOnly.version).toBe(1)
  expect(lowerOnly.items.thresholdRegions[0]).toMatchObject({ thresholdHu: -100.25, thresholdValue: -100.25 })
  await page.getByTestId('mpr-threshold-delete-interval').click()
  await expect(metrics).toHaveCount(0)
  await load(lowerOnly)
  await expectCount(604)
  await expect(lower).toHaveValue('-100.25')
  await setUpper('-100')
  await expectCount(529)
  if (isMobile) {
    await page.locator('.mobile-shell__sheet-close').click()
    await page.getByTestId('mobile-tool-segmentation').click()
    const inline = page.getByTestId('mobile-segmentation-threshold-input')
    const holder = page.getByTestId('mobile-segmentation-threshold-control')
    await expect(inline).toHaveValue('-100.25')
    await expect(holder).toContainText('≤ -100')
    for (const [width, height] of [[320, 568], [390, 844], [430, 932], [844, 390], [568, 320]]) {
      await page.setViewportSize({ width, height })
      await expect.poll(() => holder.evaluate(el => {
        if (el.scrollWidth > el.clientWidth + 1) return 'overflow'
        const fields = Array.from(el.querySelectorAll('button, input, label span'))
        const items = fields.map(node => node.getBoundingClientRect())
        for (const [i, b] of items.entries()) {
          if (b.width < (fields[i]!.matches('label span') ? 10 : 40) ||
            b.left < 0 || b.right > innerWidth || b.bottom > innerHeight) return ['clipped', i, b.toJSON()]
          if (items.slice(i + 1).some(c => Math.min(b.right, c.right) - Math.max(b.left, c.left) > 0.5 &&
            Math.min(b.bottom, c.bottom) - Math.max(b.top, c.top) > 0.5)) return ['overlap', i, b.toJSON()]
        }
        return items.length
      })).toEqual(6)
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
      await page.screenshot({ path: info.outputPath('inline-' + width + '.png') })
    }
    if (remotePhone) await checkRepaint(inline, true)
    else await inline.fill('225.5')
    await holder.getByTestId('mpr-hu-lower-sign').tap()
    await expect(inline).toHaveValue('-225.5')
    await page.getByTestId('mobile-tool-segmentation-details').click()
    await expect(lower).toHaveValue('-225.5')
    await expectCount(530)
    // The compact HU editor is a different control. Removing the upper
    // limit must never silently snap the lower comparison to the slider.
    await page.getByTestId('mpr-hu-upper-clear').click()
    await expectCount(605)
    await page.locator('.mobile-shell__sheet-close').click()
    if (!await inline.isVisible()) await page.getByTestId('mobile-tool-segmentation').click()
    if (remotePhone) await checkRepaint(inline)
    await inline.fill('-100.0001')
    await inline.press('Tab')
    await expect(inline).toHaveValue('-100.0001')
    await page.getByTestId('mobile-tool-segmentation-details').click()
    await expectCount(604)
    await expect(lower).toHaveValue('-100.0001')
    expect(commits.at(-1)?.thresholdRegions).toMatchObject([{ thresholdHu: -100.0001 }])
    await expect(page.getByTestId('mpr-threshold-summary-primary-interval')).toContainText('HU > -100.0001')

    // A gesture can be interrupted while its local preview is ahead of
    // the server. A fresh depth change must not publish the old lower draft.
    const status = page.getByTestId('mobile-connection-status')
    const count = commits.length
    await expect(lower).toBeEditable()
    await lower.fill('24')
    try {
      offline = true
      await disconnect()
      await expect(status).not.toHaveAttribute('aria-label', 'connected')
      await expect(lower).toBeDisabled()
    } finally {
      offline = false
    }
    await expect(status).toHaveAttribute('aria-label', 'connected', { timeout: 15000 })
    await expect(lower).toBeEditable()
    await expect(lower).toHaveValue('-100.0001')
    await page.locator('.mobile-shell__sheet-close').click()
    if (!await inline.isVisible()) await page.getByTestId('mobile-tool-segmentation').click()
    await expect(inline).toHaveValue('-100.0001')
    const depth = page.getByTestId('mobile-segmentation-depth-input')
    await depth.fill('9')
    await depth.press('Tab')
    await expect.poll(() => commits.length).toBe(count + 1)
    expect(commits.at(-1)?.thresholdRegions).toMatchObject([{ thresholdHu: -100.0001, box: { depthMm: 9 } }])
    await page.getByTestId('mobile-tool-segmentation-details').click()
    await expectCount(604)
    await expect(lower).toHaveValue('-100.0001')
    expect(commits).toHaveLength(count + 1)
  }
})
