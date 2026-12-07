import type { Page } from '@playwright/test'

export async function openLocalAiSettings(page: Page) {
  await page.getByRole('button', {name: /打开设置|Open Settings/}).first().click()
  const group = page.getByTestId('settings-group-dataSource')
  if (await group.getAttribute('aria-expanded') !== 'true') await group.click()
  await page.getByTestId('settings-section-localAi').click()
  return page.getByTestId('local-ai-settings')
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
