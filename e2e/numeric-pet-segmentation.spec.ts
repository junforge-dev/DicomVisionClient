import { confirmWebUpload } from './web-upload'
import { fixturePath } from './support/fixturePath'
import { legacyFirstFrame } from './support/legacyFirstFrame'
import { expect, test, type Page } from '@playwright/test'

async function openPet(page: Page, isMobile: boolean, palette?: string) {
  await page.goto(isMobile ? '/m' : '/')
  if (!isMobile) await page.locator('.app-initial-locale').getByRole('button', { name: /简体中文/ }).click()
  if (palette) await page.evaluate(async value => {
    const { useUiPreferences } = await import('/src/composables/ui/useUiPreferences.ts')
    useUiPreferences().defaultPetPseudocolorKey.value = value
  }, palette)
  if (!isMobile) await page.getByRole('button', { name: '上传 DICOM', exact: true }).click()
  const chooser = page.waitForEvent('filechooser')
  if (isMobile) await page.getByTestId('mobile-load-local').click()
  else await page.getByRole('button', { name: /上传文件夹/ }).click()
  await (await chooser).setFiles(fixturePath('e2e-pet-series'))
  await confirmWebUpload(page)
  if (!isMobile) await page.getByText('DicomVision quantitative PET truth', { exact: true }).dblclick()
}

for (const fault of ['lost frame', 'lost subscriptions', 'lost socket sizing',
  'disconnect during bind', 'disconnect during palette', 'reopen before pixels'] as const) {
  test('Standalone PET first frame: ' + fault, async ({ page, isMobile }) => {
    const reopen = fault === 'reopen before pixels'
    const loseConfig = fault === 'disconnect during palette'
    const disconnect = fault === 'disconnect during bind' || loseConfig
    let connections = 0
    const subscribed = fault === 'lost frame' || reopen || loseConfig
    const configConnections: number[] = []
    test.skip(process.env.VITE_CLIENT_SLICE_RENDERING !== '1' || (reopen && isMobile))
    test.setTimeout(45_000)
    const binds: string[] = []
    const renders: string[] = []
    const configurations: { viewId: string; sliceProtocol?: string }[] = []
    const socketSizes: string[] = []
    const httpSizes: string[] = []
    const encoded: string[] = []
    const frames: { id: string; bytes: Buffer; at: number }[] = []
    let release: (() => void) | undefined
    page.on('request', request => {
      if (request.url().endsWith('/api/v1/view/setSize')) httpSizes.push(request.postDataJSON().viewId)
    })
    await page.routeWebSocket(/\/socket\.io\//, client => {
      const connection = ++connections
      const server = client.connectToServer()
      client.onMessage(async data => {
        if (typeof data === 'string' && /^42\d*\["(bind_view|set_view_size|view_operation)",/.test(data)) {
          const [event, payload] = JSON.parse(data.slice(data.indexOf('[')))
          if (event === 'bind_view' && payload.render === false) {
            binds.push(payload.viewId)
            if (fault === 'disconnect during bind' && binds.length === 1) return client.close({ code: 1012 })
            if (!subscribed) return
          } else if (event === 'bind_view') {
            renders.push(payload.viewId)
          } else if (event === 'set_view_size') {
            socketSizes.push(payload.viewId)
            if (fault === 'lost socket sizing') return
          } else if (payload.opType === 'petConfig') {
            configurations.push(payload)
            configConnections.push(connection)
            // The original bind succeeded but the configuration never reached
            // the service. A reconnect must recover it before sizing the view.
            if (loseConfig && connection === 1) {
              await Promise.all([client.close({ code: 1012 }), server.close()])
              return
            }
          }
        }
        server.send(data)
      })
      let header: string | undefined
      server.onMessage(data => {
        if (fault === 'lost socket sizing' || fault === 'lost subscriptions') data = legacyFirstFrame(data)
        if (typeof data === 'string' && data.startsWith('451-')) {
          const [event, payload] = JSON.parse(data.slice(4))
          if (event === 'image_update') encoded.push(payload.viewId)
          if (event === 'slice_result') {
            header = data
            return
          }
        } else if (typeof data !== 'string' && header) {
          const envelope = header
          header = undefined
          frames.push({ id: JSON.parse(envelope.slice(4))[1].viewId, bytes: data, at: performance.now() })
          if (fault === 'lost frame' && frames.length === 1) return
          if (reopen && frames.length === 1) {
            release = () => { client.send(envelope); client.send(data) }
            return
          }
          client.send(envelope)
        }
        client.send(data)
      })
    })
    await openPet(page, isMobile, loseConfig ? 'rainbow' : undefined)
    const canvas = page.locator('canvas.viewer-numeric-slice')
    if (reopen) {
      await expect.poll(() => Boolean(release)).toBe(true)
      await expect(canvas).toHaveCount(0)
      await page.getByText('DicomVision quantitative PET truth', { exact: true }).dblclick()
      await page.evaluate(() => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))))
      release!()
    }
    await expect(canvas).toBeVisible({ timeout: 26_000 })
    await expect.poll(() => canvas.evaluate(async (element: HTMLCanvasElement) => {
      const { getSliceViewport } = await import('/src/rendering/slice/runtime.ts')
      const view = getSliceViewport(element.dataset.viewId!)
      const [r, g, b, a] = element.getContext('2d')!.getImageData(element.width / 2, element.height / 2, 1, 1).data
      return [view?.frame.header.metadata.viewType, view?.display.petUnit, view?.display.layers.image.preset,
        !!element.dataset.renderer && r + g + b > 0 && a === 255]
    })).toEqual(['PET', 'SUVbw', loseConfig ? 'rainbow' : 'hotiron', true])
    await page.waitForTimeout(700)
    const id = await canvas.getAttribute('data-view-id')
    expect(id).toBeTruthy()
    expect(connections).toBe(disconnect ? 2 : 1)
    expect(binds).toEqual(subscribed || disconnect ? [id] : [id, id])
    expect(socketSizes).toEqual(subscribed || disconnect ? [] : [id])
    expect(httpSizes).toEqual(fault === 'lost subscriptions' ? [] : [id])
    if (loseConfig) {
      expect(configConnections).toEqual([1, 2])
      expect(configurations[1]).toEqual(configurations[0])
    } else expect(configurations).toHaveLength(1)
    expect(configurations[0]).toMatchObject({ viewId: id, sliceProtocol: 'slice-v1' })
    expect(encoded).toEqual([])
    expect(renders).toEqual(fault === 'lost frame' || disconnect ? [id] : [])
    expect(frames.map(frame => frame.id)).toEqual(fault === 'lost frame' ? [id, id] : [id])
    expect(frames[0].bytes.length).toBe(48 * 48 * Float32Array.BYTES_PER_ELEMENT)
    if (fault === 'lost frame') {
      expect(frames[1].at - frames[0].at).toBeGreaterThan(14_000)
      expect(frames[1].bytes.equals(frames[0].bytes)).toBe(true)
    }
  })
}

test('PET import and repeated segmentation edits retain valid patient sampling', async ({ page, isMobile }) => {
  test.skip(process.env.VITE_CLIENT_SLICE_RENDERING !== '1')
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  page.on('websocket', socket => socket.on('framereceived', event => {
    if (typeof event.payload === 'string' && /"(?:image_error|render_error|slice_error)"/.test(event.payload)) {
      errors.push(event.payload)
    }
  }))
  await openPet(page, isMobile)
  const canvases = page.locator('canvas.viewer-numeric-slice')
  await expect(canvases).toHaveCount(1)
  const state = () => canvases.first().evaluate(async (element: HTMLCanvasElement) => {
    const { getSliceViewport } = await import('/src/rendering/slice/runtime.ts')
    const view = getSliceViewport(element.dataset.viewId!)!
    return { display: structuredClone(view.display), metadata: structuredClone(view.frame.header.metadata) }
  })
  await expect.poll(async () => (await state()).display.petUnit).toBe('SUVbw')
  expect((await state()).metadata.viewType).toBe('PET')
  expect((await state()).display.layers.image.preset).toBe('hotiron')
  if (isMobile) {
    expect(errors).toEqual([])
    return
  }
  await page.getByRole('button', { name: 'MPR', exact: true }).click()
  await expect(canvases).toHaveCount(3)
  await page.getByTitle('阈值分割 选项', { exact: true }).click()
  const bounds = (await canvases.first().boundingBox())!
  await page.mouse.move(bounds.x + bounds.width * .35, bounds.y + bounds.height * .35)
  await page.mouse.down()
  await page.mouse.move(bounds.x + bounds.width * .65, bounds.y + bounds.height * .65, { steps: 12 })
  await page.mouse.up()
  const region = async () => (await state()).metadata.mprSegmentationConfig?.thresholdRegions[0]
  await expect.poll(async () => (await region())?.stats?.status).toBe('ready')
  const samplingRevision = (await state()).metadata.mprSamplingRevision
  for (const percent of [7, 8]) {
    await page.locator('input[type="number"]').first().fill(String(percent))
    await page.locator('input[type="number"]').first().press('Tab')
    await expect.poll(async () => (await region())?.thresholdPercentMax).toBe(percent)
    await expect.poll(async () => (await region())?.stats?.status).toBe('ready')
    expect((await region())?.stats?.sampleCount).toBeGreaterThan(0)
    expect((await state()).metadata.mprSamplingRevision).toBe(samplingRevision)
    await expect.poll(async () => (await state()).metadata.mprSegmentationOverlay?.regions[0]?.contourWorldPoints?.length ?? 0).toBeGreaterThan(0)
    if (percent === 7) {
      await page.locator('.viewer-tab-item').filter({ hasText: 'STACK' }).click()
      await page.locator('.viewer-tab-item').filter({ hasText: 'MPR' }).click()
      await page.getByTitle('阈值分割 选项', { exact: true }).click()
      await page.getByText('7.0% 区域最大摄取值', { exact: false }).click()
    }
  }
  expect(errors).toEqual([])
})
