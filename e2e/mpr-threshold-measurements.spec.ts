import { execFileSync } from 'node:child_process'
import { expect, test, type Page, type TestInfo } from '@playwright/test'
import { serverPython, serverRoot } from './support/checkoutPaths'
import { confirmWebUpload } from './web-upload'

async function startPetMpr(page: Page, isMobile: boolean, info: TestInfo) {
  const source = info.outputPath('two-level-pet')
  execFileSync(serverPython, ['-c', `
import sys
from pathlib import Path
import numpy as np
from tests.support.dicom_phantoms import write_pet_bqml_series

z, y, x = np.indices((21, 49, 63))
inner = (abs(x-31) <= 2) & (abs(y-24) <= 2) & (abs(z-10) <= 1)
outer = (abs(x-31) <= 5) & (abs(y-24) <= 4) & (abs(z-10) <= 2)
values = np.select([inner, outer], [40000, 14000], default=1500)
write_pet_bqml_series(Path(sys.argv[1]), values, spacing_zyx_mm=(2., 2., 2.))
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

  const primary = page.locator('.viewer-viewport[data-viewport-key="mpr-ax"]')
  const image = primary.locator('canvas.viewer-numeric-slice:visible, img.viewer-image-buffer--active:visible').first()
  await expect(image).toBeVisible()
  await (isMobile ? page.getByTestId('mobile-tool-segmentation') : page.getByTitle('阈值分割 选项', { exact: true })).click()
  const box = (await primary.boundingBox())!
  const radius = Math.min(box.width, box.height) * .2
  const x = box.x + box.width / 2
  const y = box.y + box.height / 2
  return { primary, x, y, radius }
}

test('PET MPR thresholds, absolute units and reference switches use the displayed study', async ({ page, isMobile }, info) => {
  const unitCommands: string[] = []
  const pending: Array<() => void> = []
  let hold = false
  let prematureEdits = 0
  if (!isMobile) await page.routeWebSocket(/\/socket\.io\//, client => {
    const server = client.connectToServer()
    client.onMessage(payload => {
      if (typeof payload === 'string' && payload.includes('"opType":"petConfig"')) {
        const match = /"petUnit":"([^"]+)"/.exec(payload)
        if (match) unitCommands.push(match[1])
      }
      if (hold && typeof payload === 'string' && payload.includes('"opType":"mprSegmentation"')) prematureEdits++
      server.send(payload)
    })
    server.onMessage(payload => {
      if (hold) pending.push(() => client.send(payload))
      else client.send(payload)
    })
  })
  const { x, y, radius } = await startPetMpr(page, isMobile, info)
  await page.mouse.move(x - radius, y - radius)
  await page.mouse.down()
  await page.mouse.move(x + radius, y + radius, { steps: 12 })
  await page.mouse.up()

  if (isMobile) {
    const inline = page.getByTestId('mobile-segmentation-threshold-input')
    await expect(inline).toHaveValue('40')
    // A same-value input event need not be followed by a change.
    await inline.fill('40')
    await inline.press('Tab')
    for (const ref of [...await page.getByTestId('mobile-mpr-reference-switch').all(), page.getByTestId('mobile-mpr-reference-toggle')]) {
      await ref.tap({ trial: true })
    }
    await page.getByTestId('mobile-tool-segmentation-details').click()
  }
  const metrics = page.locator('[data-testid^="mpr-threshold-metrics-"]')
  const expectVolume = async (voxels: number) => {
    await expect(metrics.getByText(String(voxels), { exact: true })).toBeVisible()
    await expect(metrics).toContainText((voxels * 0.008).toFixed(2) + ' cm3')
  }
  // Both quantitation modes must select the same 5 x 5 x 3 hot voxels.
  await expectVolume(75)
  const summary = page.locator('[data-testid^="mpr-threshold-summary-secondary-"]')
  await expect(summary).toContainText('SUVbw')
  const mode = page.locator('.mpr-segmentation-panel__record-mode button')
  await mode.first().click()
  await expect(mode.first()).toHaveAttribute('aria-pressed', 'true')
  await expectVolume(75)
  if (!isMobile) {
    unitCommands.length = 0
    const selectUnit = async (label: RegExp) => {
      await page.getByTitle(/PET 定量/).first().click()
      hold = true
      await page.locator('[role=radio]:visible').filter({ hasText: label }).first().click()
      await page.getByTitle('阈值分割 选项', { exact: true }).click()
      await expect(page.getByTestId('mpr-pet-unit-pending')).toBeVisible()
      await expect(page.locator('.mpr-segmentation-panel__adjust-row--threshold input')).toHaveCount(0)
      await expect.poll(() => pending.length).toBeGreaterThan(0)
      hold = false
      pending.splice(0).forEach(deliver => deliver())
      await expectVolume(75)
    }
    await selectUnit(/kBq\/ml/i)
    await expect(metrics).toContainText('40.00')
    await expect(metrics).toContainText('16.00')
    await expect(metrics).not.toContainText('TLG')
    await selectUnit(/SUVbw/)
    await expect(summary).toContainText('SUVbw')
    await expect(metrics).toContainText('9.08')
    await expect(metrics).toContainText('3.63')
    expect(unitCommands).toEqual(['kBqml', 'SUVbw'])
    expect(prematureEdits).toBe(0)
    // Leaving the drawing tool clears the active record. Re-select it before editing.
    await summary.click()
  }
  await mode.last().click()
  await expectVolume(75)
  const input = page.locator('.mpr-segmentation-panel__adjust-row--threshold input[type=number]')
  await input.fill('25')
  await expect(metrics).toContainText(/预览|Preview/i)
  await expect(metrics.getByText('75', { exact: true })).toHaveCount(0)
  await expect(page.getByTestId('mpr-segmentation-export')).toBeDisabled()
  await input.press('Tab')
  await expectVolume(495)
  if (isMobile) {
    await page.locator('.mobile-shell__sheet-close').click()
    await page.setViewportSize({ width: 568, height: 320 })
    await page.getByTestId('mobile-tool-segmentation').click()
    await expect(page.getByTestId('mobile-segmentation-threshold-input')).toHaveValue('25')
    const target = page.getByTestId('mobile-mpr-reference-switch').last()
    const key = await target.getAttribute('data-viewport-key')
    await target.tap()
    await expect(page.getByTestId('mobile-mpr-primary').locator('.viewer-viewport')).toHaveAttribute('data-viewport-key', key!)
  }
})

test('a cancelled MPR drag discards its preview and a later release creates exactly one mask', async ({ page, isMobile }, info) => {
  const edits: string[] = []
  page.on('websocket', socket => socket.on('framesent', ({ payload }) => {
    // Choosing a tool must not submit an empty mask ahead of the gesture.
    if (typeof payload === 'string' && payload.includes('"opType":"mprSegmentation"')) edits.push(payload)
  }))
  const { primary, x, y, radius } = await startPetMpr(page, isMobile, info)
  const overlay = primary.getByTestId('viewport-segmentation-overlay')
  const guide = overlay.locator('[data-region-id]').first()
  const controls = isMobile ? page.getByTestId('mobile-segmentation-threshold-input')
    : page.locator('[data-testid^="mpr-threshold-metrics-"]')
  if (isMobile && page.context().browser()?.browserType().name() === 'chromium') {
    // At 320 px a real touch just below the corner labels used to be
    // retargeted to the nearby Im: span even with a rect under the finger.
    const session = await page.context().newCDPSession(page)
    try {
      await session.send('Input.dispatchTouchEvent', {
        type: 'touchStart', touchPoints: [{ id: 1, x: x - radius, y: y - radius }]
      })
      for (let i = 1; i <= 6; ++i) {
        const d = radius * (i / 3 - 1)
        await session.send('Input.dispatchTouchEvent', {
          type: 'touchMove', touchPoints: [{ id: 1, x: x + d, y: y + d }]
        })
      }
      await expect(guide).toBeVisible()
      await expect(controls).toHaveCount(0)
      await session.send('Input.dispatchTouchEvent', { type: 'touchCancel', touchPoints: [] })
      await expect(guide).toHaveCount(0)
      await expect(controls).toHaveCount(0)
      expect(edits).toHaveLength(0)
    } finally {
      await session.detach()
    }
  }
  for (const reason of ['pointercancel', 'release-capture', 'normal']) {
    await overlay.evaluate(el => {
      el.addEventListener('pointerdown', event => {
        el.setAttribute('data-test-drag', String((event as PointerEvent).pointerId))
      }, { once: true, capture: true })
    })
    await page.mouse.move(x - radius, y - radius)
    await page.mouse.down()
    await page.mouse.move(x + radius, y + radius, { steps: 9 })
    await expect(guide).toBeVisible()
    await expect(controls).toHaveCount(0)
    await overlay.evaluate((el, reason) => {
      const pointerId = Number(el.getAttribute('data-test-drag'))
      if (!el.hasPointerCapture(pointerId)) throw Error('drag was not captured')
      if (reason === 'pointercancel') {
        el.dispatchEvent(new PointerEvent(reason, { bubbles: true, pointerId }))
      } else if (reason === 'release-capture') el.releasePointerCapture(pointerId)
    }, reason)
    if (reason !== 'normal') {
      await page.mouse.move(x + radius - 2, y + radius - 2)
      await expect(guide).toHaveCount(0)
    }
    await page.mouse.up()
    if (reason !== 'normal') {
      await expect(guide).toHaveCount(0)
      await expect(controls).toHaveCount(0)
      expect(edits).toHaveLength(0)
    }
  }
  await expect(controls).toBeVisible()
  if (isMobile) await page.getByTestId('mobile-tool-segmentation-details').click()
  const metrics = page.locator('[data-testid^="mpr-threshold-metrics-"]')
  await expect(metrics.getByText('75', { exact: true })).toBeVisible()
  await expect(metrics).toContainText('0.60 cm3')
  await expect.poll(() => edits.length).toBe(1)
  expect(edits[0]).toContain('"thresholdRegions":[{')
})

test('waiting for COR and SAG does not refresh the painted AX during a threshold drag', async ({ page, isMobile }, info) => {
  const planes = new Map<string, string>()
  const sizes: string[] = []
  let resume!: () => void
  const pending = new Promise<void>(resolve => { resume = resolve })
  await page.route('**/view/create', async route => {
    if (route.request().method() !== 'POST') return route.continue()
    const response = await route.fetch()
    const plane = route.request().postDataJSON().viewType
    if (['AX', 'SAG', 'COR'].includes(plane)) planes.set((await response.json()).viewId, plane)
    await route.fulfill({ response })
  })
  await page.route('**/view/setSize', async route => {
    const plane = route.request().method() === 'POST' && planes.get(route.request().postDataJSON().viewId)
    if (plane) {
      sizes.push(plane)
      if (plane !== 'AX') await pending
    }
    await route.continue()
  })
  const pane = page.locator('.viewer-viewport[data-viewport-key="mpr-ax"]')
  const guide = pane.getByTestId('viewport-segmentation-overlay').locator('[data-region-id]').first()
  let bounds: Awaited<ReturnType<typeof pane.boundingBox>>
  try {
    const { x, y, radius } = await startPetMpr(page, isMobile, info)
    await expect.poll(() => new Set(sizes).size).toBe(3)
    bounds = await pane.boundingBox()
    await page.mouse.move(x - radius, y - radius)
    await page.mouse.down()
    await page.mouse.move(x + radius, y + radius, { steps: 6 })
    await expect(guide).toBeVisible()
    expect(sizes.filter(plane => plane === 'AX')).toHaveLength(1)
  } finally {
    resume()
  }
  for (const ref of ['mpr-cor', 'mpr-sag']) {
    const reference = page.locator(`.viewer-viewport[data-viewport-key="${ref}"]`)
    await expect(reference.locator('canvas.viewer-numeric-slice:visible, img.viewer-image-buffer--active:visible').first()).toBeVisible()
  }
  await expect(guide).toBeVisible()
  expect(await pane.boundingBox()).toEqual(bounds)
  await page.mouse.up()
  if (isMobile) await page.getByTestId('mobile-tool-segmentation-details').click()
  await expect(page.locator('[data-testid^="mpr-threshold-metrics-"]').getByText('75', { exact: true })).toBeVisible()
})
