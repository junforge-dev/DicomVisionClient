import assert from 'node:assert/strict'

// In-page timing, including only the draw and DOM update, never the pixel readback.
export function observeCanvas() {
  const wheels = [], draws = []
  window.probe = { wheels, draws }
  addEventListener('wheel', e => wheels.push({ at: performance.now(), delta: e.deltaY }), true)
  new MutationObserver(records => {
    const at = performance.now()
    for (const { target: canvas } of records) {
      if (!canvas.matches('canvas.viewer-numeric-slice') || !canvas.isConnected) continue
      const [r,g,b,a] = canvas.getContext('2d').getImageData(canvas.width / 2, canvas.height / 2, 1, 1).data
      // 24 HU/step at WW 2000, WL 0. Adjacent values differ by at least 3 gray levels.
      const layer = Math.round((r - 127.5) / 3.06) + 33
      const valid = r === g && g === b && a === 255 && canvas.dataset.renderer === 'WebGL2' &&
        layer >= 1 && layer <= 65 && Math.abs(r - (127.5 + (layer - 33) * 3.06)) <= 1
      draws.push({ at, gray: r, layer: valid ? layer : null, inputs: wheels.length })
    }
  }).observe(document, { subtree: true, attributes: true, attributeFilter: ['data-renderer'] })
}

export function bindMode({ render, renderIfUnbound }) {
  if (render === false) return 'silent'
  return renderIfUnbound === true ? 'conditional' : 'render'
}

export async function observeTransfers(page) {
  const cdp = await page.context().newCDPSession(page)
  const requests = new Map(), frames = new Map(), pixels = [], binds = [], problems = []
  const checks = []
  function inspect(header, body) {
    const layer = header.metadata.slice_info.current + 1
    const hu = body.readFloatLE(4 * (256 * 512 + 256))
    assert.equal(header.protocol, 'slice-v1')
    assert.equal(header.metadata.slice_info.total, 65)
    assert.equal(header.geometry.width, 512)
    assert.equal(header.geometry.height, 512)
    assert.equal(header.layers[0].dtype, 'float32')
    assert.equal(header.viewId, header.metadata.viewId)
    assert.equal(body.length, 1048576)
    assert.equal(hu, 24 * (layer - 33))
    assert.ok(header.frameId)
    const other = frames.get(layer)
    if (other) {
      assert.ok(header.frameId === other.id, 'frameId changed for the same layer')
      assert.ok(body.equals(other.body), 'pixels changed for the same layer')
    } else {
      assert.ok(![...frames.values()].some(frame => frame.id === header.frameId), 'frameId reused')
      frames.set(layer, { id: header.frameId, body })
    }
    return { layer, hu, revision: header.metadata.renderRevision, repeated: Boolean(other) }
  }
  page.on('websocket', socket => {
    let header
    socket.on('framesent', ({ payload }) => {
      if (typeof payload === 'string' && payload.includes('["bind_view",')) {
        const [, data] = JSON.parse(payload.slice(payload.indexOf('[')))
        binds.push(bindMode(data))
      }
    })
    socket.on('framereceived', ({ payload }) => {
      try {
        if (typeof payload === 'string') {
          if (payload.includes('["slice_result",')) header = JSON.parse(payload.slice(payload.indexOf('[')))[1]
        } else {
          assert.ok(header, 'Unexpected WebSocket binary')
          pixels.push({ bytes: payload.length, ...inspect(header, payload) })
          header = null
        }
      } catch (error) { problems.push(error.message) }
    })
  })
  await cdp.send('Network.enable')
  cdp.on('Network.requestWillBeSent', ({ requestId, request }) => {
    if (!request.url.endsWith('/view/slice')) return
    const payload = JSON.parse(request.postData)
    requests.set(requestId, { target: payload.sliceIndex + 1, received: 0, encoded: 0, state: 'pending' })
  })
  cdp.on('Network.responseReceived', ({ requestId, response }) => {
    const row = requests.get(requestId)
    if (!row) return
    const headers = new Headers(response.headers)
    row.coding = headers.get('content-encoding') || 'identity'
    row.headerBytes = response.encodedDataLength
    if (headers.has('content-length')) row.length = Number(headers.get('content-length'))
  })
  // loadingFinished.encodedDataLength also counts headers and is unavailable
  // on cancellations. Accumulate body bytes for the partial transfers too.
  cdp.on('Network.dataReceived', ({ requestId, dataLength, encodedDataLength }) => {
    const row = requests.get(requestId)
    if (!row) return
    row.received += dataLength
    row.encoded += encodedDataLength
  })
  cdp.on('Network.loadingFailed', ({ requestId, canceled, errorText }) => {
    const row = requests.get(requestId)
    if (row) row.state = canceled ? 'canceled' : errorText
  })
  cdp.on('Network.loadingFinished', ({ requestId, encodedDataLength }) => {
    const row = requests.get(requestId)
    if (!row) return
    checks.push(cdp.send('Network.getResponseBody', { requestId }).then(({ body, base64Encoded }) => {
      const data = Buffer.from(body, base64Encoded ? 'base64' : 'utf8')
      const offset = 4 + data.readUInt32LE()
      const header = JSON.parse(data.subarray(4, offset).toString())
      const frame = inspect(header, data.subarray(offset))
      assert.equal(frame.layer, row.target)
      assert.equal(row.received, data.length)
      // With gzip, a final read of the footer can produce no decoded data
      // and no dataReceived event. Reconcile successful loopback responses
      // against the full transfer and the Content-Length header.
      const encoded = encodedDataLength - row.headerBytes
      assert.ok(encoded >= row.encoded)
      row.encoded = encoded
      if (row.length !== undefined) assert.equal(row.encoded, row.length)
      if (row.coding === 'identity') assert.equal(row.encoded, row.received)
      Object.assign(row, { state: 'complete', hu: frame.hu })
    }).catch(error => problems.push(error.message)))
  })
  return {
    cdp, pixels, binds, problems,
    async http() {
      await Promise.all(checks)
      return [...requests.values()]
    }
  }
}
