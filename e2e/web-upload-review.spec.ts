import { expect, test, type Page } from '@playwright/test'
import { writeFile } from 'node:fs/promises'
import { confirmWebUpload } from './web-upload'

async function expectReview(page: Page, summary: string) {
  const modal = page.getByTestId('web-upload-review')
  await expect(modal).toBeVisible()
  await expect(modal.getByTestId('web-upload-origin')).toHaveText(
    'http://127.0.0.1:' + (process.env.DICOM_VISION_E2E_BACKEND_PORT ?? '18080')
  )
  await expect(modal).toContainText(summary)
  await expect(modal).toContainText('may contain patient information')
  await expect(modal).not.toContainText('private')
  await expect(page.locator('.app-status-toast[data-busy=true]')).toHaveCount(0)
  return modal
}

test('desktop reviews each upload, sends nothing on cancellation and excludes unrelated files from a drop', async ({ page, isMobile }, info) => {
  test.skip(isMobile, 'Mobile picker and escape behaviour are covered by the reading layout tests')
  const uploads: Buffer[] = []
  const errors: string[] = []
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()) })
  await page.route('**/api/v1/dicom/upload', async route => {
    uploads.push(route.request().postDataBuffer()!)
    await route.fulfill({ status: 413, json: { detail: 'private-file-or-trace' } })
  })
  await page.goto('/')
  await page.locator('.app-initial-locale').getByRole('button', { name: /English/ }).click()
  for (const kind of ['Files', 'Archive']) {
    await page.getByRole('button', { name: 'Upload DICOM', exact: true }).click()
    const [picker] = await Promise.all([
      page.waitForEvent('filechooser'),
      page.getByRole('button', { name: new RegExp('^Upload ' + kind) }).click()
    ])
    await picker.setFiles({ name: kind === 'Files' ? 'private.dcm' : 'private.zip',
      mimeType: kind === 'Files' ? 'application/dicom' : 'application/zip', buffer: Buffer.from('example') })
    const review = await expectReview(page, '1 file · 7 B')
    if (kind === 'Files') await review.getByTestId('web-upload-cancel').click()
    else await page.keyboard.press('Escape')
    await expect(review).toBeHidden()
    expect(uploads).toHaveLength(0)
  }
  // WebKit exposes a filesystem entry for new File() but cannot read that
  // entry. Use real test files so directory/read-error checks stay intact.
  const files = [info.outputPath('private.dcm'), info.outputPath('private.docx')]
  await Promise.all([writeFile(files[0], 'allowed'), writeFile(files[1], 'excluded')])
  await page.evaluate(() => {
    const input = document.createElement('input')
    input.type = 'file'
    input.multiple = true
    input.hidden = true
    input.id = 'drop-files'
    document.body.appendChild(input)
  })
  await page.locator('#drop-files').setInputFiles(files)
  // Browser automation omits disk-backed file contents from postDataBuffer.
  // Also read the actual submitted FormData in the browser, without replacing it.
  const submitted = await page.evaluateHandle(() => {
    const bodies: Promise<string>[] = []
    // Fetch receives a constructed Request from the redirect-safe adapter.
    // Inspect a clone, leaving the original request body intact.
    const fetch = window.fetch
    window.fetch = (input, init) => {
      if (input instanceof Request && input.method === 'POST' && input.url.endsWith('/dicom/upload')) {
        bodies.push(input.clone().text())
      }
      return fetch(input, init)
    }
    const send = XMLHttpRequest.prototype.send
    XMLHttpRequest.prototype.send = function (body) {
      if (body instanceof FormData) bodies.push(new Response(body).text())
      return send.call(this, body)
    }
    return bodies
  })
  await page.locator('main').first().evaluate(target => {
    const dataTransfer = new DataTransfer()
    const input = document.querySelector<HTMLInputElement>('#drop-files')!
    for (const file of Array.from(input.files!)) dataTransfer.items.add(file)
    input.remove()
    target.dispatchEvent(new DragEvent('drop', { dataTransfer, bubbles: true, cancelable: true }))
  })
  await expectReview(page, '1 file · 7 B')
  expect(uploads).toHaveLength(0)
  await confirmWebUpload(page)
  expect(uploads).toHaveLength(1)
  const bodies = await submitted.evaluate(values => Promise.all(values))
  expect(bodies).toHaveLength(1)
  expect(bodies[0]).toContain('allowed')
  expect(bodies[0]).not.toMatch(/docx|excluded/)
  expect(uploads[0]!.toString()).toContain('private.dcm')
  expect(uploads[0]!.toString()).not.toMatch(/docx|excluded/)
  await expect(page.locator('.app-status-toast')).toContainText('exceeds the server limits')
  await expect(page.locator('body')).not.toContainText('private-file-or-trace')
  expect(errors.join(' ')).not.toContain('private')
  await expect(page.locator('.series-list-card')).toHaveCount(0)
})
