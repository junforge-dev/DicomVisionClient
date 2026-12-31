import { expect, type Locator, type Page, type Response } from '@playwright/test'

export async function openLocalAiSettings(page: Page) {
  await page.getByRole('button', {name: /打开设置|Open Settings/}).first().click()
  const group = page.getByTestId('settings-group-dataSource')
  const expanded = await group.getAttribute('aria-expanded')
  if (expanded !== 'true') await group.click()
  // Without PACS this group opens its only section directly.
  if (expanded !== null) await page.getByTestId('settings-section-localAi').click()
  const panel = page.getByTestId('local-ai-settings')
  await expect(panel).toBeVisible()
  return panel
}

export async function probeLocalRuntime(page: Page, button: Locator, path: string) {
  let response!: Response
  let attempts = 0
  await expect.poll(async () => {
    const [reply] = await Promise.all([
      page.waitForResponse(r => new URL(r.url()).pathname === path, { timeout: 190_000 }),
      button.click()
    ])
    response = reply
    attempts++
    if (reply.status() !== 200 && reply.status() !== 409) return false
    const result = await reply.json()
    // TotalSegmentator reports occupancy in capabilities; the other probes return a conflict.
    return reply.status() === 200 ? result.reason === 'busy' : result.detail === 'local_ai_busy'
  }, { message: 'Waiting for the host inference slot', timeout: 330_000, intervals: [5_000, 10_000, 15_000] }).toBe(false)
  return { response, attempts }
}

// Record paths only: never persist request headers, credentials, or image payloads.
export function observeAiRequests(page: Page) {
  const requests: string[] = []
  page.on('request', request => {
    const { pathname } = new URL(request.url())
    if (/^\/api\/v1\/(ai\/|segmentation\/(nodules|radiomics)(\/|$))/.test(pathname))
      requests.push(request.method() + ' ' + pathname)
  })
  return requests
}
