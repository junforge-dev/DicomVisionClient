import assert from 'node:assert/strict'
import { devices, expect } from '@playwright/test'
import { bindMode, observeTransfers } from './probes.mjs'

// Fault only the first Stack. CDP observes the original wire data before
// these events are withheld from Socket.IO in the page.
function injectBindFailure({ mode, hideAnnouncement }) {
  // When both binds reached the server, HTTP sizing may deliver pixels
  // before its response. Keep the canvas blank until the conditional bind
  // has to decide whether that in-flight frame needs another render.
  const delayFrame = mode === 'slow-size' || (!hideAnnouncement && mode === 'all-confirmations-lost')
  const fault = window.fault = {
    attempts: 0, droppedAcks: 0, droppedEvents: 0, sizeEvents: 0, droppedSizeEvents: 0,
    droppedSizes: 0, announced: false, hidden: false
  }
  let viewId
  window.WebSocket = class extends WebSocket {
    constructor(...args) {
      super(...args)
      this.blocked = new Set()
      const delay = (event, name) => {
        event.stopImmediatePropagation()
        const start = performance.now()
        setTimeout(() => {
          fault[name] = Math.round(performance.now() - start)
          this.dispatchEvent(new MessageEvent('message', { data: event.data }))
        }, 2000)
      }
      this.addEventListener('message', e => {
        if (!e.isTrusted) return
        if (typeof e.data === 'string' && e.data.startsWith('42["connected",')) {
          const greeting = JSON.parse(e.data.slice(2))
          const capabilities = greeting[1].capabilities
          if (capabilities?.includes('conditional-first-frame-v1')) {
            fault.announced = true
            if (hideAnnouncement) {
              // Exercise socket sizing on a session that did not negotiate
              // conditional renders. Leave the actual HTTP response intact.
              greeting[1].capabilities = capabilities.filter(c => c !== 'conditional-first-frame-v1')
              e.stopImmediatePropagation()
              fault.hidden = true
              return this.dispatchEvent(new MessageEvent('message', { data: '42' + JSON.stringify(greeting) }))
            }
          }
        }
        if (typeof e.data === 'string' && e.data.startsWith('42["view_ack",')) {
          const [, event] = JSON.parse(e.data.slice(2))
          if (event.viewId === viewId && event.success && event.message === 'View size updated') {
            fault.sizeEvents++
            if (mode === 'all-confirmations-lost') {
              e.stopImmediatePropagation()
              fault.droppedSizeEvents++
            }
          }
        }
        // A binary Socket.IO event is one text envelope and one attachment.
        // Dropping just one would corrupt the decoder on the next event.
        if ((delayFrame || mode === 'first-frame-lost') && !fault.heldFrame) {
          if (typeof e.data === 'string' && e.data.startsWith('451-["slice_result",') &&
              JSON.parse(e.data.slice(4))[1].viewId === viewId) {
            this.holdAttachment = true
            if (delayFrame) return delay(e, 'headerDelayMs')
            e.stopImmediatePropagation()
          } else if (this.holdAttachment && typeof e.data !== 'string') {
            fault.heldFrame = true
            if (delayFrame) return delay(e, 'pixelDelayMs')
            e.stopImmediatePropagation()
          }
        }
        if (typeof e.data === 'string' && e.data.startsWith('42["view_bound",')) {
          const [, event] = JSON.parse(e.data.slice(2))
          if (event.viewId === viewId && event.bindingId &&
              (mode === 'all-confirmations-lost' || (mode === 'all-acks-lost' && !fault.droppedEvents))) {
            e.stopImmediatePropagation()
            fault.droppedEvents++
          }
        }
        const ack = typeof e.data === 'string' && e.data.match(/^43(\d+)\[/)
        if (ack && ack[1] === this.delayAck) return delay(e, 'ackDelayMs')
        if (ack && this.blocked.delete(ack[1])) {
          e.stopImmediatePropagation()
          fault.droppedAcks++
        }
      })
    }
    send(data) {
      const size = typeof data === 'string' && data.match(/^42(\d+)\["set_view_size",/)
      if (size && JSON.parse(data.slice(data.indexOf('[')))[1].viewId === viewId) {
        if (mode === 'sizing-lost') {
          fault.droppedSizes++
          return
        }
        if (mode === 'all-confirmations-lost') this.blocked.add(size[1])
        if (mode === 'slow-size') this.delayAck = size[1]
      }
      const match = typeof data === 'string' && data.match(/^42(\d+)\["bind_view",/)
      if (!match) return super.send(data)
      const [, bind] = JSON.parse(data.slice(data.indexOf('[')))
      if (bind.render !== false || (viewId && bind.viewId !== viewId)) return super.send(data)
      viewId = bind.viewId
      fault.attempts++
      if (mode === 'first-frame-lost') return super.send(data)
      if (['all-binds-lost', 'sizing-lost', 'slow-size'].includes(mode)) return
      if (fault.attempts > 1 && !['all-acks-lost', 'all-confirmations-lost'].includes(mode)) return super.send(data)
      const ack = '43' + match[1]
      if (mode === 'reject') {
        setTimeout(() => this.dispatchEvent(new MessageEvent('message', { data: ack + '[{"ok":false}]' })))
      } else if (['lost-ack', 'all-acks-lost', 'all-confirmations-lost'].includes(mode)) {
        this.blocked.add(match[1])
        super.send(data)
      }
      // timeout drops the entire first bind, including the server-side subscription.
    }
  }
}

async function painted(page, layer, hover = true) {
  await page.waitForFunction(index => window.probe.draws.at(-1)?.layer === index, layer, { timeout: 6000 })
  await expect(page.locator('.stack-slice-slider')).toHaveValue(String(layer))
  if (hover) await expect(page.getByText(new RegExp('X:\\s*\\d+\\s+Y:\\s*\\d+\\s+' + (layer - 33) * 24 + '\\.000 HU'))).toBeVisible()
}

async function center(page) {
  const box = await page.locator('canvas.viewer-numeric-slice').boundingBox()
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  return box
}

async function navigation(page, record) {
  const context = page.context()
  const cdp = await context.newCDPSession(page)
  await cdp.send('Network.enable')
  await cdp.send('Network.emulateNetworkConditions', {
    offline: false, latency: 50, downloadThroughput: 2500000, uploadThroughput: 2500000
  })
  await center(page)
  await painted(page, 32)
  const wheel = async sign => {
    await page.mouse.wheel(0, sign * 120)
    await page.waitForTimeout(43)
  }
  await wheel(1)
  await painted(page, 33)
  for (const sign of [1, 1, -1, -1, -1]) await wheel(sign)
  await painted(page, 32)
  await page.waitForTimeout(750)
  await painted(page, 32)
  assert.ok((await page.evaluate(() => window.probe.draws)).every(d => [32, 33].includes(d.layer)))
  const start = record.http.length
  await wheel(1)
  await painted(page, 33)
  assert.equal(record.http.length, start)
  await wheel(1)
  for (const value of [53, 2, 57, 4]) {
    await page.locator('.stack-slice-slider').fill(String(value))
    await page.waitForTimeout(40)
  }
  await painted(page, 4)
  await page.waitForTimeout(700)
  await painted(page, 4)
  await page.setViewportSize({ width: 1230, height: 800 })
  await page.waitForTimeout(400)
  await center(page)
  await painted(page, 4)
  await page.locator('.stack-slice-slider').fill('1')
  await wheel(-1)
  await wheel(-1)
  await wheel(1)
  await painted(page, 2)
  await page.locator('.stack-slice-slider').fill('4')
  await painted(page, 4)
  await cdp.detach()
  const sockets = record.binds.length
  const confirmed = await page.evaluate(() => window.probe.draws.length)
  const lost = page.waitForFunction(() => document.body.innerText.includes('未连接') ||
    document.body.innerText.includes('重连'))
  await context.setOffline(true)
  try {
    await lost
    await painted(page, 4)
  } finally { await context.setOffline(false) }
  await expect.poll(() => record.binds.length, { timeout: 10000 }).toBeGreaterThan(sockets)
  await page.waitForTimeout(700)
  await painted(page, 4)
  assert.ok(await page.evaluate(at => window.probe.draws.slice(at).every(d => d.layer === 4), confirmed))
  await wheel(-1)
  await painted(page, 3)
  // A failed uncached step leaves the confirmed sample intact. The retry must
  // use the confirmed plane as its starting point, not the rejected target.
  await page.route('**/view/slice', route => route.abort('internetdisconnected'), { times: 1 })
  const failed = page.waitForEvent('requestfailed', req => req.url().endsWith('/view/slice'))
  await wheel(1)
  await painted(page, 4)
  await wheel(1)
  await failed
  await painted(page, 4)
  await wheel(1)
  await painted(page, 5)
  assert.deepEqual(record.http.slice(-2), [5, 5])
}

// Hold a real request until the text and pixels have been checked, even on
// a fast test machine. Do not include this artificial delay in the timings.
async function withHeldSlice(page, checkState) {
  let release
  const gate = new Promise(resolve => { release = resolve })
  await page.route('**/view/slice', async route => { await gate; await route.continue() }, { times: 1 })
  try { await checkState() } finally { release() }
}

// Keep all bytes back past the idle deadline. The slider must return to the
// painted layer, and a subsequent input should work without reconnecting.
async function idleDownload(page, record, output, mobile) {
  const slider = mobile ? page.getByTestId('mobile-slice-range') : page.locator('.stack-slice-slider')
  const notice = page.locator('.viewer-slice-position')
  const close = page.locator('.mobile-shell__sheet-close')
  if (mobile && await close.isVisible()) await close.click()
  const showing = async layer => {
    await expect(slider).toHaveValue(String(layer))
    await expect(notice).toHaveCount(0)
    await expect.poll(() => page.evaluate(() => window.probe.draws.at(-1)?.layer)).toBe(layer)
    const gray = await page.locator('canvas.viewer-numeric-slice').evaluate(canvas =>
      canvas.getContext('2d').getImageData(canvas.width / 2, canvas.height / 2, 1, 1).data[0])
    assert.equal(gray, layer === 32 ? 124 : 161)
  }
  const began = performance.now()
  await withHeldSlice(page, async () => {
    await slider.fill('44')
    await expect(notice).toHaveText(/正在定位 44 \/ 65，当前显示 32|Loading 44 \/ 65, showing 32/)
    await expect(page.locator('.viewer-slice-timeout')).toHaveText(
      /切片下载超时，当前显示第 32 层|Slice download timed out, showing slice 32/, { timeout: 20000 })
    record.idleMs = Math.round(performance.now() - began)
    assert.ok(record.idleMs >= 14500 && record.idleMs < 20000)
    await showing(32)
    await page.screenshot({ path: output + '/' + record.name + '-rollback.png', scale: 'css' })
  })
  await slider.fill('44')
  await showing(44)
  await expect(page.locator('.viewer-slice-timeout')).toHaveCount(0)
  assert.deepEqual(record.http, [44, 44])
  assert.equal(record.binaries, 1)
}

async function position(page, record, output, mobile) {
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('Network.enable')
  await cdp.send('Network.emulateNetworkConditions', {
    offline: false, latency: 50, downloadThroughput: 2500000, uploadThroughput: 2500000
  })
  const slider = mobile ? page.getByTestId('mobile-slice-range') : page.locator('.stack-slice-slider')
  const current = page.locator(mobile ? '.mobile-shell__slice-copy strong' : '.stack-slice-label + span')
  const notice = page.locator('.viewer-slice-position')
  if (mobile) {
    const close = page.locator('.mobile-shell__sheet-close')
    if (await close.isVisible()) await close.click()
  } else await center(page)
  const visible = async layer => {
    await expect(current).toHaveText(mobile ? layer + ' / 65' : String(layer))
    await expect.poll(() => page.evaluate(() => window.probe.draws.at(-1).layer)).toBe(layer)
    const gray = await page.locator('canvas.viewer-numeric-slice').evaluate(canvas =>
      canvas.getContext('2d').getImageData(canvas.width / 2, canvas.height / 2, 1, 1).data[0])
    assert.equal(gray, layer === 32 ? 124 : 161)
    if (!mobile) await expect(page.getByText(new RegExp((layer - 33) * 24 + '\\.000 HU'))).toBeVisible()
  }
  await withHeldSlice(page, async () => {
    await slider.fill('44')
    await expect(notice).toBeVisible()
    await expect(notice).toHaveText(/正在定位 44 \/ 65，当前显示 32|Loading 44 \/ 65, showing 32/)
    await visible(32)
    await page.screenshot({ path: output + '/' + record.name + '-pending.png', scale: 'css' })
  })
  await visible(44)
  await expect(notice).toHaveCount(0)
  assert.deepEqual(record.http, [44])
  await page.route('**/view/slice', route => route.abort('internetdisconnected'), { times: 1 })
  const failed = page.waitForEvent('requestfailed', req => req.url().endsWith('/view/slice'))
  await slider.fill('50')
  await failed
  await visible(44)
  await expect(slider).toHaveValue('44')
  await expect(notice).toHaveCount(0)
  await slider.fill('32')
  await visible(32)
  await expect(notice).toHaveCount(0)
  assert.deepEqual(record.http, [44, 50])
  if (mobile) {
    const play = page.getByTestId('mobile-slice-play')
    await withHeldSlice(page, async () => {
      await play.click()
      await expect(notice).toHaveText(/正在定位 33 \/ 65，当前显示 32|Loading 33 \/ 65, showing 32/)
      await play.click()
      await expect(notice).toHaveCount(0)
    })
    await page.waitForTimeout(700)
    await visible(32)
    assert.deepEqual(record.http, [44, 50, 33])
  }
  await cdp.detach()
}

async function drawLine(page, box) {
  await page.mouse.move(box.x + box.width * .4, box.y + box.height * .5)
  await page.mouse.down()
  await page.mouse.move(box.x + box.width * .55, box.y + box.height * .5, { steps: 6 })
  await page.mouse.up()
}

async function cacheAfterSocketUpdate(page, record) {
  const slider = page.locator('.stack-slice-slider')
  const labels = page.locator('[data-measurement-label]')
  await center(page)
  await painted(page, 32)
  await page.mouse.wheel(0, 120)
  await painted(page, 33)
  // Clear MTF keeps the Stack on 33 but asks the server for a new render.
  const before = await page.evaluate(() => window.probe.draws.length)
  await page.getByTitle('重置 选项', { exact: true }).click()
  await page.getByText('清除 MTF', { exact: true }).click()
  await page.waitForFunction(n => window.probe.draws.length > n, before)
  await expect.poll(() => record.revisions.length).toBe(2)
  const [first, refreshed] = record.revisions
  assert.deepEqual([first.layer, refreshed.layer], [32, 33])
  assert.ok(refreshed.revision > first.revision)
  assert.ok(refreshed.generation > first.generation)
  await center(page)
  await painted(page, 33)

  // Replaying 32 is a local move. Its old wire revision must not suppress it.
  await page.mouse.wheel(0, -120)
  await expect(slider).toHaveValue('32')
  await painted(page, 32)
  record.back = await page.evaluate(() => {
    const canvas = document.querySelector('canvas.viewer-numeric-slice')
    const gray = canvas.getContext('2d').getImageData(canvas.width / 2, canvas.height / 2, 1, 1).data[0]
    const hu = document.body.innerText.match(/X:\s*\d+\s+Y:\s*\d+\s+(-?[.\d]+)\s*HU/)?.[1]
    return { gray, hu: Number(hu), layer: Number(document.querySelector('.stack-slice-slider').value) }
  })
  assert.deepEqual(record.back, { gray: 124, hu: -24, layer: 32 })
  await page.getByTitle('测量 选项', { exact: true }).click()
  await page.getByText('线段', { exact: true }).click()
  const box = await center(page)
  await drawLine(page, box)
  await expect(labels).toHaveCount(1)
  await expect(labels).toContainText('mm')
  await page.mouse.wheel(0, 120)
  await painted(page, 33, false)
  await expect(labels).toHaveCount(0)
  await page.mouse.wheel(0, -120)
  await painted(page, 32, false)
  await expect(labels).toHaveCount(1)
  assert.deepEqual(record.http, [33])
}

async function measurements(page) {
  const labels = page.locator('[data-measurement-label]')
  await page.getByTitle('测量 选项', { exact: true }).click()
  await page.getByText('线段', { exact: true }).click()
  const box = await center(page)
  await withHeldSlice(page, async () => {
    const requested = page.waitForRequest('**/view/slice')
    await page.mouse.wheel(0, 120)
    await requested
    await drawLine(page, box)
    await expect(labels).toHaveCount(0)
    await painted(page, 32, false)
    // Start on the old image, but release only after the new frame is drawn.
    await page.mouse.move(box.x + box.width * .4, box.y + box.height * .5)
    await page.mouse.down()
    await page.mouse.move(box.x + box.width * .5, box.y + box.height * .5)
  })
  await painted(page, 33, false)
  await page.mouse.move(box.x + box.width * .55, box.y + box.height * .5)
  await page.mouse.up()
  await page.waitForTimeout(200)
  await expect(page.getByText(/-24\.000 HU/)).toHaveCount(0)
  await expect(labels).toHaveCount(0)
  await drawLine(page, box)
  await expect(labels).toHaveCount(1)
  await expect(labels).toContainText('mm')
  await page.mouse.wheel(0, -120)
  await painted(page, 32, false)
  await expect(labels).toHaveCount(0)
  await page.mouse.wheel(0, 120)
  await painted(page, 33, false)
  await expect(labels).toHaveCount(1)
}

async function playback(page, record, mobile) {
  if (mobile) {
    const close = page.locator('.mobile-shell__sheet-close')
    if (await close.isVisible()) await close.click()
  }
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('Network.enable')
  await cdp.send('Network.emulateNetworkConditions', {
    offline: false, latency: 50, downloadThroughput: 2500000, uploadThroughput: 2500000
  })
  const button = name => mobile ? page.getByTestId('mobile-slice-play') : page.getByTitle(name, { exact: true })
  if (!mobile) await button('播放 选项').click()
  const frame = async layer => {
    if (!mobile) return painted(page, layer, false)
    assert.equal(await page.evaluate(() => window.probe.draws.at(-1).layer), layer)
    await expect(page.getByTestId('mobile-slice-range')).toHaveValue(String(layer))
  }
  const loading = layer => page.waitForRequest(req => req.url().endsWith('/view/slice') && req.postDataJSON().sliceIndex === layer - 1)
  const next = loading(34)
  await button('播放').click()
  await next
  await button('暂停播放').click()
  await page.waitForTimeout(700)
  await frame(33)
  assert.deepEqual(record.http, [33, 34])
  const resumed = loading(35)
  await button('继续播放').click()
  await resumed
  await button('停止播放').click()
  await page.waitForTimeout(700)
  await frame(34)
  assert.deepEqual(record.http, [33, 34, 34, 35])
  if (mobile) {
    await page.getByTestId('mobile-slice-range').fill('33')
    await page.waitForFunction(() => window.probe.draws.at(-1).layer === 33)
    await frame(33)
  } else {
    await center(page)
    await page.mouse.wheel(0, -120)
    await painted(page, 33)
  }
  assert.equal(record.http.length, 4)
  await cdp.detach()
}

async function layout(page) {
  await page.getByTitle(/布局 选项/).first().click()
  await page.locator('.layout-custom-cell[title="1 x 2"]').click()
  await expect(page.locator('.layout-view__slice-slider').first()).toBeVisible()
  await page.setViewportSize({ width: 1290, height: 800 })
  await page.waitForTimeout(500)
  const canvas = page.locator('canvas.viewer-numeric-slice').first()
  await expect(canvas).toBeVisible()
  await expect.poll(() => canvas.evaluate(c => c.getContext('2d').getImageData(c.width/2, c.height/2, 1, 1).data[0])).toBe(124)
}

export async function check(browser, open, origin, output, scenario) {
  const conditional = scenario.startsWith('conditional-')
  const name = conditional ? scenario.slice('conditional-'.length) : scenario
  const hideAnnouncement = !conditional && [
    'reject', 'all-confirmations-lost', 'all-binds-lost', 'slow-size', 'sizing-lost'
  ].includes(name)
  const mobile = name.startsWith('mobile-')
  const context = await browser.newContext(mobile ? devices['Pixel 7'] : { viewport: { width: 1440, height: 940 } })
  const page = await context.newPage()
  const lost = name === 'first-frame-lost'
  const wire = lost || conditional || hideAnnouncement ? await observeTransfers(page) : null
  page.setDefaultTimeout(lost ? 22000 : 10000)
  const record = { name: scenario, binds: [], sizes: 0, http: [], binaries: 0, errors: [] }
  const openingViews = new Set()
  if (name === 'cache-revision') record.revisions = []
  let acceptedAt
  page.on('pageerror', e => record.errors.push(e.message))
  page.on('request', r => {
    if (r.url().endsWith('/view/slice')) record.http.push(r.postDataJSON().sliceIndex + 1)
    if (r.url().endsWith('/view/setSize')) {
      record.sizes++
      openingViews.add(r.postDataJSON().viewId)
    }
  })
  page.on('response', r => {
    if (lost && r.url().endsWith('/view/setSize') && r.ok()) acceptedAt = performance.now()
  })
  page.on('websocket', socket => {
    socket.on('framesent', ({ payload }) => {
      if (typeof payload === 'string' && payload.includes('["set_view_size",')) {
        openingViews.add(JSON.parse(payload.slice(payload.indexOf('[')))[1].viewId)
        record.binds.push('size')
      }
      if (typeof payload === 'string' && payload.includes('["bind_view",')) {
        const [, bind] = JSON.parse(payload.slice(payload.indexOf('[')))
        openingViews.add(bind.viewId)
        record.binds.push(bindMode(bind))
        if (bind.render !== false && acceptedAt) record.recoveryMs = Math.round(performance.now() - acceptedAt)
      }
    })
    socket.on('framereceived', ({ payload }) => {
      if (typeof payload !== 'string') record.binaries++
      else if (record.revisions && payload.includes('["slice_result",')) {
        const { metadata } = JSON.parse(payload.slice(payload.indexOf('[')))[1]
        record.revisions.push({ layer: metadata.slice_info.current + 1, revision: metadata.renderRevision,
          generation: metadata.numericNavigationGeneration })
      }
    })
  })
  try {
    const fault = wire || ['reject', 'timeout', 'lost-ack', 'all-acks-lost', 'all-confirmations-lost', 'all-binds-lost', 'sizing-lost'].includes(name)
    if (fault) await page.addInitScript(injectBindFailure, { mode: name, hideAnnouncement })
    if (name === 'resize') {
      await page.route('**/view/setSize', async route => {
        await page.setViewportSize({ width: 1210, height: 780 })
        await page.waitForTimeout(200)
        await route.continue()
      }, { times: 1 })
    }
    const opening = await open(page, mobile, origin)
    record.openMs = opening.ms
    if (fault) {
      // Wait beyond the socket size ACK budget. A late timeout must not
      // re-open a Stack whose pixels have already been painted.
      if (name === 'all-confirmations-lost') await page.waitForTimeout(1650)
      record.fault = await page.evaluate(() => window.fault)
      if (conditional || hideAnnouncement) {
        assert.equal(record.fault.announced, true)
        assert.equal(record.fault.hidden, hideAnnouncement)
      }
      assert.equal(record.fault.droppedSizes, name === 'sizing-lost' ? 1 : 0)
      if (conditional) {
        assert.equal(record.sizes, 1)
        assert.equal(record.fault.sizeEvents, 0)
        assert.equal(record.fault.droppedSizeEvents, 0)
        if (name === 'slow-size' || name === 'all-confirmations-lost') {
          assert.ok(record.fault.headerDelayMs > 1500 && record.fault.pixelDelayMs > 1500)
        }
      } else if (name === 'all-confirmations-lost') {
        assert.equal(record.fault.sizeEvents, 1)
        assert.equal(record.fault.droppedSizeEvents, 1)
        assert.equal(record.sizes, 0)
      }
      if (hideAnnouncement && name === 'slow-size') {
        assert.equal(record.fault.sizeEvents, 1)
        assert.equal(record.fault.droppedSizeEvents, 0)
        for (const delay of ['headerDelayMs', 'pixelDelayMs', 'ackDelayMs']) assert.ok(record.fault[delay] > 1500, delay)
        assert.equal(record.sizes, 0)
      }
      if (lost) {
        assert.equal(record.fault.heldFrame, true)
        assert.equal(record.sizes, 1)
        assert.ok(record.recoveryMs >= 14500 && record.recoveryMs < 21000, 'Expected the 15 s recovery bind')
      }
      // With one confirmation left, a silent retry must never request a second image.
      // Even a completely lost subscription must retain the numeric transport.
      const expected = {
        reject: [1, 0, 0, ['size']],
        timeout: [2, 0, 0, ['silent']],
        'lost-ack': [1, 1, 0, ['silent']],
        'all-acks-lost': [2, 2, 1, ['silent', 'silent']],
        'all-confirmations-lost': [2, 3, 2, ['silent', 'silent', 'size']],
        'all-binds-lost': [2, 0, 0, ['size']],
        'slow-size': [2, 0, 0, ['size']],
        'first-frame-lost': [1, 0, 0, ['silent', 'render']],
        'sizing-lost': [2, 0, 0, ['conditional']],
        'conditional-reject': [1, 0, 0, ['conditional']],
        'conditional-all-confirmations-lost': [2, 2, 2, ['silent', 'silent', 'conditional']],
        'conditional-all-binds-lost': [2, 0, 0, ['conditional']],
        'conditional-slow-size': [2, 0, 0, ['conditional']]
      }
      assert.deepEqual([record.fault.attempts, record.fault.droppedAcks, record.fault.droppedEvents,
        record.binds], expected[scenario])
      assert.equal(record.binaries, lost ? 2 : 1)
      await center(page)
      await painted(page, 32)
      await page.mouse.wheel(0, 120)
      await painted(page, 33)
      if (wire) {
        record.viewCount = openingViews.size
        assert.equal(record.viewCount, 1)
        assert.ok([...openingViews][0])
        record.canvas = await page.evaluate(() => {
          const { draws } = window.probe
          return [draws[0], draws.at(-1)].map(({ layer, gray }) => ({ layer, gray }))
        })
        record.frames = wire.pixels
        record.slices = await wire.http()
        assert.deepEqual(wire.problems, [])
        assert.deepEqual(wire.binds, record.binds.filter(kind => kind !== 'size'))
        assert.deepEqual(record.canvas, [{ layer: 32, gray: 124 }, { layer: 33, gray: 127 }])
        assert.deepEqual(record.frames.map(f => f.layer), lost ? [32, 32] : [32])
        for (const [index, frame] of record.frames.entries()) {
          assert.deepEqual([frame.hu, frame.bytes, frame.repeated], [-24, 1048576, index > 0])
        }
        assert.deepEqual(record.slices.map(r => [r.target, r.hu, r.state]), [[33, 0, 'complete']])
        assert.deepEqual(record.http, [33])
        assert.deepEqual(record.binds, expected[scenario][3])
        assert.equal(record.sizes, lost || conditional || name === 'sizing-lost' ? 1 : 0)
      }
    } else if (name === 'resize') {
      assert.equal(page.viewportSize().width, 1210)
      await center(page)
      await painted(page, 32)
      await page.mouse.wheel(0, 120)
      await painted(page, 33)
    } else if (name === 'position' || name === 'mobile-position') await position(page, record, output, mobile)
    else if (name === 'idle-download' || name === 'mobile-idle-download') await idleDownload(page, record, output, mobile)
    else if (name === 'cache-revision') await cacheAfterSocketUpdate(page, record)
    else if (name === 'measurements') await measurements(page)
    else if (name === 'playback' || name === 'mobile-playback') await playback(page, record, mobile)
    else if (name === 'layout') await layout(page)
    else await navigation(page, record)
    assert.deepEqual(record.errors, [])
  } catch (e) {
    if (wire) {
      record.fault = await page.evaluate(() => window.fault).catch(() => null)
      record.frames = wire.pixels
    }
    record.failure = e.message.slice(0, 500)
  } finally {
    await page.screenshot({ path: output + '/' + scenario + '.png' })
    await context.close()
  }
  return record
}
