import { expect, test } from '@playwright/test'

test('an acknowledged Stack resize waits for its numeric pixels across a layout change', async ({ page, isMobile }) => {
  test.skip(process.env.VITE_CLIENT_SLICE_RENDERING !== '1')
  const widths: number[] = []
  const binds: boolean[] = []
  const bytes: number[] = []
  const held: Array<() => void> = []
  let hold = true
  await page.routeWebSocket('**/socket.io/**', client => {
    const server = client.connectToServer()
    client.onMessage(message => {
      if (typeof message === 'string' && message.includes('["bind_view",')) {
        binds.push(JSON.parse(message.slice(message.indexOf('[')))[1].render !== false)
      }
      server.send(message)
    })
    server.onMessage(message => {
      if (typeof message !== 'string') bytes.push(message.length)
      // Hold a complete Socket.IO binary event and its attachments in wire order.
      if (hold && (held.length || (typeof message === 'string' && message.includes('["slice_result",')))) {
        held.push(() => client.send(message))
      } else client.send(message)
    })
  })
  page.on('response', response => {
    if (response.request().method() === 'POST' && response.ok() && response.url().endsWith('/view/setSize')) {
      widths.push(response.request().postDataJSON().size.width)
    }
  })
  const initial = isMobile ? page.viewportSize()! : { width: 1440, height: 940 }
  await page.setViewportSize(initial)
  await page.goto(isMobile ? '/m' : '/')
  if (isMobile) {
    await page.getByTestId('mobile-load-demo').click()
  } else {
    await page.locator('.app-initial-locale').getByRole('button', { name: /简体中文/ }).click()
    await page.getByRole('button', { name: /加载示例影像|Load Sample/i }).click()
    await page.getByRole('button', { name: /快速浏览|Quick Preview/i }).click()
  }
  await expect.poll(() => widths.length).toBe(1)
  await expect.poll(() => held.length).toBeGreaterThanOrEqual(2)
  await page.setViewportSize({ width: initial.width - 70, height: initial.height })
  // Exercise the debounced ResizeObserver while the renderer still has no pixels.
  await page.waitForTimeout(500)
  const canvas = page.locator('canvas.viewer-numeric-slice')
  await expect(canvas).toHaveCount(0)
  hold = false
  held.splice(0).forEach(send => send())
  await expect(canvas).toBeVisible()
  await expect.poll(() => canvas.evaluate((el: HTMLCanvasElement) =>
    el.getContext('2d')!.getImageData(el.width / 2, el.height / 2, 1, 1).data[0]
  )).toBeGreaterThan(10)
  const displayed = await canvas.evaluate(async (el: HTMLCanvasElement) => {
    const { getSliceViewport } = await import('/src/rendering/slice/runtime.ts')
    return { localWidth: getSliceViewport(el.dataset.viewId!)?.width, width: el.getBoundingClientRect().width }
  })
  expect(displayed.width).toBeLessThan(widths[0] - 50)
  expect(displayed.localWidth).toBeCloseTo(displayed.width, 0)
  expect(widths).toHaveLength(1)
  expect(binds).toEqual([false])
  expect(bytes).toEqual([80 * 64 * Float32Array.BYTES_PER_ELEMENT])
})
