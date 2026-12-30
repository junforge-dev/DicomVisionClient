import { confirmWebUpload } from './web-upload'
import { expect, test } from '@playwright/test'
import { expectClearCompareGuides } from './support/compareGuides'
import { fixturePath } from './support/fixturePath'
import { legacyFirstFrame } from './support/legacyFirstFrame'
import { observeRemoteStackLink } from './support/remoteStackLink'

for (const scenario of ['delayed confirmations', 'missing subscription', 'lost first image', 'reconnect'] as const) {
  test('Remote Compare first frames on two CT panes: ' + scenario, async ({ page, isMobile }) => {
    test.skip(process.env.VITE_CLIENT_SLICE_RENDERING === '1' || isMobile)
    test.setTimeout(45_000)
    const link = await observeRemoteStackLink(page, scenario)
    await page.goto('/')
    await page.locator('.app-initial-locale').getByRole('button', { name: /简体中文/ }).click()
    for (const [folder, title] of [['e2e-water-series', 'Water QA truth'], ['e2e-ramp-series', 'Wire ramp profile truth']]) {
      await page.getByRole('button', { name: '上传 DICOM', exact: true }).click()
      const chooser = page.waitForEvent('filechooser')
      await page.getByRole('button', { name: /上传文件夹/ }).click()
      await (await chooser).setFiles(fixturePath(folder))
      await confirmWebUpload(page)
      await expect(page.getByText(title, { exact: true }).first()).toBeVisible()
    }
    const sizes: { id: string; width: number; height: number }[] = []
    page.on('request', request => {
      if (request.method() === 'POST' && request.url().endsWith('/view/setSize')) {
        const { viewId, size } = request.postDataJSON()
        sizes.push({ id: viewId, width: size.width, height: size.height })
      }
    })
    await page.getByRole('button', { name: /^Water QA truth/ }).first().click({ button: 'right' })
    await page.getByText('对比', { exact: true }).click()
    const [resize] = await Promise.all([
      page.waitForResponse(r => r.request().method() === 'POST' && r.url().endsWith('/view/setSize')),
      page.locator('.series-compare-dialog__candidate').filter({ hasText: 'Wire ramp profile truth' }).click()
    ])
    expect(resize.ok()).toBe(true)
    test.skip((await resize.json()).supportsConditionalBind !== true, 'Conditional bind is not advertised')
    await expect.poll(() => new Set(link.frames.map(frame => frame.id)).size).toBe(2)
    await page.waitForTimeout(400)
    link.release()

    const images = page.locator('.compare-stack-pane__body img.viewer-image-buffer--active')
    const painted = () => images.evaluateAll((elements: HTMLImageElement[]) =>
      elements.filter(img => img.complete && img.naturalWidth && img.getBoundingClientRect().width).map(img => img.currentSrc))
    await expect.poll(async () => (await painted()).length, { timeout: 22_000 }).toBe(2)
    const reconnect = scenario === 'reconnect'
    if (reconnect) {
      await expectClearCompareGuides(page)
      const original = await painted()
      await link.disconnect()
      await expect.poll(async () => (await painted()).filter(src => !original.includes(src)).length, { timeout: 12_000 }).toBe(2)
      await expectClearCompareGuides(page)
    }
    await page.waitForTimeout(500)
    console.info('Remote Compare', JSON.stringify({ scenario, sizes, ...link }))
    const ids = sizes.map(size => size.id)
    expect(ids).toHaveLength(2)
    expect(new Set(ids).size).toBe(2)
    expect(link.frames.every(frame => frame.bytes > 0 && ids.includes(frame.id))).toBe(true)
    for (const id of ids) {
      const lost = scenario === 'lost first image' && link.frames[0].id === id
      const policies = reconnect ? ['always'] : ['if-unbound']
      if (lost) policies.push('always')
      expect(link.silent.filter(view => view === id)).toHaveLength(reconnect ? 1 : 2)
      expect(link.frames.filter(frame => frame.id === id).map(frame => frame.connection))
        .toEqual(reconnect ? [1, 2] : lost ? [1, 1] : [1])
      expect(link.renders.filter(render => render.id === id).map(render => render.policy)).toEqual(policies)
    }
  })
}

for (const mode of ['normal', 'delayed', 'slow attachment', 'lost', 'silent bind rejected',
  'delayed size ACK', 'legacy encoded', 'custom palette', 'custom palette after uplink loss'] as const) {
  test('Compare first frames on two CT panes: ' + mode, async ({ page, isMobile }) => {
    test.skip(process.env.VITE_CLIENT_SLICE_RENDERING !== '1' || isMobile)
    test.setTimeout(45_000)
    let comparing = false
    const slowBody = mode === 'slow attachment' || mode === 'delayed size ACK'
    const lostUplink = mode === 'custom palette after uplink loss'
    const colored = mode === 'custom palette' || lostUplink
    const droppedSizes: string[] = []
    const initialPalettes: { viewId: string; sliceProtocol?: string }[] = []
    const silent: string[] = []
    const renders: string[] = []
    const sizes: string[] = []
    const httpSlices: string[] = []
    const encoded: string[] = []
    const frames: { id: string; bytes: number; at: number }[] = []
    const held: { id?: string; release?: () => void } = {}
    page.on('request', request => {
      if (comparing && request.url().endsWith('/api/v1/view/setSize')) sizes.push(request.postDataJSON().viewId)
      if (comparing && request.url().endsWith('/api/v1/view/slice')) httpSlices.push(request.postDataJSON().viewId)
    })
    await page.routeWebSocket(/\/socket\.io\//, client => {
      const server = client.connectToServer()
      client.onMessage(data => {
        if (comparing && typeof data === 'string' && /^42\d*\["view_operation",/.test(data)) {
          const [, payload] = JSON.parse(data.slice(data.indexOf('[')))
          if (payload.opType === 'pseudocolor' && !sizes.includes(payload.viewId) &&
              !frames.some(frame => frame.id === payload.viewId)) initialPalettes.push(payload)
        }
        if (comparing && typeof data === 'string' && /^42\d*\["(bind_view|set_view_size)",/.test(data)) {
          const [event, payload] = JSON.parse(data.slice(data.indexOf('[')))
          if (event === 'set_view_size') {
            if (lostUplink) {
              // Only the palette operation reaches the server before HTTP sizing.
              droppedSizes.push(payload.viewId)
              return
            }
            sizes.push(payload.viewId)
            if (mode === 'legacy encoded') {
              // Older servers do not negotiate slice-v1 on socket resize.
              delete payload.sliceProtocol
              server.send(data.slice(0, data.indexOf('[')) + JSON.stringify([event, payload]))
              return
            }
          } else if (payload.render !== false) renders.push(payload.viewId)
          else {
            silent.push(payload.viewId)
            if (lostUplink) return
            if (mode === 'silent bind rejected' || mode === 'delayed size ACK' || mode === 'legacy encoded') {
              // An older peer may refuse a silent subscription. Let the real
              // server handle the subsequent socket resize and its pixels.
              client.send('43' + data.slice(2, data.indexOf('[')) + '[{"ok":false}]')
              return
            }
          }
        }
        server.send(data)
      })
      let pending: { id: string; header: string; withhold: boolean } | undefined
      const backlog: (string | Buffer)[] = []
      server.onMessage(data => {
        if (mode === 'legacy encoded' || mode === 'delayed size ACK' || mode === 'silent bind rejected' || lostUplink) {
          data = legacyFirstFrame(data)
        }
        if (slowBody && held.release) {
          backlog.push(data)
          return
        }
        // Lose the early notification. The request-specific ACK remains
        // queued behind the second frame until its slow body is released.
        if (mode === 'delayed size ACK' && typeof data === 'string' && data.startsWith('42["view_ack",')) return
        // Forward the real handshake and every ACK. Withhold a whole Socket.IO
        // event (the envelope and its one binary attachment) on one side only.
        if (comparing && typeof data === 'string' && data.startsWith('451-')) {
          const [event, payload] = JSON.parse(data.slice(4))
          if (event === 'image_update') encoded.push(payload.viewId)
          if (event === 'slice_result') {
            pending = { id: payload.viewId, header: data, withhold: (mode === 'delayed' || mode === 'lost') && !held.id }
            if (pending.withhold) return
          }
        } else if (typeof data !== 'string' && pending) {
          const { id, header, withhold } = pending
          pending = undefined
          frames.push({ id, bytes: data.length, at: performance.now() })
          if (slowBody && frames.length === 2) {
            // The header reached Socket.IO but this body blocks all following
            // messages on the same connection beyond the missing-frame timer.
            held.id = id
            held.release = () => {
              held.release = undefined
              client.send(data)
              for (const queued of backlog) client.send(queued)
            }
            return
          }
          if (withhold) {
            held.id = id
            held.release = () => { client.send(header); client.send(data) }
            return
          }
        }
        client.send(data)
      })
    })

    await page.goto('/')
    await page.locator('.app-initial-locale').getByRole('button', { name: /简体中文/ }).click()
    await page.getByRole('button', { name: '上传 DICOM', exact: true }).click()
    const chooser = page.waitForEvent('filechooser')
    await page.getByRole('button', { name: /上传文件夹/ }).click()
    await (await chooser).setFiles(fixturePath('e2e-compare-series'))
    await confirmWebUpload(page)
    const open = async () => {
      await page.getByRole('button', { name: /^Comparison A/ }).first().click({ button: 'right' })
      await page.getByText('对比', { exact: true }).click()
      comparing = true
      await page.locator('.series-compare-dialog__candidate').filter({ hasText: 'Comparison B' }).click()
    }
    const palette = (value: string) => page.evaluate(async preset => {
      const { useUiPreferences } = await import('/src/composables/ui/useUiPreferences.ts')
      useUiPreferences().defaultCtPseudocolorKey.value = preset
    }, value)
    if (colored) await palette('rainbow')
    await open()

    if (mode === 'legacy encoded') {
      const images = page.locator('.compare-stack-pane__body img.viewer-image-buffer--active')
      await expect.poll(() => images.evaluateAll((elements: HTMLImageElement[]) =>
        elements.filter(img => img.complete && img.naturalWidth > 0 && img.getBoundingClientRect().width > 0).length
      )).toBe(2)
      await page.waitForTimeout(700)
      expect(new Set(encoded).size).toBe(2)
      expect(encoded).toHaveLength(2)
      expect(encoded.sort()).toEqual(silent.sort())
      expect(sizes.sort()).toEqual(silent)
      expect(httpSlices).toEqual([])
      expect(frames).toEqual([])
      expect(renders).toEqual([])
      return
    }

    const panes = page.locator('.compare-stack-pane__body canvas.viewer-numeric-slice')
    const painted = (color = false) => panes.evaluateAll((elements: HTMLCanvasElement[], colored) => elements.filter(canvas => {
      const [r, g, b, a] = canvas.getContext('2d')!.getImageData(canvas.width / 2, canvas.height / 2, 1, 1).data
      return canvas.dataset.renderer && (colored ? r !== g || g !== b : r === g && g === b && r > 0) && a === 255
    }).map(canvas => canvas.dataset.viewId).sort(), color)
    await expect.poll(() => new Set(frames.map(f => f.id)).size, { timeout: 15_000 }).toBe(2)
    const ids = [...new Set(frames.map(f => f.id))].sort()
    if (colored) {
      expect(initialPalettes.map(p => p.viewId).sort()).toEqual(ids)
      expect(initialPalettes.map(p => p.sliceProtocol)).toEqual(['slice-v1', 'slice-v1'])
      await expect.poll(() => painted(true)).toEqual(ids)
      const state = () => page.evaluate(async viewIds => {
        const { getSliceViewport } = await import('/src/rendering/slice/runtime.ts')
        return viewIds.map(id => {
          const view = getSliceViewport(id)!
          return { index: view.frame.header.metadata.slice_info.current, preset: view.display.layers.image.preset }
        })
      }, ids)
      const initial = await state()
      expect(httpSlices).toEqual([])
      const bounds = (await panes.first().boundingBox())!
      await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2)
      await page.mouse.wheel(0, -120)
      await expect.poll(state).toEqual(initial.map(({ index }) => ({ index: index - 1, preset: 'rainbow' })))
      await page.mouse.wheel(0, 120)
      await expect.poll(state).toEqual(initial)
      await expect.poll(() => painted(true)).toEqual(ids)
      for (const [label, colored] of [['黑白', false], ['彩虹', true]] as const) {
        const toggle = page.getByTitle('伪彩 选项', { exact: true })
        if (await toggle.getAttribute('aria-expanded') !== 'true') await toggle.click()
        await page.getByText(label, { exact: true }).last().click({ timeout: 3000 })
        await expect.poll(() => painted(colored)).toEqual(ids)
      }
      await palette('bw')
      await open()
    }
    if (mode === 'delayed' || mode === 'lost' || slowBody) {
      expect(held.id).toBeTruthy()
      await expect.poll(painted).toEqual(ids.filter(id => id !== held.id))
      if (mode !== 'lost') {
        await page.waitForTimeout(mode === 'slow attachment' ? 16_000 : 2000)
        held.release!()
      }
    }
    await expect.poll(painted, { timeout: 22_000 }).toEqual(ids)
    if (mode === 'normal') await expectClearCompareGuides(page)
    await page.waitForTimeout(700)
    expect(await painted()).toEqual(ids)
    expect(encoded).toEqual([])
    expect(silent.sort()).toEqual(lostUplink ? [...ids, ...ids].sort() : ids)
    expect(droppedSizes.sort()).toEqual(lostUplink ? ids : [])
    expect(sizes.sort()).toEqual(ids)
    expect(httpSlices.sort()).toEqual(colored ? ids : [])
    expect(renders).toEqual(mode === 'lost' ? [held.id] : [])
    for (const id of ids) {
      const received = frames.filter(f => f.id === id)
      const retried = mode === 'lost' && id === held.id
      expect(received).toHaveLength(retried ? 2 : 1)
      if (retried) expect(received[1].at - received[0].at).toBeGreaterThan(14_000)
      for (const frame of received) expect(frame.bytes).toBe(80 * 64 * Float32Array.BYTES_PER_ELEMENT)
    }
  })
}
