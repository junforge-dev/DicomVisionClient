import { confirmWebUpload } from './web-upload'
import { expect, test } from '@playwright/test'
import { disconnectViewer } from './support/disconnectViewer'
import { fixturePath } from './support/fixturePath'
import { legacyFirstFrame } from './support/legacyFirstFrame'

const numeric = process.env.VITE_CLIENT_SLICE_RENDERING === '1'
const modes = ['gray', 'rainbow', 'repeat drop', 'repeat before reconnect', 'lost']
if (numeric) modes.push('PET gray', 'palette reset', 'PET reconnect', 'reflow', 'tab switch', 'legacy encoded')
else modes.push('late frame after retry', 'late frame after resize')

for (const mode of modes) {
  test('Layout first frame for a new slot: ' + mode, async ({ page, isMobile }) => {
    test.skip(isMobile)
    test.setTimeout(40_000)
    await page.setViewportSize({ width: 1500, height: 950 })
    const pet = mode.startsWith('PET')
    const reconnect = mode === 'PET reconnect'
    const autoResize = mode === 'late frame after resize'
    const late = autoResize || mode === 'late frame after retry'
    const colored = reconnect || mode === 'rainbow' || mode === 'palette reset' || mode === 'repeat drop'
    const preset = colored ? 'rainbow' : 'bw'
    const messages: string[] = []
    const frames: { id: string; bytes: number; at: number; revision: number }[] = []
    const creates: string[] = []
    let connections = 0
    let opening = false
    let firstId = ''
    let release: (() => void) | undefined
    page.on('request', request => {
      if (opening && request.method() === 'POST' && request.url().endsWith('/view/create')) {
        creates.push(request.postDataJSON().seriesId)
      }
      if (request.method() === 'POST' && /\/view\/(setSize|slice)$/.test(request.url())) {
        firstId ||= request.postDataJSON().viewId
        if (!opening || request.postDataJSON().viewId === firstId) return
        messages.push(request.url().endsWith('/setSize') ? 'http-size' : 'http-slice')
      }
    })
    await page.routeWebSocket(/\/socket\.io\//, client => {
      const connection = ++connections
      const server = client.connectToServer()
      client.onMessage(async data => {
        if (opening && typeof data === 'string' && /^42\d*\["(bind_view|view_operation|set_view_size)",/.test(data)) {
          const [event, payload] = JSON.parse(data.slice(data.indexOf('[')))
          if (payload.viewId === firstId) return server.send(data)
          const ack = '43' + data.slice(2, data.indexOf('['))
          if (event === 'bind_view') {
            messages.push(payload.render === false ? 'subscribe' : 'render')
            if (mode === 'legacy encoded' && payload.render === false) return client.send(ack + '[{"ok":false}]')
          } else if (event === 'set_view_size') {
            messages.push('socket-size')
            if (mode === 'legacy encoded') {
              delete payload.sliceProtocol
              return server.send(data.slice(0, data.indexOf('[')) + JSON.stringify([event, payload]))
            }
          } else if (payload.opType === 'pseudocolor' || payload.opType === 'petConfig') {
            messages.push([payload.opType, payload.pseudocolorPreset, payload.sliceProtocol].join('/'))
            if (reconnect && connection === 1) {
              await Promise.all([client.close({ code: 1012 }), server.close()])
              return
            }
            // Simulate a peer whose first resize discards a preconfigured palette.
            if (mode === 'palette reset') return client.send(ack + '[{"ok":true}]')
          }
        }
        server.send(data)
      })
      let pending: { id: string; header: string; revision: number } | undefined
      server.onMessage(data => {
        if (mode === 'legacy encoded') data = legacyFirstFrame(data)
        if (opening && typeof data === 'string' && data.startsWith('451-')) {
          const [event, payload] = JSON.parse(data.slice(4))
          if (payload.viewId === firstId) return client.send(data)
          if (event === 'image_update') messages.push('encoded')
          if (event === 'slice_result' || event === 'image_update') {
            pending = { id: payload.viewId, header: data, revision: payload.renderRevision }
            return
          }
        } else if (pending && typeof data !== 'string') {
          const { id, header, revision } = pending
          pending = undefined
          frames.push({ id, bytes: data.length, at: performance.now(), revision })
          if (frames.length === 1 && mode === 'lost') return
          if (frames.length === 1 && (mode === 'reflow' || mode.startsWith('repeat') || late)) {
            release = () => { client.send(header); client.send(data) }
            return
          }
          client.send(header)
        }
        client.send(data)
      })
    })

    await page.goto('/')
    await page.locator('.app-initial-locale').getByRole('button', { name: /简体中文/ }).click()
    const source = numeric ? 'Comparison A' : 'Water QA truth'
    const series = pet ? 'DicomVision quantitative PET truth' : numeric ? 'Comparison B' : source
    const folders = [numeric ? 'e2e-compare-series' : 'e2e-water-series']
    if (pet) folders.push('e2e-pet-series')
    for (const folder of folders) {
      await page.getByRole('button', { name: '上传 DICOM', exact: true }).click()
      const chooser = page.waitForEvent('filechooser')
      await page.getByRole('button', { name: /上传文件夹/ }).click()
      await (await chooser).setFiles(fixturePath(folder))
      await confirmWebUpload(page)
      await expect(page.getByText(folder === 'e2e-pet-series' ? series : source, { exact: true }).first()).toBeVisible()
    }
    await page.getByText(source, { exact: true }).first().dblclick()
    const painted = numeric ? 'canvas.viewer-numeric-slice' : 'img.viewer-image-buffer--active'
    await expect(page.locator(painted)).toBeVisible()
    const slots = page.locator('.layout-view__slot')
    const layout = async (rows: number) => {
      await page.getByTitle('布局 选项', { exact: true }).click()
      await page.locator('.layout-preset-button[title="' + rows + ' x 2"]').click()
      await expect(slots).toHaveCount(rows * 2)
    }
    await layout(1)
    await expect(slots.first().locator(painted)).toBeVisible()
    const tabs = page.locator('.viewer-tab-item')
    let finishCreate: (() => void) | undefined
    if (mode === 'tab switch') {
      await page.getByRole('button', { name: /^Comparison B/ }).first().dblclick()
      await expect(tabs).toHaveCount(2)
      await expect(page.locator('canvas.viewer-numeric-slice')).toBeVisible()
      await layout(2)
      await tabs.first().click()
      await expect(slots).toHaveCount(2)
      await page.route('**/view/create', async route => {
        const response = await route.fetch()
        await new Promise<void>(resolve => { finishCreate = resolve })
        await route.fulfill({ response })
      })
    }
    await page.evaluate(async ({ pet, preset }) => {
      const { useUiPreferences } = await import('/src/composables/ui/useUiPreferences.ts')
      const preferences = useUiPreferences()
      const setting = pet ? preferences.defaultPetPseudocolorKey : preferences.defaultCtPseudocolorKey
      setting.value = preset
    }, { pet, preset })
    expect(firstId).toBeTruthy()
    opening = true
    const target = slots.nth(1)
    const drop = () => page.locator('.series-list-card').filter({ hasText: series }).first().dragTo(target)
    let failSize: (() => void) | undefined
    if (late) {
      // Finish the initial grid's debounced resize before the first drop.
      // Otherwise a retry by the observer can precede the manual retry.
      await page.waitForTimeout(400)
      // Fail the reply only after the server has transmitted its pixels.
      let intercepted = false
      await page.route('**/view/setSize', async route => {
        if (intercepted || route.request().postDataJSON().viewId === firstId) return route.continue()
        intercepted = true
        await route.fetch()
        await new Promise<void>(resolve => { failSize = resolve })
        await route.fulfill({ status: 503, json: { detail: 'Resize reply unavailable' } })
      })
    }
    const repeat = mode.startsWith('repeat') || mode === 'lost'
    const size = repeat || late ? page.waitForResponse(response =>
      response.url().endsWith('/view/setSize') && response.request().postDataJSON().viewId !== firstId) : undefined
    await drop()
    if (mode === 'tab switch') {
      await expect.poll(() => !!finishCreate).toBe(true)
      await tabs.nth(1).click()
      await expect(slots).toHaveCount(4)
      finishCreate!()
      await expect.poll(() => messages.includes('subscribe')).toBe(true)
      await page.waitForTimeout(400)
      expect(messages).toEqual(['subscribe'])
      expect(frames).toEqual([])
      await tabs.first().click()
      await expect(slots).toHaveCount(2)
    }
    if (size && late) {
      await expect.poll(() => !!release && !!failSize).toBe(true)
      await page.waitForTimeout(400)
      failSize!()
      const failure = await size
      expect(failure.status()).toBe(503)
      await failure.finished()
      if (autoResize) {
        await page.setViewportSize({ width: 1470, height: 950 })
        await expect(target.locator(painted)).toBeVisible()
        expect(creates).toHaveLength(1)
        expect(frames).toHaveLength(2)
        expect(frames[1].id).toBe(frames[0].id)
        expect(frames[1].revision).toBeGreaterThan(frames[0].revision)
      }
      await drop()
    } else if (size) {
      await (await size).finished()
      await expect.poll(() => frames.length).toBe(1)
      await drop()
      await page.waitForTimeout(450)
      expect(creates, JSON.stringify({ creates, messages, frames })).toHaveLength(1)
      expect(frames).toHaveLength(1)
      await expect(target.locator(painted)).toHaveCount(0)
      if (mode === 'repeat drop') release!()
      if (mode === 'repeat before reconnect') {
        try {
          await disconnectViewer(page)
        } finally {
          await page.context().setOffline(false)
        }
      }
    }
    const config = (pet ? 'petConfig' : 'pseudocolor') + '/' + preset + '/' + (numeric ? 'slice-v1' : '')
    const retry = mode === 'lost' || mode === 'repeat before reconnect'
    if (!numeric || mode === 'legacy encoded') {
      const image = target.locator('img.viewer-image-buffer--active')
      await expect(image).toBeVisible({ timeout: mode === 'lost' ? 25_000 : 7000 })
      const appearance = () => image.evaluate((img: HTMLImageElement) => {
        if (!img.complete || !img.naturalWidth) return
        const context = document.createElement('canvas').getContext('2d')!
        context.drawImage(img, -Math.floor(img.naturalWidth / 2), -Math.floor(img.naturalHeight / 2))
        const [r, g, b, a] = context.getImageData(0, 0, 1, 1).data
        return [r + g + b > 0 && a === 255, Math.max(r, g, b) - Math.min(r, g, b) > 5]
      })
      await expect.poll(appearance).toEqual([true, colored])
      if (late) {
        await target.locator('[data-active-render-surface="true"]').click({ timeout: 3000 })
        await page.getByTitle('伪彩 选项', { exact: true }).click({ timeout: 3000 })
        await page.getByText('彩虹', { exact: true }).last().click({ timeout: 3000 })
        await expect.poll(appearance).toEqual([true, true])
        const current = await image.getAttribute('src')
        await drop()
        release!()
        await page.waitForTimeout(600)
        expect(creates, JSON.stringify({ creates, messages, frames })).toHaveLength(autoResize ? 1 : 2)
        expect(frames).toHaveLength(3)
        if (autoResize) expect(frames[1].id).toBe(frames[0].id)
        else expect(frames[1].id).not.toBe(frames[0].id)
        expect(frames[2].id).toBe(frames[1].id)
        expect(frames[2].revision).toBeGreaterThan(frames[1].revision)
        expect(await image.getAttribute('src')).toBe(current)
        expect(await appearance()).toEqual([true, true])
        return
      }
      if (mode === 'repeat drop') await drop()
      await page.waitForTimeout(600)
      expect(creates).toHaveLength(1)
      expect(messages).toEqual(['subscribe', ...(pet || colored ? [config] : []),
        numeric ? 'socket-size' : 'http-size', 'encoded', ...(retry ? ['render', 'encoded'] : [])])
      expect(frames).toHaveLength(retry ? 2 : 1)
      if (retry) expect(frames[1].id).toBe(frames[0].id)
      if (mode === 'lost') expect(frames[1].at - frames[0].at).toBeGreaterThan(14_000)
      expect(frames[0].bytes).toBeGreaterThan(0)
      return
    }

    const canvas = target.locator('canvas.viewer-numeric-slice')
    if (mode === 'reflow') {
      await expect.poll(() => !!release).toBe(true)
      await layout(2)
      await page.waitForTimeout(400)
      await expect(canvas).toHaveCount(0)
      release!()
    }
    await expect(canvas).toBeVisible({ timeout: mode === 'lost' ? 25_000 : 7000 })
    const display = () => canvas.evaluate(async (element: HTMLCanvasElement) => {
      const { getSliceViewport } = await import('/src/rendering/slice/runtime.ts')
      const view = getSliceViewport(element.dataset.viewId!)
      const [r, g, b, a] = element.getContext('2d')!.getImageData(element.width / 2, element.height / 2, 1, 1).data
      const frame = view?.frame
      const index = frame?.header.metadata.slice_info?.current
      // Comparison B samples every second source plane with an extra 50 HU.
      const correctPlane = frame?.header.metadata.viewType === 'PET'
        ? frame.layers[0].values[24 * 48 + 24] === 5000
        : index != null && frame?.layers[0].values[32 * 80 + 40] === 34 + 8 * index
      return [view?.frame.header.metadata.viewType, view?.display.petUnit ?? '', view?.display.layers.image.preset,
        correctPlane && !!element.dataset.renderer && r + g + b > 0 && a === 255, r !== g || g !== b]
    })
    await expect.poll(display).toEqual([pet ? 'PET' : 'Stack', pet ? 'SUVbw' : 'source', preset, true, colored])
    await page.waitForTimeout(600)
    const id = await canvas.getAttribute('data-view-id')
    expect(id).not.toBe(firstId)
    expect(messages, JSON.stringify({ messages, frames })).toEqual(['subscribe', ...(reconnect ? [config, 'render'] : []),
      ...(pet || colored ? [config] : []), 'http-size', ...(retry ? ['render'] : [])])
    expect(frames.map(frame => frame.id)).toEqual(retry ? [id, id] : [id])
    if (mode === 'lost') expect(frames[1].at - frames[0].at).toBeGreaterThan(14_000)
    for (const frame of frames) expect(frame.bytes).toBe((pet ? 48 * 48 : 80 * 64) * Float32Array.BYTES_PER_ELEMENT)

    if (mode === 'gray') {
      const before = (await canvas.boundingBox())!.width
      await page.setViewportSize({ width: 1320, height: 880 })
      await expect.poll(() => canvas.evaluate(async (element, previous) => {
        const { getSliceViewport } = await import('/src/rendering/slice/runtime.ts')
        const width = element.getBoundingClientRect().width
        const local = getSliceViewport(element.getAttribute('data-view-id')!)?.width
        return width < previous - 20 && Math.abs(local - width) <= 1
      }, before)).toBe(true)
      await target.locator('[data-active-render-surface="true"]').click({ timeout: 3000 })
      await page.getByTitle('伪彩 选项', { exact: true }).click({ timeout: 3000 })
      await page.getByText('彩虹', { exact: true }).last().click({ timeout: 3000 })
      const rainbow = ['Stack', 'source', 'rainbow', true, true]
      await expect.poll(display).toEqual(rainbow)
      await drop()
      await expect.poll(display).toEqual(rainbow)
      expect(creates).toHaveLength(1)
      expect(frames).toHaveLength(1)
      try {
        await disconnectViewer(page)
      } finally {
        await page.context().setOffline(false)
      }
      await expect.poll(() => frames.length, { timeout: 15_000 }).toBe(2)
      await expect.poll(display).toEqual(rainbow)
      expect(messages).toEqual(['subscribe', 'http-size', 'render'])
      expect(frames[1].id).toBe(id)
    }
  })
}
