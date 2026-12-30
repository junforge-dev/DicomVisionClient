import { readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { expect, test } from '@playwright/test'

// The normal vite dev server deliberately unregisters PWA workers. Exercise the
// exact production worker on a disposable same-origin site, including an upgrade.
test('the Web shell keeps private navigation and unrelated caches out of its offline fallback', async ({ page, isMobile }) => {
  const worker = readFileSync('src/renderer/public/sw.js')
  let disconnected = false
  const server = createServer((request, response) => {
    if (disconnected) return request.socket.destroy()
    const home = request.url === '/' || request.url === '/m'
    response.setHeader('Cache-Control', home ? 'private, max-age=3600' : 'private, no-store')
    if (request.url === '/sw.js') {
      response.setHeader('Content-Type', 'application/javascript')
      response.end(worker)
      return
    }
    response.setHeader('Content-Type', 'text/html')
    response.end('<!doctype html><title>Test</title><body>synthetic-private</body>')
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  try {
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('No test origin')
    const origin = 'http://127.0.0.1:' + address.port
    await page.goto(origin + '/start')
    await page.evaluate(async () => {
      const legacy = await caches.open('dicomvision-web-shell-v1')
      await legacy.put('/index.html', new Response('synthetic-private-old'))
      const other = await caches.open('another-application')
      await other.put('/index.html', new Response('unrelated-data'))
      await caches.open('dicomvision-other')
      await navigator.serviceWorker.register('/sw.js')
      await navigator.serviceWorker.ready
    })
    await page.waitForFunction(() => navigator.serviceWorker.controller?.state === 'activated')
    const expected = ['another-application', 'dicomvision-other']
    expect.soft(await page.evaluate(async () => (await caches.keys()).sort())).toEqual(expected)
    for (const path of ['/', '/index.html', '/m', '/m/', '/?patient=test', '/m?patient=test', '/reports/1', '/m/records/2']) {
      await page.goto(origin + path)
      await expect(page.locator('body')).toHaveText('synthetic-private')
    }
    const stored = await page.evaluate(async () => {
      for (const path of ['/api/v1/metadata', '/socket.io/', '/assets/example?patient=test', '/assets/report.pdf']) {
        await (await fetch(path)).text()
      }
      const keys = (await caches.keys()).sort()
      return { keys, other: await (await (await caches.open('another-application')).match('/index.html'))?.text() }
    })
    expect.soft(stored).toEqual({ keys: expected, other: 'unrelated-data' })
    const entry = isMobile ? '/m' : '/'
    disconnected = true
    const offline = await page.goto(origin + entry)
    expect.soft(offline?.status()).toBe(503)
    await expect(page.locator('body')).not.toContainText(/synthetic-private|unrelated-data/)
    await expect(page.getByRole('link', { name: /Retry|重试/ })).toBeVisible()
    disconnected = false
    await page.getByRole('link', { name: /Retry|重试/ }).click()
    await expect(page).toHaveURL(origin + entry)
    await expect(page.locator('body')).toHaveText('synthetic-private')
  } finally {
    server.closeAllConnections()
    await new Promise<void>(resolve => server.close(() => resolve()))
  }
})
