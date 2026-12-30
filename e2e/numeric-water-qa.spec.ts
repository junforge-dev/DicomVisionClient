import { confirmWebUpload } from './web-upload'
import { fixturePath } from './support/fixturePath'
import { expect, test, type Page } from '@playwright/test'
import { resolve } from 'node:path'
import { execFileSync } from 'node:child_process'
import { setMeasurementPrecision } from './measurement-settings'

test.use({ trace: 'off', screenshot: 'off', video: 'off' })

async function openWaterQa(page: Page, input: string | { name: string; mimeType: string; buffer: Buffer }, directAir = false, savedLocale = false) {
  await page.goto('/')
  if (!savedLocale) await page.locator('.app-initial-locale').getByRole('button', { name: /简体中文/ }).click()
  if (!directAir) {
    await page.getByRole('button', { name: /打开设置/ }).first().click()
    await page.getByText('QA 质控', { exact: true }).first().click()
    await page.getByRole('checkbox', { name: /水模外部空气/ }).check()
    await page.getByRole('button', { name: '关闭设置', exact: true }).click()
  }
  await page.getByRole('button', { name: '上传 DICOM', exact: true }).click()
  const choose = page.waitForEvent('filechooser')
  await page.getByRole('button', { name: typeof input === 'string' ? /^上传文件夹/ : /^上传文件 / }).click()
  await (await choose).setFiles(input)
  await confirmWebUpload(page)
  await page.locator('.series-list-card > button').first().dblclick()
  const canvas = page.locator(process.env.VITE_CLIENT_SLICE_RENDERING === '1' ? 'canvas.viewer-numeric-slice' : 'img.viewer-image').first()
  await expect(canvas).toBeVisible()
  await page.locator('button[aria-expanded][title*="QA"]').first().click()
  await page.getByRole('radio').getByText(directAir ? '模体外空气' : '水模 QA', { exact:true }).click()
  const report = page.locator('.qa-water-result-panel-content__report')
  return { report, canvas }
}

test('water report follows the visible numeric CT slice', async ({ page, browserName, isMobile }, testInfo) => {
  test.skip(isMobile || process.env.VITE_CLIENT_SLICE_RENDERING !== '1')
  const { report, canvas } = await openWaterQa(page, fixturePath('e2e-water-series'))
  const value = report.locator('tr').filter({ hasText: '准确性' }).locator('td')
  await expect(value).toHaveText(/^(2|22)\.00 HU$/)
  const first = await value.innerText()
  const slider = page.getByRole('slider', { name: '切换切片' })
  await slider.press(first === '2.00 HU' ? 'End' : 'Home')
  await expect(slider).toHaveValue(first === '2.00 HU' ? '2' : '1')
  await expect(value).toHaveText(first === '2.00 HU' ? '22.00 HU' : '2.00 HU')
  await expect(report.getByText('外部空气均值')).toBeVisible()
  const sampling: string[] = []
  page.on('request', req => {
    const path = new URL(req.url()).pathname
    if (path.endsWith('/view/slice') || path.endsWith('/qa/water/analyze')) sampling.push(path)
  })
  await setMeasurementPrecision(page, '3')
  const expected = first === '2.00 HU' ? '22.000' : '2.000'
  await expect(value).toHaveText(expected+' HU')
  await expect(page.locator('[data-qa-roi="air"] circle')).toBeVisible()
  await page.getByRole('button', { name: '预览空气 QA 报告' }).click()
  const preview = page.frameLocator('iframe[title="QA 报告预览"]')
  await expect(preview.getByRole('heading', { name: '空气 QA 报告' })).toBeVisible()
  await expect(preview.locator('body')).toContainText('外部空气均值')
  await expect(preview.locator('body')).not.toContainText('中心均值')
  await expect.poll(() => preview.locator('img').evaluate(img => (img as HTMLImageElement).naturalWidth)).toBeGreaterThan(50)
  await page.getByRole('button', { name: '关闭报告预览' }).click()
  await page.getByRole('button', { name: '预览水模 QA 报告' }).click()
  await expect(preview.locator('body')).toContainText('中心均值')
  await expect(preview.locator('body')).not.toContainText('外部空气均值')
  await expect(preview.locator('body')).toContainText(expected+' HU')
  await expect(preview.locator('table').last().locator('tbody tr').first().locator('td').nth(4)).toHaveText(expected)
  expect(sampling).toEqual([])
  await expect(page.getByRole('button', { name: '打印 / 保存 PDF' })).toBeEnabled()
  const printPage = await page.context().newPage()
  try {
    await printPage.setContent((await page.locator('iframe[title="QA 报告预览"]').getAttribute('srcdoc'))!)
    await printPage.locator('img').evaluate(img => (img as HTMLImageElement).decode())
    await printPage.emulateMedia({ media: 'print' })
    await expect(printPage.locator('body')).toContainText(expected + ' HU')
    await expect(printPage.locator('img').first()).toBeVisible()
    if (browserName === 'chromium') {
      const pdf = await printPage.pdf({ format: 'A4', preferCSSPageSize: true, path: testInfo.outputPath('water-qa.pdf') })
      expect(pdf.subarray(0,5).toString()).toBe('%PDF-')
    }
  } finally { await printPage.close() }
  await page.keyboard.press('Escape')
  await expect(page.locator('iframe[title="QA 报告预览"]')).toHaveCount(0)
  const center = page.locator('[data-qa-roi="center"] circle')
  for (const width of [1280, 1080]) {
    await page.setViewportSize({ width, height: 720 })
    await expect.poll(async () => {
      const image = await canvas.boundingBox(), marker = await center.boundingBox()
      if (!image || !marker) return Infinity
      const fit = Math.min(image.width / 144, image.height / 128)
      // The phantom center (72,64) lies half a pixel beyond the image center.
      return Math.max(Math.abs(marker.x + marker.width/2 - image.x - (image.width+fit)/2),
        Math.abs(marker.y + marker.height/2 - image.y - (image.height+fit)/2))
    }).toBeLessThanOrEqual(1)
  }
})

test.describe('local water QA reference pair', () => {
  test('a rejected saved layout leaves automatic measurements and other open views intact', async ({page,isMobile}) => {
    test.skip(isMobile)
    const file = fixturePath('e2e-water-series')
    const {report} = await openWaterQa(page,file)
    await report.getByText('取样几何',{exact:true}).click()
    await report.getByRole('button',{name:'保存本层水模布局'}).click()
    await expect(report.getByText('已保存到本机',{exact:true})).toBeVisible()
    const position = (await page.locator('[data-qa-roi="top"] circle').boundingBox())!
    const peer = await page.context().newPage()
    try {
      await peer.goto('/')
      await peer.evaluate(() => {
        const key = Object.keys(localStorage).find(k=>k.startsWith('dicomvision:qa-water:v1:'))!
        const doc = JSON.parse(localStorage.getItem(key)!)
        const circle = (id:string) => doc.placements.find((p:{id:string})=>p.id===id)
        circle('top').center = circle('center').center
        localStorage.setItem(key,JSON.stringify(doc))
      })
      await expect(report.getByText('本层有未保存的更改')).toBeVisible()
      expect(await page.locator('[data-qa-roi="top"] circle').boundingBox()).toEqual(position)
      const {report:again} = await openWaterQa(peer,file,false,true)
      await again.getByText('取样几何',{exact:true}).click()
      await expect(again.getByRole('alert')).toContainText('未能恢复已保存的水模布局')
      await expect(again.locator('tr').filter({hasText:'准确性'}).locator('td')).toHaveText(/^(2|22)\.00 HU$/)
      await expect(again.getByRole('button',{name:'撤销本层取样圆编辑'})).toBeDisabled()
      await again.getByRole('button',{name:'移除已保存的水模布局'}).click()
      await expect(report.getByText('本层未保存',{exact:true})).toBeVisible()
      expect(await page.locator('[data-qa-roi="top"] circle').boundingBox()).toEqual(position)
    } finally { await peer.close() }
  })

  test('water and noise circles are edited independently in source coordinates', async ({page,isMobile}) => {
    test.skip(isMobile)
    const {report} = await openWaterQa(page,fixturePath('e2e-water-series'))
    await expect(report.getByText('准确性',{exact:true})).toBeVisible()
    await report.getByText('取样几何',{exact:true}).click()
    const select = report.getByLabel('编辑取样圆')
    await expect(select).toBeVisible({timeout:3000})
    await select.selectOption('top')
    const circle = (id:string) => page.locator(`[data-qa-roi="${id}"] circle`)
    const bottom = (await circle('bottom').boundingBox())!
    const top = (await circle('top').boundingBox())!
    const x = top.x+top.width/2, y = top.y+top.height/2
    const moved = page.waitForResponse(r=>r.url().endsWith('/qa/water/analyze') && !!r.request().postDataJSON().waterPlacements)
    await page.mouse.move(x,y)
    await page.mouse.down()
    await page.mouse.move(x+8,y,{steps:4})
    await page.mouse.up()
    expect((await (await moved).json()).status).toBe('ready')
    await expect.poll(async()=>Math.abs((await circle('top').boundingBox())!.x-top.x-8)).toBeLessThan(1)
    expect(await circle('bottom').boundingBox()).toEqual(bottom)
    await select.selectOption('noise')
    const handle = page.locator('[data-qa-roi="noise"] [data-qa-water-handle="0"]')
    const h = (await handle.boundingBox())!
    const size = (await circle('noise').boundingBox())!
    const resized = page.waitForResponse(r=>r.url().endsWith('/qa/water/analyze') && r.request().postDataJSON().waterPlacements?.length===2)
    await page.mouse.move(h.x+h.width/2,h.y+h.height/2)
    await page.mouse.down()
    await page.mouse.move(h.x+h.width/2+5,h.y+h.height/2)
    await page.mouse.up()
    expect((await (await resized).json()).status).toBe('ready')
    await expect.poll(async()=> Math.abs((await circle('noise').boundingBox())!.width-size.width)).toBeGreaterThan(3)
    expect(Math.abs((await circle('top').boundingBox())!.x-top.x-8)).toBeLessThan(1)
    const undo = report.getByRole('button',{name:'撤销本层取样圆编辑'})
    const redo = report.getByRole('button',{name:'重做本层取样圆编辑'})
    await expect(undo).toBeEnabled({timeout:3000})
    await undo.click()
    await expect.poll(async()=>Math.abs((await circle('noise').boundingBox())!.width-size.width)).toBeLessThan(1)
    await redo.click()
    await expect.poll(async()=>Math.abs((await circle('noise').boundingBox())!.width-size.width)).toBeGreaterThan(3)
    await select.selectOption('top')
    const current = (await circle('top').boundingBox())!, c = (await circle('center').boundingBox())!
    await page.mouse.move(current.x+current.width/2,current.y+current.height/2)
    await page.mouse.down()
    await page.mouse.move(c.x+c.width/2,c.y+c.height/2,{steps:3})
    await page.mouse.up()
    await expect(report.getByRole('alert')).toContainText('不能重叠')
    expect(Math.abs((await circle('top').boundingBox())!.x-current.x)).toBeLessThan(1)
    await expect(redo).toBeDisabled()
    if (process.env.VITE_CLIENT_SLICE_RENDERING === '1') {
      const slider = page.getByRole('slider',{name:'切换切片'}), original = await slider.inputValue()
      await slider.press(original === '2' ? 'Home' : 'End')
      await expect(undo).toBeDisabled()
      await expect.poll(async()=>Math.abs((await circle('top').boundingBox())!.x-top.x)).toBeLessThan(1)
      await slider.press(original === '2' ? 'End' : 'Home')
      await expect(undo).toBeEnabled()
      await expect.poll(async()=>Math.abs((await circle('top').boundingBox())!.x-current.x)).toBeLessThan(1)
    }
  })
  test('only the final pending geometry is sampled after a slow response', async ({page,isMobile}) => {
    test.skip(isMobile)
    const {report} = await openWaterQa(page,fixturePath('e2e-water-series'))
    await expect(report.locator('tr').filter({hasText:'噪声'}).first()).toBeVisible()
    await report.getByText('取样几何',{exact:true}).click()
    const field = report.getByLabel('噪声圆直径 (mm)')
    const requests:number[] = []
    let release!: () => void
    const gate = new Promise<void>(resolve => { release = resolve })
    await page.route('**/qa/water/analyze',async route => {
      requests.push(route.request().postDataJSON().waterGeometry.noiseDiameterMm)
      if (requests.length === 1) await gate
      await route.continue()
    })
    try {
      for (const diameter of [12,14,16,18]) {
        await field.fill(String(diameter))
        await report.getByRole('button',{name:'应用',exact:true}).click()
        await expect(report).toHaveAttribute('aria-busy','true')
      }
      expect(requests).toEqual([12])
      await expect(report.getByRole('button',{name:'预览水模 QA 报告'})).toHaveCount(0)
    } finally { release() }
    await expect(report.locator('tr').filter({hasText:'噪声'}).first()).toContainText('Ø 18.0 mm')
    expect(requests).toEqual([12,18])
  })

  test('water geometry controls resample on apply and restore the automatic layout', async ({page,isMobile}) => {
    test.skip(isMobile)
    const {report} = await openWaterQa(page,fixturePath('e2e-water-series'))
    const center = page.locator('[data-qa-roi="center"] circle')
    await expect(center).toBeVisible()
    const before = (await center.boundingBox())!
    await report.getByText('取样几何',{exact:true}).click()
    const fields = report.locator('.qa-geometry')
    const requests: unknown[] = []
    page.on('request',r => { if (r.url().endsWith('/qa/water/analyze')) requests.push(r.postDataJSON()) })
    await fields.getByLabel('水模圆直径 (mm)').fill('8')
    await fields.getByLabel('噪声圆直径 (mm)').fill('16')
    await fields.getByLabel('边缘间距 (mm)').fill('5')
    await expect(fields.getByRole('button',{name:'保存本层水模布局'})).toBeDisabled({timeout:2000})
    expect(requests).toHaveLength(0)
    const sampled = page.waitForResponse(r=>r.url().endsWith('/qa/water/analyze'))
    await fields.getByRole('button',{name:'应用'}).click()
    const data = await (await sampled).json()
    expect(requests).toHaveLength(1)
    expect(data.metrics.noise.diameterMm).toBe(16)
    expect(data.rois.find((r:{id:string}) => r.id==='center').sourceRadii).toEqual([4,4])
    await expect(report.locator('tr').filter({hasText:'噪声'}).first()).toContainText('Ø 16.0 mm')
    await page.getByRole('button',{name:'预览水模 QA 报告'}).click()
    await expect(page.frameLocator('iframe').locator('body')).toContainText('Ø 16.0 mm')
    await page.getByRole('button',{name:'关闭报告预览'}).click()
    await fields.getByLabel('边缘间距 (mm)').fill('99')
    await fields.getByRole('button',{name:'应用'}).click()
    await expect(report.getByText(/无法容纳五个/)).toBeVisible()
    await expect(center).toHaveCount(0)
    await fields.getByRole('button',{name:'恢复自动几何'}).click()
    await expect(center).toBeVisible()
    expect((await center.boundingBox())!.width).toBeCloseTo(before.width,1)
  })

  test('saved empty layout survives reopening; forgetting it leaves open views intact', async ({page,isMobile}) => {
    test.skip(isMobile)
    const file = fixturePath('e2e-water-series')
    const {report} = await openWaterQa(page,file,true)
    await expect(report.locator('tr')).toHaveCount(1)
    await report.getByRole('button',{name:'删除选中空气圆'}).click()
    await expect(report.locator('tr')).toHaveCount(0)
    await report.getByRole('button',{name:'保存本层空气圆到本机'}).click()
    await expect(report.getByText('已保存到本机')).toBeVisible()
    const second = await page.context().newPage()
    try {
      const {report:again} = await openWaterQa(second,file,true,true)
      await expect(again.getByText('已保存到本机')).toBeVisible()
      await expect(again.locator('tr')).toHaveCount(0)
      await again.getByRole('button',{name:'移除本机记录，保留当前编辑'}).click()
      await expect(report.getByText('本层未保存')).toBeVisible()
      await expect(report.locator('tr')).toHaveCount(0)
    } finally { await second.close() }
    const third = await page.context().newPage()
    try {
      const {report:automatic} = await openWaterQa(third,file,true,true)
      await expect(automatic.locator('tr')).toHaveCount(1)
      await expect(automatic.getByText('本层未保存')).toBeVisible()
    } finally { await third.close() }
  })

  test('separate air circles keep their identities through editing, reports and deletion', async ({page,isMobile}) => {
    test.skip(isMobile)
    const {report} = await openWaterQa(page,fixturePath('e2e-air-series'),true)
    const body = (id:string) => page.locator(`[data-qa-roi="${id}"] [data-qa-air-body]`)
    await report.getByRole('button',{name:'定位空气圆'}).click()
    await page.getByTestId('air-placement-layer').click()
    await expect(body('air')).toBeVisible()
    const a = (await body('air').boundingBox())!
    await report.getByRole('spinbutton').fill('8')
    await report.getByRole('button',{name:'新增空气圆'}).click()
    const two = page.waitForResponse(r => r.url().endsWith('/qa/water/analyze') && r.request().postDataJSON().airPlacements?.length === 2)
    await page.mouse.click(a.x+a.width*1.7,a.y+a.height*.5)
    const result = await (await two).json()
    expect(result.rois.map((r:{id:string})=>r.id)).toEqual(['air','air-2'])
    await expect(report.locator('tr')).toHaveCount(2)
    await expect(report.getByRole('combobox')).toHaveValue('air-2')
    const b = (await body('air-2').boundingBox())!
    const bx = b.x+b.width/2, by = b.y+b.height/2
    await page.mouse.move(bx,by)
    await page.mouse.down()
    await page.mouse.move(bx+8,by+6)
    const drag = page.waitForResponse(r => r.url().endsWith('/qa/water/analyze') && r.request().postDataJSON().airPlacements?.length === 2)
    await page.mouse.up()
    const changed = await (await drag).json()
    expect(changed.rois[0]).toEqual(result.rois[0])
    expect(changed.metrics.airRois[0]).toEqual(result.metrics.airRois[0])
    expect(changed.rois[1].sourceCenter).not.toEqual(result.rois[1].sourceCenter)
    await page.getByRole('button',{name:'预览空气 QA 报告'}).click()
    const doc = page.frameLocator('iframe')
    const geom = doc.locator('table').last().locator('tbody tr')
    await expect(geom).toHaveCount(2)
    for (const [i,row] of changed.metrics.airRois.entries()) {
      await expect(geom.nth(i).locator('td').nth(1)).toHaveText(changed.rois[i].sourceCenter[0].toFixed(2))
      await expect(geom.nth(i).locator('td').nth(4)).toHaveText(row.mean.toFixed(2))
      await expect(geom.nth(i).locator('td').last()).toHaveText(String(row.sampleCount))
    }
    await page.getByRole('button',{name:'关闭报告预览'}).click()
    await report.getByRole('combobox').selectOption('air')
    const remove = report.getByRole('button',{name:'删除选中空气圆'})
    await remove.click()
    await expect(body('air')).toHaveCount(0)
    await expect(body('air-2')).toBeVisible()
    await report.getByRole('button',{name:'复制选中空气圆'}).click()
    await expect(body('air-3')).toBeVisible()
    await expect(report.getByRole('combobox')).toHaveValue('air-3')
    const copyBounds = (await body('air-3').boundingBox())!, origBounds = (await body('air-2').boundingBox())!
    expect(copyBounds.width).toBeCloseTo(origBounds.width,1)
    expect(Math.hypot(copyBounds.x-origBounds.x,copyBounds.y-origBounds.y)).toBeGreaterThan(origBounds.width*.8)
    await report.getByRole('button',{name:'撤销空气 ROI 编辑'}).click()
    await expect(body('air-3')).toHaveCount(0)
    await expect(report.locator('tr')).toContainText('n='+changed.metrics.airRois[1].sampleCount)
    await remove.click()
    await expect(body('air-2')).toHaveCount(0)
    await expect(page.getByRole('button',{name:'预览空气 QA 报告'})).toHaveCount(0)
    const undo = report.getByRole('button',{name:'撤销空气 ROI 编辑'})
    await undo.click()
    await expect(body('air-2')).toBeVisible()
    await undo.click()
    await expect(report.locator('tr')).toHaveCount(2)
    if (process.env.VITE_CLIENT_SLICE_RENDERING === '1') {
      const slider = page.getByRole('slider',{name:'切换切片'})
      const original = await slider.inputValue()
      await slider.press(original === '2' ? 'Home' : 'End')
      await expect(body('air-2')).toHaveCount(0)
      await slider.press(original === '2' ? 'End' : 'Home')
      await expect(report.locator('tr')).toHaveCount(2)
      await expect(body('air-2')).toBeVisible()
    }
    await report.getByRole('button',{name:'重做空气 ROI 编辑'}).click()
    await expect(body('air')).toHaveCount(0)
    await expect(body('air-2')).toBeVisible()
  })

  test('dragging the circle and its handles commits once on release', async ({page,isMobile}) => {
    test.skip(isMobile)
    const {report} = await openWaterQa(page, fixturePath('e2e-air-series'), true)
    const edits: Array<{center:[number,number]; diameterMm:number}> = []
    page.on('request', r => {
      if (r.url().endsWith('/qa/water/analyze') && r.postDataJSON().airPlacement) edits.push(r.postDataJSON().airPlacement)
    })
    await report.getByRole('button',{name:'定位空气圆'}).click()
    await page.getByTestId('air-placement-layer').click()
    const circle = page.locator('[data-qa-air-body]')
    await expect(circle).toBeVisible()
    const rect = (await circle.boundingBox())!
    const cx = rect.x+rect.width/2, cy = rect.y+rect.height/2
    const x = Math.round(cx+rect.width/5), y = Math.round(cy)
    const [dx,dy] = [24,-14]
    await page.mouse.move(x,y)
    await page.mouse.down()
    await page.mouse.move(x+dx,y+dy,{steps:6})
    expect(edits).toHaveLength(1)
    const preview = (await circle.boundingBox())!
    expect(Math.abs(preview.x-rect.x-dx)+Math.abs(preview.y-rect.y-dy)).toBeLessThan(1)
    await page.mouse.up()
    await expect.poll(()=>edits.length).toBe(2)
    await expect(report.getByRole('button',{name:'预览空气 QA 报告'})).toBeEnabled()
    const moved = (await circle.boundingBox())!
    expect(Math.hypot(moved.x-preview.x,moved.y-preview.y)).toBeLessThan(1)
    expect(edits[1].diameterMm).toBe(20)
    const handle = page.locator('[data-qa-air-handle="0"]')
    await expect(handle).toBeVisible()
    const h = (await handle.boundingBox())!, hx = Math.round(h.x+h.width/2), hy = Math.round(h.y+h.height/2)
    await page.mouse.move(hx,hy)
    await page.mouse.down()
    await page.mouse.move(hx+10,hy-8)
    await page.keyboard.press('Escape')
    await page.mouse.up()
    expect(edits).toHaveLength(2)
    await page.mouse.move(hx,hy)
    await page.mouse.down()
    await page.mouse.move(hx+10,hy-8,{steps:5})
    expect(edits).toHaveLength(2)
    await page.mouse.up()
    await expect.poll(()=>edits.length).toBe(3)
    expect(edits[2].center).toEqual(edits[1].center)
    expect(edits[2].diameterMm).toBeGreaterThan(20)
    await expect(report.getByRole('spinbutton')).toHaveValue(String(edits[2].diameterMm))
    await report.getByRole('button',{name:'撤销空气 ROI 编辑'}).click()
    await expect(report.getByRole('spinbutton')).toHaveValue('20')
    const restored = (await circle.boundingBox())!
    expect(Math.abs(restored.x-moved.x)+Math.abs(restored.width-moved.width)).toBeLessThan(1)
  })

  test('air can be measured manually without a detectable water boundary', async ({page,isMobile}) => {
    test.skip(isMobile)
    const {report} = await openWaterQa(page, fixturePath('e2e-air-series'), true)
    await expect(report.getByText(/无法自动放置空气 ROI/)).toBeVisible()
    await expect(page.locator('[data-qa-roi="air"]')).toHaveCount(0)
    await report.getByRole('button',{name:'定位空气圆'}).click()
    const request = page.waitForRequest(r => r.url().endsWith('/qa/water/analyze') && !!r.postDataJSON().airPlacement)
    await page.getByTestId('air-placement-layer').click()
    const {center:[cx,cy], diameterMm} = (await request).postDataJSON().airPlacement
    let sum = 0, count = 0
    for (let y=0;y<128;y++) for (let x=0;x<144;x++) {
      if ((x-cx)**2+(y-cy)**2 <= (diameterMm/2)**2) { sum += -1000+(x+y)%5; count++ }
    }
    const row = report.locator('tr').filter({hasText:'外部空气均值'})
    await expect(row.locator('td')).toHaveText((sum/count).toFixed(2)+' HU')
    await expect(row).toContainText('n='+count)
    await expect(page.locator('[data-qa-roi="air"] circle')).toBeVisible()
    await expect(page.getByRole('button',{name:'预览空气 QA 报告'})).toBeEnabled()
    await report.getByRole('button',{name:'撤销空气 ROI 编辑'}).click()
    await expect(report.getByText(/无法自动放置空气 ROI/)).toBeVisible()
    await expect(page.locator('[data-qa-roi="air"]')).toHaveCount(0)
    await report.getByRole('button',{name:'重做空气 ROI 编辑'}).click()
    await expect(row.locator('td')).toHaveText((sum/count).toFixed(2)+' HU')
  })

  test('manual air placement uses the clicked source pixels and preserves a valid edit on rejection', async ({page,isMobile}) => {
    test.skip(isMobile || process.env.VITE_CLIENT_SLICE_RENDERING !== '1')
    const {report,canvas} = await openWaterQa(page, fixturePath('e2e-water-series'), true)
    const button = report.getByRole('button',{name:'定位空气圆'})
    await expect(button).toBeVisible()
    await report.getByRole('spinbutton',{name:'直径 (mm)'}).fill('10')
    await button.click()
    const layer = page.getByTestId('air-placement-layer')
    await expect(layer).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(layer).toHaveCount(0)
    async function place(x: number, y: number) {
      await button.click()
      const b = (await canvas.boundingBox())!
      const fit = Math.min(b.width/144,b.height/128)
      const screen = {x:b.width/2+(x-71.5)*fit,y:b.height/2+(y-63.5)*fit}
      const response = page.waitForResponse(r => r.url().endsWith('/qa/water/analyze') && !!r.request().postDataJSON().airPlacement)
      await layer.click({position:screen})
      const data = await (await response).json()
      return {data, x:b.x+screen.x, y:b.y+screen.y}
    }
    const {data,x,y} = await place(36,30)
    expect(data.status).toBe('ready')
    const [cx,cy] = data.rois[0].sourceCenter
    expect(Math.hypot(cx-36,cy-30)).toBeLessThan(.7)
    let sum = 0, n = 0
    for (let j=24;j<=36;j++) for (let i=30;i<=42;i++) {
      if ((i-cx)**2+(j-cy)**2<=25) { n++; sum += -1000+(i+j)%5+data.sample.index }
    }
    const air = report.locator('tr').filter({hasText:'外部空气均值'})
    await expect(air).toContainText('n='+n)
    await expect(air.locator('td')).toHaveText((sum/n).toFixed(2)+' HU')
    const marker = (await page.locator('[data-qa-roi="air"] circle').boundingBox())!
    expect(Math.hypot(marker.x+marker.width/2-x,marker.y+marker.height/2-y)).toBeLessThan(1.5)
    const committed = page.locator('[data-qa-air-body]')
    const b = (await canvas.boundingBox())!
    const rejected = page.waitForResponse(r=>r.url().endsWith('/qa/water/analyze') && !!r.request().postDataJSON().airPlacement)
    await page.mouse.move(x,y)
    await page.mouse.down()
    await page.mouse.move(b.x+b.width/2,b.y+b.height/2,{steps:5})
    await page.mouse.up()
    expect((await (await rejected).json()).status).toBe('error')
    await expect(report.getByRole('alert')).toContainText('与已识别的模体相交')
    const retained = (await committed.boundingBox())!
    expect(Math.hypot(retained.x-marker.x,retained.y-marker.y)).toBeLessThan(1)
    await expect(air).toContainText('n='+n)
    await page.getByRole('button', {name:'预览空气 QA 报告'}).click()
    const doc = page.frameLocator('iframe[title="QA 报告预览"]')
    await expect(doc.locator('body')).toContainText(cx.toFixed(2))
    await expect(doc.locator('body')).toContainText(cy.toFixed(2))
    await page.getByRole('button',{name:'关闭报告预览'}).click()
    await page.route('**/qa/water/analyze', route => route.fulfill({status:503}), {times:1})
    await report.getByRole('button',{name:'撤销空气 ROI 编辑'}).click()
    await expect(report.getByRole('alert')).toContainText('原结果已保留')
    await expect(air.locator('td')).toHaveText((sum/n).toFixed(2)+' HU')
    await expect(report.getByRole('button',{name:'撤销空气 ROI 编辑'})).toBeEnabled()
    await expect(report.getByRole('button',{name:'重做空气 ROI 编辑'})).toBeDisabled()
    const slider = page.getByRole('slider',{name:'切换切片'})
    const original = await slider.inputValue()
    await slider.press(original === '2' ? 'Home' : 'End')
    await expect(air).toContainText('n=317')
    await report.getByRole('button',{name:'撤销空气 ROI 编辑'}).click()
    await expect(report.getByRole('button',{name:'重做空气 ROI 编辑'})).toBeEnabled()
    await expect(air).toContainText('n=317')
    await slider.press(original === '2' ? 'End' : 'Home')
    await expect(air).toContainText('n=317')
    await report.getByRole('button',{name:'重做空气 ROI 编辑'}).click()
    await expect(air).toContainText('n='+n)
    await page.keyboard.press('Control+z')
    await expect(air).toContainText('n=317')
    await page.keyboard.press('Control+y')
    await expect(air.locator('td')).toHaveText((sum/n).toFixed(2)+' HU')
    await report.getByRole('button',{name:'撤销空气 ROI 编辑'}).click()
    await expect(air).toContainText('n=317')
    await place(34,32)
    await expect(report.getByRole('button',{name:'重做空气 ROI 编辑'})).toBeDisabled()
  })

  test('mobile external-air task exposes measurements and the matching report', async ({page, isMobile}) => {
    test.skip(!isMobile || process.env.VITE_CLIENT_SLICE_RENDERING !== '1')
    await page.goto('/m')
    const choose = page.waitForEvent('filechooser')
    await page.getByTestId('mobile-load-local').click()
    await (await choose).setFiles(fixturePath('e2e-water-series'))
    await confirmWebUpload(page)
    await expect(page.locator('canvas.viewer-numeric-slice').first()).toBeVisible()
    const close = page.locator('.mobile-shell__sheet-close')
    if (await close.isVisible()) await close.click()
    await page.getByTestId('mobile-more-button').click()
    await page.getByTestId('mobile-sheet-tab-qa').click()
    await page.getByTestId('mobile-qa-tool').filter({hasText:/模体外空气|External air/}).click()
    const report = page.locator('.qa-water-result-panel-content__report')
    await expect(report.getByText(/外部空气均值|External air mean/)).toBeVisible()
    await expect(page.locator('[data-qa-roi]')).toHaveCount(1)
    await report.getByRole('spinbutton').fill('12')
    await report.getByRole('button',{name:/定位空气圆|Place air ROI/}).click()
    const marker = (await page.locator('[data-qa-roi="air"] circle').boundingBox())!
    const response = page.waitForResponse(r=>r.url().endsWith('/qa/water/analyze') && !!r.request().postDataJSON().airPlacement)
    await page.touchscreen.tap(marker.x+marker.width/2,marker.y+marker.height/2)
    const measurement = (await (await response).json()).metrics.air
    expect(measurement.diameterMm).toBe(12)
    await expect(report.locator('tr')).toContainText('n='+measurement.sampleCount)
    await report.getByRole('button',{name:/撤销空气 ROI 编辑|Undo air ROI edit/}).tap()
    await expect(report.locator('tr')).toContainText('n=317')
    await report.getByRole('button',{name:/重做空气 ROI 编辑|Redo air ROI edit/}).tap()
    await expect(report.locator('tr')).toContainText('n='+measurement.sampleCount)
    await report.getByRole('spinbutton').fill('8')
    await report.getByRole('button',{name:/新增空气圆|Add air ROI/}).tap()
    await expect(page.getByTestId('air-placement-layer')).toBeVisible()
    await page.touchscreen.tap(marker.x+marker.width/2+2,marker.y+marker.height/2)
    await expect(report.locator('tr')).toHaveCount(2)
    await expect(report.getByRole('combobox')).toHaveValue('air-2')
    await report.getByRole('button',{name:/删除选中空气圆|Delete selected air ROI/}).tap()
    await expect(report.locator('tr')).toHaveCount(1)
    await expect(report.locator('tr')).toContainText('n='+measurement.sampleCount)
    await page.getByRole('button', {name:/预览空气 QA 报告|Preview air QA report/}).click()
    const preview = page.frameLocator('iframe')
    await expect(preview.locator('body')).toContainText('n='+measurement.sampleCount)
    await page.getByRole('button',{name:/关闭报告预览|Close report preview/}).click()
    await close.click()
    const circle = page.locator('[data-qa-air-body]')
    const b = (await circle.boundingBox())!, x = b.x+b.width/2, y = b.y+b.height/2
    const touch = await page.context().newCDPSession(page)
    const moved = page.waitForResponse(r=>r.url().endsWith('/qa/water/analyze') && !!r.request().postDataJSON().airPlacement)
    try {
      await touch.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x,y}]})
      await touch.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{x:x+4,y:y-2}]})
      await touch.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]})
    } finally { await touch.detach() }
    expect((await (await moved).json()).status).toBe('ready')
    await expect(report).toBeHidden()
    const after = (await circle.boundingBox())!
    expect(Math.hypot(after.x-b.x-4,after.y-b.y+2)).toBeLessThan(1.5)
    await page.getByTestId('mobile-more-button').tap()
    await page.getByTestId('mobile-sheet-tab-qa').tap()
    await page.getByTestId('mobile-qa-tool').filter({hasText:/水模 QA|Water phantom/i}).tap()
    await report.getByText(/取样几何|Sampling geometry/).tap()
    await report.getByLabel(/噪声圆直径|Noise diameter/).fill('16')
    await report.getByRole('button',{name:/^(应用|Apply)$/}).tap()
    await expect(report.locator('tr').filter({hasText:/噪声|Noise/})).toContainText('Ø 16.0 mm')
    await report.getByLabel(/编辑取样圆|Edit sampling circle/).selectOption('noise')
    await close.tap()
    const noiseCircle = page.locator('[data-qa-roi="noise"] circle')
    const before = (await noiseCircle.boundingBox())!, nx = before.x+before.width/2, ny = before.y+before.height/2
    const committed = page.waitForResponse(r=>r.url().endsWith('/qa/water/analyze') && !!r.request().postDataJSON().waterPlacements)
    const drag = await page.context().newCDPSession(page)
    try {
      await drag.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x:nx,y:ny}]})
      await drag.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{x:nx+4,y:ny+2}]})
      await drag.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]})
    } finally { await drag.detach() }
    expect((await (await committed).json()).status).toBe('ready')
    await expect.poll(async()=>Math.abs((await noiseCircle.boundingBox())!.x-before.x-4)).toBeLessThan(1)
    await expect(report).toBeHidden()
    const openWaterTools = async(p:Page) => {
      await p.getByTestId('mobile-more-button').tap()
      await p.getByTestId('mobile-sheet-tab-qa').tap()
      await p.getByTestId('mobile-qa-tool').filter({hasText:/水模 QA|Water phantom/i}).tap()
      const form = p.locator('.qa-geometry')
      if (await form.getAttribute('open') === null) await form.locator('summary').tap()
      return form
    }
    const tools = await openWaterTools(page)
    await tools.getByRole('button',{name:/保存本层水模布局|Save water layout/}).tap()
    await expect(tools.getByRole('status')).toHaveText(/已保存到本机|Saved on this device/)
    const reopened = await page.context().newPage()
    try {
      await reopened.goto('/m')
      const pick = reopened.waitForEvent('filechooser')
      await reopened.getByTestId('mobile-load-local').tap()
      await (await pick).setFiles(fixturePath('e2e-water-series'))
      await confirmWebUpload(reopened)
      await expect(reopened.locator('canvas.viewer-numeric-slice').first()).toBeVisible()
      const sheetClose = reopened.locator('.mobile-shell__sheet-close')
      if (await sheetClose.isVisible()) await sheetClose.tap()
      const restored = await openWaterTools(reopened)
      await expect(restored.getByRole('status')).toHaveText(/已保存到本机|Saved on this device/)
      await expect(restored.getByLabel(/噪声圆直径|Noise diameter/)).toHaveValue('16')
      await expect(restored.getByLabel(/编辑取样圆|Edit sampling circle/)).toHaveValue('noise')
    } finally { await reopened.close() }
  })

  test('air tool does not depend on or change water preferences', async ({ page, isMobile }) => {
    test.skip(isMobile || process.env.VITE_CLIENT_SLICE_RENDERING !== '1')
    const subsets: string[][] = []
    page.on('request', req => {
      if (req.url().endsWith('/qa/water/analyze')) subsets.push(req.postDataJSON().metrics)
    })
    const { report } = await openWaterQa(page, fixturePath('e2e-water-series'), true)
    await expect(report.getByText('外部空气均值')).toBeVisible()
    await expect(page.locator('[data-qa-roi]')).toHaveCount(1)
    await expect(report.getByText('准确性')).toHaveCount(0)
    await expect(page.getByRole('button', { name: '预览水模 QA 报告' })).toHaveCount(0)
    await page.getByRole('radio').getByText('水模 QA', {exact:true}).click()
    await expect(report.getByText('准确性')).toBeVisible()
    await expect(page.locator('[data-qa-roi="air"]')).toHaveCount(0)
    await page.getByRole('radio').getByText('模体外空气', {exact:true}).click()
    await expect(report.getByText('外部空气均值')).toBeVisible()
    expect(subsets).toEqual([['air'], ['accuracy','uniformity','noise']])
  })

  // The two files have different pixels but the same SOP Instance UID.
  // Import them unchanged in independent browser workspaces.
  for (const [index, mean, sd, noise] of [
    [0, '-999.43 HU', '1.02 HU', '3.77 HU'],
    [1, '-999.54 HU', '0.89 HU', '3.81 HU']
  ] as const) test('source file ' + (index + 1) + ' matches VoxPlane', async ({ page, browser, isMobile }) => {
    const archive = process.env.WATER_QA_REFERENCE_ZIP
    test.skip(!archive || isMobile)
    const names = execFileSync('unzip', ['-Z1', archive!], { encoding: 'utf8' })
      .trim().split('\n').filter(name => name.endsWith('.dcm')).sort()
    expect(names).toHaveLength(2)
    const buffer = execFileSync('unzip', ['-p', archive!, names[index]], { maxBuffer: 2 * 1024 * 1024 })
    const { report } = await openWaterQa(page, { name: 'phantom.dcm', mimeType: 'application/dicom', buffer }, index === 0)
    const air = report.locator('tr').filter({ hasText: '外部空气均值' })
    await expect(air.locator('td')).toHaveText(mean)
    await expect(air).toContainText('n=1313')
    await expect(air).toContainText('SD ' + sd)
    const noiseRow = report.locator('tr').filter({ hasText: '噪声' })
    if (index === 0) await expect(noiseRow).toHaveCount(0)
    else await expect(noiseRow.locator('td')).toHaveText(noise)
    await page.getByRole('button', { name: '预览空气 QA 报告' }).click()
    const preview = page.frameLocator('iframe[title="QA 报告预览"]')
    await expect(preview.locator('body')).toContainText(mean)
    await expect(preview.locator('body')).toContainText('n=1313')
    await expect(page.getByRole('button', { name: '打印 / 保存 PDF' })).toBeEnabled()
    if (index === 1) {
      await page.getByRole('button',{name:'关闭报告预览'}).click()
      await report.getByText('取样几何',{exact:true}).click()
      await report.getByLabel('水模圆直径 (mm)').fill('14')
      await report.getByLabel('噪声圆直径 (mm)').fill('32')
      await report.getByLabel('边缘间距 (mm)').fill('6')
      const sampled = page.waitForResponse(r=>r.url().endsWith('/qa/water/analyze'))
      await report.getByRole('button',{name:'应用',exact:true}).click()
      const data = await (await sampled).json()
      expect(data.status).toBe('ready')
      await expect(noiseRow).toContainText('Ø 32.0 mm')
      const root = process.env.WATER_QA_VOXPLANE_ROOT
      if (root) {
        const center = data.rois.find((r:{id:string})=>r.id==='center').sourceCenter
        const script = [
          'import io,json,sys,pydicom', 'from pydicom.pixels import apply_modality_lut',
          'from voxplane.core.water_qa import measure_water_phantom',
          'from voxplane.model.water_qa import WaterPhantom,WaterQaSettings',
          'ds=pydicom.dcmread(io.BytesIO(sys.stdin.buffer.read())); pixels=apply_modality_lut(ds.pixel_array,ds)',
          'phantom=WaterPhantom(*json.loads(sys.argv[1]),1.)',
          'result=measure_water_phantom(pixels,list(map(float,ds.PixelSpacing)),phantom,WaterQaSettings(14.,6.,32.),centers=json.loads(sys.argv[2]))',
          'out={v.key:[v.pixel_count,round(v.mean_hu,2),round(v.std_hu,2)] for v in result.rois}',
          'out["summary"]=[round(n,2) for n in (result.consistency_range_hu,result.horizontal_difference_hu,result.vertical_difference_hu)]',
          'print(json.dumps(out))'
        ].join('\n')
        const reference = (centers:number[][] | null) => JSON.parse(execFileSync(resolve(root,'.venv/bin/python'),['-c',script,JSON.stringify([...center,data.sample.phantomDiameterMm/2]),JSON.stringify(centers)],
          {cwd:root,input:buffer,env:{...process.env,PYTHONPATH:'src',PYTHONDONTWRITEBYTECODE:'1'}}).toString())
        const ref = reference(null)
        expect(data.metrics.uniformity.roiStats).toHaveLength(5)
        for (const row of data.metrics.uniformity.roiStats) expect([row.sampleCount,row.mean,row.stdDev]).toEqual(ref[row.id])
        expect([data.metrics.noise.sampleCount,data.metrics.noise.stdDev]).toEqual([ref.noise[0],ref.noise[2]])
        const {consistencyRange,horizontalDifference,verticalDifference} = data.metrics.uniformity
        expect([consistencyRange,horizontalDifference,verticalDifference]).toEqual(ref.summary)
        await page.getByRole('button',{name:'预览水模 QA 报告'}).click()
        for (const [i,label] of ['五圆均值极差','左右均值差','上下均值差'].entries()) {
          const value = ref.summary[i].toFixed(2)+' HU'
          await expect(preview.locator('tr').filter({hasText:label})).toContainText(value)
        }
        await page.getByRole('button',{name:'关闭报告预览'}).click()
        await report.getByLabel('编辑取样圆').selectOption('top')
        const body = (await page.locator('[data-qa-roi="top"] circle').boundingBox())!
        const edit = page.waitForResponse(r=>r.url().endsWith('/qa/water/analyze') && !!r.request().postDataJSON().waterPlacements)
        const px = body.x+body.width/2, py = body.y+body.height/2
        await page.mouse.move(px,py)
        await page.mouse.down()
        await page.mouse.move(px+5,py+3,{steps:4})
        await page.mouse.up()
        const moved = await (await edit).json()
        expect(moved.status).toBe('ready')
        const centers = ['center','left','right','top','bottom'].map(id => {
          const previous = data.rois.find((r:{id:string})=>r.id===id).sourceCenter
          const current = moved.rois.find((r:{id:string})=>r.id===id).sourceCenter
          if (id==='top') expect(current).not.toEqual(previous)
          else expect(current).toEqual(previous)
          return current
        })
        const changed = reference(centers), u = moved.metrics.uniformity
        for (const row of u.roiStats) expect([row.sampleCount,row.mean,row.stdDev]).toEqual(changed[row.id])
        expect([u.consistencyRange,u.horizontalDifference,u.verticalDifference]).toEqual(changed.summary)
        await expect(report.getByRole('button',{name:'撤销本层取样圆编辑'})).toBeEnabled()
        await expect(report.getByRole('button',{name:'保存本层水模布局'})).toBeVisible({timeout:3000})
        await report.getByRole('button',{name:'保存本层水模布局'}).click()
        await expect(report.getByText('已保存到本机',{exact:true})).toBeVisible()
        const state = await page.context().storageState(), baseURL = new URL(page.url()).origin
        const entry = state.origins.flatMap(o => o.localStorage).find(v=>v.name.startsWith('dicomvision:qa-water:v1:'))!
        const doc = JSON.parse(entry.value)
        expect(Object.keys(doc).sort()).toEqual(['fingerprint','geometry','placements','selected','version'])
        expect(doc.placements.map((p:{id:string})=>p.id).sort()).toEqual(['bottom','center','left','noise','right','top'])
        for (const p of doc.placements) {
          expect(Object.keys(p).sort()).toEqual(['center','diameterMm','id'])
          expect(p.center).toEqual(moved.rois.find((r:{id:string})=>r.id===p.id).sourceCenter)
        }
        await report.getByRole('button',{name:'撤销本层取样圆编辑'}).click()
        await expect(report.getByText('本层有未保存的更改')).toBeVisible()
        for (const same of [true,false]) {
          const context = await browser.newContext({baseURL,storageState:state})
          try {
            const fresh = await context.newPage()
            const bytes = same ? buffer : execFileSync('unzip',['-p',archive!,names[0]],{maxBuffer:2*1024*1024})
            const requests:string[] = []
            const resampled = same ? fresh.waitForResponse(r=>r.url().endsWith('/qa/water/analyze') && r.request().postDataJSON().waterPlacements?.length === 6) : null
            fresh.on('request',r=>{
              if (r.url().endsWith('/qa/water/analyze') && r.postDataJSON().waterPlacements?.length) requests.push(r.postDataJSON().viewId)
            })
            const {report:restored} = await openWaterQa(fresh,{name:'reopened.dcm',mimeType:'application/dicom',buffer:bytes},false,true)
            await restored.getByText('取样几何',{exact:true}).click()
            if (same) {
              await expect(restored.getByText('已保存到本机',{exact:true})).toBeVisible()
              expect(requests).toHaveLength(1)
              expect(requests[0]).not.toEqual(moved.viewId)
              const result = await (await resampled!).json()
              expect(result.sample.sourceFingerprint).toBe(moved.sample.sourceFingerprint)
              expect(result.metrics.uniformity.roiStats).toEqual(moved.metrics.uniformity.roiStats)
              expect(result.metrics.noise).toEqual(moved.metrics.noise)
              await expect(restored.getByLabel('水模圆直径 (mm)')).toHaveValue('14')
              await expect(restored.getByLabel('编辑取样圆')).toHaveValue('top')
              await expect(restored.locator('tr').filter({hasText:'五圆均值极差'})).toContainText(changed.summary[0].toFixed(2)+' HU')
              await expect(restored.getByRole('button',{name:'撤销本层取样圆编辑'})).toBeDisabled()
              await restored.getByRole('button',{name:'移除已保存的水模布局'}).click()
              await expect(restored.getByText('本层未保存',{exact:true})).toBeVisible()
              await expect(restored.getByLabel('噪声圆直径 (mm)')).toHaveValue('32')
            } else {
              await expect(restored.getByText('本层未保存',{exact:true})).toBeVisible()
              await expect(restored.getByLabel('水模圆直径 (mm)')).toHaveValue('')
              expect(requests).toEqual([])
            }
          } finally { await context.close() }
        }
      }
    }
    if (index === 0) {
      await page.getByRole('button',{name:'关闭报告预览'}).click()
      await report.getByRole('spinbutton').fill('12')
      await report.getByRole('button',{name:'定位空气圆'}).click()
      const bounds = (await page.locator('[data-qa-roi="air"] circle').boundingBox())!
      const clicked = page.waitForResponse(r=>r.url().endsWith('/qa/water/analyze') && !!r.request().postDataJSON().airPlacement)
      await page.mouse.click(bounds.x+bounds.width/2,bounds.y+bounds.height/2)
      const data = await (await clicked).json()
      expect(data.status).toBe('ready')
      const [x,y] = data.rois[0].sourceCenter
      expect(Math.hypot(x-75,y-441)).toBeLessThan(2)
      const airStats = data.metrics.air
      await expect(air).toContainText('n='+airStats.sampleCount)
      function checkReference(cx:number,cy:number,stats:typeof airStats) {
        const root = process.env.WATER_QA_VOXPLANE_ROOT
        if (!root) return
        const script = [
          'import io, sys, json, pydicom',
          'from pydicom.pixels import apply_modality_lut',
          'from voxplane.core.water_qa import _measure_roi',
          'd=pydicom.dcmread(io.BytesIO(sys.stdin.buffer.read()))',
          'r=_measure_roi(apply_modality_lut(d.pixel_array,d), list(map(float,d.PixelSpacing)), None, "air", "Air", float(sys.argv[1]), float(sys.argv[2]), float(sys.argv[3])/2)',
          'print(json.dumps([r.pixel_count,round(r.mean_hu,2),round(r.std_hu,2)]))'
        ].join('\n')
        const reference = execFileSync(resolve(root,'.venv/bin/python'),['-c',script,String(cx),String(cy),String(stats.diameterMm)],{
          cwd:root,input:buffer,env:{...process.env,PYTHONPATH:'src',PYTHONDONTWRITEBYTECODE:'1'}
        })
        expect([stats.sampleCount,stats.mean,stats.stdDev]).toEqual(JSON.parse(reference.toString()))
      }
      checkReference(x,y,airStats)
      await report.getByRole('button',{name:'撤销空气 ROI 编辑'}).click()
      await expect(air.locator('td')).toHaveText(mean)
      await expect(air).toContainText('n=1313')
      await report.getByRole('button',{name:'重做空气 ROI 编辑'}).click()
      await expect(air).toContainText('n='+airStats.sampleCount)
      await page.getByRole('button',{name:'预览空气 QA 报告'}).click()
      await expect(preview.locator('body')).toContainText('n='+airStats.sampleCount)
      await page.getByRole('button',{name:'关闭报告预览'}).click()
      const b = (await page.locator('[data-qa-air-body]').boundingBox())!
      const sx = Math.round(b.x+b.width/2), sy = Math.round(b.y+b.height/2)
      await page.mouse.move(sx,sy)
      await page.mouse.down()
      await page.mouse.move(sx+4,sy-3,{steps:4})
      const released = page.waitForResponse(r=>r.url().endsWith('/qa/water/analyze') && !!r.request().postDataJSON().airPlacement)
      await page.mouse.up()
      const moved = await (await released).json()
      expect(moved.status).toBe('ready')
      expect(moved.metrics.air.diameterMm).toBe(12)
      const [mx,my] = moved.rois[0].sourceCenter
      expect(Math.hypot(mx-x,my-y)).toBeGreaterThan(1)
      checkReference(mx,my,moved.metrics.air)
      await expect(air.locator('td')).toHaveText(moved.metrics.air.mean.toFixed(2)+' HU')
      const copied = page.waitForResponse(r=>r.url().endsWith('/qa/water/analyze') && r.request().postDataJSON().airPlacements?.length === 2)
      await report.getByRole('button',{name:'复制选中空气圆'}).click()
      const pair = await (await copied).json()
      expect(pair.status).toBe('ready')
      expect(pair.rois[1].sourceCenter).not.toEqual(pair.rois[0].sourceCenter)
      for (const [i,row] of pair.metrics.airRois.entries()) {
        const [px,py] = pair.rois[i].sourceCenter
        checkReference(px,py,row)
        await expect(air.nth(i)).toContainText('n='+row.sampleCount)
      }
      await report.getByRole('button',{name:'保存本层空气圆到本机'}).click()
      await expect(report.getByText('已保存到本机')).toBeVisible()
      const state = await page.context().storageState()
      const baseURL = new URL(page.url()).origin
      await page.close()
      for (const same of [true,false]) {
        const context = await browser.newContext({baseURL,storageState:state})
        try {
          const fresh = await context.newPage()
          const bytes = same ? buffer : execFileSync('unzip',['-p',archive!,names[1]],{maxBuffer:2*1024*1024})
          const sampled: string[] = []
          fresh.on('request', r => {
            if (r.method() === 'POST' && r.url().endsWith('/qa/water/analyze') && r.postDataJSON()?.airPlacements?.length === 2)
              sampled.push(r.postDataJSON().viewId)
          })
          const {report:again} = await openWaterQa(fresh,{name:'reopened.dcm',mimeType:'application/dicom',buffer:bytes},true,true)
          if (same) {
            await expect(again.getByText('已保存到本机')).toBeVisible()
            await expect(again.getByRole('combobox')).toHaveValue('air-2')
            expect(sampled).toHaveLength(1)
            expect(sampled[0]).not.toBe(pair.viewId)
            for (const [i,row] of pair.metrics.airRois.entries()) {
              await expect(again.locator('tr').nth(i)).toContainText('n='+row.sampleCount)
              await expect(again.locator('tr').nth(i).locator('td')).toHaveText(row.mean.toFixed(2)+' HU')
            }
            await expect(again.getByRole('button',{name:'撤销空气 ROI 编辑'})).toBeDisabled()
            await again.getByRole('button',{name:'移除本机记录，保留当前编辑'}).click()
            await expect(again.getByText('本层未保存')).toBeVisible()
            await expect(again.locator('tr')).toHaveCount(2)
          } else {
            await expect(again.locator('tr')).toHaveCount(1)
            await expect(again.locator('tr td')).toHaveText('-999.54 HU')
            await expect(again.getByText('本层未保存')).toBeVisible()
            expect(sampled).toHaveLength(0)
          }
        } finally { await context.close() }
      }
    }
  })
})
