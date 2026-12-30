import assert from 'node:assert/strict'
import { appendFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { chromium, devices } from '@playwright/test'
import { check } from './checks.mjs'
import { observeCanvas, observeTransfers } from './probes.mjs'

const [output, config, ...origins] = process.argv.slice(2)
const options = JSON.parse(config)
const networks = [[0, 0], [100, 10], [20, 50]]
const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-unsafe-swiftshader'] })
const environment = { ...options, paired: origins.length === 2, chrome: browser.version(), playwright: createRequire(import.meta.url)('@playwright/test/package.json').version }
if (options.checks) environment.checkNames = [
  'position', 'mobile-position', 'idle-download', 'mobile-idle-download', 'mobile-playback',
  'measurements', 'cache-revision', 'playback', 'reject', 'timeout', 'lost-ack', 'all-acks-lost',
  'all-confirmations-lost', 'all-binds-lost', 'sizing-lost', 'slow-size', 'first-frame-lost',
  'conditional-reject', 'conditional-all-confirmations-lost', 'conditional-all-binds-lost', 'conditional-slow-size',
  'resize', 'layout', 'navigation'
]
writeFileSync(output + '/environment.json', JSON.stringify(environment, null, 2) + '\n')
console.log(origins, environment)

async function open(page, mobile, origin) {
  await page.addInitScript(observeCanvas)
  const url = origin + (mobile ? '/m' : '/')
  await page.goto(url)
  let entry
  if (mobile) {
    entry = page.getByTestId('mobile-load-demo')
  } else {
    await page.locator('.app-initial-locale').getByRole('button', { name: /简体中文/ }).click()
    await page.getByRole('button', { name: /加载示例影像|Load Sample/i }).click()
    entry = page.getByRole('button', { name: /快速浏览|Quick Preview/i })
  }
  await entry.evaluate(el => el.addEventListener('click', () => { window.probe.click = performance.now() }, { capture: true, once: true }))
  await entry.click()
  await page.waitForFunction(() => window.probe.draws.length)
  await page.waitForTimeout(700)
  const { draws, click } = await page.evaluate(() => window.probe)
  assert.equal(page.url(), url)
  assert.match(await page.title(), /DICOM\s*Vision/i)
  assert.equal(await page.locator('vite-error-overlay').count(), 0)
  assert.ok(await page.locator('canvas.viewer-numeric-slice').isVisible())
  assert.ok(draws.every(d => d.layer === 32 && d.gray === 124), JSON.stringify(draws))
  assert.ok(click < draws[0].at)
  return { ms: rounded(draws[0].at - click), gray: draws[0].gray }
}

const rounded = n => Math.round(n * 10) / 10

async function roll(page, deltas, inputCount, target, baseline) {
  for (const delta of deltas) {
    await page.mouse.wheel(0, delta * 120)
    if (deltas.length > 1) await page.waitForTimeout(43)
  }
  const count = inputCount + deltas.length
  await page.waitForFunction(({ count, target }) => {
    const last = window.probe.draws.at(-1)
    return last.inputs === count && last.layer === target
  }, { count, target }, { timeout: 5000 })
  if (deltas.length > 1) await page.waitForTimeout(150)
  const { wheels, draws, slider, hover } = await page.evaluate(start => ({
    wheels: window.probe.wheels.slice(start), draws: window.probe.draws.filter(d => d.inputs > start),
    slider: Number(document.querySelector('.stack-slice-slider').value),
    hover: document.body.innerText.match(/X:\s*\d+\s+Y:\s*\d+\s+(-?[.\d]+)\s*HU/)?.[1]
  }), inputCount)
  assert.deepEqual(wheels.map(w => Math.sign(w.delta)), deltas)
  const match = draws.find(d => d.inputs === count && d.layer === target)
  assert.ok(match)
  assert.ok(draws.every(d => d.layer === target - deltas.slice(d.inputs - inputCount).reduce((a,b) => a+b, 0)),
    'Earlier target painted after supersession: ' + JSON.stringify(draws))
  assert.equal(slider, target)
  assert.ok(draws.slice(draws.indexOf(match)).every(d => d.layer === target), 'Late rollback')
  if (!baseline) assert.equal(Number(hover), (target - 33) * 24, 'Cursor HU is stale at layer ' + target + ': ' + hover)
  return { target, gray: match.gray, hover: Number(hover), ms: rounded(match.at - wheels.at(-1).at),
    span: rounded(wheels.at(-1).at - wheels[0].at), painted: draws.map(d => d.layer) }
}

async function steps(page, wire, row, box) {
  row.steps = []
  let target = 32, offset = 0
  for (const delta of [1, -1]) {
    for (let i = 0; i < 24; i++) {
      target += delta
      const draw = await roll(page, [delta], row.steps.length, target, row.baseline)
      const http = await wire.http()
      const requests = http.slice(offset)
      row.steps.push({ ...draw, requests })
      offset = http.length
      assert.deepEqual(requests.map(r => [r.target, r.state]), delta > 0 ? [[target, 'complete']] : [])
      assert.deepEqual(draw.painted, draw.painted.map(() => target))
    }
  }
  await page.mouse.down()
  await page.mouse.move(box.x + box.width * .6, box.y + box.height * .6, { steps: 8 })
  await page.mouse.up()
  await page.waitForTimeout(300)
  row.windowGray = await page.evaluate(() => window.probe.draws.at(-1).gray)
  assert.notEqual(row.windowGray, 124)
  assert.equal((await wire.http()).length, offset)
}

async function run(kind, round, [mbps, latency] = [0, 0]) {
  const order = round % 2 ? origins : [...origins].reverse()
  for (const origin of order) {
    await session(kind, round, mbps, latency, origin, options.baseline || origin === origins[1])
  }
}

async function session(kind, round, mbps, latency, origin, baseline) {
  const mobile = kind === 'mobile'
  const context = await browser.newContext(mobile ? devices['Pixel 7'] : { viewport: { width: 1440, height: 940 } })
  const page = await context.newPage()
  page.setDefaultTimeout(15000)
  const wire = await observeTransfers(page)
  const row = { baseline, kind, round, mbps, latency, pixels: wire.pixels, binds: wire.binds, problems: wire.problems }
  page.on('pageerror', error => row.problems.push(error.message))
  page.on('console', msg => {
    if (msg.type() === 'error') row.problems.push(msg.text().slice(0, 150))
    if (msg.type() === 'warning') warnings.add(msg.text().slice(0, 100))
  })
  try {
    row.open = await open(page, mobile, origin)
    if (round === 1 && !mbps && !baseline) {
      const close = page.locator('.mobile-shell__sheet-close')
      if (mobile && await close.isVisible()) await close.click()
      await page.screenshot({ path: output + '/' + kind + '.png', scale: 'css' })
    }
    assert.equal((await wire.http()).length, 0)
    if (!mobile) {
      if (mbps) await wire.cdp.send('Network.emulateNetworkConditions', {
        offline: false, latency, downloadThroughput: mbps * 125000, uploadThroughput: mbps * 125000
      })
      const box = await page.locator('canvas.viewer-numeric-slice').boundingBox()
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
      if (kind === 'burst') {
        row.burst = await roll(page, Array(12).fill(1), 0, 44, baseline)
        row.requests = await wire.http()
        assert.ok(row.requests.some(r => r.target === 44 && r.state === 'complete'))
        assert.ok(row.requests.every(r => ['complete', 'canceled'].includes(r.state)))
        assert.equal(row.burst.gray, 161)
        if (round === 1 && mbps === 20) await page.screenshot({ path: output + (baseline ? '/before.png' : '/final.png') })
      } else await steps(page, wire, row, box)
    }
    assert.equal(row.pixels.length, baseline ? 2 : 1)
    assert.ok(row.pixels.every(p => p.layer === 32))
    assert.deepEqual(row.problems, [])
  } catch (error) {
    row.failure = error.message.slice(0, 400)
    row.requests = await wire.http()
    console.error(kind, round, mbps, row.failure, row.problems)
    if (!failures++) await page.screenshot({ path: output + '/failure.png' }).catch(() => {})
  } finally {
    await context.close()
    appendFileSync(output + '/runs.jsonl', JSON.stringify(row) + '\n')
  }
}

let failures = 0
const warnings = new Set()
try {
  for (let round = 1; round <= Math.max(options.rounds, options.steps); round++) {
    for (let i = 0; !options.mobileOnly && i < networks.length; i++) {
      const network = networks[(round - 1 + i) % networks.length]
      if (round <= options.rounds) await run('burst', round, network)
      if (round <= options.steps) await run('steps', round, network)
    }
    if (round <= options.rounds) await run('mobile', round)
    console.log('Round', round, 'failures', failures)
    if (round === 1 && failures >= 3) break
  }
  if (warnings.size) console.log('Console warnings', [...warnings])
  if (options.checks) {
    for (const name of environment.checkNames) {
      const record = await check(browser, open, origins[0], output, name)
      appendFileSync(output + '/checks.jsonl', JSON.stringify(record) + '\n')
      console.log(record)
      if (record.failure) failures++
    }
  }
} finally {
  await browser.close()
}
if (failures) process.exitCode = 1
