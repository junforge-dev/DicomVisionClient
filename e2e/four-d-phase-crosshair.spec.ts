import { confirmWebUpload } from './web-upload'
import { execFileSync } from 'node:child_process'
import { writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { test, expect } from '@playwright/test'
import type { FourDPhaseItem, FourDPhasesResponse } from '../src/shared/generated/backendApi'

test.use({ trace: 'off', video: 'off', screenshot: 'off' })

type Pane = { key: string; view: string; xy: number[] | null }
type Sample = { t: number; phase: string; panes: Pane[] }
type Recorder = { frames: Sample[]; record: boolean; before: Record<string,string>; first: Record<string,string> }
type NetEvent = { direction: string; event: string; view: string; op?: string; interaction?: string; t: number }
declare global { interface Window { phaseProbe: Recorder } }

function installProbe() {
  const state: Recorder = window.phaseProbe = { frames: [], record: false, before: {}, first: {} }
  // Associate decoded legacy image slots with their actual Socket.IO binary
  // attachment, even when different views send byte-identical black slices.
  const ids = new WeakMap<object, string>(), urls = new Map<string, string>()
  window.WebSocket = new Proxy(WebSocket, { construct(target, args) {
    const ws: WebSocket = Reflect.construct(target, args)
    let next = ''
    ws.addEventListener('message', ({ data }) => {
      if (typeof data !== 'string') {
        if (next && data instanceof ArrayBuffer) ids.set(data, next)
        next = ''
      } else if (/^45\d+-\["image_update",/.test(data)) {
        next = JSON.parse(data.slice(data.indexOf('[')))[1].viewId ?? ''
      }
    })
    return ws
  } })
  window.Blob = new Proxy(Blob, { construct(target, args) {
    const blob: Blob = Reflect.construct(target, args)
    const part = args[0]?.[0], id = ids.get(part) ?? (ArrayBuffer.isView(part) ? ids.get(part.buffer) : '')
    if (id) ids.set(blob, id)
    return blob
  } })
  const create = URL.createObjectURL.bind(URL)
  URL.createObjectURL = obj => {
    const url = create(obj), id = ids.get(obj)
    if (id) urls.set(url, id)
    return url
  }
  // Numeric canvases retain their old pixels until drawSlice completes. Its
  // renderer attribute is written after drawing, unlike the Vue view-id prop.
  const painted = new WeakMap<Element, string>()
  new MutationObserver(changes => {
    for (const {target} of changes) {
      const el = target as HTMLElement
      if (el.dataset.viewId) painted.set(el, el.dataset.viewId)
    }
  }).observe(document, { subtree: true, attributes: true, attributeFilter: ['data-renderer'] })
  const center = (rgba: Uint8ClampedArray) => {
    let sum = 0, mass = 0
    for (let i = 3; i < rgba.length; i += 4) {
      const alpha = rgba[i]
      if (alpha > 25) { mass += alpha; sum += ((i - 3) / 4 + 0.5) * alpha }
    }
    return mass && mass < 255 * 15 ? Math.round(sum / mass * 10) / 10 : null
  }
  function sample() {
    const panes = Array.from(document.querySelectorAll<HTMLElement>('[data-active-render-surface][data-viewport-key^="mpr-"]'), el => {
      const canvas = el.querySelector<HTMLCanvasElement>('[data-testid="mpr-crosshair"]')
      const numeric = el.querySelector('canvas.viewer-numeric-slice')
      const img = el.querySelector<HTMLImageElement>('img.viewer-image-buffer--active')
      // Decoding can finish before the image's load handler accepts the
      // slot. Count every visible image, even if its locator is missing.
      const visible = (node: Element) => node.checkVisibility({ visibilityProperty: true, opacityProperty: true })
      const view = numeric && visible(numeric) ? painted.get(numeric)
        : img?.complete && img.naturalWidth && !img.hidden && visible(img) ? urls.get(img.currentSrc) : ''
      const ctx = canvas?.checkVisibility() && canvas.getContext('2d')
      let xy: number[] | null = null
      if (ctx && canvas && canvas.width > 5 && canvas.height > 5) {
        const x = center(ctx.getImageData(0, 3, canvas.width, 1).data)
        const y = center(ctx.getImageData(3, 0, 1, canvas.height).data)
        const box = canvas.getBoundingClientRect()
        if (x !== null && y !== null) xy = [x * box.width / canvas.width, y * box.height / canvas.height]
      }
      const key = el.dataset.viewportKey!
      if (canvas && view && state.before[key] && state.before[key] !== view && !state.first[key])
        state.first[key] = canvas.toDataURL('image/png')
      return { key, view: view || '', xy }
    })
    state.frames.push({ t: performance.now(), phase: document.querySelector('.four-d-phase-button--active')?.getAttribute('aria-label') ?? '', panes })
  }
  function tick() {
    if (state.record) setTimeout(sample, 0) // after this frame's rAF draw callbacks
    requestAnimationFrame(tick)
  }
  requestAnimationFrame(tick)
}

test('4D phase switches present the off-center crosshair from the first target frame', async ({page, isMobile}, info) => {
  test.skip(isMobile, 'Desktop 4D MPR mouse interaction')
  test.setTimeout(150000)
  const network: NetEvent[] = []
  const bindings = new Map<string, {root: string; series: string; stableKey: string}>()
  const members = new Map<string, FourDPhaseItem>()
  let root: string
  function phaseOf(view: string) {
    const b = bindings.get(view), m = b && members.get(b.series)
    if (b && b.root === root && m?.stablePhaseKey && m.stablePhaseKey === b.stableKey) return m.phaseIndex + 1
  }
  const phase = (n: number) => page.getByRole('button', { name: new RegExp(`^选择 4D 第 ${n} 帧:`) })
  const latest = () => page.evaluate(() => window.phaseProbe.frames.at(-1))
  const confirmed = (s: Sample | undefined, n: number) =>
    s?.panes.length === 3 && s.panes.every(p => phaseOf(p.view) === n)
  const evidence: Record<string, unknown> = {}
  const http: object[] = []
  page.on('response', async r => {
    const path = new URL(r.url()).pathname
    if (/^\/api\/v1\/[a-z/-]+$/i.test(path)) {
      http.push({route:path, status:r.status(), t:Date.now()})
    }
    if (!path.endsWith('/view/create') || !r.ok()) return
    const req = r.request().postDataJSON(), res = await r.json().catch(() => null)
    const id = (res?.data ?? res)?.viewId
    if (id && req.fourDSourceSeriesId) bindings.set(id, {
      root:req.fourDSourceSeriesId, series:req.seriesId, stableKey:req.expectedStablePhaseKey
    })
  })
  page.on('websocket', ws => {
    function log(direction: string, payload: string | Buffer) {
      if (typeof payload !== 'string' || !/^4[25]/.test(payload) || !payload.includes('[')) return
      try {
        const [event, meta] = JSON.parse(payload.slice(payload.indexOf('[')))
        const op = meta?.opType, view = meta?.viewId
        if (view) network.push({ t: Date.now(), direction, event, view, op,
          interaction: meta.interactionId ?? meta.metadata?.interactionId ?? null })
      } catch { /* Socket.IO acknowledgements need not be event tuples. */ }
    }
    ws.on('framesent', f => log('out', f.payload))
    ws.on('framereceived', f => log('in', f.payload))
  })
  await page.addInitScript(installProbe)
  try {
    await page.goto('/')
    await page.locator('.app-initial-locale').getByRole('button', { name: /简体中文/ }).click()
    const dir = info.outputPath('phantom'), server = resolve(process.env.DICOM_VISION_E2E_SERVER_ROOT ?? '../DicomVisionServer')
    execFileSync(join(server, '.venv/bin/python'), [resolve('e2e/prepare-nodule-4d.py'), dir], {
      cwd: server, env: {...process.env, PYTHONDONTWRITEBYTECODE: '1'}
    })
    await page.getByRole('button', {name:'上传 DICOM', exact:true}).click()
    const choose = page.waitForEvent('filechooser')
    await page.getByRole('button', {name:/上传文件夹/}).click()
    await (await choose).setFiles(dir)
    await confirmWebUpload(page)
    await page.getByText('Respiratory nodule QA', {exact:true}).click({button:'right'})
    const manifestResponse = page.waitForResponse(r => new URL(r.url()).pathname === '/api/v1/dicom/fourD/phases' && r.ok())
    await page.getByText('呼吸相位播放', {exact:true}).click()
    const body = await (await manifestResponse).json()
    const manifest: FourDPhasesResponse = body.data ?? body
    root = manifest.seriesId
    const phases = manifest.fourDPhases ?? []
    expect(phases.map(p => p.phaseIndex)).toEqual([0, 1])
    for (const p of phases) {
      expect(p.seriesId).toBeTruthy()
      expect(p.stablePhaseKey).toMatch(/^[a-f0-9]{64}$/)
      members.set(p.seriesId!, p)
    }
    expect(members.size).toBe(2)
    expect(new Set(phases.map(p => p.stablePhaseKey)).size).toBe(2)
    const buttons = page.getByRole('button', {name:/选择 4D 第 \d+ 帧/})
    await expect(buttons).toHaveCount(2, {timeout:15000})
    await page.evaluate(() => { window.phaseProbe.record = true })
    await expect.poll(async () => {
      const s = await latest()
      return confirmed(s, 1) && s!.panes.every(p => p.xy)
    }, {timeout:20000, message:'three painted phase A viewports'}).toBe(true)
    const numeric = await page.locator('canvas.viewer-numeric-slice').count()
    evidence.transport = numeric ? 'numeric' : 'legacy'
    if (process.env.VITE_CLIENT_SLICE_RENDERING !== undefined)
      expect(numeric).toBe(process.env.VITE_CLIENT_SLICE_RENDERING === '1' ? 3 : 0)
    const axial = page.locator('[data-active-render-surface][data-viewport-key="mpr-ax"]').getByTestId('mpr-crosshair')
    const box = (await axial.boundingBox())!
    async function dragA(direction: number) {
      const initial = (await latest())!.panes.find(p => p.key === 'mpr-ax')!.xy!
      const x = box.x + initial[0], y = box.y + initial[1]
      await page.mouse.move(x, y)
      await page.mouse.down()
      await page.mouse.move(x + box.width * .13 * direction, y - box.height * .12 * direction, {steps:10})
      await page.mouse.up()
      const moved = (s: Sample | undefined) => {
        const pt = s?.panes.find(p => p.key === 'mpr-ax')?.xy
        return !!pt && (pt[0]-initial[0])*direction > 12 && (initial[1]-pt[1])*direction > 12
      }
      await expect.poll(async () => moved(await latest()), {message:'mouse translated both painted axial lines'}).toBe(true)
      await page.waitForTimeout(500)
      const s = (await latest())!
      expect(confirmed(s, 1) && moved(s)).toBe(true)
      return s
    }
    async function switchTo(n: number, name: string, reference: Sample) {
      const start = await page.evaluate(() => {
        const probe = window.phaseProbe
        probe.before = Object.fromEntries(probe.frames.at(-1)!.panes.map(p => [p.key,p.view]))
        probe.first = {}
        return performance.now()
      })
      const netStart = network.length
      await phase(n).click()
      await expect.poll(async () => confirmed(await latest(), n), {
        timeout:20000, message:`${name}: all three displayed sources belong to the target phase`
      }).toBe(true)
      await page.waitForTimeout(650)
      await expect(phase(n)).toHaveClass(/four-d-phase-button--active/)
      const frames = await page.evaluate(t => window.phaseProbe.frames.filter(s => s.t >= t), start)
      const last = frames.at(-1)!
      expect(confirmed(last, n)).toBe(true)
      const sync = network.slice(netStart).filter(e => e.direction === 'out' && e.op === 'mprStateSync')
      if (n === 2) expect(sync, name+' requires a fresh target-phase sync').toHaveLength(1)
      for (const op of sync) {
        expect(op.interaction).toMatch(/^phase-sync-\d+$/)
        const received = network.slice(netStart).filter(e => e.direction === 'in' &&
          e.event === (numeric ? 'slice_result' : 'image_update') && e.interaction === op.interaction)
        expect([...new Set(received.map(e => e.view))].sort()).toEqual(last.panes.map(p => p.view).sort())
      }
      evidence[name] = {allTargetMs: frames.find(f => confirmed(f, n))!.t-start, sync:sync.map(s=>s.interaction)}
      await page.screenshot({path:info.outputPath(name+'.png')})
      const first = await page.evaluate(() => window.phaseProbe.first)
      for (const ref of reference.panes) {
        const seen = frames.flatMap(f => f.panes.filter(p => p.key === ref.key && phaseOf(p.view) === n))
        expect(seen.length).toBeGreaterThan(1)
        expect(first[ref.key]).toMatch(/^data:image\/png;base64,/)
        await writeFile(info.outputPath(name+'-first-'+ref.key+'.png'), Buffer.from(first[ref.key].split(',')[1], 'base64'))
        evidence[name+ref.key] = {first:seen[0], settled:seen.at(-1), samples:seen.length}
        const error = Math.max(...seen.map(p => !p.xy || !ref.xy ? Infinity :
          Math.max(...ref.xy.map((v, i) => Math.abs(v-p.xy![i])))))
        expect.soft(error, name+' '+ref.key+' worst painted position error (CSS px)').toBeLessThanOrEqual(3)
      }
    }
    const first = await dragA(1)
    evidence.reference = first
    await page.screenshot({path:info.outputPath('A-dragged.png')})
    await switchTo(2, 'B-cold', first)
    await switchTo(1, 'A-return', first)
    // B now has a warm cache of the old position. It must not flash on reuse.
    const changed = await dragA(-1.6)
    evidence.changed = changed
    await switchTo(2, 'B-stale-cache', changed)
    await switchTo(1, 'A-return-again', changed)
    for (const id of bindings.keys()) expect(phaseOf(id), 'created view must match its manifest member').toBeDefined()
  } finally {
    const frames = await page.evaluate(() => window.phaseProbe?.frames ?? []).catch(() => [])
    const groups = Object.fromEntries(Array.from(bindings.keys(), id => [id, phaseOf(id) ?? null]))
    await writeFile(info.outputPath('phase-evidence.json'), JSON.stringify({ ...evidence, groups, http, network, frames }))
  }
})
