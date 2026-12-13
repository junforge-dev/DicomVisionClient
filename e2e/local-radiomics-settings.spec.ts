import { expect, test } from '@playwright/test'
import { observeAiRequests, openLocalAiSettings, probeLocalRuntime } from './local-ai-settings'

// A trace could retain the ephemeral session capability typed into the form.
test.use({ trace: 'off', screenshot: 'off', video: 'off' })
test('probes the real CT radiomics runtime from desktop settings', async ({ page, isMobile }, info) => {
  const token = process.env.DICOMVISION_E2E_RADIOMICS_TOKEN
  test.skip(isMobile || !token || !process.env.DICOMVISION_RADIOMICS_PYTHON, 'Requires the local CT radiomics environment')
  test.setTimeout(360_000)
  const requests = observeAiRequests(page)
  await page.goto('/')
  await page.locator('.app-initial-locale').getByRole('button', { name: /简体中文/ }).click()
  const panel = await openLocalAiSettings(page)
  await expect(panel.getByTestId('ct-ai-enabled')).not.toBeChecked()
  await panel.locator('input[type=password]').fill(token!)
  await panel.getByTestId('ai-connect').click()
  await expect(panel.locator('input[type=password]')).toHaveValue('')
  const path = '/api/v1/ai/radiomics/probe'
  const { response: result, attempts } = await probeLocalRuntime(page, panel.getByTestId('radiomics-probe'), path)
  const data = await result.json()
  expect(result.status(), data.detail).toBe(200)
  await expect(panel.getByTestId('radiomics-status')).toHaveText('体模检查通过 · PyRadiomics ' + data.versions.PyRadiomics + ' · CT-native-25HU-v1')
  await expect(panel.getByTestId('radiomics-configure')).toHaveCount(0)
  await expect(panel.getByTestId('ct-ai-enabled')).not.toBeChecked()
  await panel.screenshot({ path: info.outputPath('radiomics-check.png') })
  expect(requests).toEqual(Array(attempts).fill('POST ' + path))
})
