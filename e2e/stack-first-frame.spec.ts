import { expect, test, type Page } from '@playwright/test'
import { disconnectViewer } from './support/disconnectViewer'
import { legacyFirstFrame } from './support/legacyFirstFrame'
import { observeRemoteStackLink } from './support/remoteStackLink'
import type { SliceHeader } from '../src/renderer/src/rendering/slice/protocol'

const numeric = process.env.VITE_CLIENT_SLICE_RENDERING === '1'

async function openStack(page: Page, mobile: boolean) {
  await page.goto(mobile ? '/m' : '/')
  if (mobile) {
    await page.getByTestId('mobile-load-demo').click()
    await expect(page.getByTestId('mobile-title-series-button')).toBeVisible({ timeout: 30_000 })
    const close = page.locator('.mobile-shell__sheet-close')
    if (await close.isVisible()) await close.click()
  } else {
    await page.locator('.app-initial-locale').getByRole('button', { name: /简体中文/ }).click()
    await page.getByRole('button', { name: /加载示例影像|Load Sample/i }).click()
    await page.getByRole('button', { name: /快速浏览|Quick Preview/i }).click()
  }
}

function centerGray(element: HTMLCanvasElement) {
  return element.getContext('2d')!.getImageData(element.width / 2, element.height / 2, 1, 1).data[0]
}

async function expectPhantomLayer(page: Page, header: SliceHeader, body: Buffer) {
  // The physical phantom has 3*x + 2*y + 4*z - 200 HU and WW/WL 2000/0.
  const canvas = page.locator('canvas.viewer-numeric-slice')
  const index = header.metadata.slice_info!.current
  const hu = body.readFloatLE((32 * 80 + 40) * 4)
  expect(hu).toBe(4 * index - 16)
  await expect(page.locator('.stack-slice-slider:visible')).toHaveValue(String(index + 1))
  expect(Math.abs(await canvas.evaluate(centerGray) - (hu + 1000) * 255 / 2000)).toBeLessThan(2)
}

async function expectPainted(page: Page, mobile: boolean) {
  if (numeric) {
    const canvas = page.locator('canvas.viewer-numeric-slice')
    await expect(canvas).toBeVisible({ timeout: 30_000 })
    await expect.poll(() => canvas.evaluate(centerGray)).toBeGreaterThan(10)
    return
  }
  const image = page.locator(mobile ? '.mobile-stack-viewport__image:not([aria-hidden="true"])' : 'img.viewer-image-buffer--active')
  await expect(image).toBeVisible({ timeout: 30_000 })
  await expect.poll(() => image.evaluate((element: HTMLImageElement) => element.naturalWidth)).toBeGreaterThan(0)
}

function observeStackTraffic(page: Page) {
  const requests: string[] = []
  const frames: string[] = []
  const bytes: number[] = []
  let disconnected = false
  page.on('request', request => {
    if (request.method() !== 'POST') return
    if (request.url().endsWith('/view/setSize')) requests.push('size')
    if (request.url().endsWith('/view/slice')) requests.push('slice')
  })
  page.on('websocket', socket => {
    if (!socket.url().includes('/socket.io/')) return
    socket.on('close', () => { disconnected = true })
    socket.on('framesent', ({ payload }) => {
      if (typeof payload !== 'string' || !payload.includes('["bind_view",')) return
      const [, bind] = JSON.parse(payload.slice(payload.indexOf('[')))
      requests.push(bind.render === false ? 'silent' : 'render')
    })
    socket.on('framereceived', ({ payload }) => {
      if (typeof payload !== 'string') {
        bytes.push(payload.length)
      } else if (payload.includes(numeric ? '["slice_result",' : '["image_update",')) {
        const [, frame] = JSON.parse(payload.slice(payload.indexOf('[')))
        frames.push(frame.viewId)
      }
    })
  })
  return { requests, frames, bytes, disconnected: () => disconnected }
}

test('Stack receives one initial frame and a fresh frame on reconnect', async ({ page, context, isMobile }) => {
  const { requests, frames, bytes, disconnected } = observeStackTraffic(page)
  await openStack(page, isMobile)
  await expectPainted(page, isMobile)
  // Observe late resize and bind-triggered frames after the first paint.
  await page.waitForTimeout(700)
  expect(requests).toEqual(['silent', 'size'])
  expect(frames).toHaveLength(1)
  expect(frames[0]).toBeTruthy()
  expect(bytes).toHaveLength(1)
  expect(bytes[0]).toBeGreaterThan(0)
  if (numeric) expect(bytes[0]).toBe(80 * 64 * Float32Array.BYTES_PER_ELEMENT)

  try {
    await disconnectViewer(page)
    await expect.poll(disconnected).toBe(true)
  } finally {
    await context.setOffline(false)
  }
  await expect.poll(() => bytes.length, { timeout: 15_000 }).toBe(2)
  await expectPainted(page, isMobile)
  expect(requests).toEqual(['silent', 'size', 'render'])
  expect(frames).toEqual([frames[0], frames[0]])

  if (numeric && !isMobile) {
    const canvas = page.locator('canvas.viewer-numeric-slice')
    const original = await canvas.evaluate(centerGray)
    const bounds = (await canvas.boundingBox())!
    await page.locator('.viewer-toolbar-dock__button[title*="窗宽"]').first().click()
    await page.mouse.move(bounds.x + bounds.width * 0.45, bounds.y + bounds.height * 0.5)
    await page.mouse.down()
    await page.mouse.move(bounds.x + bounds.width * 0.6, bounds.y + bounds.height * 0.6, { steps: 8 })
    await page.mouse.up()
    await expect.poll(() => canvas.evaluate(centerGray)).not.toBe(original)
    expect(bytes).toHaveLength(2)
    expect(requests).toEqual(['silent', 'size', 'render'])

    await page.locator('.viewer-tab-close-inline').click()
    await expect(canvas).toHaveCount(0)
    await page.getByText('DicomVision synthetic physical truth', { exact: true }).dblclick()
    await expectPainted(page, false)
    await page.waitForTimeout(700)
    expect(frames).toHaveLength(3)
    expect(frames[2]).not.toBe(frames[0])
    await expect(canvas).toHaveAttribute('data-view-id', frames[2])
    expect(bytes).toHaveLength(3)
    expect(requests.slice(3)).toEqual(['silent', 'size'])
  }
})

test('Stack reuses the first transfer when reopened after HTTP sizing', async ({ page, isMobile }) => {
  test.skip(isMobile, 'Desktop sidebar double-click')
  const sizes: { viewId: string; size: { width: number; height: number } }[] = []
  const frames: { viewId: string; bytes: number }[] = []
  let release: (() => void) | undefined
  page.on('request', request => {
    if (request.method() === 'POST' && request.url().endsWith('/view/setSize')) {
      const { viewId, size } = request.postDataJSON()
      sizes.push({ viewId, size })
    }
  })
  await page.routeWebSocket(/\/socket\.io\//, client => {
    const server = client.connectToServer()
    let header: string | undefined
    server.onMessage(data => {
      if (typeof data === 'string' && /^451-\["(image_update|slice_result)",/.test(data)) {
        header = data
        return
      }
      if (typeof data !== 'string' && header) {
        const envelope = header
        header = undefined
        frames.push({ viewId: JSON.parse(envelope.slice(4))[1].viewId, bytes: data.length })
        // Delay the whole event. The server has already sent these pixels.
        if (frames.length === 1) {
          release = () => { client.send(envelope); client.send(data) }
          return
        }
        client.send(envelope)
      }
      client.send(data)
    })
  })
  const [resize] = await Promise.all([
    page.waitForResponse(r => r.request().method() === 'POST' && r.url().endsWith('/view/setSize')),
    openStack(page, false)
  ])
  expect(resize.ok()).toBe(true)
  await resize.finished()
  await expect.poll(() => Boolean(release)).toBe(true)
  await page.locator('.series-list-card > button').first().dblclick()
  await page.waitForTimeout(500)
  release!()
  await expectPainted(page, false)
  await page.waitForTimeout(500)
  console.info('Stack reopen', JSON.stringify({ sizes, frames }))
  expect(frames).toHaveLength(1)
  expect(frames[0].bytes).toBeGreaterThan(0)
  expect(sizes.map(request => request.viewId)).toEqual([frames[0].viewId])
})

for (const loss of ['delayed confirmations', 'missing subscription', 'legacy missing subscription', 'lost first image'] as const) {
  test('Remote Stack recovers after ' + loss, async ({ page, isMobile }) => {
    test.skip(numeric || isMobile, 'Desktop encoded images')
    test.setTimeout(45_000)
    const legacy = loss === 'legacy missing subscription'
    if (legacy) {
      await page.route('**/view/setSize', async route => {
        const response = await route.fetch()
        const json = await response.json()
        delete json.supportsConditionalBind
        await route.fulfill({ response, json })
      })
    }
    const { silent, renders, frames, release } = await observeRemoteStackLink(page, legacy ? 'missing subscription' : loss)
    const [resize] = await Promise.all([
      page.waitForResponse(r => r.request().method() === 'POST' && r.url().endsWith('/view/setSize')),
      openStack(page, false)
    ])
    expect(resize.ok()).toBe(true)
    const id = resize.request().postDataJSON().viewId
    const supported = (await resize.json()).supportsConditionalBind === true
    test.skip(!legacy && !supported, 'Conditional bind is not advertised')
    await expect.poll(() => frames.length).toBeGreaterThan(0)
    await page.waitForTimeout(400)
    release()
    await expectPainted(page, false)
    await page.waitForTimeout(500)
    console.info('Remote Stack', JSON.stringify({ loss, silent, renders, frames }))
    expect(silent).toEqual([id, id])
    expect(frames).toHaveLength(loss === 'lost first image' ? 2 : 1)
    const expected = [legacy ? 'always' : 'if-unbound']
    if (loss === 'lost first image') expected.push('always')
    expect(renders).toEqual(expected.map(policy => ({ id, policy })))
  })
}

test('Stack advances and returns to the cached first frame without crypto.randomUUID or throwIfAborted', async ({ page, isMobile }) => {
  test.skip(!numeric || isMobile, 'Desktop numeric wheel navigation')
  await page.addInitScript(() => {
    Reflect.deleteProperty(Crypto.prototype, 'randomUUID')
    Reflect.deleteProperty(AbortSignal.prototype, 'throwIfAborted')
  })
  const { requests, frames, bytes } = observeStackTraffic(page)
  await openStack(page, false)
  await expectPainted(page, false)
  expect(await page.evaluate(() => [typeof crypto.randomUUID, typeof crypto.getRandomValues,
    typeof AbortSignal.prototype.throwIfAborted])).toEqual(['undefined', 'function', 'undefined'])

  const canvas = page.locator('canvas.viewer-numeric-slice')
  const slider = page.locator('.stack-slice-slider:visible')
  const original = Number(await slider.inputValue())
  const total = Number(await slider.getAttribute('max'))
  expect(total).toBeGreaterThan(1)
  const step = original === total ? -1 : 1
  // Adjacent layers of this phantom differ by less than one center gray level.
  const pixels = () => canvas.evaluate((element: HTMLCanvasElement) => element.toDataURL())
  const first = await pixels()
  const matchesFirst = async () => (await pixels()) === first
  // The viewport above the image owns the wheel listener.
  const bounds = (await canvas.boundingBox())!
  await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2)
  const [response] = await Promise.all([
    page.waitForResponse(r => r.url().endsWith('/view/slice') && r.request().method() === 'POST', { timeout: 5000 }),
    page.mouse.wheel(0, step * 120)
  ])
  expect(response.ok()).toBe(true)
  const packet = await response.body()
  const offset = 4 + packet.readUInt32LE(0)
  const header: SliceHeader = JSON.parse(packet.subarray(4, offset).toString())
  expect(header.requestId).toBeTruthy()
  expect(header.requestId).toBe(response.request().postDataJSON().requestId)
  expect(header.metadata.slice_info!.current + 1).toBe(original + step)
  await expectPhantomLayer(page, header, packet.subarray(offset))
  await expect.poll(matchesFirst).toBe(false)
  await page.mouse.wheel(0, -step * 120)
  await expect(slider).toHaveValue(String(original))
  await expect.poll(matchesFirst).toBe(true)
  expect(requests).toEqual(['silent', 'size', 'slice'])
  expect(frames).toEqual([header.viewId])
  expect(bytes).toEqual([80 * 64 * Float32Array.BYTES_PER_ELEMENT])
})

test('Stack recovers if the subscription socket closes before the first resize reaches the server', async ({ page, isMobile }) => {
  const { requests, frames, bytes } = observeStackTraffic(page)
  let interrupted = false
  await page.route('**/view/setSize', async route => {
    if (!interrupted && route.request().method() === 'POST') {
      interrupted = true
      // Leave HTTP available so the resize can succeed without its subscriber.
      await page.evaluate(async () => {
        const { getSocket } = await import('/src/services/socket.ts')
        getSocket()!.io.engine.close()
      })
    }
    await route.continue()
  })
  await openStack(page, isMobile)
  await expectPainted(page, isMobile)
  expect(interrupted).toBe(true)
  expect(requests).toEqual(['silent', 'size', 'render'])
  expect(frames).toHaveLength(1)
  expect(bytes).toHaveLength(1)
})

test('Stack retries a lost first frame when reconnect arrived before HTTP sizing', async ({ page, isMobile }) => {
  test.skip(!numeric || isMobile)
  test.setTimeout(45_000)
  const binds: string[] = [], renders: string[] = [], sizes: string[] = [], rebound: string[] = []
  const frames: { header: SliceHeader; connection: number; bytes: Buffer; at: number }[] = []
  const extraRequests: string[] = []
  let connections = 0, binaryCount = 0
  let closeFirst!: () => Promise<void>
  let resumeSize: (() => Promise<void>) | undefined
  page.on('request', request => {
    if (request.url().endsWith('/view/slice')) extraRequests.push('HTTP slice')
  })
  await page.route('**/view/setSize', async route => {
    if (route.request().method() !== 'POST') return route.continue()
    sizes.push(route.request().postDataJSON().viewId)
    if (sizes.length === 1) resumeSize = () => route.continue()
    else await route.continue()
  })
  await page.routeWebSocket(/\/socket\.io\//, client => {
    const connection = ++connections
    const server = client.connectToServer()
    if (connection === 1) closeFirst = async () => {
      // A routed socket has two independent ends. Release the old SID too.
      await Promise.all([client.close({ code: 1012 }), server.close()])
    }
    client.onMessage(data => {
      if (typeof data === 'string' && /\["(set_view_size|slice_request)",/.test(data)) extraRequests.push(data)
      if (typeof data === 'string' && data.includes('["bind_view",')) {
        const [, bind] = JSON.parse(data.slice(data.indexOf('[')))
        if (bind.render === false) binds.push(bind.viewId)
        else renders.push(bind.viewId)
      }
      server.send(data)
    })
    let header: string | undefined
    server.onMessage(data => {
      if (typeof data === 'string' && data.includes('["view_bound",') && connection === 2) {
        rebound.push(JSON.parse(data.slice(data.indexOf('[')))[1].viewId)
      }
      if (typeof data === 'string' && data.startsWith('451-["slice_result",')) {
        header = data
        return
      }
      if (typeof data !== 'string') binaryCount++
      if (typeof data !== 'string' && header) {
        const envelope = header
        header = undefined
        frames.push({ header: JSON.parse(envelope.slice(4))[1], connection, bytes: data, at: performance.now() })
        if (frames.length === 1) return
        client.send(envelope)
      }
      client.send(data)
    })
  })
  await openStack(page, false)
  await expect.poll(() => Boolean(resumeSize)).toBe(true)
  await closeFirst()
  await expect.poll(() => rebound, { timeout: 8000 }).toEqual(sizes)
  expect(frames).toEqual([])
  await resumeSize!()
  await expect.poll(() => frames.length, { timeout: 21_000 }).toBe(2)
  await expectPainted(page, false)
  await page.waitForTimeout(500)
  const id = await page.locator('canvas.viewer-numeric-slice').getAttribute('data-view-id')
  expect(id).toBeTruthy()
  expect(connections).toBe(2)
  expect(binds).toEqual([id])
  expect(sizes).toEqual([id])
  expect(renders).toEqual([id, id])
  expect(extraRequests).toEqual([])
  expect(binaryCount).toBe(2)
  expect(frames[0].header).toMatchObject({ protocol: 'slice-v1', viewId: id, geometry: { width: 80, height: 64 } })
  expect(frames[1].header).toMatchObject({ viewId: id, frameId: frames[0].header.frameId })
  expect(frames.map(frame => frame.connection)).toEqual([2, 2])
  expect(frames[1].at - frames[0].at).toBeGreaterThan(14_000)
  expect(frames[0].bytes.length).toBe(80 * 64 * Float32Array.BYTES_PER_ELEMENT)
  expect(frames[1].bytes.equals(frames[0].bytes)).toBe(true)
  await expectPhantomLayer(page, frames[1].header, frames[1].bytes)
})

for (const direction of ['downlink', 'uplink'] as const) {
  test('Stack first frame through a queued socket ' + direction, async ({ page, isMobile }) => {
    test.skip(isMobile)
    const frames: { kind: string; header: SliceHeader; body: Buffer }[] = []
    const binds: { viewId: string; render?: boolean; renderIfUnbound?: boolean }[] = []
    const sizes: string[] = [], retries: string[] = []
    const queue: (() => void)[] = []
    let started = 0, released = 0, connections = 0, capable = false
    page.on('request', request => {
      if (request.method() !== 'POST') return
      if (request.url().endsWith('/view/setSize')) sizes.push(request.postDataJSON().viewId)
      if (request.url().endsWith('/view/slice')) retries.push(request.postDataJSON().viewId)
    })
    await page.routeWebSocket(/\/socket\.io\//, client => {
      connections++
      const server = client.connectToServer()
      client.onMessage(data => {
        if (typeof data === 'string' && data.includes('["bind_view",')) {
          const [, payload] = JSON.parse(data.slice(data.indexOf('[')))
          binds.push(payload)
          if (!started) started = performance.now()
        }
        if (typeof data === 'string' && data.includes('["set_view_size",')) retries.push('socket')
        if (started && !released && direction === 'uplink') queue.push(() => server.send(data))
        else server.send(data)
      })
      let waiting: [string, SliceHeader] | undefined
      server.onMessage(data => {
        if (typeof data === 'string' && data.startsWith('42["connected",')) {
          capable = JSON.parse(data.slice(2))[1].capabilities?.includes('conditional-first-frame-v1') === true
        }
        if (typeof data === 'string' && data.startsWith('451-')) {
          waiting = JSON.parse(data.slice(4))
        } else if (typeof data !== 'string' && waiting) {
          frames.push({ kind: waiting[0], header: waiting[1], body: data })
          waiting = undefined
        }
        if (started && !released && direction === 'downlink') queue.push(() => client.send(data))
        else client.send(data)
      })
    })
    await openStack(page, false)
    await expect.poll(() => started, { timeout: 15_000 }).toBeGreaterThan(0)
    expect(capable).toBe(true)
    // Exceed both silent bind attempts (3 s total) and the legacy socket
    // sizing timeout (1.5 s) without ever dropping or reordering a packet.
    await page.waitForTimeout(5200)
    expect(queue.length).toBeGreaterThan(0)
    released = performance.now()
    for (const send of queue.splice(0)) send()
    await expect.poll(() => frames.length, { timeout: 5000 }).toBeGreaterThan(0)
    await expectPainted(page, false)
    await page.waitForTimeout(500)
    expect(connections).toBe(1)
    expect(sizes).toHaveLength(1)
    expect(retries).toEqual([])
    expect(binds).toMatchObject([
      { viewId: sizes[0], render: false }, { viewId: sizes[0], render: false },
      { viewId: sizes[0], renderIfUnbound: true }
    ])
    expect(frames).toHaveLength(1)
    const [{ kind, header, body }] = frames
    expect(kind).toBe(numeric ? 'slice_result' : 'image_update')
    expect(header.viewId).toBe(sizes[0])
    if (numeric) await expectPhantomLayer(page, header, body)
    else expect(body.length).toBeGreaterThan(0)
  })
}

for (const mode of ['subscribed', 'subscribed and delayed', 'unsubscribed', 'unsubscribed and first frame lost'] as const) {
  test('Stack HTTP fallback after lost socket sizing: ' + mode, async ({ page, isMobile }) => {
    test.skip(!numeric || isMobile)
    test.setTimeout(45_000)
    const delayed = mode === 'subscribed and delayed'
    const subscribed = mode === 'subscribed' || delayed
    const loseFirst = mode === 'unsubscribed and first frame lost'
    const silent: string[] = [], renders: string[] = [], bound: string[] = []
    const conditional: boolean[] = []
    const droppedSizes: { viewId: string; size: { width: number; height: number } }[] = []
    const httpSizes: string[] = [], httpSlices: string[] = []
    const frames: { header: SliceHeader; body: Buffer }[] = []
    let binaryCount = 0, droppedAcks = 0
    let release: (() => void) | undefined
    page.on('request', request => {
      if (request.method() !== 'POST') return
      if (request.url().endsWith('/view/setSize')) httpSizes.push(request.postDataJSON().viewId)
      if (request.url().endsWith('/view/slice')) httpSlices.push(request.postDataJSON().viewId)
    })
    await page.routeWebSocket(/\/socket\.io\//, client => {
      const server = client.connectToServer()
      const blocked = new Set<string>()
      client.onMessage(data => {
        if (typeof data !== 'string') return server.send(data)
        const match = data.match(/^42(\d*)\["(bind_view|set_view_size)",/)
        if (match) {
          const [event, payload] = JSON.parse(data.slice(data.indexOf('[')))
          if (event === 'set_view_size') {
            // Drop the uplink itself so it cannot subscribe, resize or render.
            droppedSizes.push(payload)
            return
          }
          if (payload.render === false) {
            silent.push(payload.viewId)
            if (!subscribed) return
            blocked.add(match[1])
          } else {
            renders.push(payload.viewId)
            conditional.push(payload.renderIfUnbound === true)
          }
        }
        server.send(data)
      })
      let envelope: string | undefined
      server.onMessage(data => {
        data = legacyFirstFrame(data)
        if (typeof data === 'string') {
          const ack = data.match(/^43(\d+)\[/)
          if (ack && blocked.delete(ack[1])) {
            droppedAcks++
            return
          }
          if (data.startsWith('42["view_bound",')) {
            const [, event] = JSON.parse(data.slice(2))
            if (subscribed && bound.length < 2 && event.viewId === silent[0]) {
              bound.push(event.viewId)
              return
            }
          }
          if (data.startsWith('451-["slice_result",')) {
            envelope = data
            return
          }
        } else {
          binaryCount++
          if (envelope) {
            const header = envelope
            envelope = undefined
            frames.push({ header: JSON.parse(header.slice(4))[1], body: data })
            // Deliver or lose the whole Socket.IO event, never just its body.
            if (frames.length === 1 && loseFirst) return
            if (frames.length === 1 && subscribed) {
              release = () => { client.send(header); client.send(data) }
              return
            }
            client.send(header)
          }
        }
        client.send(data)
      })
    })

    const [resize] = await Promise.all([
      page.waitForResponse(r => r.request().method() === 'POST' && r.url().endsWith('/view/setSize'), { timeout: 15_000 }),
      openStack(page, false)
    ])
    expect(resize.ok()).toBe(true)
    await resize.finished()
    const started = performance.now()
    const supportsConditionalBind = (await resize.json()).supportsConditionalBind === true
    const { viewId, size } = resize.request().postDataJSON()
    expect(viewId).toBeTruthy()
    if (subscribed) {
      await expect.poll(() => Boolean(release)).toBe(true)
      // Let the HTTP response reach the client well before its subscribed pixels.
      await page.waitForTimeout(delayed ? 3800 : 400)
      release!()
    }
    const canvas = page.locator('canvas.viewer-numeric-slice')
    await expect(canvas).toBeVisible({ timeout: 25_000 })
    await expect(canvas).toHaveAttribute('data-view-id', viewId)
    await expect.poll(() => canvas.evaluate(centerGray)).toBeGreaterThan(10)
    expect(performance.now() - started).toBeLessThan(25_000)
    await page.waitForTimeout(700)
    expect(silent).toEqual([viewId, viewId])
    expect(bound).toEqual(subscribed ? silent : [])
    expect(droppedAcks).toBe(subscribed ? 2 : 0)
    expect(droppedSizes).toEqual([expect.objectContaining({ viewId, size })])
    expect(httpSizes).toEqual([viewId])
    expect(httpSlices).toEqual([])
    const needsBind = !subscribed || (delayed && supportsConditionalBind)
    expect(renders).toEqual(!needsBind ? [] : loseFirst ? [viewId, viewId] : [viewId])
    expect(conditional).toEqual(renders.map((_, index) => supportsConditionalBind && index === 0))
    expect(binaryCount).toBe(loseFirst ? 2 : 1)
    expect(frames).toHaveLength(binaryCount)
    const { header, body } = frames[0]
    expect(header).toMatchObject({ protocol: 'slice-v1', viewId, geometry: { width: 80, height: 64 },
      metadata: { viewId, slice_info: { total: 32 } } })
    expect(body.length).toBe(80 * 64 * Float32Array.BYTES_PER_ELEMENT)
    if (loseFirst) {
      expect(frames[1].header).toMatchObject({ viewId, frameId: header.frameId })
      expect(frames[1].body.equals(body)).toBe(true)
    }
    await expectPhantomLayer(page, header, body)
  })
}
