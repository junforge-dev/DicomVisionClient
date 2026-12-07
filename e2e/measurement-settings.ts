import type { Page } from '@playwright/test'

export async function setMeasurementPrecision(page: Page, value: 'auto' | '0' | '1' | '2' | '3') {
  await page.getByRole('button', {name: /打开设置|Open Settings/i}).first().click()
  const display = page.getByTestId('settings-group-display')
  if (await display.getAttribute('aria-expanded') !== 'true') await display.click()
  await page.getByTestId('settings-section-displayMeasurement').click()
  await page.getByTestId('settings-measurement-decimals').selectOption(value)
  await page.locator('.settings-dialog-header button').click()
}
