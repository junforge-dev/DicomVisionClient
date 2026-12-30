import { expect, type Locator, type Page } from '@playwright/test'

type Point = { x: number, y: number }

// WebKit can expose an SVG handle before its first layout. Resolve the
// visible center in the page, without using a possibly stale element handle.
export async function visibleCenter(locator: Locator): Promise<Point> {
  await expect(locator).toBeVisible()
  return locator.evaluate(node => {
    const box = node.getBoundingClientRect()
    return { x: box.x + box.width/2, y: box.y + box.height/2 }
  })
}

// Preserve touch dispatch on Chromium. WebKit has no CDP session, so
// exercise the pointer path in the mobile layout there. Taps stay native.
export async function dragPointer<T = void>(
  page: Page, mobile: boolean, start: Point, end: Point, steps: number,
  beforeRelease?: () => Promise<T>
): Promise<T | undefined> {
  const context = page.context()
  const touch = mobile && context.browser()?.browserType().name() === 'chromium'
    ? await context.newCDPSession(page) : null
  try {
    if (touch) {
      await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [start] })
      for (let i = 1; i <= steps; i++) {
        const x = start.x + (end.x - start.x) * i / steps
        const y = start.y + (end.y - start.y) * i / steps
        await touch.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y }] })
      }
    } else {
      await page.mouse.move(start.x, start.y)
      await page.mouse.down()
      await page.mouse.move(end.x, end.y, { steps })
    }
    const result = await beforeRelease?.()
    if (touch) await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    else await page.mouse.up()
    return result
  } finally {
    await touch?.detach()
  }
}
