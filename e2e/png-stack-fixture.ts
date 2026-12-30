import { confirmWebUpload } from './web-upload'
import { execFileSync } from 'node:child_process'
import { join, resolve } from 'node:path'
import { expect, type Page, type TestInfo } from '@playwright/test'

const server = resolve(process.env.DICOM_VISION_E2E_SERVER_ROOT ?? '../DicomVisionServer')
const python = join(server, '.venv/bin/python')
export const surface = (page: Page) => page.locator('canvas.viewer-numeric-slice:visible, img.viewer-image-buffer--active:visible').first()

function phantom(dir: string, landmarks = false) {
  execFileSync(python, ['-B', '-c', `
from pathlib import Path
import sys
import numpy as np
from tests.support.dicom_phantoms import write_ct_series
root = Path(sys.argv[1])
y,x = np.indices((96,96))
bars = np.where(x < 48, -500, 500) + 100 * ((y//12)%2)
if sys.argv[2] == 'markers':
    bars[23:32, 20:26] = 975
    bars[58:64, 65:79] = 975
a = np.tile(bars, (24,1,1))
a[[0,-1]] = -bars
for name,volume in [('A',a), ('B',np.tile(np.where(y<48,-750,750),(4,1,1)))]:
    write_ct_series(root/name, volume, spacing_zyx_mm=(2,1,1), series_description='PNG QA '+name)
`, dir, landmarks ? 'markers' : 'plain'], {cwd:server})
}

export async function setup(page: Page, mobile: boolean, info: TestInfo, {english, defaultName, landmarks}: { english?: boolean; defaultName?: boolean; landmarks?: boolean } = {}) {
  const dir = info.outputPath('phantom')
  phantom(dir, landmarks)
  await page.goto(mobile ? '/m' : '/')
  if (mobile && !defaultName) {
    await page.getByTestId('mobile-settings-button').click()
    await page.getByTestId('mobile-settings-nav-dicom-export').click()
    await page.getByTestId('mobile-settings-export-default-name').click()
    await page.getByTestId('mobile-settings-export-png-corner').click()
    await page.getByTestId('mobile-settings-close').click()
  } else if (!mobile) {
    await page.locator('.app-initial-locale').getByRole('button', {name:english?/English/:/简体中文/}).click()
    if (!defaultName) {
      await page.getByRole('button', {name:/打开设置/}).first().click()
      const group=page.getByTestId('settings-group-export')
      if (await group.getAttribute('aria-expanded') !== 'true') await group.click()
      await page.getByTestId('settings-section-dicomExport').click()
      await page.getByText('导出名称', {exact:true}).click()
      await expect(page.getByRole('checkbox',{name:/导出名称/})).not.toBeChecked()
      await page.getByRole('button',{name:'关闭设置'}).click()
    }
    await page.getByRole('button',{name:english?'Upload DICOM':'上传 DICOM',exact:true}).click()
  }
  const choose = page.waitForEvent('filechooser')
  await (mobile ? page.getByTestId('mobile-load-local') : page.getByRole('button',{name:english?/^Upload Folder/i:/上传文件夹/})).click()
  await (await choose).setFiles(mobile ? join(dir,'A') : dir)
  await confirmWebUpload(page)
  if (!mobile) await page.getByText('PNG QA A',{exact:true}).dblclick()
  await expect(surface(page)).toBeVisible()
  if (process.env.VITE_CLIENT_SLICE_RENDERING !== undefined)
    await expect(surface(page)).toHaveJSProperty('tagName',process.env.VITE_CLIENT_SLICE_RENDERING==='1'?'CANVAS':'IMG')
  if (mobile) {
    const slider=page.getByTestId('mobile-slice-range')
    await slider.press('Home')
    // A delayed Home frame must not overwrite the slice selected by ArrowRight.
    await expect.poll(()=>signal(page)).toMatchObject({polarity:-1})
    await slider.press('ArrowRight')
  } else {
    await page.keyboard.press('Home')
    await expect.poll(()=>signal(page)).toMatchObject({polarity:-1})
    await page.keyboard.press('ArrowRight')
  }
  await expect.poll(()=>signal(page)).toMatchObject({polarity:1})
  await expect(page.getByText(/^Im:\s*2\s*\/\s*24$/).first()).toBeVisible()
}

// Read the displayed bitmap itself (not Vue state, a slice number, or the dialog).
export async function signal(page: Page) {
  return surface(page).evaluate((el: HTMLImageElement | HTMLCanvasElement) => {
    const c=document.createElement('canvas'); c.width=c.height=64
    const ctx=c.getContext('2d')!
    ctx.drawImage(el,0,0,64,64)
    const at=(x:number,y:number)=>ctx.getImageData(x,y,1,1).data[0]
    const left=at(28,29), right=at(36,29)
    return {left,right,polarity:Math.abs(right-left)>15?Math.sign(right-left):0}
  })
}

export async function mobileExportMenu(page: Page) {
  const notice = page.getByRole('button',{name:/关闭导出提示|Close export notification/i})
  if (await notice.isVisible()) await notice.click()
  const back=page.getByTestId('mobile-inline-tool-back')
  if (await back.isVisible()) await back.click()
  if (!await page.getByTestId('mobile-sheet-tab-export').isVisible()) await page.getByTestId('mobile-more-button').click()
  await page.getByTestId('mobile-sheet-tab-export').click()
  // A preview row also contains "PNG", but must have its own test id.
  const direct=page.getByTestId('mobile-export-format').filter({hasText:'PNG'})
  await expect(direct).toHaveCount(1)
  await expect(direct.getByText('PNG',{exact:true})).toBeVisible()
  await expect(page.getByTestId('mobile-export-preview-png')).toBeVisible()
  return direct
}
