import { expect, test } from '@playwright/test'
import { fixturePath } from './support/fixturePath'
import { confirmWebUpload } from './web-upload'

// The test holds real responses in a Playwright route before delivering them.
test.use({ serviceWorkers: 'block' })

for (const scenario of ['separate groups', 'reject', 'reject compact', 'cancel before success'] as const) {
  test(`PET/CT opens only after confirmation of the active request: ${scenario}`, async ({ page, isMobile }) => {
    const cancel = scenario === 'cancel before success'
    const compact = scenario === 'reject compact'
    const byId = (id: string) => page.getByTestId(id)
    if (isMobile) {
      await page.setViewportSize(compact ? { width: 750, height: 338 } : { width: 320, height: 568 })
      await page.goto('/m')
    } else {
      if (compact) await page.setViewportSize({ width: 1280, height: 720 })
      await page.goto('/')
      await page.locator('.app-initial-locale').getByRole('button', { name: /简体中文/ }).click()
      await page.getByRole('button', { name: '上传 DICOM', exact: true }).click()
    }

    const separate = scenario === 'separate groups'
    if (!cancel) {
      // Read the native upload response without replaying its multipart body.
      // Older list endpoints have no group field. Simulate that omission for
      // the rejection cases while still using real view/create responses.
      await page.evaluate(showGroups => {
        const seriesResponse = (text: string) => {
          const data = JSON.parse(text)
          for (const [index, row] of data.seriesList.entries()) {
            if (!showGroups) delete row.patientGroupId
            else if (!('patientGroupId' in row)) row.patientGroupId = 'synthetic-group-' + index
          }
          return JSON.stringify(data)
        }
        // Split-origin and development builds refuse redirects with fetch.
        // Same-origin production uses XHR. Preserve the actual upload in both.
        const read = Response.prototype.text
        Response.prototype.text = async function () {
          const text = await read.call(this)
          return this.status === 200 && this.url.endsWith('/dicom/upload') ? seriesResponse(text) : text
        }
        const proto = XMLHttpRequest.prototype
        const nativeText = Object.getOwnPropertyDescriptor(proto, 'responseText')!.get!
        Object.defineProperty(proto, 'responseText', {
          configurable: true,
          get(this: XMLHttpRequest) {
            const text: string = nativeText.call(this)
            if (this.readyState !== this.DONE || this.status !== 200 || !this.responseURL.endsWith('/dicom/upload')) return text
            return seriesResponse(text)
          }
        })
      }, separate)
    }
    const picker = page.waitForEvent('filechooser')
    if (isMobile) await byId('mobile-load-local').tap()
    else await page.getByRole('button', { name: /上传文件夹/ }).click()
    await (await picker).setFiles(fixturePath(cancel ? 'e2e-gradient-fusion' : 'e2e-conflicting-issuers'))
    await confirmWebUpload(page)

    const image = page.locator('canvas.viewer-numeric-slice:visible, img.viewer-image-buffer--active:visible').first()
    const ct = byId('mobile-series-selector').filter({ hasText: 'Fusion CT truth' })
    const openSeries = async () => {
      if (!await ct.isVisible()) await byId('mobile-title-series-button').tap()
      await expect(ct).toBeVisible()
      if (await ct.getAttribute('aria-expanded') !== 'true') await ct.tap()
    }
    if (isMobile) await expect(ct).toBeVisible()
    if (separate) {
      if (isMobile) {
        await openSeries()
        await expect(byId('mobile-open-stack')).toBeVisible()
        await expect(byId('mobile-open-petct-fusion')).toHaveCount(0)
      } else {
        const groups = page.locator('.series-tree-patient')
        await expect(groups).toHaveCount(2)
        const firstIsCt = await groups.first().getByText('Fusion CT truth', { exact: true }).count()
        const ctGroup = groups.nth(firstIsCt ? 0 : 1)
        const toggle = ctGroup.locator('.series-tree-group-header')
        await toggle.press('Enter')
        await expect(toggle).toHaveAttribute('aria-expanded', 'false')
        await expect(page.locator('.series-tree-study')).toHaveCount(1)
        await toggle.press('Space')
        await expect(toggle).toHaveAttribute('aria-expanded', 'true')
        await expect(page.locator('.series-tree-study')).toHaveCount(2)
        const row = ctGroup.getByRole('button', { name: /^Fusion CT truth/ })
        await row.click()
        await expect(ctGroup).toHaveClass(/series-tree-patient--active/)
        await row.click({ button: 'right' })
        await expect(byId('series-context-stack')).toBeVisible()
        await expect(byId('series-context-petctfusion')).toHaveCount(0)
      }
      return
    }
    if (isMobile) {
      await openSeries()
      await byId('mobile-open-stack').tap()
    } else {
      await page.getByText('Fusion CT truth', { exact: true }).dblclick()
    }
    await expect(image).toBeVisible()
    const original = await image.elementHandle()
    const responses: number[] = []
    const created: string[] = []
    const closed: string[] = []
    page.on('response', response => {
      if (response.url().endsWith('/view/close') && response.ok()) {
        closed.push(response.request().postDataJSON().viewId)
      }
    })
    let resume!: () => void
    const hold = new Promise<void>(resolve => { resume = resolve })
    await page.route('**/view/create', async route => {
      if (!route.request().postDataJSON()?.secondarySeriesId) return route.continue()
      const result = await route.fetch()
      if (result.ok()) created.push((await result.json()).viewId)
      responses.push(result.status())
      await hold
      await route.fulfill({ response: result })
    })
    if (isMobile) {
      await openSeries()
      await byId('mobile-open-petct-fusion').tap()
    } else {
      await page.getByRole('button', { name: /^Fusion CT truth/ }).click({ button: 'right' })
      await byId('series-context-petctfusion').press('Enter')
    }
    try {
      await expect.poll(() => responses).toEqual(Array(4).fill(cancel ? 200 : 422))
      expect(await original?.isVisible()).toBe(true)
      if (cancel) {
        if (isMobile) await byId('mobile-sheet-tab-history').tap()
        else await page.locator('.viewer-tab-close-inline').first().press('Enter')
      }
    } finally {
      resume()
    }
    if (cancel) {
      expect(new Set(created).size).toBe(4)
      await expect.poll(() => closed).toEqual(expect.arrayContaining(created))
      expect(await original?.isVisible()).toBe(isMobile)
    } else {
      await expect(page.getByText(/签发机构|identifiers, issuers/i).first()).toBeVisible()
      expect(await original?.isVisible()).toBe(true)
    }
    await expect(page.locator('[data-viewport-key="fusion-overlay-ax"]')).toHaveCount(0)
    await expect(page.locator('body')).not.toContainText('synthetic-issuer-')
    if (isMobile) {
      if (!cancel) await byId('mobile-sheet-tab-history').tap()
      await expect(byId('mobile-open-history-record').filter({ hasText: /PET\/CT/ })).toHaveCount(0)
      await expect(byId('mobile-open-history-record').first()).toBeVisible()
    }
    await page.screenshot({ path: test.info().outputPath('fusion-authorization.png') })
  })
}
